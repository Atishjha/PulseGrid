import { setTimeout as sleep } from "node:timers/promises";
const round = (x) => Math.round(x * 100) / 100;
const numericFields = [
  "gridReading",
  "dgReading",
  "gridLoad",
  "dgLoad",
  "powerKW",
  "powerKva",
  "powerFactor",
  "frequency",
  ...["R", "Y", "B"].flatMap((p) =>
    ["vphase", "cphase", "kwphase", "kvaPhase", "pfactor"].map((k) => k + p),
  ),
];
export function telemetry(raw) {
  if (!raw || raw.status !== true || Array.isArray(raw)) return null;
  const result = { status: true };
  for (const key of numericFields)
    if (Number.isFinite(raw[key])) result[key] = raw[key];
  for (const key of ["serialNo", "energySource", "meterStatus"]) {
    if (raw[key] == null) continue;
    if (typeof raw[key] !== "string" || raw[key].length > 128) return null;
    result[key] = raw[key].trim();
  }
  if (
    (typeof raw.timestamp === "string" && raw.timestamp.length < 64) ||
    Number.isFinite(raw.timestamp)
  )
    result.timestamp = raw.timestamp;
  return result;
}
export function ingest(m, d, ts = Date.now()) {
  if (ts <= m.ts) {
    m.backfills = (m.backfills || 0) + 1;
    return ["DATA_BACKFILL"];
  }
  let old = m.data,
    flags = [];
  if (old && old.serialNo?.trim() !== d.serialNo?.trim()) {
    flags.push("METER_REPLACED");
    old = null;
  }
  if (!["GRID", "DG"].includes(d.energySource)) flags.push("INVALID_SOURCE");
  for (let a of m.meterType.endsWith("_THREE") ? "RYB" : "R") {
    let v = d["vphase" + a];
    if (!Number.isFinite(v) || v < 200 || v > 240)
      flags.push("SUSPECTED_FAULTY " + a);
  }
  for (let k of ["gridReading", "dgReading"]) {
    let diff = d[k] - old?.[k];
    if (!Number.isFinite(d[k]) || d[k] < 0) flags.push("INVALID_REGISTER");
    if (diff < 0) flags.push("READING_ROLLBACK");
    if (diff > Number(process.env.SPIKE_KWH || 10))
      flags.push("ABNORMAL_CONSUMPTION");
  }
  m.flat =
    old &&
    d.powerKW > 0 &&
    old.gridReading === d.gridReading &&
    old.dgReading === d.dgReading
      ? (m.flat || 0) + 1
      : 0;
  if (m.flat >= 3) flags.push("FROZEN");
  if (!Number.isFinite(d.powerKW)) flags.push("INVALID_POWER");
  Object.assign(m, { data: d, ts, flags: [...new Set(flags)], online: true });
  return m.flags;
}
export async function execute(rows, op, load, transport, progress, opts) {
  let start = performance.now(),
    queue = [],
    times = [],
    events = [],
    messages = 0,
    replies = 0,
    retries = 0,
    success = 0,
    next = 0;
  for (let group of Object.values(Object.groupBy(rows, (m) => m.endpoint))) {
    for (let i = 0; i < group.length; i += opts.batch)
      queue.push(group.slice(i, i + opts.batch));
  }
  async function worker() {
    while (queue.length) {
      let group = queue.shift();
      for (
        let attempt = 0;
        group.length && attempt < (op === "READ" ? 3 : 1);
        attempt++
      ) {
        if (attempt) {
          retries++;
          await sleep(120 * 2 ** (attempt - 1) + Math.random() * 40);
        }
        let req = {
          messageId: crypto.randomUUID(),
          endpoint: group[0].endpoint,
          opType: op,
          meters: group.map(({ meterId, meterType }) => ({
            meterId,
            meterType,
            data: load,
          })),
        };
        while (performance.now() < next)
          await sleep(Math.ceil(next - performance.now()));
        next = performance.now() + 1000 / opts.rate;
        messages++;
        let sent = performance.now(),
          r;
        try {
          r = await transport.send(req, group, attempt);
        } catch {}
        let elapsed = performance.now() - sent;
        let valid =
          r &&
          r.messageId === req.messageId &&
          r.endpoint === req.endpoint &&
          r.opType === op &&
          Array.isArray(r.meters) &&
          r.meters.length <= group.length &&
          new Set(r.meters.map((x) => x?.meterId)).size === r.meters.length;
        if (valid) {
          times.push(elapsed);
          replies++;
        }
        let answer = new Map(
          valid && r.connected !== false
            ? r.meters.map((x) => [x?.meterId, x])
            : [],
        );
        let event = {
          id: req.messageId,
          endpoint: req.endpoint,
          meters: req.meters.map((x) => x.meterId),
          ms: round(elapsed),
          confirmed: [],
          flags: {},
        };
        events.push(event);
        group = group.filter((m) => {
          let item = answer.get(m.meterId),
            d = telemetry(item?.data);
          if (
            !d ||
            d.status !== true ||
            (item.meterType && item.meterType !== m.meterType)
          )
            return true;
          if (op === "READ") {
            if (!numericFields.some((key) => Object.hasOwn(d, key)))
              return true;
            let raw = d.timestamp ?? r.timestamp,
              ts =
                typeof raw === "number"
                  ? raw < 1e12
                    ? raw * 1000
                    : raw
                  : typeof raw === "string"
                    ? Date.parse(raw)
                    : NaN;
            if (Number.isFinite(ts) && ts > Date.now() + 300000) return true;
            let flags = ingest(m, d, Number.isFinite(ts) ? ts : Date.now());
            if (flags.length) event.flags[m.meterId] = flags;
            if (flags.includes("DATA_BACKFILL")) return true;
          } else {
            if (m.data) Object.assign(m.data, d);
            m.online = true;
          }
          event.confirmed.push(m.meterId);
          success++;
          progress.done++;
          return false;
        });
      }
      for (let m of group) {
        if (op === "READ") {
          m.online = false;
          m.flags = ["NO_RESPONSE"];
        }
        progress.done++;
      }
    }
  }
  await Promise.all(Array.from({ length: opts.workers }, worker));
  times.sort((a, b) => a - b);
  let pct = (p) => round(times[Math.ceil(times.length * p) - 1] || 0),
    ms = performance.now() - start;
  return {
    ms: round(ms),
    success,
    failed: rows.length - success,
    messages,
    replies,
    retries,
    metersSec: round((success * 1000) / ms),
    msgSec: round((messages * 1000) / ms),
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    faults: rows.filter((m) => m.flags.length).length,
    events,
  };
}
