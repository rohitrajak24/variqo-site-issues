import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const SCHEMA_DIR = path.resolve(import.meta.dirname, "../schema");
const SQL_DIR = path.resolve(import.meta.dirname, "./src/sql");

function readSqlFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(SQL_DIR).sort()) {
    if (name.endsWith(".sql")) {
      out[name] = readFileSync(path.join(SQL_DIR, name), "utf8");
    }
  }
  return out;
}

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          RUNNER_TOKEN: "test-runner-token-not-a-secret",
          APP_PASSCODE: "test-passcode-1234",
          SESSION_SECRET: "test-session-secret-32-bytes-minimum-padding",
          ACCESS_TEAM_DOMAIN: "https://test-team.invalid",
          ACCESS_AUD: "test-audience-tag",
          MICROSOFT_TENANT_ID: "",
          MICROSOFT_CLIENT_ID: "",
          ACCESS_RUNNER_CLIENT_ID: "test-runner-client.access",
          WHATSAPP_TRANSPORT: "off",
          META_WHATSAPP_API_VERSION: "v21.0",
          META_WHATSAPP_TEMPLATE_NAME: "ceo_issue_alert_v1",
          META_WHATSAPP_TEMPLATE_LANG: "en",
          PUBLIC_BASE_URL: "https://issues.example",
          PUBLIC_API_BASE_URL: "https://issues.example/api/v2",
          EMAIL_TRANSPORT: "off",
          EMAIL_FROM: "briefs@variqo.in",
          GM_PLANNING_NAME: "GM Planning",
          GM_PLANNING_TARGET: "",
          GM_PLANNING_EMAIL: "",
          LEADERSHIP_EMAILS: "admin@example.com",
          TEST_MIGRATIONS: await readD1Migrations(SCHEMA_DIR),
          TEST_SQL_FILES: readSqlFiles(),
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    maxWorkers: 2,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
