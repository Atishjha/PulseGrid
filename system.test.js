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
    let child = spawn(process.execPath, ["server.js"], {
      env: {
        ...process.env,
        MODE: "demo",
        PORT: "49178",
        TEST_MEMORY: "1",
        BATCH: "100",
        WORKERS: "8",
        RATE: "40",
      },
    });
    t.after(() => child.kill());
    await once(child.stdout, "data");
    let origin = "http://127.0.0.1:49178";
    let run = async (op, ids = [1], id = crypto.randomUUID(), extra = {}) =>
      (
        await fetch(origin + "/run", {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ op, ids, id, ...extra }),
        })
      ).json();
    let state = async () => await (await fetch(origin + "/state")).json();
    const page = await fetch(origin);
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
  },
);
