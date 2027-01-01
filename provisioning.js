import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
const command = `
$ErrorActionPreference='Stop'
$t=Get-ScheduledTask -TaskName 'PulseGrid Wave City'
$n=($t | Get-ScheduledTaskInfo).NextRunTime
@{state=$t.State.ToString(); next=if($n -and $n -gt (Get-Date)){$n.ToUniversalTime().ToString('o')}; interval=$t.Triggers[0].Repetition.Interval} | ConvertTo-Json -Compress
`;
export function monitorPanel(dir) {
  let schedule = { state: "Checking" };
  const query = () =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { windowsHide: true, timeout: 15000 },
      (err, out) => {
        try {
          schedule = JSON.parse(out);
        } catch {
          schedule = { state: "Unavailable" };
        }
      },
    );
  query();
  setInterval(query, 20000).unref();
  function read(name) {
    try {
      return JSON.parse(readFileSync(join(dir, name), "utf8"));
    } catch {
      return {};
    }
  }
  let pending = false;
  const snapshot = () => {
    const { checked, code, message } = read("monitor-status.json");
    const { meters, gateways, observed } = read("provisioning.json");
    return {
      checked,
      code,
      message,
      meters,
      gateways,
      observed,
      schedule,
      pending,
    };
  };
  snapshot.checkNow = async () => {
    const before = snapshot();
    if (pending || before.schedule.state === "Running")
      throw Error("A provisioning check is already running.");
    if (before.code === "finished")
      throw Error("Fleet reading already completed.");
    pending = true;
    try {
      await promisify(execFile)(
        "schtasks.exe",
        ["/Run", "/TN", "PulseGrid Wave City"],
        { windowsHide: true, timeout: 10000 },
      ).catch(() => {
        throw Error(
          "Could not start the Wave City task. Check Windows Task Scheduler.",
        );
      });
      for (let i = 0; i < 90; i++) {
        await sleep(1000);
        const latest = snapshot();
        if (latest.checked !== before.checked && latest.checked) {
          return {
            updated: !!latest.observed && latest.observed !== before.observed,
            code: latest.code,
            message: latest.message,
          };
        }
      }
      throw Error(
        "No new result yet. The panel will keep refreshing automatically.",
      );
    } finally {
      pending = false;
      query();
    }
  };
  return snapshot;
}
