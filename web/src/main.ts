// Browser entrypoint: role-based workspace (site team "Today" check-in vs admin Overview), compact app bar,
// PWA install, offline queue, and admin tools grouped under one Admin tab.
import { adminMembersCard, auditLogCard, loginCard } from "./auth-views";
import { automationAdminCard, clientMessagesCard, clientRepliesPreview } from "./automation-view";
import { routeCard } from "./overview-home";
import { resetLedgerFilters, siteLedger, type LedgerActions } from "./site-ledger";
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
import { buildAdminHealthBanner } from "./health-banner";
import { ApiError, errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";
import { mobileBottomNav, tabLabel, type WorkspaceTab } from "./mobile-nav";
import { enqueueOfflineIssue, flushOfflineQueue, isOfflineNetworkError, loadOfflineQueue } from "./offline-queue";
import { dailyProgressSection } from "./progress-view";
import { registerVariqoPwa } from "./pwa";
import type { SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { longDay, plural } from "./ui-format";
import { whatsappAdminCard } from "./whatsapp-admin-view";

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => p !== "");
  if (parts.length === 0) return "V";
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? "V").toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function scopeLabelFor(member: MemberInfo): string {
  if (member.role === "admin") return "Admin, all sites";
  if (member.role === "manager") return "Manager (Read-Only), all sites";
  const sites = member.allowedSites ?? [];
  return sites.length > 0 ? sites.join(", ") : "No site assigned yet";
}

function renderHeader(
  member: MemberInfo,
  asOn: string,
  onLogout: () => void,
  installTrigger: (() => Promise<boolean>) | null,
): HTMLElement {
  const menuItems: HTMLElement[] = [
    el("div", { class: "account-id" }, [
      el("strong", {}, [member.name]),
      el("span", {}, [member.email]),
      el("span", { class: "account-scope" }, [scopeLabelFor(member)]),
    ]),
  ];
  if (installTrigger !== null) {
    menuItems.push(btn("menu-item", ["Install app on this phone"], () => void installTrigger(), { "data-action": "pwa-install" }));
  }
  const hasExecutiveView = member.role === "admin" || member.role === "manager";
  if (hasExecutiveView && typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    menuItems.push(el("a", { class: "menu-item btn-back", href: "/" }, ["Back to Variqo tools"]));
  }
  menuItems.push(btn("menu-item menu-danger", ["Sign out"], onLogout, { "data-action": "logout" }));
  const account = el("details", { class: "account-menu" }, [
    el("summary", { class: "avatar-btn", "aria-label": `Account: ${member.name}` }, [el("span", { class: "avatar-dot", "aria-hidden": "true" }, [initialsFor(member.name)])]),
    el("div", { class: "account-pop" }, menuItems),
  ]);
  const sub = member.role === "admin" ? "Client brief 10:00 AM" : hasExecutiveView ? "Read-only · all sites" : scopeLabelFor(member);
  return el("header", { class: "app-header" }, [
    el("div", { class: "brand-wrap" }, [
      el("img", { class: "brand-logo", src: "./icons/variqo-logo.png", alt: "Variqo", width: "100", height: "40" }),
      el("div", { class: "header-brand-text" }, [
        el("h1", {}, ["Site issues"]),
        el("span", { class: "header-sub" }, [el("time", { datetime: asOn }, [longDay(asOn)]), el("span", { class: "header-sep", "aria-hidden": "true" }), sub]),
      ]),
    ]),
    el("div", { class: "header-meta" }, [account]),
  ]);
}

