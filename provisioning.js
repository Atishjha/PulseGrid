import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  return () => {
    const { checked, code, message } = read("monitor-status.json");
    const { meters, gateways, observed } = read("provisioning.json");
    return { checked, code, message, meters, gateways, observed, schedule };
  };
}
