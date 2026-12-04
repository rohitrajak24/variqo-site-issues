import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

interface TestBindings {
  readonly TEST_MIGRATIONS: D1Migration[];
}

await applyD1Migrations(env.DB_ISSUES, (env as unknown as TestBindings).TEST_MIGRATIONS);
