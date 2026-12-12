import { defineConfig, devices } from "@playwright/test"

// its own port, so a dev server already running against the real firebase project is never reused
const PORT = 5180

// run with `npm run test:e2e`; the dev server is started inside the firebase emulators
export default defineConfig({
  testDir: "tests/e2e",
  // every test resets the same emulators, so they run one at a time
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: `firebase emulators:exec --only auth,firestore,storage --project demo-trading-app "react-router dev --port ${PORT} --strictPort"`,
    url: `http://localhost:${PORT}`,
    // makes app/lib/firebase.ts talk to the emulators instead of the real project
    env: { VITE_USE_EMULATORS: "true" },
    reuseExistingServer: false,
    timeout: 120_000,
    // lets the firebase cli stop the emulators it started instead of leaving them running
    gracefulShutdown: { signal: "SIGINT", timeout: 10_000 },
  },
})
