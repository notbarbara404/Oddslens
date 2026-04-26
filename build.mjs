// build.mjs — esbuild JS API build script for OddsLens Chrome extension
//
// Output layout: bundled JS lands at the extension root next to manifest.json
// and the static HTML/CSS/icons. Chrome loads oddslens-extension/ directly.
//
// The three bundled files (content.js / background.js / popup.js) are build
// artifacts — gitignored. Source lives in src/.
import * as esbuild from "esbuild";
import { readFileSync, rmSync, existsSync } from "fs";
import { execSync } from "child_process";

const ENTRY_POINTS = [
  "src/content.js",
  "src/background.js",
  "src/popup.js",
];

// Files Chrome needs at runtime — included in the production zip.
// Source files (src/, tests/, tools/, build.mjs, package*.json, node_modules/)
// are NOT shipped.
const SHIPPED_FILES = [
  "manifest.json",
  "popup.html",
  "popup.css",
  "popup.js",
  "overlay.css",
  "onboarding.html",
  "onboarding.js",
  "content.js",
  "background.js",
  "PRIVACY.md",
];
const SHIPPED_DIRS = ["icons"];
// `models/` is produced by tools/convert-model.py, required at runtime when
// settings.embeddingProvider === "local". Shipped only if present.
const OPTIONAL_DIRS = ["models"];

const isWatch = process.argv.includes("--watch");
const isProd = process.argv.includes("--prod");

const buildOptions = {
  entryPoints: ENTRY_POINTS,
  bundle: true,
  format: "iife",
  outdir: ".",
  sourcemap: isProd ? false : true,
  logLevel: "info",
  ...(isProd && {
    minifySyntax: true,
    minifyWhitespace: true,
    minifyIdentifiers: false,
    pure: ["console.log", "console.debug"],
  }),
};

function createProductionZip() {
  const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
  const zipName = `oddslens-v${manifest.version}.zip`;
  // Remove any previous zip so we don't accidentally append.
  if (existsSync(zipName)) rmSync(zipName);

  const parts = [...SHIPPED_FILES, ...SHIPPED_DIRS];
  for (const d of OPTIONAL_DIRS) {
    if (existsSync(d)) parts.push(d);
  }
  const quoted = parts.map((p) => `"${p}"`).join(" ");
  execSync(`zip -r "${zipName}" ${quoted} -x "*.DS_Store" "*.map"`, {
    stdio: "inherit",
  });
  console.log(`[OddsLens] Created ${zipName}`);
  return zipName;
}

// Legacy dist/ folder is no longer produced. Clean it up on prod builds so
// previously-checked-out dist/ artifacts don't confuse users reloading the
// extension from the wrong directory.
if (isProd && existsSync("dist")) {
  rmSync("dist", { recursive: true, force: true });
  console.log("[OddsLens] Removed legacy dist/");
}

for (const d of OPTIONAL_DIRS) {
  if (!existsSync(d)) {
    console.warn(`[OddsLens] ${d}/ missing — skipping (run tools/convert-model.py to enable local embeddings)`);
  }
}

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log("[OddsLens] Watching for changes (output at extension root)...");
} else {
  await esbuild.build(buildOptions);
  if (isProd) {
    createProductionZip();
    console.log("[OddsLens] Production build complete.");
  } else {
    console.log("[OddsLens] Build complete.");
  }
}
