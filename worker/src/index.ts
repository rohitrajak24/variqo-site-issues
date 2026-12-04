// Standalone Cloudflare Worker entrypoint for Variqo Daily Site Escalation Issues.
import { AccessKeyRing, authenticatePerson, authenticateRunner, type KeyFetcher, type WorkerEnv } from "./auth";
import { errorResponse, HttpError, jsonResponse } from "./http";
import { listSiteIssues, saveSiteIssue } from "./site-issues";

export interface AppDeps {
  readonly now?: () => Date;
  readonly keyFetcher?: KeyFetcher;
}

const keyRings = new Map<string, AccessKeyRing>();

function keyRingFor(teamDomain: string, fetcher: KeyFetcher): AccessKeyRing {
  let ring = keyRings.get(teamDomain);
  if (ring === undefined) {
    ring = new AccessKeyRing(fetcher, teamDomain);
    keyRings.set(teamDomain, ring);
  }
  return ring;
}

async function routeApi(request: Request, env: WorkerEnv, deps: AppDeps, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const nowFn = deps.now ?? (() => new Date());
  const now = nowFn();

  if (request.method === "GET" && url.pathname === "/api/v2/health") {
    const check = await env.DB_ISSUES.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse(200, { status: "ok", db: check?.ok === 1 ? "ready" : "error" }, requestId);
  }

  if (url.pathname === "/api/v2/runner/site_issues" && request.method === "GET") {
    await authenticateRunner(request, env);
    const data = await listSiteIssues(env.DB_ISSUES, null, false, now);
    return jsonResponse(200, { as_on: data.as_on, rows: data.rows }, requestId);
  }

  if (url.pathname === "/api/v2/forms/site_issues") {
    const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/+$/, "");
    const fetcher = deps.keyFetcher ?? ((targetUrl: string) => fetch(targetUrl));
    const member = await authenticatePerson(request, env, keyRingFor(teamDomain, fetcher), now);
    if (request.method === "GET") {
      const rawSite = url.searchParams.get("site");
      const siteFilter = rawSite !== null && rawSite.trim() !== "" ? rawSite.trim() : null;
      const includeResolved = url.searchParams.get("include_resolved") === "1";
      return jsonResponse(200, await listSiteIssues(env.DB_ISSUES, siteFilter, includeResolved, now), requestId);
    }
    if (request.method === "POST") {
      const rawBody = await request.text();
      return jsonResponse(200, await saveSiteIssue(env.DB_ISSUES, member, rawBody, now), requestId);
    }
    throw new HttpError(405, "method_not_allowed");
  }

  throw new HttpError(404, "not_found");
}

export async function handleRequest(request: Request, env: WorkerEnv, deps: AppDeps = {}): Promise<Response> {
  const requestId = crypto.randomUUID();
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) {
    return env.ASSETS.fetch(request);
  }
  try {
    const res = await routeApi(request, env, deps, requestId);
    console.log(JSON.stringify({ level: "info", requestId, method: request.method, path: url.pathname, status: res.status }));
    return res;
  } catch (err) {
    if (err instanceof HttpError) {
      console.log(
        JSON.stringify({
          level: "warn",
          requestId,
          method: request.method,
          path: url.pathname,
          status: err.status,
          code: err.code,
          reason: err.reason,
        }),
      );
      return errorResponse(err.status, err.code, requestId, err.detail);
    }
    console.error(
      JSON.stringify({
        level: "error",
        requestId,
        method: request.method,
        path: url.pathname,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return errorResponse(500, "internal_error", requestId);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env as WorkerEnv);
  },
} satisfies ExportedHandler<Env>;
