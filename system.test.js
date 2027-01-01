import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { ingest, telemetry } from "./engine.js";
test("Only documented fields and valid numeric measurements are retained", () => {
  assert.deepEqual(
    telemetry({
      status: true,
      serialNo: " NT01 ",
      extra: "unrecognized",
      gridReading: 1,
      vphaseB: 236,
      powerKW: Infinity,
    }),
    { status: true, serialNo: "NT01", gridReading: 1, vphaseB: 236 },
  );
  assert.equal(telemetry({ status: true, serialNo: [] }), null);
  assert.equal(telemetry({ status: false }), null);
});
import { sample } from "./transport.js";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowed } from "./auth.js";
test("Cloud role ceiling and interactive permissions", () => {
  assert.deepEqual(allowed("admin", "reader"), ["READ"]);
  assert.deepEqual(allowed("operator", "admin"), [
    "READ",
    "CONNECT",
    "SET_LOAD",
  ]);
  assert.deepEqual(allowed("viewer", "admin"), []);
  assert.deepEqual(allowed("monitor", "admin"), ["READ"]);
});
test("voltage boundaries, integrity, stale readings and replacement", () => {
  let m = { index: 1, meterType: "HPL_THREE" },
    d = { ...sample(m), vphaseR: 200, vphaseB: 240 };
  assert.deepEqual(ingest(m, d, 100), []);
  for (let i = 101; i <= 103; i++) ingest(m, d, i);
  assert.ok(m.flags.includes("FROZEN"));
  let flags = ingest(
    m,
    { ...d, vphaseY: 241, gridReading: 1, dgReading: 999, energySource: "?" },
    104,
  );
  for (let flag of [
    "SUSPECTED_FAULTY Y",
    "INVALID_SOURCE",
    "READING_ROLLBACK",
    "ABNORMAL_CONSUMPTION",
  ])
    assert.ok(flags.includes(flag));
  assert.deepEqual(ingest(m, d, 102), ["DATA_BACKFILL"]);
  assert.equal(m.ts, 104);
  assert.deepEqual(ingest(m, { ...d, serialNo: "new" }, 105), [
    "METER_REPLACED",
  ]);
});
test(
  "fleet benchmark, lock, replay, controls and registration",
  { timeout: 20000 },
  async (t) => {
    const authDir = fs.mkdtempSync(join(tmpdir(), "pulse-test-"));
    let child = spawn(process.execPath, ["server.js"], {
      env: {
        ...process.env,
        MODE: "demo",
        PORT: "49178",
        TEST_MEMORY: "1",
        TEST_AUTH_DIR: authDir,
        BATCH: "100",
        WORKERS: "8",
        RATE: "40",
      },
    });
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill();
        await once(child, "exit");
      }
      fs.rmSync(authDir, { recursive: true, force: true, maxRetries: 3 });
    });
    await once(child.stdout, "data");
    let origin = "http://127.0.0.1:49178";
    const post = (path, data, cookie = "") =>
      fetch(origin + path, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify(data),
      });
    assert.equal((await fetch(origin + "/state")).status, 401);
    assert.equal((await fetch(origin + "/audit")).status, 401);
    const passwords = {
      admin: crypto.randomUUID(),
      operator: crypto.randomUUID(),
      viewer: crypto.randomUUID(),
    };
    const code = fs.readFileSync(join(authDir, "setup-code.txt"), "utf8");
    assert.equal((await post("/setup", { code, ...passwords })).status, 200);
    assert.equal(fs.existsSync(join(authDir, "setup-code.txt")), false);
    assert.equal((await post("/setup", { code, ...passwords })).status, 403);
    async function login(username) {
      const response = await post("/login", {
        username,
        password: passwords[username],
      });
      assert.equal(response.status, 200);
      const header = response.headers.get("set-cookie");
      assert.match(header, /HttpOnly; Secure; SameSite=Strict/);
      return header.split(";")[0];
    }
    const cookie = await login("admin"),
      viewer = await login("viewer"),
      operator = await login("operator");
    assert.equal(
      (
        await post("/login", {
          username: "admin",
          password: crypto.randomUUID(),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await post(
          "/account",
          { username: "admin", enabled: false, current: passwords.admin },
          cookie,
        )
      ).status,
      403,
    );
    const command = (op) => ({ id: crypto.randomUUID(), op, ids: [1] });
    assert.equal((await post("/run", command("READ"), viewer)).status, 403);
    assert.equal(
      (await post("/run", command("DISCONNECT"), operator)).status,
      403,
    );
    assert.equal(
      (await post("/run", command("CONNECT"), operator)).status,
      200,
    );
    assert.equal(
      (await fetch(origin + "/accounts", { headers: { cookie: operator } }))
        .status,
      403,
    );
    assert.equal(
      (
        await post(
          "/account",
          { username: "operator", enabled: false, current: passwords.admin },
          cookie,
        )
      ).status,
      200,
    );
    assert.equal((await post("/run", command("READ"), operator)).status, 401);
    await post("/logout", {}, viewer);
    assert.equal(
      (await fetch(origin + "/state", { headers: { cookie: viewer } })).status,
      401,
    );
    let run = async (op, ids = [1], id = crypto.randomUUID(), extra = {}) =>
      (
        await fetch(origin + "/run", {
          method: "POST",
          headers: { origin, cookie, "content-type": "application/json" },
          body: JSON.stringify({ op, ids, id, ...extra }),
        })
      ).json();
    let state = async () =>
      await (await fetch(origin + "/state", { headers: { cookie } })).json();
    const page = await fetch(origin, { headers: { cookie } });
    assert.match(
      page.headers.get("content-security-policy"),
      /script-src 'nonce-/,
    );
    assert.doesNotMatch(await page.text(), /\son(?:click|change|input)=/i);
    assert.equal(
      (await fetch(origin + "/state", { method: "POST" })).status,
      400,
    );
    assert.ok((await run("READ", [1, 1])).error);
    for (let n of [1000, 2000]) {
      let id = crypto.randomUUID(),
        ids = Array.from({ length: n }, (_, i) => i + 1);
      let start = performance.now(),
        promise = run("READ", ids, id);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal((await run("CONNECT")).error, "COMMAND_IN_PROGRESS");
      let result = await promise,
        wallMs = performance.now() - start;
      assert.equal(result.success, n - Math.floor(n / 137));
      assert.equal(result.failed, Math.floor(n / 137));
      assert.deepEqual(await run("READ", ids, id), result);
      assert.ok((await run("READ", [1], id)).error);
      let { events, ids: targets, ...summary } = result;
      let report = {
        ...summary,
        wallMs,
        runAt: new Date().toISOString(),
        runtime: process.version,
        platform: process.platform,
        flags: {},
      };
      for (let m of (await state()).meters.slice(0, n))
        for (let f of m.flags) report.flags[f] = (report.flags[f] || 0) + 1;
      console.log(n, wallMs, result.success);
      if (process.env.PROOF)
        fs.writeFileSync(
          "demo-" + n + ".json",
          JSON.stringify(report, null, 2),
        );
    }
    for (let op of ["DISCONNECT", "CONNECT", "SET_LOAD"]) {
      let r = await run(op, [1, 2], crypto.randomUUID(), {
        gridLoad: 7,
        dgLoad: 4,
      });
      assert.equal(r.success, 2);
      let d = (await state()).meters[0].data;
      if (op === "SET_LOAD") assert.equal(d.gridLoad, 7);
      else assert.equal(d.meterStatus, op === "CONNECT" ? "ON" : "OFF");
    }
    let args = {
      endpoint: "dcu.local:8888",
      first: 1,
      last: 200,
      meterType: "HPL",
    };
    assert.equal(
      (await run("REGISTER", [], crypto.randomUUID(), args)).total,
      200,
    );
    assert.ok((await run("REGISTER", [], crypto.randomUUID(), args)).error);
    assert.equal((await state()).meters.length, 2200);
    assert.equal(
      (
        await post(
          "/account",
          {
            username: "admin",
            password: crypto.randomUUID(),
            current: passwords.admin,
          },
          cookie,
        )
      ).status,
      200,
    );
    assert.equal(
      (await fetch(origin + "/state", { headers: { cookie } })).status,
      401,
    );
  },
);
