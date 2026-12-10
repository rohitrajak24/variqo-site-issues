// Phone-first Daily Site Escalation Issues workspace.
// - Site team: "checked today" lane bar, issues split into To check / Checked today, big one-tap actions.
// - Admin: KPI strip + 10:00 AM queue preview (main.ts lifts both into the Overview tab), filters, Hold/Include.
// - Issue composer sheet, attachments, Variqo PDF and 12-column Excel export.
import type { IssueAudience, IssuePdfSendResult, PhotoUploadResult, SiteExecEntry, SiteIssueApprovalRow } from "./client";
import { btn, el, sel } from "./dom";
import { haptic } from "./sheet-gesture";
import { errorText, field, hideMessage, messageLine, showMessage } from "./forms-common";
import { renderGroups, buildCheckinHeader, type CardOpts } from "./issue-cards";
import { issueComposerBlock } from "./issue-composer";
import { buildIssuePdfDispatchBar, buildSiteSubmitApprovalBar } from "./issue-dispatch-bar";
import { ICONS, svgIcon } from "./mobile-nav";
import { buildVariqoIssuesPdfBytes, downloadVariqoIssuesPdf } from "./pdf-export";
import type { SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { plural } from "./ui-format";
import { exportWorkbookXlsx, variqoSheet, xc, type XlsxRowInput, type XlsxSheet } from "./xlsx-export";

export interface SiteIssuesActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly reload: (notice?: string) => void;
  readonly deleteIssue?: (entryId: string) => Promise<unknown>;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
  readonly toggleHold?: (entryId: string, clientHold: 0 | 1) => Promise<SiteIssueRow>;
  readonly includeResolved?: boolean;
  readonly onToggleResolved?: (include: boolean) => void;
  readonly exportXlsx?: (filename: string, sheets: readonly XlsxSheet[]) => void;
  readonly exportPdf?: (filename: string, bytes: Uint8Array) => void;
  readonly isFinalApprover?: boolean;
  readonly issueApprovals?: readonly SiteIssueApprovalRow[];
  readonly onApprovePdf?: (siteName: string, decision: "approved" | "revoked" | "feedback", feedback?: string) => Promise<SiteIssueApprovalRow>;
  readonly onSendIssuePdf?: (siteName: string, audience: IssueAudience) => Promise<IssuePdfSendResult>;
  readonly onSubmitApproval?: (siteName: string) => Promise<IssuePdfSendResult>;
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
  readonly trackedSites?: readonly string[];
}

const CEO_PDF_SCOPES: Readonly<Record<string, { readonly label: string; readonly sites: readonly string[]; readonly slug: string }>> = {
  ceo_pawan_saluja: { label: "CEO: Mr. Pawan Saluja", sites: ["SLB", "LBG", "SAB", "NAB"], slug: "Pawan_Saluja" },
  ceo_veerendra_singh: { label: "CEO: Mr. Veerendra Singh", sites: ["DBK", "VRK 11", "VRK 12"], slug: "Veerendra_Singh" },
  ceo_a_saravanan: { label: "CEO: Mr. A. Saravanan", sites: ["Jaipur Metro", "MP Ujjain"], slug: "A_Saravanan" },
};

export { isCheckedToday } from "./issue-cards";

export function buildSiteIssuesExportSheet(list: SiteIssueList): XlsxSheet {
  const headers = [
    "#",
    "Site",
    "Issue",
    "Timeline",
    "Responsibility",
    "Aging",
    "Criticality",
    "Impact",
    "Current status",
    "Action required",
    "CEOs",
    "Planning GM",
  ] as const;
  const body: XlsxRowInput[] = list.rows.map((row, index) => [
    "",
    xc(index + 1, "vBodyC"),
    xc(row.site_name, "vBold"),
    xc(row.issue),
    xc(row.opened_on, "vDate"),
    xc(row.responsibility),
    xc(`${row.aging_days} days`, "vBodyC"),
    xc(row.criticality, row.criticality === "High" ? "vWarn" : "vBodyC"),
    xc(row.impact),
    xc(row.current_status),
    xc(row.action_required),
    xc(row.ceo_name),
    xc(row.gm_planning),
  ]);
  return variqoSheet("Escalation_Tracker", `Daily Site Escalation Issues (${list.as_on})`, headers, body, {
    colWidths: [4, 6, 18, 30, 14, 22, 12, 14, 32, 34, 30, 22, 22],
    freezeCell: "D5",
  });
}

