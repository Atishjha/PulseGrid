import http from "node:http";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { local, cloud, types, sample } from "./transport.js";
import { execute, ingest } from "./engine.js";
import { monitorPanel } from "./provisioning.js";
import { accounts, AuthError } from "./auth.js";
if (!process.env.TEST_MEMORY && fs.existsSync(".env")) process.loadEnvFile();
const env = process.env,
  live = env.MODE === "cloud",
  port = Number(env.PORT || 4180),
  url = "http://127.0.0.1:" + port;
class RequestError extends Error {}
function check(ok, msg = "Invalid request") {
  if (!ok) throw new RequestError(msg);
}
check(["demo", "cloud"].includes(env.MODE || "demo"));
const transport = live ? await cloud() : local(),
  site = live ? env.SITE + "-" + env.CLIENT : "demo",
  limit = live ? env.ROLE || "reader" : "admin";
check(["reader", "admin", "operator"].includes(limit));
const auth = accounts(port, live, limit);
const opts = {
  batch: Number(env.BATCH || 100),
  rate: Number(env.RATE || (live ? 2 : 40)),
  workers: Number(env.WORKERS || 8),
};
for (let n of Object.values(opts))
  check(Number.isInteger(n) && n > 0 && n <= 200, "Invalid limits");
const db = new DatabaseSync(
  env.TEST_MEMORY === "1"
    ? ":memory:"
    : (env.DATA_DIR || ".") + "/" + site + ".db",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,json TEXT);CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,json TEXT)",
);
let state = JSON.parse(
  db.prepare("SELECT json FROM state").get()?.json || "null",
) || { meters: [], dcus: [], trend: [] };
const { meters, dcus, trend } = state;
const save = () =>
  db
    .prepare("INSERT OR REPLACE INTO state VALUES(1,?)")
    .run(JSON.stringify(state));
const log = (j) =>
  db
    .prepare("INSERT OR REPLACE INTO audit VALUES(?,?)")
    .run(j.id, JSON.stringify(j));
const history = (limit = 60) =>
  db
    .prepare("SELECT json FROM audit ORDER BY rowid DESC LIMIT ?")
    .all(limit)
    .map((x) => JSON.parse(x.json));
for (let j of history())
  if (j.status === "Running") {
    j.status = "Interrupted • verify";
    log(j);
  }
function register(endpoint, first, last, meterType) {
  check(typeof endpoint === "string" && endpoint.length <= 106);
  let [host, p, ...extra] = endpoint.split(":");
  check(
    /^[a-zA-Z0-9.-]{1,100}$/.test(host) &&
      !extra.length &&
      /^[1-9]\d*$/.test(p) &&
      +p <= 65535 &&
      types.includes(meterType),
  );
  check(
    [first, last].every(Number.isInteger) &&
      first >= 1 &&
      last <= 255 &&
      first <= last,
  );
  let existing = meters.filter((m) => m.endpoint === endpoint);
  check(
    !existing.some((m) => m.meterId >= first && m.meterId <= last) &&
      existing.length + last - first + 1 <= 200,
    "Duplicate address or DCU over 200 meters",
  );
  if (!dcus.includes(endpoint)) dcus.push(endpoint);
  for (let meterId = first; meterId <= last; meterId++)
    meters.push({
      index: meters.length + 1,
      endpoint,
      meterId,
      meterType,
      flags: [],
    });
}
// Local, trusted inventory only. Reader permissions stay unchanged over HTTP.
function importInventory() {
  if (
    live &&
    env.SITE === "wavecity" &&
    env.DATA_DIR &&
    !meters.length &&
    !dcus.length
  ) {
    const path = env.DATA_DIR + "/" + site + ".inventory.json";
    if (fs.existsSync(path)) {
      const inventory = JSON.parse(
        fs.readFileSync(path, "utf8").replace(/^\uFEFF/, ""),
      );
      check(
        inventory.site === site && inventory.meters?.length === 2000,
        "Wrong site or inventory size",
      );
      try {
        for (const { endpoint, meterId, meterType } of inventory.meters)
          register(endpoint, meterId, meterId, meterType);
        save();
      } catch (error) {
        meters.length = 0;
        dcus.length = 0;
        throw error;
      }
    }
  }
}
importInventory();
if (live)
  setInterval(() => {
    try {
      importInventory();
    } catch {
      console.error("Invalid local inventory");
    }
  }, 5000).unref();
