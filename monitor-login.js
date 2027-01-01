import { openProfile, loginFlag, metersUrl } from "./monitor-browser.js";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
fs.writeFileSync(loginFlag, "Sign in");
let context;
try {
  context = await openProfile(true);
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(metersUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  for (let i = 0; i < 900 && context.pages().length; i++) {
    if (
      new URL(page.url()).origin === "https://naineet.in" &&
      (await page
        .getByRole("link", { name: "My Meters", exact: true })
        .isVisible()) &&
      (await page.getByText("Logout", { exact: true }).first().isVisible())
    ) {
      await delay(2500);
      break;
    }
    await delay(2000);
  }
} finally {
  await context?.close();
  fs.rmSync(loginFlag, { force: true });
}