function adminDrawer(key: string, title: string, countText: string, body: HTMLElement): HTMLElement {
  return el("details", { class: "admin-drawer", "data-drawer": key }, [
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

function buildAdminDrawers(
  isAdmin: boolean,
  members: readonly MemberInfo[],
  whatsappState: import("./client").WhatsappAdminState | null,
  automationState: AutomationState | null,
  clientMessages: readonly ClientWhatsappMessage[],
  auditLogs: readonly import("./client").AuditLogEntry[],
  api: SiteIssuesApi,
  render: () => Promise<void>,
): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  nodes.push(adminDrawer("replies", "Client replies (CEO and GM WhatsApp)", plural(clientMessages.length, "reply", "replies"), clientMessagesCard(clientMessages)));
  if (automationState !== null) {
    nodes.push(
      adminDrawer(
        "automation",
        "Daily schedule and PDF archive",
        plural(automationState.recent_dispatches.length, "dispatch", "dispatches"),
        automationAdminCard(automationState, {
          ...(isAdmin ? { runJob: async (job) => { await api.runAutomationJob?.(job); } } : {}),
          reload: () => render(),
        }),
      ),
    );
  }
  nodes.push(
    adminDrawer(
      "team",
      "Team, WhatsApp numbers and sites",
      plural(members.length, "person", "people"),
      adminMembersCard(members, isAdmin ? async (input) => { await api.saveMember(input); await render(); } : null),
    ),
  );
  if (whatsappState !== null) {
    nodes.push(
      adminDrawer(
        "whatsapp",
        "WhatsApp routing and delivery log",
        `${plural(whatsappState.channels.length, "CEO")}, ${plural(whatsappState.recent_events.length, "event")}`,
        whatsappAdminCard(whatsappState, {
          ...(isAdmin ? { saveChannel: (input) => api.saveWhatsappChannel(input).then(() => undefined), sendTest: (channelKey) => api.sendWhatsappTest(channelKey) } : {}),
          reload: () => render(),
        }),
      ),
    );
  }
  nodes.push(adminDrawer("audit", "Who changed what", plural(auditLogs.length, "entry", "entries"), auditLogCard(auditLogs)));
  return nodes;
}

function defaultSitesFor(member: MemberInfo): readonly string[] {
  return member.assignedSites ?? member.allowedSites ?? [];
}

const optStr = (v: string | undefined, fb = ""): string => v ?? fb;

function offlineDraftRow(entry: SiteIssueInput, count: number, asOn: string, email: string): SiteIssueRow {
  return {
    entry_id: `OFFLINE-${count}`,
    issue_key: `OFFLINE-${count}`,
    site_name: entry.site_name,
    issue: entry.issue,
    timeline: entry.timeline ?? asOn,
    responsibility: optStr(entry.responsibility),
    opened_on: optStr(entry.opened_on, asOn),
    criticality: entry.criticality ?? "",
    impact: optStr(entry.impact),
    current_status: optStr(entry.current_status),
    action_required: optStr(entry.action_required),
    ceo_name: optStr(entry.ceo_name),
    gm_planning: optStr(entry.gm_planning),
    resolved: entry.resolved ?? 0,
    supersedes: entry.supersedes ?? null,
    entered_by: email,
    entered_utc: new Date().toISOString(),
    photo_key: optStr(entry.photo_key),
    client_hold: entry.client_hold ?? 0,
    attachment_name: optStr(entry.attachment_name),
    attachment_mime: optStr(entry.attachment_mime),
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
      onQueued(`No signal. Saved on this phone (${count} waiting) and will send when you're back online.`);
      return offlineDraftRow(entry, count, asOn, member.email);
    }
  };
}

function offlineBannerNode(api: SiteIssuesApi, onSynced: (notice: string) => void): HTMLElement | null {
  const queued = loadOfflineQueue();
  if (queued.length === 0) return null;
  const syncBtn = btn("btn btn-main btn-compact", ["Send now"], () => {
    syncBtn.disabled = true;
    void flushOfflineQueue((entry) => api.save(entry)).then((res) => {
      onSynced(res.flushed > 0 ? `Sent ${plural(res.flushed, "saved issue")}` : "Still offline. Your issues stay saved on this phone.");
    });
  }, { "data-action": "sync-offline" });
  return el("div", { class: "offline-banner", "data-offline-banner": "true", role: "status" }, [
    el("span", {}, [`${plural(queued.length, "issue")} saved on this phone, waiting for signal.`]),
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
    isAdmin ? (api.listIssueApprovals?.().then((r) => r.approvals).catch(() => []) ?? Promise.resolve([])) : Promise.resolve([]),
  ]);
}

function tabsFor(isAdmin: boolean): readonly WorkspaceTab[] {
  return isAdmin ? ["overview", "issues", "progress", "admin"] : ["issues", "progress"];
}

function buildModeTabs(
  tabs: readonly WorkspaceTab[],
  activeTab: WorkspaceTab,
  isAdmin: boolean,
  onSelect: (tab: WorkspaceTab) => void,
): { readonly node: HTMLElement; readonly setActive: (tab: WorkspaceTab) => void } {
  const buttons = tabs.map((tab) => ({
    tab,
    button: btn("mode-tab", [tabLabel(tab, isAdmin)], () => onSelect(tab), { role: "tab", "data-mode-tab": tab }),
  }));
  const setActive = (active: WorkspaceTab): void => {
    for (const b of buttons) {
      b.button.classList.toggle("is-active", b.tab === active);
      b.button.setAttribute("aria-selected", String(b.tab === active));
    }
  };
  setActive(activeTab);
  return { node: el("div", { class: "mode-tabs", role: "tablist", "aria-label": "Workspace" }, buttons.map((b) => b.button)), setActive };
}

async function renderProgressNodes(
  api: SiteIssuesApi,
  member: MemberInfo,
  canEnter: boolean,
  asOn: string,
  state: DashState,
): Promise<HTMLElement> {
  const progList: ProgressList = await (api.listProgress?.().catch(() => ({ as_on: asOn, rows: [] })) ?? Promise.resolve({ as_on: asOn, rows: [] }));
  return dailyProgressSection(progList, canEnter, member.role === "admin", defaultSitesFor(member), {
    save: (input) => api.saveProgress!(input),
    reload: (notice) => { state.setNotice(notice ?? null); void state.rerender(); },
    isFinalApprover: member.isFinalApprover === true,
    selectedSite: state.selectedProgressSite || state.selectedSite,
    onSiteChange: state.setSelectedProgressSite,
    ...(api.sendProgressWhatsapp === undefined ? {} : { sendWhatsapp: api.sendProgressWhatsapp }),
    ...(api.reviewProgress === undefined ? {} : { reviewProgress: api.reviewProgress }),
    ...(api.deleteProgress === undefined ? {} : { deleteProgress: api.deleteProgress }),
    ...(member.siteExecMap === undefined ? {} : { siteExecMap: member.siteExecMap }),
    ...(member.defaultGmPlanning === undefined ? {} : { defaultGm: member.defaultGmPlanning }),
  });
}

function buildOverviewPanel(parts: {
  readonly list: SiteIssueList;
  readonly automationState: AutomationState | null;
  readonly issuesCard: HTMLElement;
  readonly clientMessages: readonly ClientWhatsappMessage[];
  readonly ledgerActions: LedgerActions;
  readonly onShowIssues: () => void;
  readonly onSeeAllReplies: () => void;
}): HTMLElement {
  const totals = parts.issuesCard.querySelector("[data-kpi-strip]");
  const tracked = parts.automationState?.compliance.sites.map((s) => s.site_name) ?? [];
  let heroNode: HTMLElement | null = null;
  const syncStationHighlight = (site: string): void => {
    const key = site.trim().toLowerCase();
    for (const btnEl of heroNode?.querySelectorAll<HTMLElement>("button[data-compliance-site]") ?? []) {
      const hit = key !== "" && (btnEl.dataset["complianceSite"] ?? "").trim().toLowerCase() === key;
      btnEl.classList.toggle("is-selected", hit);
      btnEl.setAttribute("aria-pressed", String(hit));
    }
  };
  const ledger = siteLedger(parts.list, tracked, { ...parts.ledgerActions, onSiteChange: syncStationHighlight });
  heroNode = routeCard(parts.list, parts.automationState, totals instanceof HTMLElement ? totals : null, ledger.showSite);
  syncStationHighlight(ledger.currentSite());
  const queue = parts.issuesCard.querySelector('[data-card="ceo-queue-preview"]');
  const replies = clientRepliesPreview(parts.clientMessages, 3, parts.onSeeAllReplies);
  const secondary = el("div", { class: "overview-secondary-grid" }, [...(queue instanceof HTMLElement ? [queue] : []), replies]);
  const unifiedBoard = el("div", { class: "overview-unified-board", "data-card": "overview-board" }, [
    heroNode,
    ledger.node,
  ]);
  const kids: HTMLElement[] = [unifiedBoard, secondary];
  const panel = el("div", { class: "overview-home" }, kids);
  panel.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest("[data-kpi], [data-ceo-queue]") : null;
    if (target !== null) parts.onShowIssues();
  });
  return panel;
}