function makeNoChangeHandler(actions: SiteIssuesActions, actionMsg: HTMLElement): (row: SiteIssueRow) => void {
  return (row: SiteIssueRow): void => {
    hideMessage(actionMsg);
    actions
      .save({
        site_name: row.site_name,
        issue: row.issue,
        timeline: row.timeline,
        responsibility: row.responsibility,
        opened_on: row.opened_on,
        criticality: row.criticality,
        impact: row.impact,
        current_status: row.current_status,
        action_required: row.action_required,
        ceo_name: row.ceo_name,
        gm_planning: row.gm_planning,
        resolved: 0,
        supersedes: row.entry_id,
      })
      .then(
        () => {
          haptic();
          actions.reload(`Checked: ${row.site_name} issue still open, no change`);
        },
        (err: unknown) => showMessage(actionMsg, errorText(err)),
      );
  };
}

function makeResolveHandler(actions: SiteIssuesActions, actionMsg: HTMLElement): (row: SiteIssueRow) => void {
  return (row: SiteIssueRow): void => {
    hideMessage(actionMsg);
    actions
      .save({
        site_name: row.site_name,
        issue: row.issue,
        timeline: row.timeline,
        responsibility: row.responsibility,
        opened_on: row.opened_on,
        criticality: row.criticality,
        impact: row.impact,
        current_status: row.current_status || "Resolved",
        action_required: row.action_required,
        ceo_name: row.ceo_name,
        gm_planning: row.gm_planning,
        resolved: 1,
        supersedes: row.entry_id,
      })
      .then(
        () => actions.reload(`Resolved: ${row.site_name} issue closed`),
        (err: unknown) => showMessage(actionMsg, errorText(err)),
      );
  };
}

function makeDeleteHandler(actions: SiteIssuesActions, actionMsg: HTMLElement): ((row: SiteIssueRow) => void) | undefined {
  if (actions.deleteIssue === undefined) return undefined;
  return (row: SiteIssueRow): void => {
    const ok = typeof window !== "undefined" && typeof window.confirm === "function"
      ? window.confirm(`Delete "${row.issue}" on ${row.site_name}?`)
      : true;
    if (!ok) return;
    hideMessage(actionMsg);
    actions
      .deleteIssue!(row.entry_id)
      .then(
        () => actions.reload(`Deleted: ${row.site_name} issue removed`),
        (err: unknown) => showMessage(actionMsg, errorText(err)),
      );
  };
}

function makeHoldHandler(actions: SiteIssuesActions, actionMsg: HTMLElement): (row: SiteIssueRow) => void {
  return (row: SiteIssueRow): void => {
    if (actions.toggleHold === undefined) return;
    hideMessage(actionMsg);
    const nextHold: 0 | 1 = row.client_hold === 1 ? 0 : 1;
    actions
      .toggleHold(row.entry_id, nextHold)
      .then(
        () => actions.reload(nextHold === 1 ? `Held ${row.site_name} issue from the 10:00 client brief` : `Included ${row.site_name} issue in the 10:00 client brief`),
        (err: unknown) => showMessage(actionMsg, errorText(err)),
      );
  };
}

