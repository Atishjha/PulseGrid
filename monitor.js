import fs from "node:fs";
import { join } from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dir, loginFlag, openProfile } from "./monitor-browser.js";
import { inventory } from "./monitor-inventory.js";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const path = (name) => join(dir, name);
const read = (name) =>
  JSON.parse(fs.readFileSync(path(name), "utf8").replace(/^\uFEFF/, ""));
const exists = (name) => fs.existsSync(path(name));
const save = (name, value) => {
  fs.writeFileSync(path(name + ".tmp"), JSON.stringify(value, null, 2));
  fs.renameSync(path(name + ".tmp"), path(name));
};
const messages = {
  login: "Sign in with StartMonitorLogin.cmd to continue monitoring.",
  account: "Wave City deployment not verified. Check your Naineet account.",
  site: "Could not load Naineet. Check your connection and sign-in.",
  schema:
    "Check the Naineet inventory columns, phases and gateway mappings. Import paused.",
  incomplete: "The inventory is incomplete. Checking again in 10 minutes.",
  waiting:
    "Waiting for Naineet to provision Wave City gateways and 2,000 meters.",
  signing: "Waiting for Chrome sign-in.",
  cloud: "Check PulseGrid cloud status and MQTT connection on port 4181.",
  reading: "Checking the first live reading. See the cloud audit.",
  failed:
    "Could not verify the first live read. Check PulseGrid audit and Naineet status.",
  interrupted:
    "An earlier fleet run was interrupted. Review the PulseGrid audit before retrying.",
};
function status(code, alert = false, result = null) {
  const message = result
    ? "Wave City READ finished. " +
      result.success +
      " confirmed, " +
      result.failed +
      " unconfirmed, " +
      result.faults +
      " alerts. " +
      Math.round(result.ms / 1000) +
      " seconds. Open http://127.0.0.1:4181/"
    : messages[code];
  const old = exists("monitor-status.json") ? read("monitor-status.json") : {};
  save("monitor-status.json", {
    checked: new Date().toISOString(),
    code,
    message,
    result,
  });
  console.log(code);
  if (alert && old.code !== code) {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$null=(New-Object -ComObject WScript.Shell).Popup($env:PULSE_MESSAGE,0,'PulseGrid - Wave City',64)",
      ],
      {
        windowsHide: true,
        detached: true,
        stdio: "ignore",
        env: { ...process.env, PULSE_MESSAGE: message },
      },
    );
    child.unref();
  }
}
const local = async (url) =>
  (
    await fetch("http://127.0.0.1:4181/" + url, {
      headers: {
        authorization:
          "Bearer " + fs.readFileSync(path("monitor.token"), "utf8"),
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
  ).json();
async function main() {
  if (exists("first-fleet-result.json")) return;
  const config = read("cloud.json"),
    site = config.site + "-" + config.client;
  if (config.site !== "wavecity" || !/^\w[\w-]*$/.test(config.client))
    throw Error("account");
  const file = site + ".inventory.json";
  if (!exists(file)) {
    if (
      fs.existsSync(loginFlag) &&
      Date.now() - fs.statSync(loginFlag).mtimeMs < 1850000
    )
      return status("signing");
    let ctx;
    try {
      ctx = await openProfile();
      const meters = await inventory(
        ctx.pages()[0] || (await ctx.newPage()),
        (snapshot) => {
          save("provisioning.json", {
            ...snapshot,
            observed: new Date().toISOString(),
          });
        },
      );
      if (!meters) return status("waiting");
      save(file, { site, meters });
    } finally {
      await ctx?.close();
    }
  }
  status("reading");
  let state;
  try {
    state = await local("state");
  } catch {
    const child = spawn(process.execPath, ["cloud.js"], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  }
  for (let i = 0; i < 25; i++) {
    if (state?.status === "MQTT online" && state.meters.length === 2000) break;
    await delay(1000);
    state = await local("state").catch(() => null);
  }
  if (
    !state?.live ||
    state.role !== "monitor" ||
    state.site !== site ||
    state.status !== "MQTT online" ||
    state.meters.length !== 2000
  )
    throw Error("cloud");
  if (state.busy) return;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["first-read.js"],
    { windowsHide: true },
  );
  const r = JSON.parse(stdout);
  if (r.status === "Running") return status("reading");
  if (
    !["Complete", "Partial"].includes(r.status) ||
    r.success + r.failed !== 2000
  )
    throw Error("interrupted");
  status("finished", true, r);
  save("first-fleet-result.json", r);
  await promisify(execFile)(
    "schtasks.exe",
    ["/Change", "/TN", "PulseGrid Wave City", "/Disable"],
    { windowsHide: true },
  ).catch(() => {});
}
try {
  await main();
} catch (e) {
  const code = Object.hasOwn(messages, e.message) ? e.message : "failed";
  status(code, true);
}
