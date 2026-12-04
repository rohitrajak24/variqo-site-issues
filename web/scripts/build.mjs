import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "dist");
const HASHED_NAME = /^[a-z0-9_-]+-[A-Z0-9]{8}\.(js|css)$/;
const ENTRIES = { __MAIN_JS__: "src/main.ts", __MAIN_CSS__: "src/styles/main.css" };

await rm(path.join(OUT_DIR, "assets"), { recursive: true, force: true });

const result = await build({
  absWorkingDir: ROOT,
  entryPoints: Object.values(ENTRIES),
  outdir: "dist",
  publicPath: "/",
  entryNames: "assets/[name]-[hash]",
  chunkNames: "assets/[name]-[hash]",
  bundle: true,
  splitting: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: false,
  metafile: true,
  logLevel: "warning",
});

const outputs = Object.entries(result.metafile.outputs);
for (const [file] of outputs) {
  if (!HASHED_NAME.test(path.basename(file))) {
    throw new Error(`build output without content hash: ${file}`);
  }
}

function served(file) {
  return path.relative("dist", file).split(path.sep).join("/");
}

let html = await readFile(path.join(ROOT, "src", "index.html"), "utf8");
const entries = {};
for (const [placeholder, source] of Object.entries(ENTRIES)) {
  const entry = outputs.find(([, meta]) => meta.entryPoint === source);
  if (entry === undefined) {
    throw new Error(`build produced no output for ${source}`);
  }
  entries[source] = served(entry[0]);
  html = html.replace(placeholder, entries[source]);
}

await mkdir(OUT_DIR, { recursive: true });
await writeFile(path.join(OUT_DIR, "index.html"), html);
await writeFile(
  path.join(OUT_DIR, "manifest.json"),
  `${JSON.stringify({ entries, files: outputs.map(([f, m]) => ({ file: served(f), bytes: m.bytes })) }, null, 2)}\n`,
);
await writeFile(
  path.join(OUT_DIR, "_headers"),
  [
    "/*",
    "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/",
    "  Cache-Control: no-cache",
    "/index.html",
    "  Cache-Control: no-cache",
    "/manifest.json",
    "  Cache-Control: no-cache",
    "",
  ].join("\n"),
);

console.log(`build: PASS (${outputs.length} hashed asset(s))`);
