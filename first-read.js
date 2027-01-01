// Run only after importing the official Wave City inventory.
import { readFileSync } from "node:fs";
import { join } from "node:path";
const origin = "http://127.0.0.1:4181";
const dir = join(process.env.LOCALAPPDATA, "PulseGrid");
const json = (name) =>
  JSON.parse(readFileSync(join(dir, name), "utf8").replace(/^\uFEFF/, ""));
const cfg = json("cloud.json");
const authorization =
  "Bearer " + readFileSync(join(dir, "monitor.token"), "utf8");
const local = async (path) =>
  (
    await fetch(origin + path, {
      headers: { authorization },
      redirect: "error",
    })
  ).json();
const s = await local("/state");
if (
  cfg.site !== "wavecity" ||
  !s.live ||
  s.site !== cfg.site + "-" + cfg.client ||
  s.role !== "monitor" ||
  s.busy ||
  s.status !== "MQTT online" ||
  s.meters.length !== 2000
)
  throw Error("Cloud fleet not ready");
const file = json(s.site + ".inventory.json");
const key = (m) => JSON.stringify([m.endpoint, m.meterId, m.meterType]);
const expected = new Set(file.meters.map(key));
if (
  file.site !== s.site ||
  expected.size !== 2000 ||
  !s.meters.every((m) => expected.has(key(m)))
)
  throw Error("Inventory mismatch");
const fleetId = "0d3014dd-9707-4ed0-ab97-d2929f1587bd";
const audit = await local("/audit");
async function read(ids, id) {
  const response = await fetch(origin + "/run", {
    method: "POST",
    headers: { origin, authorization, "content-type": "application/json" },
    redirect: "error",
    body: JSON.stringify({ op: "READ", ids, id }),
    signal: AbortSignal.timeout(3600000),
  });
  if (!response.ok) throw Error("Check audit before retrying");
  return response.json();
}
let result = audit.find((j) => j.op === "READ" && j.total === 2000);
if (!result) {
  const probe = await read([s.meters[0].index], crypto.randomUUID());
  const m = (await local("/state")).meters[0];
  if (
    probe.success !== 1 ||
    !m.online ||
    !Number.isFinite(m.data?.gridReading) ||
    !Number.isFinite(m.data?.dgReading) ||
    !["DG", "GRID"].includes(m.data?.energySource)
  )
    throw Error("Probe unconfirmed or invalid. No bulk request sent.");
  result = await read(
    s.meters.map((m) => m.index),
    fleetId,
  );
}
const { events, ids, ...summary } = result;
console.log(JSON.stringify(summary));