function filterRows(
  rows: readonly SiteIssueRow[],
  selectedSite: string,
  selectedCrit: string,
  searchQuery: string,
  ceoFilterSites: readonly string[] | null,
): readonly SiteIssueRow[] {
  const q = searchQuery.trim().toLowerCase();
  const ceoSet = ceoFilterSites !== null ? new Set(ceoFilterSites.map((s) => s.toLowerCase())) : null;
  return rows.filter((r) => {
    if (ceoSet !== null && !ceoSet.has(r.site_name.trim().toLowerCase())) return false;
    if (selectedSite !== "" && r.site_name !== selectedSite) return false;
    if (selectedCrit !== "" && r.criticality !== selectedCrit) return false;
    if (q !== "") {
      const hay = `${r.site_name} ${r.issue} ${r.current_status} ${r.action_required} ${r.responsibility} ${r.impact} ${r.ceo_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

type KpiKind = "open" | "high" | "aged" | "sites";

function renderKpiStrip(host: HTMLElement, visible: readonly SiteIssueRow[], activeCrit: string, onTapKpi: (kind: KpiKind) => void): void {
  const open = visible.filter((r) => r.resolved === 0);
  const highCount = open.filter((r) => r.criticality === "High").length;
  const agedCount = open.filter((r) => r.aging_days >= 14).length;
  const siteCount = new Set(open.map((r) => r.site_name)).size;
  const cards: Array<readonly [KpiKind, string, number, string, string]> = [
    ["open", "Open issues", open.length, "info", ICONS.list],
    ["high", "High priority", highCount, "danger", ICONS.alert],
    ["aged", "Older than 14 days", agedCount, "warn", ICONS.clock],
    ["sites", "Sites with issues", siteCount, "violet", ICONS.pin],
  ];
  host.replaceChildren(
    ...cards.map(([kind, label, val, tone, icon]) =>
      btn(
        `kpi-card${kind === "high" && activeCrit === "High" ? " is-active" : ""}`,
        [
          el("span", { class: "kpi-icon", "aria-hidden": "true" }, [svgIcon(icon, 18)]),
          el("span", { class: "kpi-text" }, [el("strong", { class: "kpi-value" }, [String(val)]), el("span", { class: "kpi-label" }, [label])]),
        ],
        () => onTapKpi(kind),
        { "data-kpi": kind, ...(tone ? { "data-tone": tone } : {}) },
      ),
    ),
  );
}

function buildCeoQueueStrip(
  rows: readonly SiteIssueRow[],
  onPickScope: (scopeKey: string, sites: readonly string[] | null) => void,
): { readonly node: HTMLElement; readonly syncActive: (scopeKey: string) => void } {
  const openRows = rows.filter((r) => r.resolved === 0);
  const items: Array<{ readonly key: string; readonly label: string; readonly sites: readonly string[] | null }> = [
    { key: "all", label: "GM Planning, all sites", sites: null },
    ...Object.entries(CEO_PDF_SCOPES).map(([key, info]) => ({ key, label: info.label.replace("CEO: ", ""), sites: info.sites })),
  ];
  const buttons = items.map((item) => {
    const scoped = item.sites === null ? openRows : openRows.filter((r) => item.sites!.some((s) => s.toLowerCase() === r.site_name.trim().toLowerCase()));
    const ready = scoped.filter((r) => r.client_hold !== 1).length;
    const held = scoped.length - ready;
    const meta = held > 0 ? `${plural(ready, "issue")} going, ${held} held` : plural(ready, "issue");
    const button = btn(
      item.key === "all" ? "queue-chip is-active" : "queue-chip",
      [el("span", { class: "queue-name" }, [item.label]), el("span", { class: "queue-meta" }, [meta])],
      () => onPickScope(item.key, item.sites),
      { "data-ceo-queue": item.key },
    );
    return { key: item.key, button };
  });
  const syncActive = (scopeKey: string): void => {
    for (const b of buttons) b.button.classList.toggle("is-active", b.key === scopeKey);
  };
  return {
    node: el("div", { class: "ceo-queue-strip", "data-card": "ceo-queue-preview" }, [
      el("div", { class: "ceo-queue-head" }, [
        el("h3", {}, ["10:00 client brief"]),
        el("p", {}, ["Tap a recipient to see exactly which issues they will get."]),
      ]),
      el("div", { class: "ceo-queue-chips" }, buttons.map((b) => b.button)),
    ]),
    syncActive,
  };
}

function buildCritFilterGroup(onSelect: (crit: string) => void): { readonly node: HTMLElement; readonly syncActive: (crit: string) => void } {
  const buttons = (
    [
      ["", "All"],
      ["High", "High"],
      ["Medium", "Medium"],
    ] as const
  ).map(([val, label]) => {
    const node = btn(
      val === "" ? "filter-chip is-active" : "filter-chip",
      [label],
      () => {
        syncActive(val);
        onSelect(val);
      },
      { "data-crit-filter": val || "all" },
    );
    return { value: val, node };
  });
  const syncActive = (crit: string): void => {
    for (const b of buttons) b.node.classList.toggle("is-active", b.value === crit);
  };
  return {
    node: el("div", { class: "form-field" }, [
      el("span", {}, ["Priority"]),
      el("div", { class: "filter-chips", role: "group", "aria-label": "Filter by priority" }, buttons.map((b) => b.node)),
    ]),
    syncActive,
  };
}

function resolvePdfExport(
  list: SiteIssueList,
  selectedSite: string,
  sites: readonly string[],
  siteFilterValue: string,
  showCeoCol: boolean,
): { readonly filename: string; readonly bytes: Uint8Array } {
  const targetSite = (selectedSite || siteFilterValue || sites[0] || list.rows[0]?.site_name || "Site").trim();
  const siteLower = targetSite.toLowerCase();
  const siteRows = list.rows.filter((r) => r.client_hold !== 1 && r.site_name.trim().toLowerCase() === siteLower);
  const scopedRows = siteRows.filter((r) => r.resolved === 0);
  const closedCutoffMs = Date.parse(`${list.as_on}T23:59:59Z`) - 48 * 3600 * 1000;
  const closedRows = siteRows.filter((r) => {
    if (r.resolved !== 1) return false;
    const ts = Date.parse(r.entered_utc);
    return !Number.isFinite(ts) || !Number.isFinite(closedCutoffMs) || ts >= closedCutoffMs;
  });
  const slug = targetSite.replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "Site";
  return {
    filename: `Site_Issue_Sheet_${slug}_${list.as_on}.pdf`,
    bytes: buildVariqoIssuesPdfBytes({ scopeLabel: targetSite, asOn: list.as_on, rows: scopedRows, closedRows, showCeoCol }),
  };
}

function maybeBuildDispatchBar(
  allowedSites: readonly string[] | null,
  pdfSites: readonly string[],
  actions: SiteIssuesActions,
  targetSite: () => string,
  scopeSel: HTMLSelectElement | null,
): { readonly node: HTMLElement; readonly sync: () => void } | null {
  if (allowedSites !== null) {
    if (actions.onSubmitApproval === undefined) return null;
    const submitBar = buildSiteSubmitApprovalBar({
      sites: pdfSites,
      getTargetSite: targetSite,
      onPickSite: (site) => { if (scopeSel !== null) selectSiteOption(scopeSel, site); submitBar.sync(); },
      onSubmitApproval: actions.onSubmitApproval,
      onReload: actions.reload,
    });
    scopeSel?.addEventListener("change", () => submitBar.sync());
    return submitBar;
  }
  if (actions.onApprovePdf === undefined && actions.onSendIssuePdf === undefined && actions.onSubmitApproval === undefined && actions.isFinalApprover !== true) return null;
  const dispatchBar = buildIssuePdfDispatchBar({
    isFinalApprover: actions.isFinalApprover === true,
    approvals: actions.issueApprovals ?? [],
    sites: pdfSites,
    getTargetSite: targetSite,
    onPickSite: (site) => { if (scopeSel !== null) selectSiteOption(scopeSel, site); dispatchBar.sync(); },
    onReload: actions.reload,
    ...(actions.onApprovePdf === undefined ? {} : { onApprove: actions.onApprovePdf }),
    ...(actions.onSendIssuePdf === undefined ? {} : { onSend: actions.onSendIssuePdf }),
    ...(actions.onSubmitApproval === undefined ? {} : { onSubmitApproval: actions.onSubmitApproval }),
  });
  scopeSel?.addEventListener("change", () => dispatchBar.sync());
  return dispatchBar;
}

function buildExportControls(
  list: SiteIssueList,
  allowedSites: readonly string[] | null,
  sites: readonly string[],
  actions: SiteIssuesActions,
  getSiteFilter: () => string,
): {
  readonly controls: HTMLElement[];
  readonly scopeSel: HTMLSelectElement | null;
  readonly dispatchBar: { readonly node: HTMLElement; readonly sync: () => void } | null;
} {
  const exporterXlsx = actions.exportXlsx ?? exportWorkbookXlsx;
  const exporterPdf = actions.exportPdf ?? downloadVariqoIssuesPdf;
  const pdfSites = sites.length > 0 ? sites : [...new Set(list.rows.map((r) => r.site_name))];
  const scopeSel =
    pdfSites.length > 1
      ? sel({ name: "pdf_scope", "aria-label": "Site PDF" }, pdfSites.map((s) => [s, s] as const))
      : null;

  const targetSite = (): string => (scopeSel?.value || getSiteFilter() || pdfSites[0] || list.rows[0]?.site_name || "").trim();
  const pdfBtn = btn("btn btn-pdf", ["Download Site PDF"], () => {
    const payload = resolvePdfExport(list, scopeSel?.value ?? "", pdfSites, getSiteFilter(), allowedSites === null);
    exporterPdf(payload.filename, payload.bytes);
  }, { "data-action": "export-pdf" });
  const excelBtn = btn("btn", ["Download Excel"], () => {
    exporterXlsx(`Site_Escalation_Tracker_${list.as_on}.xlsx`, [buildSiteIssuesExportSheet(list)]);
  }, { "data-action": "export-xlsx" });
  const controls: HTMLElement[] = scopeSel !== null ? [field("PDF for", scopeSel), pdfBtn, excelBtn] : [pdfBtn, excelBtn];
  if (actions.onToggleResolved !== undefined) {
    const active = actions.includeResolved === true;
    controls.push(
      btn(active ? "btn is-on" : "btn", [active ? "Hide resolved" : "Show resolved"], () => actions.onToggleResolved?.(!active), {
        "data-action": "toggle-resolved",
        "aria-pressed": active ? "true" : "false",
      }),
    );
  }
  const dispatchBar = maybeBuildDispatchBar(allowedSites, pdfSites, actions, targetSite, scopeSel);
  return { controls, scopeSel, dispatchBar };
}

function buildSectionHeader(parts: {
  readonly isAdmin: boolean;
  readonly filterSelect: HTMLSelectElement;
  readonly showSiteFilter: boolean;
  readonly searchInput: HTMLInputElement;
  readonly critNode: HTMLElement;
  readonly countPill: HTMLElement;
  readonly exportControls: readonly HTMLElement[];
  readonly dispatchNode: HTMLElement | null;
  readonly onNewIssue: (() => void) | null;
}): HTMLElement {
  const siteField = field("Site", parts.filterSelect);
  if (!parts.showSiteFilter) siteField.hidden = true;
  const filterBar = el("div", { class: "filter-bar" }, [
    el("label", { class: "search-field" }, [el("span", { class: "sr-only" }, ["Search issues"]), parts.searchInput]),
    siteField,
    parts.critNode,
  ]);
  const exportBar = el("div", { class: "export-bar" }, parts.exportControls);
  const titleMetaKids: HTMLElement[] = [el("h2", {}, [parts.isAdmin ? "All issues" : "Your site issues"]), parts.countPill];
  if (parts.isAdmin) titleMetaKids.push(el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"]));
  const titleKids: HTMLElement[] = [el("div", { class: "issues-title-meta" }, titleMetaKids)];
  if (parts.isAdmin && parts.onNewIssue !== null) {
    titleKids.push(btn("btn btn-main btn-new", ["+ Log issue"], parts.onNewIssue, { "data-action": "new-issue" }));
  }
  const tools = el("details", { class: "list-tools" }, [
    el("summary", {}, ["Filter, search & download"]),
    filterBar,
    exportBar,
  ]);
  const headKids: HTMLElement[] = [el("div", { class: "issues-title-row" }, titleKids)];
  if (parts.dispatchNode !== null) headKids.push(parts.dispatchNode);
  headKids.push(tools);
  return el("div", { class: "issues-section-head" }, headKids);
}

function createIssuesEditor(
  list: SiteIssueList,
  canEnter: boolean,
  isAdmin: boolean,
  actions: SiteIssuesActions,
  defaultSites: readonly string[],
  sites: readonly string[],
): ReturnType<typeof issueComposerBlock> | null {
  if (!canEnter) return null;
  const owners = list.rows.map((r) => r.responsibility);
  const lastOwnerBySite = new Map<string, string>();
  for (const r of list.rows) {
    const key = r.site_name.trim().toLowerCase();
    if (r.responsibility.trim() !== "" && !lastOwnerBySite.has(key)) lastOwnerBySite.set(key, r.responsibility.trim());
  }
  return issueComposerBlock(
    list.as_on,
    {
      save: actions.save,
      onSaved: (verb) =>
        actions.reload(
          verb !== "added"
            ? "Update saved"
            : actions.isFinalApprover === true
              ? "Issue saved. Tap 'Approve & Send PDF' when ready."
              : "Issue saved. Tap 'Send for Approval' when ready to notify admins for Vinay Sir & Prasoon Sir approval.",
        ),
      ...(actions.uploadPhoto === undefined ? {} : { uploadPhoto: actions.uploadPhoto }),
    },
    defaultSites,
    sites,
    owners,
    {
      isAdmin,
      ownerForSite: (site) => lastOwnerBySite.get(site.trim().toLowerCase()) ?? "",
      ...(actions.siteExecMap === undefined ? {} : { siteExecMap: actions.siteExecMap }),
      ...(actions.defaultGm === undefined ? {} : { defaultGm: actions.defaultGm }),
    },
  );
}

function renderFilterNote(note: HTMLElement, parts: readonly string[], onClear: () => void): void {
  const bits = parts.filter((p) => p !== "");
  note.hidden = bits.length === 0;
  note.replaceChildren(
    el("span", {}, [`Showing ${bits.join(", ")}`]),
    btn("btn btn-ghost btn-compact", ["Clear"], onClear, { "data-action": "clear-filters" }),
  );
}

function buildCardOpts(
  asOn: string,
  canEnter: boolean,
  isAdmin: boolean,
  actions: SiteIssuesActions,
  actionMsg: HTMLElement,
  onUpdate: (row: SiteIssueRow) => void,
  onEdit?: (row: SiteIssueRow) => void,
): CardOpts {
  const onDelete = makeDeleteHandler(actions, actionMsg);
  return {
    asOn,
    canEnter,
    isAdmin,
    canHold: isAdmin && actions.toggleHold !== undefined,
    onUpdate,
    ...(onEdit === undefined ? {} : { onEdit }),
    onNoChange: makeNoChangeHandler(actions, actionMsg),
    onResolve: makeResolveHandler(actions, actionMsg),
    onToggleHold: makeHoldHandler(actions, actionMsg),
    ...(onDelete === undefined ? {} : { onDelete }),
  };
}

function collectAdminSites(rows: readonly SiteIssueRow[], trackedSites: readonly string[] | undefined): string[] {
  const byLower = new Map<string, string>();
  for (const name of [...(trackedSites ?? []), ...rows.map((r) => r.site_name)]) {
    const clean = name.trim();
    const key = clean.toLowerCase();
    if (clean !== "" && !byLower.has(key)) byLower.set(key, clean);
  }
  return [...byLower.values()].sort((a, b) => a.localeCompare(b));
}

function selectSiteOption(select: HTMLSelectElement, rawSite: string): void {
  const want = rawSite.trim().toLowerCase();
  const match = Array.from(select.options).find((o) => o.value.trim().toLowerCase() === want);
  select.value = match !== undefined ? match.value : rawSite;
}

function siteFilterOptions(sites: readonly string[], isAdmin: boolean): readonly (readonly [string, string])[] {
  if (!isAdmin && sites.length === 1) return [[sites[0] ?? "", sites[0] ?? ""]];
  return [["", isAdmin ? "All sites" : "All my sites"], ...sites.map((s) => [s, s] as const)];
}

function createFilterBarState(
  list: SiteIssueList,
  isAdmin: boolean,
  filterSelect: HTMLSelectElement,
  searchInput: HTMLInputElement,
  redraw: () => void,
) {
  let critFilter = "";
  let ceoFilterSites: readonly string[] | null = null;
  let ceoScopeLabel = "";
  const critGroup = buildCritFilterGroup((c) => { critFilter = c; redraw(); });
  const queueStrip = isAdmin
    ? buildCeoQueueStrip(list.rows, (key, scopeSites) => {
        [ceoFilterSites, ceoScopeLabel] = [scopeSites, scopeSites === null ? "" : (CEO_PDF_SCOPES[key]?.label.replace("CEO: ", "") ?? "")];
        queueStrip?.syncActive(key);
        redraw();
      })
    : null;
  const resetNonSite = (): void => {
    critFilter = "";
    searchInput.value = "";
    ceoFilterSites = null;
    ceoScopeLabel = "";
    queueStrip?.syncActive("all");
    critGroup.syncActive("");
  };
  const clearAll = (): void => {
    resetNonSite();
    filterSelect.value = filterSelect.options[0]?.value ?? "";
    redraw();
  };
  return {
    critGroup,
    queueStrip,
    resetNonSite,
    clearAll,
    crit: () => critFilter,
    ceoSites: () => ceoFilterSites,
    ceoLabel: () => ceoScopeLabel,
    toggleHigh: () => {
      critFilter = critFilter === "High" ? "" : "High";
      critGroup.syncActive(critFilter);
    },
  };
}

export function siteIssuesCard(
  list: SiteIssueList,
  canEnter: boolean,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null = null,
  defaultSites: readonly string[] = allowedSites ?? [],
): HTMLElement {
  const isAdmin = allowedSites === null;
  const sites = allowedSites !== null ? [...allowedSites] : collectAdminSites(list.rows, actions.trackedSites);
  const filterOpts = siteFilterOptions(sites, isAdmin);
  const filterSelect = sel({ name: "site_filter", "aria-label": "Filter issues by site" }, filterOpts);
  const searchInput = el("input", { name: "issue_search", type: "search", placeholder: "Search issue, responsibility, status", "aria-label": "Search issues", enterkeyhint: "search" });
  const kpiHost = el("div", { class: "kpi-strip", "data-kpi-strip": "true" });
  const listHost = el("div", { class: "issues-list-wrap" });
  const editor = createIssuesEditor(list, canEnter, isAdmin, actions, defaultSites, sites);

  let currentVisible: readonly SiteIssueRow[] = list.rows;
  const countPill = el("span", { class: "section-count-pill", "data-issue-count": "true" }, [`${list.rows.length}`]);
  const actionMsg = messageLine();
  const filterNote = el("div", { class: "filter-note", role: "status", hidden: "" });
  const cardOpts = buildCardOpts(
    list.as_on,
    canEnter,
    isAdmin,
    actions,
    actionMsg,
    (r) => editor?.prefillUpdate(r),
    editor !== null ? (r) => editor.prefillEdit(r) : undefined,
  );
  const f = createFilterBarState(list, isAdmin, filterSelect, searchInput, () => redraw());
  const redraw = (): void => {
    currentVisible = filterRows(list.rows, filterSelect.value, f.crit(), searchInput.value, f.ceoSites());
    countPill.textContent = currentVisible.length === list.rows.length ? `${list.rows.length}` : `${currentVisible.length} of ${list.rows.length}`;
    renderKpiStrip(kpiHost, currentVisible, f.crit(), (kind) => {
      if (kind === "high") { f.toggleHigh(); redraw(); }
      else if (kind === "open") f.clearAll();
      else listHost.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    renderGroups(listHost, currentVisible, isAdmin, cardOpts);
    const site = filterOpts.length > 1 ? filterSelect.value : "";
    renderFilterNote(filterNote, [f.ceoLabel() !== "" ? `${f.ceoLabel()}'s brief` : "", site, f.crit() !== "" ? `${f.crit()} priority` : "", searchInput.value.trim() !== "" ? `"${searchInput.value.trim()}"` : ""], f.clearAll);
  };

  const exp = buildExportControls(list, allowedSites, sites, actions, () => filterSelect.value);
  const syncSiteScope = (): void => {
    if (exp.scopeSel !== null && filterSelect.value !== "") selectSiteOption(exp.scopeSel, filterSelect.value);
    exp.dispatchBar?.sync();
  };
  filterSelect.addEventListener("change", () => { syncSiteScope(); redraw(); });
  searchInput.addEventListener("input", redraw);
  const onNewIssue = editor !== null ? (): void => editor.startNew(filterSelect.value) : null;
  const sectionHead = buildSectionHeader({ isAdmin, filterSelect, showSiteFilter: filterOpts.length > 1, searchInput, critNode: f.critGroup.node, countPill, exportControls: exp.controls, dispatchNode: exp.dispatchBar?.node ?? null, onNewIssue });
  redraw();

  const children: HTMLElement[] = [isAdmin ? kpiHost : buildCheckinHeader(list.rows, list.as_on, onNewIssue ?? undefined)];
  if (f.queueStrip !== null) children.push(f.queueStrip.node);
  if (editor !== null) children.push(editor.node);
  children.push(sectionHead, filterNote, actionMsg, listHost);
  const root = el("section", { class: "issues-workspace", "data-card": "site-issues" }, children);
  root.addEventListener("variqo:pick-site", (ev) => {
    const site = ev instanceof CustomEvent && typeof ev.detail === "string" ? ev.detail : "";
    f.resetNonSite();
    selectSiteOption(filterSelect, site);
    syncSiteScope();
    redraw();
  });
  return root;
}
