// Standalone browser entrypoint with sleek header, PWA install, offline queue, compliance visibility & 11:11 AM drawers.
import { adminMembersCard, auditLogCard, loginCard } from "./auth-views";
import { automationAdminCard, clientMessagesCard, siteComplianceStrip } from "./automation-view";
import {
  createSiteIssuesApi,
  type AuthConfig,
  type AutomationState,
  type ClientWhatsappMessage,
  type MemberInfo,
  type ProgressList,
  type SiteIssuesApi,
} from "./client";
import { btn, el } from "./dom";
import { ApiError, errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";
import { mobileBottomNav } from "./mobile-nav";
import { enqueueOfflineIssue, flushOfflineQueue, isOfflineNetworkError, loadOfflineQueue } from "./offline-queue";
import { dailyProgressSection } from "./progress-view";
import { registerVariqoPwa } from "./pwa";
import type { SiteIssueInput, SiteIssueRow } from "./site-issues-schema";
import { whatsappAdminCard } from "./whatsapp-admin-view";

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => p !== "");
  if (parts.length === 0) return "V";
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? "V").toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function renderHeader(
  member: MemberInfo,
  asOn: string,
  onLogout: () => void,
  installTrigger: (() => Promise<boolean>) | null,
): HTMLElement {
  const scopeLabel = member.role === "admin" ? "All Sites (Admin)" : (member.allowedSites ?? []).join(", ") || "No site assigned";
  const badge = el("span", { class: "role-badge" }, [
    el("span", { class: "avatar-dot", "aria-hidden": "true" }, [initialsFor(member.name)]),
    `${member.name} · ${scopeLabel}`,
  ]);
  const signOutBtn = btn("btn btn-ghost", ["Sign Out"], onLogout, { "data-action": "logout" });
  const headerActions: HTMLElement[] = [badge];
  if (installTrigger !== null) {
    headerActions.push(btn("btn btn-install", ["Install App"], () => void installTrigger(), { "data-action": "pwa-install" }));
  }
  if (member.role === "admin" && typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    headerActions.push(el("a", { class: "btn btn-ghost btn-back", href: "/" }, ["Back to Tools"]));
  }
  headerActions.push(signOutBtn);
  return el("header", { class: "app-header" }, [
    el("div", { class: "brand-wrap" }, [
      el("img", { class: "brand-logo", src: "./icons/variqo-logo.png", alt: "Variqo", width: "100", height: "40" }),
      el("div", { class: "header-brand-text" }, [
        el("h1", {}, ["Variqo Site Escalation Tracker"]),
        el("span", { class: "header-sub" }, [
          el("span", { class: "live-dot", "aria-hidden": "true" }),
          `As on ${asOn} · Auto-delivers 11:11 AM IST`,
        ]),
      ]),
    ]),
    el("div", { class: "header-meta" }, headerActions),
  ]);
}

function adminDrawer(title: string, countText: string, body: HTMLElement): HTMLElement {
  return el("details", { class: "admin-drawer" }, [
    el("summary", { class: "admin-drawer-summary" }, [
      el("span", {}, [title]),
      el("span", { class: "drawer-count" }, [countText]),
    ]),
    el("div", { class: "admin-drawer-body" }, [body]),
  ]);
}

async function renderLoginScreen(root: HTMLElement, api: SiteIssuesApi, reload: () => Promise<void>): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("auth_error");
  let cfg: AuthConfig;
  try {
    cfg = await api.authConfig();
  } catch {
    cfg = { microsoft_enabled: false, passcode_enabled: true, access_enabled: false };
  }
  root.replaceChildren(
    loginCard(cfg, authError, async (email, passcode) => {
      await api.login(email, passcode);
      await reload();
    }),
  );
}