function record() {
  trend.push({
    time: Date.now(),
    kw: meters.reduce(
      (s, m) =>
        s + (m.online && Number.isFinite(m.data?.powerKW) ? m.data.powerKW : 0),
      0,
    ),
  });
  if (trend.length > 40) trend.shift();
}
if (!live && !meters.length) {
  for (let i = 0; i < 10; i++)
    register("192.168.1." + (100 + i) + ":990", 1, 200, types[i % 6]);
  for (let i = 0; i < 24; i++) {
    for (let m of meters) {
      if (m.index % 137 === 0) {
        m.online = false;
        m.flags = ["NO_RESPONSE"];
        continue;
      }
      let d = sample(m, i * 0.5);
      d.powerKW *= 0.85 + 0.12 * Math.sin(i * 0.6) + 0.05 * Math.cos(i * 1.7);
      ingest(m, d, Date.now() - (24 - i) * 60000);
    }
    record();
    trend.at(-1).time -= (24 - i) * 60000;
  }
  save();
}
let busy = null;
async function action(b, actor) {
  const { role, username } = actor;
  check(
    b &&
      typeof b.id === "string" &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(b.id),
  );
  let { op, id, ids, endpoint, first, last, meterType } = b;
  check(
    [
      "READ",
      "CONNECT",
      "DISCONNECT",
      "SET_LOAD",
      "REGISTER",
      "CONFIGURE",
    ].includes(op),
  );
  if (!actor.ops.includes(op)) throw new AuthError(403, "Role denied");
  if (op === "CONFIGURE") check(Number.isSafeInteger(first) && first > 0);
  else if (op !== "REGISTER")
    check(
      Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= meters.length &&
        ids.every(Number.isSafeInteger) &&
        new Set(ids).size === ids.length,
    );
  const prev = db.prepare("SELECT json FROM audit WHERE id=?").get(id);
  if (prev) {
    const j = JSON.parse(prev.json);
    if (j.username !== username)
      throw new AuthError(403, "Request belongs to another account");
    check(
      j.op === op &&
        (op === "REGISTER"
          ? j.endpoint === endpoint &&
            j.first === first &&
            j.last === last &&
            j.meterType === meterType
          : op === "CONFIGURE"
            ? j.first === first && j.meterType === meterType
            : JSON.stringify(j.ids) === JSON.stringify(ids) &&
              (op !== "SET_LOAD" ||
                (j.load.gridLoad === b.gridLoad &&
                  j.load.dgLoad === b.dgLoad))),
      "Request ID already used for a different operation",
    );
    return j;
  }
  check(!busy, "COMMAND_IN_PROGRESS");
  let j = {
    id,
    op,
    role,
    username,
    time: Date.now(),
    status: "Running",
    mode: live ? "Cloud" : "Demo",
  };
  if (op === "REGISTER" || op === "CONFIGURE") {
    if (op === "REGISTER") register(endpoint, first, last, meterType);
    else {
      check(types.includes(meterType) && meters[first - 1]);
      let m = meters[first - 1];
      endpoint = m.endpoint;
      last = first;
      m.meterType = meterType;
    }
    Object.assign(j, {
      endpoint,
      first,
      last,
      meterType,
      status: "Complete",
      total: last - first + 1,
    });
    save();
    log(j);
    return j;
  }
  check(!live || transport.status === "MQTT online", "MQTT unavailable");
  let selected = new Set(ids),
    rows = meters.filter((m) => selected.has(m.index));
  check(rows.length && rows.length === selected.size);
  let load = null;
  if (op === "SET_LOAD") {
    check(
      [b.gridLoad, b.dgLoad].every(
        (n) => Number.isFinite(n) && n > 0 && n <= 1000,
      ),
    );
    check(
      !live || env.LOAD_SCHEMA === "gridLoad,dgLoad",
      "Confirm SET_LOAD format in .env",
    );
    load = { gridLoad: b.gridLoad, dgLoad: b.dgLoad };
  }
  busy = { done: 0, total: rows.length, op };
  Object.assign(j, { total: rows.length, load, ids, status: "Running", opts });
  try {
    log(j);
    Object.assign(j, await execute(rows, op, load, transport, busy, opts));
    j.status = j.failed
      ? op === "READ"
        ? "Partial"
        : "Verify control"
      : "Complete";
    record();
    db.exec("BEGIN");
    save();
    log(j);
    db.exec("COMMIT");
    return j;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    j.status = "Interrupted • verify";
    log(j);
    throw Error("Operation interrupted");
  } finally {
    busy = null;
  }
}
const panel =
  live &&
  env.SITE === "wavecity" &&
  env.DATA_DIR &&
  process.platform === "win32"
    ? monitorPanel(env.DATA_DIR)
    : null;
