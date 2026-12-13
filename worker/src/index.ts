// Standalone Cloudflare Worker entrypoint for Variqo Daily Site Escalation Issues.
import { isFinalApprover } from "./approval-gate";
import { notifyApproversOfProgressSubmission } from "./approver-notify";
import {
  JwksKeyRing,
  authenticatePerson,
  authenticateRunner,
  clearSessionCookieHeader,
  hasAllSiteReadScope,
  isMicrosoftAuthEnabled,
  loginWithPasscode,
  type KeyFetcher,
  type WorkerEnv,
} from "./auth";
import { getAutomationDashboard, handleScheduledCron, runManualAutomationJob } from "./automation";
import { errorResponse, HttpError, jsonResponse } from "./http";
import { serveArchivedBriefPdf, serveSiteAttachment, uploadSitePhoto } from "./media";
import { listActiveMemberContacts, listActiveMembers, listAuditLogs, saveMember } from "./members";
import { handleMicrosoftCallback, startMicrosoftLogin } from "./microsoft-auth";
import { reviewSiteProgress } from "./progress-workflow";
import { deleteSiteIssue } from "./site-issues-delete";
import { listSiteIssueApprovals, sendSiteIssuePdfManual, serveSiteIssuesPdf, setSiteIssueApproval, submitSiteIssueForApproval } from "./site-issues-dispatch";
import { listSiteIssues, listSiteIssuesForMember, saveSiteIssue, toggleIssueHold } from "./site-issues";
import { deleteSiteProgress } from "./site-progress-delete";
import { listSiteProgressForMember, saveSiteProgress, sendSiteProgressWhatsapp, serveProgressPdf } from "./site-progress";
import { ackOutboxDelivery, dispatchTestPing, listPendingOutbox, normalizeTransport } from "./whatsapp-dispatch";
import { fetchAllChannels, listWhatsappRoutingState, saveWhatsappChannel } from "./whatsapp-routes";
import { handleIncomingMetaWebhook, listClientMessages, verifyMetaWebhook } from "./whatsapp-webhook";

export interface AppDeps {
  readonly now?: () => Date;
  readonly keyFetcher?: KeyFetcher;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
}

const keyRings = new Map<string, JwksKeyRing>();

function keyRingFor(teamDomain: string, fetcher: KeyFetcher): JwksKeyRing {
  let ring = keyRings.get(teamDomain);
  if (ring === undefined) {
    ring = new JwksKeyRing(fetcher, `${teamDomain}/cdn-cgi/access/certs`);
    keyRings.set(teamDomain, ring);
  }
  return ring;
}

function authFlags(env: WorkerEnv): {
  readonly microsoft_enabled: boolean;
  readonly passcode_enabled: boolean;
  readonly access_enabled: boolean;
} {
  const accessEnabled = (env.ACCESS_TEAM_DOMAIN ?? "") !== "" && (env.ACCESS_AUD ?? "") !== "";
  const msEnabled = isMicrosoftAuthEnabled(env);
  const passEnabled = !msEnabled && !accessEnabled && (env.APP_PASSCODE ?? "") !== "" && (env.SESSION_SECRET ?? "") !== "";
  return { microsoft_enabled: msEnabled, passcode_enabled: passEnabled, access_enabled: accessEnabled };
}

async function routeAuth(
  request: Request,
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/v2/auth/config" && request.method === "GET") {
    return jsonResponse(200, authFlags(env), requestId);
  }
  if (url.pathname === "/api/v2/auth/microsoft/start" && request.method === "GET") {
    return startMicrosoftLogin(request, env, now);
  }
  if (url.pathname === "/api/v2/auth/microsoft/callback" && request.method === "GET") {
    return handleMicrosoftCallback(request, env, now, fetcher);
  }
  if (url.pathname === "/api/v2/auth/login" && request.method === "POST") {
    const res = await loginWithPasscode(request, env, await request.text(), now);
    const out = jsonResponse(
      200,
      {
        authenticated: true,
        auth_mode: "passcode",
        member: {
          email: res.member.email,
          name: res.member.name,
          role: res.member.role,
          allowed_sites: hasAllSiteReadScope(res.member.role) ? null : res.member.allowedSites,
          assigned_sites: res.member.allowedSites,
          whatsapp_phone: res.member.whatsappPhone ?? "",
          is_final_approver: isFinalApprover(res.member),
        },
      },
      requestId,
    );
    out.headers.set("set-cookie", res.setCookie);
    return out;
  }
  if (url.pathname === "/api/v2/auth/logout" && request.method === "POST") {
    const out = jsonResponse(200, { authenticated: false }, requestId);
    out.headers.set("set-cookie", clearSessionCookieHeader(url.protocol === "https:"));
    return out;
  }
  return null;
}

