import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const env = process.env;
export const types = ["HPL", "HAVELLS", "LNT"].flatMap((t) => [
  t,
  t + "_THREE",
]);
export function sample(m, step = 0) {
  let i = m.index,
    old = m.data,
    on = old?.meterStatus !== "OFF",
    dg = i % 6 === 0,
    stuck = i % 157 === 0;
  let p = on
    ? +(0.3 + (i % 35) / 10 + 0.25 * Math.sin(i * 0.01 + step)).toFixed(3)
    : 0;
  let delta =
    stuck || !on ? 0 : i % 211 === 0 ? 32 : i % 283 === 0 ? -1 : p / 60;
  let d = {
    status: true,
    serialNo: "NT" + (26000000 + i),
    energySource: dg ? "DG" : "GRID",
    meterStatus: on ? "ON" : "OFF",
    gridLoad: old?.gridLoad ?? 5,
    dgLoad: old?.dgLoad ?? 3,
    gridReading: +((old?.gridReading ?? 900 + i) + (dg ? 0 : delta)).toFixed(4),
    dgReading: +((old?.dgReading ?? 60 + i / 10) + (dg ? delta : 0)).toFixed(4),
    powerKW: p,
    powerKva: p / 0.95,
    powerFactor: 0.95,
    frequency: 50,
  };
  let phases = m.meterType.endsWith("_THREE") ? "RYB" : "R";
  for (let a of phases) {
    let v = i % 97 === 0 ? 249 : 215 + ((i + a.charCodeAt(0) + step) % 20);
    d["vphase" + a] = v;
    d["cphase" + a] = (p * 1000) / (phases.length * v * 0.95);
    d["kwphase" + a] = p / phases.length;
    d["kvaPhase" + a] = p / 0.95 / phases.length;
    d["pfactor" + a] = 0.95;
  }
  return d;
}
export function local() {
  let step = 0;
  return {
    status: "Local simulator",
    async send(req, rows, attempt) {
      await sleep(25 + (rows[0].index % 36));
      if (req.opType === "READ" && !attempt && rows[0].index % 400 === 1)
        throw Error("Transient");
      return {
        messageId: req.messageId,
        endpoint: req.endpoint,
        opType: req.opType,
        connected: true,
        meters: rows.map((m, j) => {
          let data = structuredClone(m.data || sample(m));
          if (req.opType === "READ") data = sample(m, ++step);
          else if (req.opType === "SET_LOAD")
            Object.assign(data, req.meters[j].data);
          else {
            data.meterStatus = req.opType === "CONNECT" ? "ON" : "OFF";
            data = sample({ ...m, data }, step);
          }
          return {
            meterId: m.meterId,
            meterType: m.meterType,
            data: m.index % 137 === 0 ? null : data,
          };
        }),
      };
    },
  };
}
export async function cloud() {
  let mqtt = await import("mqtt"),
    pending = new Map(),
    base = "device/" + env.SITE,
    client = base + "/" + env.CLIENT,
    topic = client + "/" + crypto.randomUUID(),
    ready = false;
  if (
    ![env.CLIENT, env.SITE].every((x) => x && /^[\w-]+$/.test(x)) ||
    !env.ACCESS_KEY
  )
    throw Error("Missing client, site or key");
  let socket = mqtt.connect(
    "mqtts://a1e273kpyrrxi1-ats.iot.ap-south-1.amazonaws.com:8883",
    {
      clientId: "naineet_" + crypto.randomUUID(),
      key: env.PULSEGRID_PRIVATE_PEM || fs.readFileSync(env.KEY_PATH),
      cert: fs.readFileSync(env.CERT_PATH),
      ca: fs.readFileSync(env.CA_PATH),
      rejectUnauthorized: true,
      resubscribe: false,
      queueQoSZero: false,
    },
  );
  const accessKey = env.ACCESS_KEY;
  delete env.ACCESS_KEY;
  delete env.PULSEGRID_PRIVATE_PEM;
  socket.on("connect", () =>
    socket.subscribe(
      [topic, client + "/error", base + "/global/error"],
      { qos: 1 },
      (err, g) => {
        ready = !err && g.every((x) => x.qos < 128);
      },
    ),
  );
  socket.on("close", () => (ready = false));
  socket.on("error", () => (ready = false));
  socket.on("message", (t, b) => {
    if (b.length > 1024 * 1024) return;
    try {
      let r = JSON.parse(b);
      pending.get(r.messageId)?.(t === topic ? r : null);
    } catch {}
  });
  return {
    get status() {
      return ready ? "MQTT online" : "MQTT unavailable";
    },
    send(req) {
      return new Promise((resolve, reject) => {
        if (!ready) return reject(Error("Offline"));
        let id = req.messageId,
          timer = setTimeout(
            () => finish(null),
            Number(env.TIMEOUT_MS || 8000),
          );
        function finish(r) {
          clearTimeout(timer);
          pending.delete(id);
          if (r) resolve(r);
          else reject(Error("No confirmation"));
        }
        pending.set(id, finish);
        socket.publish(
          base,
          JSON.stringify({
            ...req,
            accessKey,
            responseTopic: topic,
          }),
          { qos: 0 },
          (err) => {
            if (err) finish(null);
          },
        );
      });
    },
  };
}