function appendAdminDrawers(
  nodes: HTMLElement[],
  members: readonly MemberInfo[],
  whatsappState: import("./client").WhatsappAdminState | null,
  automationState: AutomationState | null,
  clientMessages: readonly ClientWhatsappMessage[],
  auditLogs: readonly import("./client").AuditLogEntry[],
  api: SiteIssuesApi,
  render: () => Promise<void>,
): void {
  if (automationState !== null) {
    nodes.push(
      adminDrawer(
        "11:11 AM Daily Automation & PDF Archive",
        `${automationState.recent_dispatches.length} dispatches`,
        automationAdminCard(automationState, {
          runJob: async (job) => {
            await api.runAutomationJob?.(job);
          },
          reload: () => render(),
        }),
      ),
    );
  }
  nodes.push(
    adminDrawer(
      "Urgent Client Messages (CEO / GM Replies)",
      `${clientMessages.length} replies`,
      clientMessagesCard(clientMessages),
    ),
  );
  nodes.push(
    adminDrawer(
      "Team Access, WhatsApp Numbers & Sites",
      `${members.length} members`,
      adminMembersCard(members, async (input) => {
        await api.saveMember(input);
        await render();
      }),
    ),
  );
  if (whatsappState !== null) {
    nodes.push(
      adminDrawer(
        "WhatsApp CEO Routing & Delivery Log",
        `${whatsappState.channels.length} CEOs · ${whatsappState.recent_events.length} events`,
        whatsappAdminCard(whatsappState, {
          saveChannel: (input) => api.saveWhatsappChannel(input).then(() => undefined),
          sendTest: (channelKey) => api.sendWhatsappTest(channelKey),
          reload: () => render(),
        }),
      ),
    );
  }
  nodes.push(adminDrawer("Employee Activity & Edit Log", `${auditLogs.length} entries`, auditLogCard(auditLogs)));
}

function defaultSitesFor(member: MemberInfo): readonly string[] {
  return member.assignedSites ?? member.allowedSites ?? [];
}

function offlineDraftRow(entry: SiteIssueInput, count: number, asOn: string, email: string): SiteIssueRow {
  return {
    entry_id: `OFFLINE-${count}`,
    issue_key: `OFFLINE-${count}`,
    site_name: entry.site_name,
    issue: entry.issue,
    timeline: entry.timeline ?? asOn,
    responsibility: entry.responsibility ?? "",
    opened_on: entry.opened_on ?? asOn,
    criticality: entry.criticality ?? "",
    impact: entry.impact ?? "",
    current_status: entry.current_status ?? "",
    ceo_name: entry.ceo_name ?? "",
    gm_planning: entry.gm_planning ?? "",
    resolved: entry.resolved ?? 0,
    supersedes: entry.supersedes ?? null,
    entered_by: email,
    entered_utc: new Date().toISOString(),
    photo_key: entry.photo_key ?? "",
    client_hold: entry.client_hold ?? 0,
    attachment_name: entry.attachment_name ?? "",
    attachment_mime: entry.attachment_mime ?? "",
    aging_days: 0,
  };
}

function saveWithOfflineFallback(api: SiteIssuesApi, asOn: string, member: MemberInfo, onQueued: (msg: string) => void) {
  return async (entry: SiteIssueInput): Promise<SiteIssueRow> => {
    try {
      return await api.save(entry);
    } catch (err) {
      if (!isOfflineNetworkError(err)) throw err;
      const count = enqueueOfflineIssue(entry);
      onQueued(`Saved offline (${count} pending) — will auto-sync when online`);
      return offlineDraftRow(entry, count, asOn, member.email);
    }
  };
}

function offlineBannerNode(api: SiteIssuesApi, onSynced: (notice: string) => void): HTMLElement | null {
  const queued = loadOfflineQueue();
  if (queued.length === 0) return null;
  const syncBtn = btn("btn btn-main", [`Sync ${queued.length} Pending Now`], () => {
    syncBtn.disabled = true;
    void flushOfflineQueue((entry) => api.save(entry)).then((res) => {
      onSynced(res.flushed > 0 ? `Synced ${res.flushed} offline issue(s)` : "Still offline — queued safely");
    });
  }, { "data-action": "sync-offline" });
  return el("div", { class: "offline-banner", "data-offline-banner": "true" }, [
    el("span", {}, [`${queued.length} issue draft(s) saved offline waiting to sync.`]),
    syncBtn,
  ]);
}

async function fetchDashboardData(api: SiteIssuesApi, isAdmin: boolean, includeResolved: boolean) {
  return Promise.all([
    api.list(undefined, includeResolved),
    isAdmin ? api.listMembers() : Promise.resolve([]),
    isAdmin ? api.getWhatsappAdmin() : Promise.resolve(null),
    isAdmin ? api.listAuditLogs() : Promise.resolve([]),
    isAdmin ? (api.getAutomation?.().catch(() => null) ?? Promise.resolve(null)) : Promise.resolve(null),
    isAdmin ? (api.listClientMessages?.().catch(() => []) ?? Promise.resolve([])) : Promise.resolve([]),
  ]);
}

function selectSiteFilter(issuesCard: HTMLElement, siteName: string): void {
  const filterSel = issuesCard.querySelector('select[name="site_filter"]') as HTMLSelectElement | null;
  if (filterSel !== null) {
    filterSel.value = siteName;
    filterSel.dispatchEvent(new Event("change"));
  }
  issuesCard.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
}

