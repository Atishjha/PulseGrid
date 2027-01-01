import { chromium } from "playwright-core";
import { join } from "node:path";
import fs from "node:fs";
export const dir = join(process.env.LOCALAPPDATA, "PulseGrid");
export const profile = join(dir, "monitor-profile");
export const loginFlag = join(dir, "login.pending");
export const metersUrl = "https://naineet.in/user/meters";
export async function openProfile(visible = false) {
  return chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: !visible,
    chromiumSandbox: true,
    acceptDownloads: false,
    viewport: { width: 1340, height: 900 },
    args: ["--disable-save-password-bubble"],
  });
}
