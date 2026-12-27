import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

// The app under test never meets the real one: its own port, build folder and
// home, so its allowed roots and settings are these and nobody's.
const PORT = 26599;
const WORK = path.join(__dirname, "tests/.work");
const CONFIG = path.join(WORK, "home/.config/html-editor");
mkdirSync(CONFIG, { recursive: true });
mkdirSync(path.join(WORK, "docs"), { recursive: true });
writeFileSync(
  path.join(CONFIG, "allowed-roots.json"),
  JSON.stringify({ roots: [{ label: "docs", path: path.join(WORK, "docs") }] }),
);
writeFileSync(path.join(CONFIG, "settings.json"), JSON.stringify({ themeAutoUpdate: false }));

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  workers: 4,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    // The installed Chrome: nothing to download, and the browser the editing
    // commands have to work in.
    channel: "chrome",
    viewport: { width: 1400, height: 900 },
    actionTimeout: 8000,
  },
  webServer: {
    command: `./node_modules/.bin/next build --no-lint && ./node_modules/.bin/next start -H 127.0.0.1 -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    timeout: 180_000,
    env: {
      HOME: path.join(WORK, "home"),
      HTML_EDITOR_DIST_DIR: ".next-test",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