async function routeAdminMembers(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  requestId: string,
): Promise<Response> {
  if (request.method === "GET") return jsonResponse(200, await listActiveMembers(env.DB_ISSUES, member), requestId);
  if (request.method === "POST") return jsonResponse(200, await saveMember(env.DB_ISSUES, member, await request.text(), now), requestId);
  throw new HttpError(405, "method_not_allowed");
}

async function routeAdminWhatsapp(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  pathname: string,
): Promise<Response | null> {
  if (pathname === "/api/v2/admin/whatsapp/routes") {
    if (request.method === "GET") return jsonResponse(200, await listWhatsappRoutingState(env.DB_ISSUES, member, normalizeTransport(env.WHATSAPP_TRANSPORT)), requestId);
    if (request.method === "POST") return jsonResponse(200, await saveWhatsappChannel(env.DB_ISSUES, member, await request.text(), now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/whatsapp/test") {
    if (request.method === "POST") return jsonResponse(200, await dispatchTestPing(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/client-messages") {
    if (request.method === "GET") return jsonResponse(200, await listClientMessages(env.DB_ISSUES, env, member, now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  return null;
}

async function routeAdminIssues(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  pathname: string,
): Promise<Response | null> {
  if (pathname === "/api/v2/admin/issues/hold") {
    if (request.method === "POST") return jsonResponse(200, await toggleIssueHold(env.DB_ISSUES, member, await request.text(), now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/issues/approvals") {
    if (request.method === "GET") return jsonResponse(200, await listSiteIssueApprovals(env.DB_ISSUES, member, now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/issues/approve") {
    if (request.method === "POST") return jsonResponse(200, await setSiteIssueApproval(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/issues/send") {
    if (request.method === "POST") return jsonResponse(200, await sendSiteIssuePdfManual(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  return null;
}

async function routeAdminEndpoints(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  pathname: string,
): Promise<Response | null> {
  if (pathname === "/api/v2/admin/members") return routeAdminMembers(request, env, member, now, requestId);
  if (pathname === "/api/v2/admin/audit") {
    if (request.method === "GET") return jsonResponse(200, await listAuditLogs(env.DB_ISSUES, member), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/automation") {
    if (request.method === "GET") return jsonResponse(200, await getAutomationDashboard(env.DB_ISSUES, env, member, now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (pathname === "/api/v2/admin/automation/run") {
    if (request.method === "POST") return jsonResponse(200, await runManualAutomationJob(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  const issuesRes = await routeAdminIssues(request, env, member, now, fetcher, requestId, pathname);
  if (issuesRes !== null) return issuesRes;
  return routeAdminWhatsapp(request, env, member, now, fetcher, requestId, pathname);
}

async function routeSiteIssuesForm(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  requestId: string,
  url: URL,
): Promise<Response> {
  if (request.method === "GET") {
    const rawSite = url.searchParams.get("site");
    const siteFilter = rawSite !== null && rawSite.trim() !== "" ? rawSite.trim() : null;
    const includeResolved = url.searchParams.get("include_resolved") === "1";
    const criticality = (url.searchParams.get("criticality") ?? "").trim();
    const minAgingRaw = Number.parseInt(url.searchParams.get("min_aging") ?? "0", 10);
    const minAging = Number.isFinite(minAgingRaw) && minAgingRaw > 0 ? minAgingRaw : 0;
    const search = (url.searchParams.get("q") ?? "").trim();
    const query = criticality !== "" || minAging > 0 || search !== "" ? { criticality, minAging, search } : undefined;
    return jsonResponse(200, await listSiteIssuesForMember(env.DB_ISSUES, member, siteFilter, includeResolved, now, query), requestId);
  }
  if (request.method === "POST") {
    // Zero instant CEO/GM WhatsApp alerts on save: issues queue cleanly for 09:30 AM Leadership preview & 10:00 AM Client brief.
    return jsonResponse(200, await saveSiteIssue(env.DB_ISSUES, member, await request.text(), now), requestId);
  }
  if (request.method === "DELETE") {
    const entryId = url.searchParams.get("entry_id") ?? "";
    return jsonResponse(200, await deleteSiteIssue(env.DB_ISSUES, member, "", now, entryId), requestId);
  }
  throw new HttpError(405, "method_not_allowed");
}

async function handleProgressCollection(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  url: URL,
): Promise<Response> {
  if (request.method === "GET") return jsonResponse(200, await listSiteProgressForMember(env.DB_ISSUES, member, env, now), requestId);
  if (request.method === "POST") {
    const saved = await saveSiteProgress(env, member, await request.text(), now);
    if (saved.resubmitted_from !== undefined || !isFinalApprover(member)) {
      await listActiveMemberContacts(env.DB_ISSUES)
        .then((members) =>
          notifyApproversOfProgressSubmission({
            env,
            members,
            report: saved.report,
            actorName: member.name,
            isResubmission: saved.resubmitted_from !== undefined,
            now,
            fetcher,
          }),
        )
        .catch(() => {});
    }
    return jsonResponse(200, { status: saved.status, report: saved.report }, requestId);
  }
  if (request.method === "DELETE") {
    const reportId = url.searchParams.get("report_id") ?? "";
    return jsonResponse(200, await deleteSiteProgress(env.DB_ISSUES, member, "", now, reportId), requestId);
  }
  throw new HttpError(405, "method_not_allowed");
}

async function routeProgressEndpoints(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  url: URL,
): Promise<Response | null> {
  if (url.pathname === "/api/v2/progress") {
    return handleProgressCollection(request, env, member, now, fetcher, requestId, url);
  }
  if (url.pathname === "/api/v2/progress/delete") {
    if (request.method === "POST") return jsonResponse(200, await deleteSiteProgress(env.DB_ISSUES, member, await request.text(), now), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (url.pathname === "/api/v2/progress/review") {
    if (request.method === "POST") return jsonResponse(200, await reviewSiteProgress(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  if (url.pathname === "/api/v2/progress/pdf" && request.method === "GET") {
    return serveProgressPdf(url.searchParams.get("id") ?? "", env, member);
  }
  if (url.pathname === "/api/v2/progress/send") {
    if (request.method === "POST") return jsonResponse(200, await sendSiteProgressWhatsapp(env, member, await request.text(), now, fetcher), requestId);
    throw new HttpError(405, "method_not_allowed");
  }
  return null;
}

async function buildAuthMeResponse(
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  teamDomain: string,
  requestId: string,
): Promise<Response> {
  const accessEnabled = teamDomain !== "" && (env.ACCESS_AUD ?? "") !== "";
  const authMode = accessEnabled ? "access" : isMicrosoftAuthEnabled(env) ? "microsoft" : "passcode";
  const defaultGm = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const channels = await fetchAllChannels(env.DB_ISSUES);
  const siteExecMap: Record<string, { readonly site: string; readonly ceo: string; readonly gm: string }> = {};
  for (const ch of channels) {
    if (ch.active !== 1) continue;
    for (const s of ch.allowed_sites) {
      const clean = s.trim();
      if (clean !== "") siteExecMap[clean.toLowerCase()] = { site: clean, ceo: ch.ceo_name, gm: defaultGm };
    }
  }
  return jsonResponse(
    200,
    {
      authenticated: true,
      auth_mode: authMode,
      default_gm_planning: defaultGm,
      site_exec_map: siteExecMap,
      member: {
        email: member.email,
        name: member.name,
        role: member.role,
        allowed_sites: hasAllSiteReadScope(member.role) ? null : member.allowedSites,
        assigned_sites: member.allowedSites,
        whatsapp_phone: member.whatsappPhone ?? "",
        is_final_approver: isFinalApprover(member),
      },
    },
    requestId,
  );
}

async function routeSiteIssueEndpoints(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
  url: URL,
): Promise<Response | null> {
  if (url.pathname === "/api/v2/forms/site_issues") return routeSiteIssuesForm(request, env, member, now, requestId, url);
  if (url.pathname === "/api/v2/forms/site_issues/submit-review" && request.method === "POST") {
    return jsonResponse(200, await submitSiteIssueForApproval(env, member, await request.text(), now, fetcher), requestId);
  }
  if (url.pathname === "/api/v2/forms/site_issues/pdf" && request.method === "GET") {
    return serveSiteIssuesPdf(env, member, url.searchParams.get("site") ?? "", now);
  }
  if (url.pathname === "/api/v2/forms/site_issues/delete" && request.method === "POST") {
    return jsonResponse(200, await deleteSiteIssue(env.DB_ISSUES, member, await request.text(), now), requestId);
  }
  return null;
}

async function routePersonEndpoints(
  request: Request,
  env: WorkerEnv,
  member: Awaited<ReturnType<typeof authenticatePerson>>,
  teamDomain: string,
  now: Date,
  fetcher: KeyFetcher,
  requestId: string,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/v2/auth/me" && request.method === "GET") {
    return buildAuthMeResponse(env, member, teamDomain, requestId);
  }
  const adminRes = await routeAdminEndpoints(request, env, member, now, fetcher, requestId, url.pathname);
  if (adminRes !== null) return adminRes;
  const progressRes = await routeProgressEndpoints(request, env, member, now, fetcher, requestId, url);
  if (progressRes !== null) return progressRes;
  const issuesRes = await routeSiteIssueEndpoints(request, env, member, now, fetcher, requestId, url);
  if (issuesRes !== null) return issuesRes;
  if ((url.pathname === "/api/v2/photos" || url.pathname === "/api/v2/attachments") && request.method === "POST") {
    return jsonResponse(200, await uploadSitePhoto(request, env, member, now), requestId);
  }
  throw new HttpError(404, "not_found");
}

async function routeRunnerEndpoints(
  request: Request,
  env: WorkerEnv,
  teamDomain: string,
  fetcher: KeyFetcher,
  now: Date,
  requestId: string,
  pathname: string,
): Promise<Response | null> {
  if (pathname === "/api/v2/runner/site_issues" && request.method === "GET") {
    await authenticateRunner(request, env, keyRingFor(teamDomain, fetcher), now);
    const data = await listSiteIssues(env.DB_ISSUES, null, false, now);
    return jsonResponse(200, { as_on: data.as_on, rows: data.rows }, requestId);
  }
  if (pathname === "/api/v2/runner/outbox" && request.method === "GET") {
    await authenticateRunner(request, env, keyRingFor(teamDomain, fetcher), now);
    return jsonResponse(200, await listPendingOutbox(env.DB_ISSUES, now), requestId);
  }
  if (pathname === "/api/v2/runner/outbox/ack" && request.method === "POST") {
    await authenticateRunner(request, env, keyRingFor(teamDomain, fetcher), now);
    return jsonResponse(200, await ackOutboxDelivery(env.DB_ISSUES, await request.text(), now), requestId);
  }
  return null;
}

async function tryOptionalMember(
  request: Request,
  env: WorkerEnv,
  teamDomain: string,
  fetcher: KeyFetcher,
  now: Date,
): Promise<Awaited<ReturnType<typeof authenticatePerson>> | null> {
  try {
    return await authenticatePerson(request, env, keyRingFor(teamDomain, fetcher), now);
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) return null;
    throw err;
  }
}

async function routeSignedMediaEndpoints(
  request: Request,
  env: WorkerEnv,
  teamDomain: string,
  fetcher: KeyFetcher,
  now: Date,
  url: URL,
): Promise<Response | null> {
  if (request.method === "GET" && (url.pathname.startsWith("/api/v2/photos/") || url.pathname.startsWith("/api/v2/attachments/"))) {
    const prefix = url.pathname.startsWith("/api/v2/attachments/") ? "/api/v2/attachments/" : "/api/v2/photos/";
    const photoKey = url.pathname.slice(prefix.length);
    const member = url.searchParams.has("sig") ? null : await tryOptionalMember(request, env, teamDomain, fetcher, now);
    return serveSiteAttachment(photoKey, env, url, now, member);
  }
  if (request.method === "GET" && url.pathname === "/api/v2/briefs/archive") {
    const r2Key = url.searchParams.get("key") ?? "";
    const member = url.searchParams.has("sig") ? null : await tryOptionalMember(request, env, teamDomain, fetcher, now);
    return serveArchivedBriefPdf(r2Key, env, url, now, member);
  }
  return null;
}

async function routeApi(request: Request, env: WorkerEnv, deps: AppDeps, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const now = (deps.now ?? (() => new Date()))();
  const fetcher = deps.keyFetcher ?? ((targetUrl: string, init?: RequestInit) => fetch(targetUrl, init));

  if (request.method === "GET" && url.pathname === "/api/v2/health") {
    const check = await env.DB_ISSUES.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse(200, { status: "ok", db: check?.ok === 1 ? "ready" : "error" }, requestId);
  }
  if (url.pathname === "/api/v2/whatsapp/webhook") {
    if (request.method === "GET") return verifyMetaWebhook(url, env);
    if (request.method === "POST") return handleIncomingMetaWebhook(request, env, now, fetcher);
    throw new HttpError(405, "method_not_allowed");
  }
  const authRes = await routeAuth(request, env, now, fetcher, requestId);
  if (authRes !== null) return authRes;
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/+$/, "");
  const mediaRes = await routeSignedMediaEndpoints(request, env, teamDomain, fetcher, now, url);
  if (mediaRes !== null) return mediaRes;
  const runnerRes = await routeRunnerEndpoints(request, env, teamDomain, fetcher, now, requestId, url.pathname);
  if (runnerRes !== null) return runnerRes;
  const member = await authenticatePerson(request, env, keyRingFor(teamDomain, fetcher), now);
  return routePersonEndpoints(request, env, member, teamDomain, now, fetcher, requestId);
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
      console.log(JSON.stringify({ level: "warn", requestId, method: request.method, path: url.pathname, status: err.status, code: err.code, reason: err.reason }));
      return errorResponse(err.status, err.code, requestId, err.detail);
    }
    console.error(JSON.stringify({ level: "error", requestId, method: request.method, path: url.pathname, message: err instanceof Error ? err.message : String(err) }));
    return errorResponse(500, "internal_error", requestId);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env as WorkerEnv);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(handleScheduledCron(controller.cron, env as WorkerEnv, new Date(), fetch));
  },
} satisfies ExportedHandler<Env>;
