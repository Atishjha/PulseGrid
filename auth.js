import { DatabaseSync } from "node:sqlite";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import fs from "node:fs";
const derive = promisify(scrypt);
const token = () => randomBytes(32).toString("base64url");
const roles = ["admin", "operator", "viewer"];
const operations = {
  admin: ["READ", "CONNECT", "DISCONNECT", "SET_LOAD", "REGISTER", "CONFIGURE"],
  operator: ["READ", "CONNECT", "SET_LOAD"],
  viewer: [],
  reader: ["READ"],
  monitor: ["READ"],
};
export function allowed(role, limit) {
  return operations[role].filter((x) => operations[limit]?.includes(x));
}
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hash = async (password, salt) =>
  (
    await derive(password, salt, 64, {
      N: 131072,
      r: 8,
      p: 1,
      maxmem: 192 * 1024 * 1024,
    })
  ).toString("base64");
export class AuthError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}
function requireAuth(ok, status = 403, msg = "Permission denied") {
  if (!ok) throw new AuthError(status, msg);
}
function passwordOK(p) {
  return typeof p === "string" && p.trim().length >= 15 && p.length <= 256;
}
export function accounts(port, live, limit) {
  const env = process.env;
  const dir =
    env.TEST_MEMORY === "1"
      ? env.TEST_AUTH_DIR
      : env.LOCALAPPDATA
        ? join(env.LOCALAPPDATA, "PulseGrid")
        : resolve(env.DATA_DIR || ".", ".pulsegrid");
  if (!dir) throw Error("Test directory required");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "accounts.db"));
  db.exec(
    "PRAGMA busy_timeout=4000;CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,salt TEXT,digest TEXT,version INTEGER DEFAULT 1,enabled INTEGER DEFAULT 1);CREATE TABLE IF NOT EXISTS events(time INTEGER,actor TEXT,event TEXT,target TEXT)",
  );
  const get = (name) =>
    db.prepare("SELECT * FROM users WHERE name=?").get(name);
  const event = (who, what, target = who) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,?)")
      .run(Date.now(), who, what, target);
  const setupPath = join(dir, "setup-code.txt");
  if (!get("admin")) {
    try {
      fs.writeFileSync(setupPath, token(), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (!env.TEST_MEMORY) console.log("First-time setup code file:", setupPath);
  }
  const service =
    live && port === 4181 && env.SITE === "wavecity" && env.DATA_DIR
      ? token()
      : null;
  function activateMonitor() {
    if (service)
      fs.writeFileSync(join(env.DATA_DIR, "monitor.token"), service, {
        mode: 0o600,
      });
  }
  const name = "__Host-pulsegrid" + port;
  const sessions = new Map();
  const cookie = (res, value) =>
    res.setHeader(
      "Set-Cookie",
      name +
        "=" +
        value +
        "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
        (value ? 28800 : 0),
    );
  const cookieId = (req) =>
    req.headers.cookie
      ?.split("; ")
      .find((c) => c.startsWith(name + "="))
      ?.slice(name.length + 1);
  function identify(req) {
    if (service && equal(req.headers.authorization, "Bearer " + service))
      return { username: "scheduled-monitor", role: "monitor", ops: ["READ"] };
    const id = cookieId(req),
      s = sessions.get(id);
    if (!s) return null;
    const user = get(s.username);
    if (
      !user?.enabled ||
      user.version !== s.version ||
      Date.now() >= s.expires ||
      Date.now() - s.last >= 1800000
    ) {
      sessions.delete(id);
      return null;
    }
    if (req.method === "POST" || req.headers["x-pulse-active"] === "1")
      s.last = Date.now();
    return {
      username: user.name,
      role: user.name,
      ops: allowed(user.name, limit),
    };
  }
  let attempts = [],
    working = false;
  const dummySalt = token();
  async function post(path, b, req, res) {
    if (path === "/logout") {
      sessions.delete(cookieId(req));
      cookie(res, "");
      return { ok: true };
    }
    requireAuth(b && typeof b === "object", 400, "Invalid request");
    const actor = identify(req);
    if (path === "/account")
      requireAuth(
        actor &&
          actor.role !== "monitor" &&
          (actor.role === "admin" || actor.username === b.username),
      );
    attempts = attempts.filter((t) => t > Date.now() - 60000);
    requireAuth(
      attempts.length < 12 && !working,
      429,
      "Please wait before trying again.",
    );
    attempts.push(Date.now());
    working = true;
    try {
      if (path === "/setup") {
        requireAuth(
          !get("admin") &&
            equal(b.code, fs.readFileSync(setupPath, "utf8").trim()),
          403,
          "Invalid or already used setup code.",
        );
        requireAuth(
          roles.every((r) => passwordOK(b[r])) &&
            new Set(roles.map((r) => b[r])).size === 3,
          400,
          "Use three different passwords of 15–256 characters.",
        );
        const rows = [];
        for (const role of roles) {
          const salt = token();
          rows.push([role, salt, await hash(b[role], salt)]);
        }
        db.exec("BEGIN IMMEDIATE");
        try {
          requireAuth(!get("admin"));
          for (const row of rows)
            db.prepare("INSERT INTO users(name,salt,digest) VALUES(?,?,?)").run(
              ...row,
            );
          event("admin", "setup");
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        fs.rmSync(setupPath, { force: true });
        return { ok: true };
      }
      const login = path === "/login";
      const who = login ? b.username : actor.username;
      const row = roles.includes(who) ? get(who) : null;
      const pass = login ? b.password : b.current;
      requireAuth(
        typeof pass === "string" && pass.length <= 256,
        400,
        "Invalid credentials",
      );
      const digest = await hash(pass, row?.salt || dummySalt);
      requireAuth(
        row?.enabled &&
          equal(digest, row.digest) &&
          get(row.name)?.version === row.version,
        401,
        "Invalid username or password.",
      );
      if (login) {
        const id = token(),
          now = Date.now();
        for (const [k, s] of sessions)
          if (now >= s.expires || now - s.last >= 1800000) sessions.delete(k);
        sessions.delete(cookieId(req));
        sessions.set(id, {
          username: row.name,
          version: row.version,
          last: now,
          expires: now + 28800000,
        });
        cookie(res, id);
        event(who, "login");
        return { ok: true };
      }
      requireAuth(path === "/account" && roles.includes(b.username));
      if (typeof b.enabled === "boolean") {
        requireAuth(actor.role === "admin" && b.username !== "admin");
        db.prepare(
          "UPDATE users SET enabled=?,version=version+1 WHERE name=?",
        ).run(Number(b.enabled), b.username);
        event(who, b.enabled ? "enabled" : "disabled", b.username);
      } else {
        requireAuth(
          passwordOK(b.password) && b.password !== pass,
          400,
          "Choose a different password of 15–256 characters.",
        );
        const salt = token(),
          digest = await hash(b.password, salt);
        requireAuth(identify(req)?.username === who);
        db.prepare(
          "UPDATE users SET salt=?,digest=?,version=version+1 WHERE name=?",
        ).run(salt, digest, b.username);
        event(who, "password changed", b.username);
      }
      return { ok: true };
    } finally {
      working = false;
    }
  }
  return {
    activateMonitor,
    post,
    identify,
    needsSetup: () => !get("admin"),
    list: () => db.prepare("SELECT name,enabled FROM users").all(),
    events: () =>
      db.prepare("SELECT * FROM events ORDER BY rowid DESC LIMIT 30").all(),
  };
}
