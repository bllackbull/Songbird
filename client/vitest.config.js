import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

// Pass VITEST_HEADFUL=1 (or use the test:browser:headful script) to open a
const headless = process.env.VITEST_HEADFUL !== "1";

const isCoverage =
  process.argv.includes("--coverage") || process.env.VITEST_COVERAGE === "1";

const browserInstances = isCoverage
  ? [
      {
        browser: "chromium",
        launch: {
          args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
          ],
        },
      },
    ]
  : [
      {
        browser: "chromium",
        launch: {
          args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
          ],
        },
      },
      { browser: "firefox" },
    ];

// Dependencies the browser project must pre-bundle. If Vite discovers any of
// these *during* a run instead, it re-optimizes and reloads the page mid-test,
// which throws "Vitest failed to find the runner" and then hangs the runner
// forever. Listing them here forces a single up-front optimize pass.
const browserOptimizeInclude = [
  "lucide-react",
  "vitest-browser-react",
  "react",
  "react/jsx-dev-runtime",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  // Imported by utils/markdown.js (message rendering): discovering these
  // mid-run re-optimizes and reloads the next Firefox iframe, which then
  // fails to connect within 60s.
  "dompurify",
  "marked",
  "highlight.js/lib/common",
];

export default defineConfig({
  test: {
    reporters: ["default"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "html"],
      include: ["src/**/*.{js,jsx}"],
      exclude: [
        "node_modules/**",
        "dist/**",
        "coverage/**",
        "test/**",
        "**/*.test.{js,jsx}",
        "**/*.spec.{js,jsx}",
      ],
    },
    projects: [
      {
        // Pure utility tests — no DOM needed, runs in Node
        test: {
          name: "unit",
          include: [
            "test/unit/**/*.{test,spec}.{js,jsx}",
            "test/utils/**/*.{test,spec}.{js,jsx}",
            "test/hooks/**/*.{test,spec}.{js,jsx}",
          ],
          environment: "node",
        },
      },
      {
        // Component tests — runs in a real browser via Playwright.
        optimizeDeps: {
          include: browserOptimizeInclude,
        },
        test: {
          name: "browser",
          include: ["test/components/**/*.{test,spec}.{js,jsx}"],
          // CI runs secretChatUI in its own step (see build.yml): in
          // vitest 5.1.2 on Firefox, the file loaded right after it fails
          // to connect. Shard steps set this env var to exclude it there.
          exclude: [
            "test/bench/**",
            ...(process.env.VITEST_EXCLUDE_SECRET_CHAT_UI === "1"
              ? ["test/components/chat/secretChatUI.test.jsx"]
              : []),
          ],
          // Fail individual tests quickly rather than hanging the whole CI job
          testTimeout: 20000,
          browser: {
            enabled: true,
            headless,
            provider: playwright(),
            instances: browserInstances,
            locators: {
              exact: false,
            },
          },
        },
      },
    ],
  },
  benchmark: {
    include: ["test/bench/**/*.bench.js"],
  },
});
