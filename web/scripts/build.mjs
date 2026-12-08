import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
await mkdir(path.join(OUT_DIR, "icons"), { recursive: true });
await copyFile(path.join(ROOT, "src", "assets", "variqo-logo.png"), path.join(OUT_DIR, "icons", "variqo-logo.png"));
await writeFile(path.join(OUT_DIR, "index.html"), html);
await writeFile(
  path.join(OUT_DIR, "icons", "variqo-icon.svg"),
  [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">',
    '  <rect width="128" height="128" rx="28" fill="#FF5F04"/>',
    '  <path d="M33 34h19l12 39 12-39h19L72 96H56L33 34z" fill="#FFFFFF"/>',
    "</svg>",
    "",
  ].join("\n"),
);
await writeFile(
  path.join(OUT_DIR, "app.webmanifest"),
  `${JSON.stringify(
    {
      name: "Variqo Site Escalation Tracker",
      short_name: "Variqo Issues",
      description: "Daily site escalation capture with auto-aging and 10:30 AM executive PDF briefs.",
      start_url: "/issues/",
      scope: "/issues/",
      display: "standalone",
      background_color: "#F4F6F8",
      theme_color: "#F15A22",
      icons: [{ src: "./icons/variqo-icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }],
    },
    null,
    2,
  )}\n`,
);
await writeFile(
  path.join(OUT_DIR, "sw.js"),
  [
    "const CACHE = 'variqo-issues-shell-v1';",
    "self.addEventListener('install', () => { self.skipWaiting(); });",
    "self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });",
    "self.addEventListener('fetch', (event) => {",
    "  const url = new URL(event.request.url);",
    "  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;",
    "  event.respondWith(",
    "    fetch(event.request)",
    "      .then((res) => {",
    "        if (res.ok && (url.pathname.includes('/assets/') || url.pathname.includes('/icons/') || url.pathname.endsWith('/'))) {",
    "          const copy = res.clone();",
    "          caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {});",
    "        }",
    "        return res;",
    "      })",
    "      .catch(() => caches.match(event.request).then((hit) => hit || Response.error())),",
    "  );",
    "});",
    "",
  ].join("\n"),
);
await writeFile(
  path.join(OUT_DIR, "manifest.json"),
  `${JSON.stringify({ entries, files: outputs.map(([f, m]) => ({ file: served(f), bytes: m.bytes })) }, null, 2)}\n`,
);
await writeFile(
  path.join(OUT_DIR, "_headers"),
  [
    "/*",
    "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Permissions-Policy: camera=(self), microphone=(), geolocation=()",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/sw.js",
    "  Cache-Control: no-cache",
    "/app.webmanifest",
    "  Cache-Control: no-cache",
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
