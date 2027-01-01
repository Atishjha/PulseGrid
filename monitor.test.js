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