/** Open an issue from the Overview: filter Issues to its site, then scroll to the card and flash it. */
function focusEntry(card: HTMLElement, row: SiteIssueRow): void {
  card.dispatchEvent(new CustomEvent("variqo:pick-site", { detail: row.site_name }));
  const target = Array.from(card.querySelectorAll<HTMLElement>("[data-entry]")).find((n) => n.dataset["entry"] === row.entry_id);
  if (target === undefined) return;
  target.scrollIntoView?.({ behavior: "smooth", block: "center" });
  target.classList.add("is-flash");
  window.setTimeout(() => target.classList.remove("is-flash"), 1800);
}

interface DashState {
  readonly activeTab: WorkspaceTab;
  readonly pendingNotice: string | null;
  readonly includeResolved: boolean;
  readonly selectedSite: string;
  readonly selectedDispatchSite: string;
  readonly selectedProgressSite: string;
  readonly setTab: (tab: WorkspaceTab) => void;
  readonly setNotice: (notice: string | null) => void;
  readonly setIncludeResolved: (include: boolean) => void;
  readonly setSelectedSite: (site: string) => void;
  readonly setSelectedDispatchSite: (site: string) => void;
  readonly setSelectedProgressSite: (site: string) => void;
  readonly rerender: () => Promise<void>;
}

