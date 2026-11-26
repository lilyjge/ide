import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60000,
  use: { baseURL: "http://127.0.0.1:4318", headless: true },
  webServer: {
    command:
      "ARCH_TEST_AGENT=1 ARCH_PORT=4318 ARCH_DATA_DIR=/tmp/stratum-e2e npm run dev",
    url: "http://127.0.0.1:4318",
    reuseExistingServer: false,
    timeout: 60000,
  },
});
