import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "test/browser",
  timeout: 30_000,
  workers: process.env["CI"] ? 4 : 8,
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  use: { baseURL: "http://localhost:8788", trace: "retain-on-failure", actionTimeout: 6_000 },
  projects: [
    { name: "setup", testMatch: "setup.ts" },
    { name: "phone", dependencies: ["setup"], use: { ...devices["Pixel 7"] } },
    { name: "desktop", dependencies: ["setup"], use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    command: "node scripts/dev.ts --port 8788 --fresh",
    url: "http://localhost:8788/api/state",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