function buildUnifiedMobileNav(
  root: HTMLElement,
  activeTab: "issues" | "progress",
  isAdmin: boolean,
  canEnter: boolean,
  onSwitchTab: (tab: "issues" | "progress") => void,
): HTMLElement {
  return mobileBottomNav({
    activeTab,
    isAdmin,
    canEnter,
    onIssues: () => {
      if (activeTab !== "issues") {
        onSwitchTab("issues");
        return;
      }
      (root.querySelector(".issues-section-head") ?? root)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    },
    onProgress: () => {
      if (activeTab !== "progress") {
        onSwitchTab("progress");
        return;
      }
      (root.querySelector('[data-card="daily-progress"]') ?? root)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    },
    onOpenComposer: () => {
      const sel = activeTab === "progress" ? 'button[data-action="open-progress-form"]' : 'button[data-action="open-composer"], button[data-action="new-issue"]';
      (root.querySelector(sel) as HTMLButtonElement | null)?.click();
    },
    onAdmin: () => {
      if (activeTab !== "issues") {
        onSwitchTab("issues");
        return;
      }
      root.querySelector(".admin-drawer")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    },
  });
}

function buildModeTabs(activeTab: "issues" | "progress", onSelect: (tab: "issues" | "progress") => void): HTMLElement {
  return el("div", { class: "mode-tabs", role: "tablist", "aria-label": "Workspace mode" }, [
    btn(activeTab === "issues" ? "mode-tab is-active" : "mode-tab", ["Site Escalations"], () => { if (activeTab !== "issues") onSelect("issues"); }, { role: "tab", "aria-selected": String(activeTab === "issues"), "data-mode-tab": "issues" }),
    btn(activeTab === "progress" ? "mode-tab is-active" : "mode-tab", ["Daily Progress"], () => { if (activeTab !== "progress") onSelect("progress"); }, { role: "tab", "aria-selected": String(activeTab === "progress"), "data-mode-tab": "progress" }),
  ]);
}

async function renderProgressNodes(
  nodes: HTMLElement[],
  api: SiteIssuesApi,
  member: MemberInfo,
  canEnter: boolean,
  asOn: string,
  state: { readonly setNotice: (n: string | null) => void; readonly rerender: () => Promise<void> },
): Promise<void> {
  const progList: ProgressList = await (api.listProgress?.().catch(() => ({ as_on: asOn, rows: [] })) ?? Promise.resolve({ as_on: asOn, rows: [] }));
  nodes.push(
    dailyProgressSection(progList, canEnter, member.role === "admin", defaultSitesFor(member), {
      save: (input) => api.saveProgress!(input),
      reload: (notice) => { state.setNotice(notice ?? null); void state.rerender(); },
      ...(api.sendProgressWhatsapp === undefined ? {} : { sendWhatsapp: api.sendProgressWhatsapp }),
      ...(api.reviewProgress === undefined ? {} : { reviewProgress: api.reviewProgress }),
      ...(member.siteExecMap === undefined ? {} : { siteExecMap: member.siteExecMap }),
      ...(member.defaultGmPlanning === undefined ? {} : { defaultGm: member.defaultGmPlanning }),
    }),
  );
}

function renderIssuesWorkspace(opts: {
  readonly nodes: HTMLElement[];
  readonly api: SiteIssuesApi;
  readonly member: MemberInfo;
  readonly canEnter: boolean;
  readonly data: Awaited<ReturnType<typeof fetchDashboardData>>;
  readonly state: { readonly includeResolved: boolean; readonly setNotice: (n: string | null) => void; readonly setIncludeResolved: (inc: boolean) => void; readonly rerender: () => Promise<void> };
}): void {
  const { nodes, api, member, canEnter, data, state } = opts;
  const [list, members, whatsappState, auditLogs, automationState, clientMessages] = data;
  let offlineOverride: string | null = null;
  const issuesCard = siteIssuesCard(list, canEnter, {
    save: saveWithOfflineFallback(api, list.as_on, member, (m) => { offlineOverride = m; }),
    reload: (notice) => { state.setNotice(offlineOverride ?? notice ?? null); offlineOverride = null; void state.rerender(); },
    includeResolved: state.includeResolved,
    onToggleResolved: (next) => { state.setIncludeResolved(next); void state.rerender(); },
    ...(api.uploadPhoto === undefined ? {} : { uploadPhoto: api.uploadPhoto }),
    ...(member.role === "admin" && api.toggleIssueHold !== undefined ? { toggleHold: api.toggleIssueHold } : {}),
    ...(member.siteExecMap === undefined ? {} : { siteExecMap: member.siteExecMap }),
    ...(member.defaultGmPlanning === undefined ? {} : { defaultGm: member.defaultGmPlanning }),
  }, member.role === "admin" ? null : member.allowedSites, defaultSitesFor(member));
  if (member.role === "admin" && clientMessages.length > 0) nodes.push(clientMessagesCard(clientMessages));
  if (automationState !== null) nodes.push(siteComplianceStrip(automationState.compliance, (site) => selectSiteFilter(issuesCard, site)));
  nodes.push(issuesCard);
  if (member.role === "admin") appendAdminDrawers(nodes, members, whatsappState, automationState, clientMessages, auditLogs, api, state.rerender);
}

