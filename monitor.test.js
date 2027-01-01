import test from "node:test";
import assert from "node:assert/strict";
import { parseRows, checkFleet } from "./monitor-inventory.js";
test("Wave City import requires exactly 2000 unique addresses on assigned DCUs", () => {
  const body = Array.from({ length: 2000 }, (_, i) => [
    "dcu" + Math.floor(i / 200) + ":990",
    String((i % 200) + 1),
    ["L&T", "HPL_THREE", "Havells"][i % 3],
  ]);
  const meters = parseRows([
    { headers: ["Gateway", "Slave ID", "Meter Type"], body },
  ]);
  const gateways = new Set(body.map((r) => r[0]));
  assert.equal(checkFleet(meters, gateways).length, 2000);
  assert.equal(meters[0].meterType, "LNT");
  assert.throws(() => checkFleet(meters.slice(1), gateways));
  assert.throws(() => checkFleet(meters, new Set()));
  assert.throws(() => checkFleet([...meters.slice(1), meters[1]], gateways));
  assert.throws(() =>
    parseRows([
      {
        headers: ["Gateway", "Address", "Type"],
        body: [["dcu:990", "1", "unknown"]],
      },
    ]),
  );
});
import { counts } from "./monitor-inventory.js";
test("portal counts are independent of allocation and missing data", () => {
  assert.deepEqual(
    counts("0 gateway endpoints", "0 meters linked to your key"),
    { gateways: 0, meters: 0 },
  );
  assert.deepEqual(
    counts("1 gateway endpoint", "123 meters linked to your key"),
    { gateways: 1, meters: 123 },
  );
  assert.deepEqual(
    counts("12 gateway endpoints", "2,000 meters linked to your key"),
    { gateways: 12, meters: 2000 },
  );
  assert.throws(() => counts("Unknown", "2000 assigned"));
});
