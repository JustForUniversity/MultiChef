import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: {
          executablePath: process.env.PW_CHROMIUM || "/usr/bin/chromium",
          args: ["--no-sandbox"],
        },
      },
    },
    ...(process.env.PW_EXTRA_ENGINES === "1"
      ? [
          { name: "firefox", use: { browserName: "firefox" as const } },
          { name: "webkit", use: { browserName: "webkit" as const } },
        ]
      : []),
  ],
  webServer: [
    {
      command: "npm run preview -- --port 4173 --strictPort",
      url: "http://127.0.0.1:4173",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "npm run transport",
      url: "http://127.0.0.1:4322/libraries/health",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node scripts/update-server.mjs",
      url: "http://127.0.0.1:4175",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "npm run build:pages && node scripts/pages-preview.mjs",
      url: "http://127.0.0.1:4176/MultiChef/",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node scripts/drive-test-server.mjs",
      url: "https://127.0.0.1:4177/health",
      ignoreHTTPSErrors: true,
      reuseExistingServer: !process.env.CI,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    [
      "json",
      { outputFile: process.env.PW_JSON_OUTPUT || "reports/browser.json" },
    ],
  ],
});