async function renderDashboardScreen(
  root: HTMLElement,
  api: SiteIssuesApi,
  member: MemberInfo,
  installTrigger: (() => Promise<boolean>) | null,
  onLogout: () => void,
  state: {
    readonly activeTab: "issues" | "progress";
    readonly pendingNotice: string | null;
    readonly includeResolved: boolean;
    readonly setTab: (tab: "issues" | "progress") => void;
    readonly setNotice: (notice: string | null) => void;
    readonly setIncludeResolved: (include: boolean) => void;
    readonly rerender: () => Promise<void>;
  },
): Promise<void> {
  const canEnter = member.role === "admin" || (member.role === "editor" && (member.allowedSites?.length ?? 0) > 0);
  const data = await fetchDashboardData(api, member.role === "admin", state.includeResolved);
  const header = renderHeader(member, data[0].as_on, onLogout, installTrigger);
  const nodes: HTMLElement[] = [header, buildModeTabs(state.activeTab, (tab) => { state.setTab(tab); void state.rerender(); })];
  const offlineBanner = offlineBannerNode(api, (notice) => { state.setNotice(notice); void state.rerender(); });
  if (offlineBanner !== null) nodes.push(offlineBanner);
  if (state.pendingNotice !== null) {
    nodes.push(el("div", { class: "toast-ok", role: "status", "data-toast": "save-ok" }, [state.pendingNotice]));
    state.setNotice(null);
  }
  if (state.activeTab === "progress") {
    await renderProgressNodes(nodes, api, member, canEnter, data[0].as_on, state);
  } else {
    renderIssuesWorkspace({ nodes, api, member, canEnter, data, state });
  }
  nodes.push(
    buildUnifiedMobileNav(root, state.activeTab, member.role === "admin", canEnter, (tab) => {
      state.setTab(tab);
      void state.rerender();
    }),
  );
  root.replaceChildren(...nodes);
}

export async function mountSiteIssuesApp(
  root: HTMLElement,
  api: SiteIssuesApi = createSiteIssuesApi(),
  onAccessLogout: () => void = () => window.location.assign("/cdn-cgi/access/logout"),
): Promise<void> {
  let activeTab: "issues" | "progress" = "issues";
  let pendingNotice: string | null = null;
  let includeResolved = false;
  let installTrigger: (() => Promise<boolean>) | null = null;
  registerVariqoPwa((trigger) => {
    installTrigger = trigger;
  });

  const render = async (): Promise<void> => {
    root.replaceChildren(el("p", { class: "state" }, ["Loading site issues..."]));
    let member: MemberInfo;
    try {
      member = await api.me();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await renderLoginScreen(root, api, render);
        return;
      }
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
      return;
    }
    try {
      const doLogout = (): void => {
        if (member.authMode === "access") {
          onAccessLogout();
          return;
        }
        void api.logout().then(() => render());
      };
      await renderDashboardScreen(root, api, member, installTrigger, doLogout, {
        activeTab,
        pendingNotice,
        includeResolved,
        setTab: (t) => { activeTab = t; },
        setNotice: (n) => { pendingNotice = n; },
        setIncludeResolved: (inc) => { includeResolved = inc; },
        rerender: render,
      });
    } catch (err) {
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      if (loadOfflineQueue().length > 0) {
        void flushOfflineQueue((entry) => api.save(entry)).then((res) => {
          if (res.flushed > 0) {
            pendingNotice = `Auto-synced ${res.flushed} offline issue(s)`;
            void render();
          }
        });
      }
    });
  }
  await render();
}

const target = document.getElementById("app");
if (target !== null) {
  void mountSiteIssuesApp(target);
}