function noticeNode(text: string): HTMLElement {
  const node = el("div", { class: "toast-ok", role: "status", "data-toast": "save-ok" }, [text]);
  if (typeof window !== "undefined") window.setTimeout(() => node.classList.add("is-leaving"), 5000);
  return node;
}

interface TabController {
  readonly panelFor: (tab: WorkspaceTab, kids: readonly HTMLElement[]) => HTMLElement;
  readonly showTab: (tab: WorkspaceTab) => void;
  readonly current: () => WorkspaceTab;
  readonly attach: (modeTabs: { readonly setActive: (tab: WorkspaceTab) => void }, nav: HTMLElement) => void;
}

/** Overview, Issues and Admin share one render and switch instantly; Progress loads its own data. */
function createTabController(startTab: WorkspaceTab, isAdmin: boolean, state: DashState): TabController {
  let current = startTab;
  const panels = new Map<WorkspaceTab, HTMLElement>();
  let modeTabs: { readonly setActive: (tab: WorkspaceTab) => void } | null = null;
  let nav: HTMLElement | null = null;
  const syncNav = (tab: WorkspaceTab): void => {
    for (const b of Array.from(nav?.querySelectorAll<HTMLButtonElement>("button[data-mnav]") ?? [])) {
      const on = b.dataset["mnav"] === tab;
      b.classList.toggle("is-active", on);
      if (b.dataset["mnav"] !== "log") b.setAttribute("aria-current", on ? "page" : "false");
    }
  };
  return {
    panelFor: (tab, kids) => {
      const p = el("div", { class: "tab-panel", role: "tabpanel", "data-panel": tab, "aria-label": tabLabel(tab, isAdmin) }, kids);
      p.hidden = tab !== startTab;
      panels.set(tab, p);
      return p;
    },
    showTab: (tab) => {
      if (tab === current) return;
      state.setTab(tab);
      if (tab === "progress" || current === "progress") {
        void state.rerender();
        return;
      }
      current = tab;
      for (const [key, p] of panels) p.hidden = key !== tab;
      modeTabs?.setActive(tab);
      syncNav(tab);
      if (typeof window !== "undefined") window.scrollTo?.({ top: 0, behavior: "smooth" });
    },
    current: () => current,
    attach: (tabs, navNode) => {
      modeTabs = tabs;
      nav = navNode;
    },
  };
}

function optionalIssueActions(
  api: SiteIssuesApi,
  member: MemberInfo,
  canEnter: boolean,
  hasExecutiveView: boolean,
  trackedSites?: readonly string[],
): Partial<import("./forms-site-issues").SiteIssuesActions> {
  const isAdmin = member.role === "admin";
  const adminOnly = isAdmin
    ? {
        ...(api.approveIssuePdf === undefined ? {} : { onApprovePdf: api.approveIssuePdf }),
        ...(api.sendIssuePdf === undefined ? {} : { onSendIssuePdf: api.sendIssuePdf }),
        ...(api.toggleIssueHold === undefined ? {} : { toggleHold: api.toggleIssueHold }),
      }
    : {};
  const writeOnly = canEnter
    ? {
        ...(api.submitIssueForApproval === undefined ? {} : { onSubmitApproval: api.submitIssueForApproval }),
        ...(api.uploadPhoto === undefined ? {} : { uploadPhoto: api.uploadPhoto }),
        ...(api.deleteIssue === undefined ? {} : { deleteIssue: api.deleteIssue }),
      }
    : {};
  return {
    ...adminOnly,
    ...writeOnly,
    ...(member.siteExecMap === undefined ? {} : { siteExecMap: member.siteExecMap }),
    ...(member.defaultGmPlanning === undefined ? {} : { defaultGm: member.defaultGmPlanning }),
    ...(hasExecutiveView && trackedSites !== undefined ? { trackedSites } : {}),
  };
}

