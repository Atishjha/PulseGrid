import { types } from "./transport.js";
const hostPort = /\b[a-zA-Z0-9.-]+:[1-9]\d{0,4}\b/g;
export function parseRows(tables) {
  const rows = [];
  for (const { headers, body } of tables) {
    const h = headers.map((x) => x.trim().toLowerCase().replace(/[_-]/g, " "));
    const id = h.findIndex((x) =>
      /slave|meter address|meter id|^address$|^meterid$/.test(x),
    );
    const type = h.findIndex((x) => /type|model|manufacturer/.test(x));
    if (id < 0 || type < 0) continue;
    for (const cells of body) {
      const endpoints = [...new Set(cells.join(" ").match(hostPort) || [])];
      const addr = cells[id]
        ?.trim()
        .match(/^(?:#|(?:slave|meter)\s*(?:id|address)?\s*[:#]?\s*)?(\d+)$/i);
      let model = cells[type]
        ?.toUpperCase()
        .trim()
        .replace(/L\s*&\s*T/, "LNT")
        .replace(/[ -]+/g, "_")
        .replace(/_?(?:3_PHASE|THREE_PHASE)$/, "_THREE")
        .replace(/_?(?:SINGLE|1)_PHASE$/, "");
      if (
        h.includes("phase") &&
        /^(3|three)/i.test(cells[h.indexOf("phase")]) &&
        !model.endsWith("_THREE")
      )
        model += "_THREE";
      if (endpoints.length !== 1 || !addr || !types.includes(model))
        throw Error("schema");
      rows.push({
        endpoint: endpoints[0],
        meterId: Number(addr[1]),
        meterType: model,
      });
    }
  }
  return rows;
}
export function checkFleet(meters, gateways) {
  const unique = new Set(),
    counts = new Map();
  for (const { endpoint, meterId, meterType } of meters) {
    const k = endpoint + "#" + meterId,
      n = (counts.get(endpoint) || 0) + 1;
    if (
      !gateways.has(endpoint) ||
      !Number.isInteger(meterId) ||
      meterId < 1 ||
      meterId > 255 ||
      !types.includes(meterType) ||
      unique.has(k) ||
      n > 200 ||
      Number(endpoint.split(":")[1]) > 65535
    )
      throw Error("schema");
    counts.set(endpoint, n);
    unique.add(k);
  }
  if (unique.size !== 2000) throw Error("incomplete");
  return meters;
}
export function counts(gatewayText, meterText) {
  function total(text, pattern) {
    const match = text.match(pattern);
    if (!match) throw Error("schema");
    return Number(match[1].replaceAll(",", ""));
  }
  return {
    gateways: total(gatewayText, /\b([\d,]+)\s+gateway endpoints?\b/i),
    meters: total(meterText, /\b([\d,]+)\s+meters? linked\b/i),
  };
}
export async function inventory(page, report = () => {}) {
  page.setDefaultTimeout(15000);
  async function visit(path, heading) {
    await page.goto("https://naineet.in/user/" + path, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    try {
      await page
        .getByRole("heading", { name: heading, exact: true })
        .first()
        .waitFor();
    } catch {
      if (
        /login|sign.in/i.test(page.url()) ||
        (await page.locator("input[type=password]").count())
      )
        throw Error("login");
      throw Error("site");
    }
    if (new URL(page.url()).origin !== "https://naineet.in")
      throw Error("site");
    await page.waitForTimeout(2000);
    return page.locator("main").innerText();
  }
  const site = await visit("societies", "My Societies");
  if (!site.includes("Wave City") || !site.includes("DEP-2027-01-01-7594"))
    throw Error("account");
  const gatewayText = await visit("gateways", "My Gateways");
  const gateways = new Set(gatewayText.match(hostPort) || []);
  async function more() {
    const next = page
      .getByRole("button", { name: /^next( page)?\s*[›→>]?$/i })
      .last();
    if (!(await next.isVisible()) || !(await next.isEnabled())) return false;
    const before = await page.locator("main").innerText();
    await next.click();
    await page.waitForFunction(
      (old) => document.querySelector("main")?.innerText !== old,
      before,
      { timeout: 10000 },
    );
    await page.waitForTimeout(1000);
    return true;
  }
  for (let n = 0; n < 50 && (await more()); n++)
    for (const ep of (await page.locator("main").innerText()).match(hostPort) ||
      [])
      gateways.add(ep);
  const meterText = await visit("meters", "My Smart Meters");
  const snapshot = counts(gatewayText, meterText);
  report(snapshot);
  if (!snapshot.gateways || snapshot.meters < 2000) return null;
  if (snapshot.meters !== 2000) throw Error("schema");
  const meters = [];
  for (let n = 0; n < 250; n++) {
    const tables = await page.locator("main table").evaluateAll((ts) =>
      ts.map((t) => ({
        headers: Array.from(t.querySelectorAll("thead th"), (x) => x.innerText),
        body: Array.from(t.querySelectorAll("tbody tr"), (r) =>
          Array.from(r.cells, (c) => c.innerText),
        ),
      })),
    );
    const rows = parseRows(tables);
    if (!rows.length) throw Error("schema");
    meters.push(...rows);
    if (meters.length >= 2000 || !(await more())) break;
  }
  return checkFleet(meters, gateways);
}
