import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.env.LOCALAPPDATA, "PulseGrid");
const { site, client } = JSON.parse(
  readFileSync(join(dir, "cloud.json"), "utf8").replace(/^\uFEFF/, ""),
);
function secret(name) {
  const script =
    "$ErrorActionPreference='Stop'; $s=Get-Content -LiteralPath $env:PULSE_FILE | ConvertTo-SecureString; [Console]::Write([Net.NetworkCredential]::new('', $s).Password)";
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        PSModulePath: join(
          process.env.SystemRoot,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "Modules",
        ),
        PULSE_FILE: join(dir, name),
      },
    },
  );
}
Object.assign(process.env, {
  MODE: "cloud",
  ROLE: "reader",
  PORT: "4181",
  SITE: site,
  CLIENT: client,
  DATA_DIR: dir,
  BATCH: "50",
  RATE: "1",
  WORKERS: "1",
  CERT_PATH: join(dir, "sm-naineet-certificate.pem.crt"),
  CA_PATH: join(dir, "sm-naineet-rootCA1.pem"),
  ACCESS_KEY: secret("access.dpapi"),
  PULSEGRID_PRIVATE_PEM: secret("private.dpapi"),
});
await import("./server.js");