http
  .createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Type", "application/json");
    try {
      check(req.headers.host === "127.0.0.1:" + port);
      check(!req.headers.origin || req.headers.origin === url);
      check(
        req.url === "/" ||
          !req.headers["sec-fetch-site"] ||
          ["same-origin", "none"].includes(req.headers["sec-fetch-site"]),
      );
      const authRoute = ["/setup", "/login", "/logout", "/account"].includes(
        req.url,
      );
      if (authRoute || req.url === "/run" || req.url === "/monitor/check") {
        check(
          req.method === "POST" &&
            req.headers.origin === url &&
            req.headers["content-type"] === "application/json",
        );
      } else check(req.method === "GET");
      if (req.url === "/favicon.ico") {
        res.writeHead(204);
        return res.end();
      }
      if (req.url === "/") {
        const nonce = randomBytes(18).toString("base64");
        res.setHeader(
          "Content-Security-Policy",
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
        );
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(
          fs
            .readFileSync(
              auth.identify(req) ? "index.html" : "login.html",
              "utf8",
            )
            .replace("<script>", '<script nonce="' + nonce + '">'),
        );
      }
      if (req.url === "/session")
        return res.end(
          JSON.stringify({
            setup: auth.needsSetup(),
            signedIn: !!auth.identify(req),
            live,
          }),
        );
      const actor = auth.identify(req);
      if (!actor && !authRoute) throw new AuthError(401, "Sign in required");
      const role = actor?.role;
      if (authRoute) {
        let payload = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          payload += chunk;
          check(payload.length <= 8192);
        }
        let data;
        try {
          data = JSON.parse(payload);
        } catch {
          throw new RequestError("Invalid JSON");
        }
        return res.end(
          JSON.stringify(await auth.post(req.url, data, req, res)),
        );
      }
      if (req.url === "/accounts") {
        if (role !== "admin") throw new AuthError(403, "Admin required");
        return res.end(
          JSON.stringify({ users: auth.list(), events: auth.events() }),
        );
      }
      if (req.url === "/audit" && !["admin", "monitor"].includes(role))
        throw new AuthError(403, "Admin required");
      if (req.url === "/monitor/check" && !["admin", "operator"].includes(role))
        throw new AuthError(403, "Operator or Admin required");
      let out;
      if (req.url === "/state")
        out = {
          ...state,
          busy,
          role,
          username: actor.username,
          ops: actor.ops,
          limit,
          types,
          site,
          live,
          opts,
          status: transport.status,
          monitor: panel?.(),
          jobs: history().map(({ events, ids, ...j }) => j),
        };
      else if (req.url === "/audit")
        out =
          role === "monitor"
            ? history(-1)
                .filter((j) => j.op === "READ" && j.total === 2000)
                .map(({ ids, events, ...j }) => j)
            : history(-1);
      else if (req.url === "/progress") out = { busy };
      else if (req.url === "/monitor/check") {
        check(
          panel &&
            req.method === "POST" &&
            req.headers.origin === url &&
            req.headers["content-type"] === "application/json",
        );
        check(!busy, "Wait for the current operation to finish.");
        try {
          out = await panel.checkNow();
        } catch (e) {
          throw new RequestError(e.message);
        }
      } else {
        check(
          req.url === "/run" &&
            req.method === "POST" &&
            req.headers.origin === url &&
            req.headers["content-type"] === "application/json",
        );
        let chunks = [],
          size = 0;
        for await (let chunk of req) {
          size += chunk.length;
          check(size < 500000);
          chunks.push(chunk);
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          throw new RequestError("Invalid JSON");
        }
        if (auth.identify(req)?.username !== actor.username)
          throw new AuthError(401, "Sign in required");
        out = await action(body, actor);
      }
      res.end(JSON.stringify(out));
    } catch (e) {
      res.statusCode =
        e instanceof AuthError
          ? e.status
          : e instanceof RequestError
            ? 400
            : 500;
      res.end(
        JSON.stringify({
          error:
            e instanceof RequestError || e instanceof AuthError
              ? e.message
              : "Operation failed. Check the audit before retrying.",
        }),
      );
    }
  })
  .listen(port, "127.0.0.1", () => {
    auth.activateMonitor();
    console.log(url, transport.status);
    if (process.argv.includes("--open"))
      spawn("explorer.exe", [url], { windowsHide: true });
  });