function buildIssuesCardFor(
  api: SiteIssuesApi,
  member: MemberInfo,
  list: SiteIssueList,
  canEnter: boolean,
  hasExecutiveView: boolean,
  state: DashState,
  trackedSites?: readonly string[],
  issueApprovals?: readonly import("./client").SiteIssueApprovalRow[],
): HTMLElement {
  let offlineOverride: string | null = null;
  return siteIssuesCard(list, canEnter, {
    save: saveWithOfflineFallback(api, list.as_on, member, (m) => { offlineOverride = m; }),
    reload: (notice) => { state.setNotice(offlineOverride ?? notice ?? null); offlineOverride = null; void state.rerender(); },
    includeResolved: state.includeResolved,
    selectedSite: state.selectedSite,
    onSiteChange: state.setSelectedSite,
    selectedDispatchSite: state.selectedDispatchSite,
    onDispatchSiteChange: state.setSelectedDispatchSite,
    onToggleResolved: (next) => { state.setIncludeResolved(next); void state.rerender(); },
    isFinalApprover: member.isFinalApprover === true,
    ...(issueApprovals === undefined ? {} : { issueApprovals }),
    ...optionalIssueActions(api, member, canEnter, hasExecutiveView, trackedSites),
  }, hasExecutiveView ? null : member.allowedSites, defaultSitesFor(member));
}

