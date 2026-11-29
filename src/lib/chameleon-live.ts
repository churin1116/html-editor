// Resolve which Chameleon theme to bake at save time.
//
// Auto-update mode ON (default): read theme.css/theme.js live from the local
// html-chameleon clone, so theme updates flow into saved files without a
// manual `pnpm sync-theme`. Falls back to the last-synced generated module
// whenever the clone is missing or unreadable — saving must never fail
// because of the theme source.
//
// Auto-update mode OFF: always the generated module (frozen at last sync).

import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isBakedThemeEdited, normalizeThemeSource, readBakedTheme } from "./chameleon-bake";
import {
  CHAMELEON_CONTRACT,
  CHAMELEON_CSS,
  CHAMELEON_JS,
  CHAMELEON_VERSION,
} from "./chameleon-theme.generated";
import { getSettings } from "./settings";

const execFileAsync = promisify(execFile);

export type ChameleonTheme = {
  css: string;
  js: string;
  version: string;
  contract: string;
};

export const GENERATED_THEME: ChameleonTheme = {
  css: CHAMELEON_CSS,
  js: CHAMELEON_JS,
  version: CHAMELEON_VERSION,
  contract: CHAMELEON_CONTRACT,
};

// File contents are cached per (css mtime, js mtime); a theme edit in the
// clone invalidates naturally on the next save. The version label is NOT
// part of this cache — a `git tag` doesn't touch file mtimes, so caching it
// alongside the content would stamp stale versions. `git describe` costs a
// few ms and runs on every live resolve instead.
let contentCache: { key: string; css: string; js: string } | null = null;

export async function resolveTheme(): Promise<ChameleonTheme> {
  const settings = await getSettings();
  if (!settings.themeAutoUpdate) return GENERATED_THEME;
  return (await readLiveTheme(settings.chameleonDir)) ?? GENERATED_THEME;
}

async function readLiveTheme(cloneDir: string): Promise<ChameleonTheme | null> {
  const cssPath = path.join(cloneDir, "theme/v1/theme.css");
  const jsPath = path.join(cloneDir, "theme/v1/theme.js");
  try {
    const [cssStat, jsStat] = await Promise.all([stat(cssPath), stat(jsPath)]);
    const key = `${cssStat.mtimeMs}:${jsStat.mtimeMs}`;
    if (contentCache?.key !== key) {
      const [css, jsRaw] = await Promise.all([readFile(cssPath, "utf8"), readFile(jsPath, "utf8")]);
      // `</style` inside CSS cannot be escaped for an inline block — treat the
      // live copy as unusable and fall back rather than emit a broken file.
      if (/<\/style/i.test(css)) return null;
      const js = jsRaw.replace(/<\/script/gi, "<\\/script");
      contentCache = { key, css, js };
    }

    let version = GENERATED_THEME.version;
    try {
      const { stdout } = await execFileAsync("git", [
        "-C",
        cloneDir,
        "describe",
        "--tags",
        "--abbrev=7",
      ]);
      version = stdout.trim().replace(/^v/, "");
    } catch {
      /* untagged clone — keep the generated version as the best label */
    }
    const major = version.match(/^(\d+)\./)?.[1];
    return {
      css: contentCache.css,
      js: contentCache.js,
      version,
      contract: major ? `^${major}` : GENERATED_THEME.contract,
    };
  } catch {
    return null;
  }
}

// Every theme.css / theme.js the clone has ever committed, normalized, plus the
// live working copy and the bundled one. A baked block that matches one of
// these is a theme release, not hand-written. The version stamp alone can't
// say which release: a clone with uncommitted theme edits stamps the last
// tag's label on newer content. Cached per clone HEAD. Null when the clone or
// its history can't be read.
let shippedCache: { head: string; css: Set<string>; js: Set<string> } | null = null;

async function shippedThemes(): Promise<{ css: Set<string>; js: Set<string> } | null> {
  const { chameleonDir } = await getSettings();
  const git = (args: string[]) =>
    execFileAsync("git", ["-C", chameleonDir, ...args], { maxBuffer: 16 * 1024 * 1024 }).then(
      (r) => r.stdout,
    );
  try {
    const head = (await git(["rev-parse", "HEAD"])).trim();
    if (shippedCache?.head !== head) {
      const history = async (file: string) => {
        const path = `theme/v1/${file}`;
        const commits = (await git(["log", "--format=%H", "--", path])).split("\n").filter(Boolean);
        return Promise.all(commits.map((c) => git(["show", `${c}:${path}`])));
      };
      const [css, js] = await Promise.all([history("theme.css"), history("theme.js")]);
      shippedCache = {
        head,
        css: new Set(css.map(normalizeThemeSource)),
        js: new Set(js.map((j) => normalizeThemeSource(j.replace(/<\/script/gi, "<\\/script")))),
      };
    }
    const css = new Set(shippedCache.css);
    const js = new Set(shippedCache.js);
    for (const theme of [GENERATED_THEME, await readLiveTheme(chameleonDir)]) {
      if (!theme) continue;
      css.add(normalizeThemeSource(theme.css));
      js.add(normalizeThemeSource(theme.js));
    }
    return { css, js };
  } catch {
    return null;
  }
}

// Whether a document's baked theme may be replaced on save / rebake:
//   "replaceable" — nothing baked yet, or the blocks are a theme release
//   "edited"      — someone wrote into the blocks; replacing would drop it
//   "unknown"     — the clone's history can't be read to tell
// Only "replaceable" is safe to re-bake without asking.
export async function bakedThemeState(raw: string): Promise<"replaceable" | "edited" | "unknown"> {
  const baked = readBakedTheme(raw);
  if (!baked) return "replaceable";
  const shipped = await shippedThemes();
  if (!shipped) return "unknown";
  return isBakedThemeEdited(baked, shipped) ? "edited" : "replaceable";
}