function buildAdminPanels(
  tabs: TabController,
  api: SiteIssuesApi,
  member: MemberInfo,
  card: HTMLElement,
  data: Awaited<ReturnType<typeof fetchDashboardData>>,
  state: DashState,
): HTMLElement[] {
  const isAdmin = member.role === "admin";
  const [list, members, whatsappState, auditLogs, automationState, clientMessages] = data;
  const drawers = buildAdminDrawers(isAdmin, members, whatsappState, automationState, clientMessages, auditLogs, api, state.rerender);
  const adminPanel = tabs.panelFor("admin", [el("div", { class: "admin-list" }, drawers)]);
  const openDrawer = (key: string): void => {
    tabs.showTab("admin");
    const d = adminPanel.querySelector(`[data-drawer="${key}"]`);
    if (d instanceof HTMLDetailsElement) {
      d.open = true;
      d.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  };
  const overview = buildOverviewPanel({
    list,
    automationState,
    issuesCard: card,
    clientMessages,
    ledgerActions: {
      readOnly: !isAdmin,
      save: saveWithOfflineFallback(api, list.as_on, member, () => {}),
      reload: (notice) => { state.setNotice(notice ?? null); void state.rerender(); },
      onOpen: (row) => {
        tabs.showTab("issues");
        focusEntry(card, row);
      },
      ...(isAdmin ? { onLogIssue: () => { tabs.showTab("issues"); (card.querySelector('button[data-action="new-issue"], button[data-action="open-composer"]') as HTMLButtonElement | null)?.click(); } } : {}),
      ...(isAdmin && api.deleteIssue !== undefined ? { deleteIssue: api.deleteIssue } : {}),
      ...(member.siteExecMap === undefined ? {} : { siteExecMap: member.siteExecMap }),
      ...(member.defaultGmPlanning === undefined ? {} : { defaultGm: member.defaultGmPlanning }),
    },
    onShowIssues: () => tabs.showTab("issues"),
    onSeeAllReplies: () => openDrawer("replies"),
  });
  const healthBanner = isAdmin
    ? buildAdminHealthBanner({ auditLogs, whatsappState, automationState, onOpenDrawer: openDrawer })
    : null;
  return [tabs.panelFor("overview", [...(healthBanner === null ? [] : [healthBanner]), overview]), tabs.panelFor("issues", [card]), adminPanel];
}

async function renderDashboardScreen(
  root: HTMLElement,
  api: SiteIssuesApi,
  member: MemberInfo,
  installTrigger: (() => Promise<boolean>) | null,
  onLogout: () => void,
  state: DashState,
): Promise<void> {
  const isAdmin = member.role === "admin";
  const hasExecutiveView = isAdmin || member.role === "manager";
  const canEnter = isAdmin || (member.role === "editor" && (member.allowedSites?.length ?? 0) > 0);
  const tabList = tabsFor(hasExecutiveView);
  const startTab: WorkspaceTab = tabList.includes(state.activeTab) ? state.activeTab : (tabList[0] ?? "issues");
  const data = await fetchDashboardData(api, hasExecutiveView, state.includeResolved);
  const list = data[0];
  const tabs = createTabController(startTab, hasExecutiveView, state);

  const modeTabs = buildModeTabs(tabList, startTab, hasExecutiveView, tabs.showTab);
  const nodes: HTMLElement[] = [renderHeader(member, list.as_on, onLogout, installTrigger), modeTabs.node];
  const offlineBanner = offlineBannerNode(api, (notice) => { state.setNotice(notice); void state.rerender(); });
  if (offlineBanner !== null) nodes.push(offlineBanner);
  if (state.pendingNotice !== null) {
    nodes.push(noticeNode(state.pendingNotice));
    state.setNotice(null);
  }

  if (startTab === "progress") {
    nodes.push(tabs.panelFor("progress", [await renderProgressNodes(api, member, canEnter, list.as_on, state)]));
  } else {
    const trackedSites = data[4]?.compliance.sites.map((s) => s.site_name);
    const card = buildIssuesCardFor(api, member, list, canEnter, hasExecutiveView, state, trackedSites, data[6]);
    nodes.push(...(hasExecutiveView ? buildAdminPanels(tabs, api, member, card, data, state) : [tabs.panelFor("issues", [card])]));
  }

  const nav = mobileBottomNav({
    activeTab: startTab,
    isAdmin: hasExecutiveView,
    canEnter,
    onTab: tabs.showTab,
    onOpenComposer: () => {
      if (tabs.current() === "progress") {
        (root.querySelector('button[data-action="open-progress-form"]') as HTMLButtonElement | null)?.click();
        return;
      }
      tabs.showTab("issues");
      (root.querySelector('button[data-action="new-issue"], button[data-action="open-composer"]') as HTMLButtonElement | null)?.click();
    },
  });
  tabs.attach(modeTabs, nav);
  nodes.push(nav);
  root.replaceChildren(...nodes);
}

function createAppStore(rerender: () => Promise<void>) {
  let activeTab: WorkspaceTab | null = null;
  let pendingNotice: string | null = null;
  let includeResolved = false;
  let selectedSite = "";
  let selectedDispatchSite = "";
  let selectedProgressSite = "";
  return {
    resetSites: () => { selectedSite = ""; selectedDispatchSite = ""; selectedProgressSite = ""; resetLedgerFilters(); },
    setPendingNotice: (n: string | null) => { pendingNotice = n; },
    dashState: (hasExecutiveView: boolean): DashState => ({
      activeTab: activeTab ?? (hasExecutiveView ? "overview" : "issues"),
      pendingNotice, includeResolved, selectedSite, selectedDispatchSite, selectedProgressSite,
      setTab: (t) => { activeTab = t; }, setNotice: (n) => { pendingNotice = n; }, setIncludeResolved: (inc) => { includeResolved = inc; },
      setSelectedSite: (s) => { selectedSite = s; }, setSelectedDispatchSite: (s) => { selectedDispatchSite = s; }, setSelectedProgressSite: (s) => { selectedProgressSite = s; },
      rerender,
    }),
  };
}

export async function mountSiteIssuesApp(
  root: HTMLElement,
  api: SiteIssuesApi = createSiteIssuesApi(),
  onAccessLogout: () => void = () => window.location.assign("/cdn-cgi/access/logout"),
): Promise<void> {
  let installTrigger: (() => Promise<boolean>) | null = null;
  registerVariqoPwa((trigger) => { installTrigger = trigger; });
  const store = createAppStore(() => render());

  const render = async (): Promise<void> => {
    if (root.childElementCount === 0 || root.querySelector(".app-header") === null) {
      root.replaceChildren(el("p", { class: "state state-loading" }, ["Loading your issues…"]));
    } else {
      root.classList.add("is-refreshing");
    }
    let member: MemberInfo;
    try { member = await api.me(); } catch (err) {
      root.classList.remove("is-refreshing");
      if (err instanceof ApiError && err.status === 401) { await renderLoginScreen(root, api, render); return; }
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
      return;
    }
    try {
      const doLogout = (): void => {
        store.resetSites();
        if (member.authMode === "access") { onAccessLogout(); return; }
        void api.logout().then(() => render());
      };
      await renderDashboardScreen(root, api, member, installTrigger, doLogout, store.dashState(member.role === "admin" || member.role === "manager"));
    } catch (err) {
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
    } finally {
      root.classList.remove("is-refreshing");
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      if (loadOfflineQueue().length > 0) {
        void flushOfflineQueue((entry) => api.save(entry)).then((res) => {
          if (res.flushed > 0) { store.setPendingNotice(`Back online. Sent ${plural(res.flushed, "saved issue")}.`); void render(); }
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
