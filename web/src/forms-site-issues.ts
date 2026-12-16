// Phone-first Daily Site Escalation Issues workspace.
// - Site team: "checked today" lane bar, issues split into To check / Checked today, big one-tap actions.
// - Admin: KPI strip + 10:00 AM queue preview (main.ts lifts both into the Overview tab), filters, Hold/Include.
// - Issue composer sheet, attachments, Variqo PDF and 12-column Excel export.
import type { IssueAudience, IssuePdfSendResult, PhotoUploadResult, SiteExecEntry, SiteIssueApprovalRow } from "./client";
import { btn, el, sel } from "./dom";
import { haptic } from "./sheet-gesture";
import { errorText, hideMessage, messageLine, showMessage } from "./forms-common";
import {
  buildAgedChip,
  buildCeoQueueStrip,
  buildCheckinHeader,
  buildCritFilterGroup,
  buildIssuesSectionHeader,
  buildIssuesSiteChips,
  CEO_PDF_SCOPES,
  renderGroups,
  renderKpiStrip,
  type CardOpts,
  type KpiKind,
} from "./issue-cards";
import { issueComposerBlock } from "./issue-composer";
import { buildIssuePdfDispatchBar, buildSiteSubmitApprovalBar } from "./issue-dispatch-bar";
import { buildVariqoIssuesPdfBytes, downloadVariqoIssuesPdf } from "./pdf-export";
import type { SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { AGED_DAYS } from "./triage";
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
  readonly onApprovePdf?: (siteName: string, decision: "approved" | "revoked" | "feedback", feedback?: string, audience?: IssueAudience) => Promise<SiteIssueApprovalRow>;
  readonly onSendIssuePdf?: (siteName: string, audience: IssueAudience) => Promise<IssuePdfSendResult>;
  readonly onSubmitApproval?: (siteName: string) => Promise<IssuePdfSendResult>;
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
  readonly trackedSites?: readonly string[];
  readonly selectedSite?: string;
  readonly onSiteChange?: (site: string) => void;
  readonly selectedDispatchSite?: string;
  readonly onDispatchSiteChange?: (site: string) => void;
}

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
  agedOnly: boolean,
  searchQuery: string,
  ceoFilterSites: readonly string[] | null,
): readonly SiteIssueRow[] {
  const q = searchQuery.trim().toLowerCase();
  const siteKey = selectedSite.trim().toLowerCase();
  const critKey = selectedCrit.trim().toLowerCase();
  const ceoSet = ceoFilterSites !== null ? new Set(ceoFilterSites.map((s) => s.trim().toLowerCase())) : null;
  return rows.filter((r) => {
    if (ceoSet !== null && !ceoSet.has(r.site_name.trim().toLowerCase())) return false;
    if (siteKey !== "" && r.site_name.trim().toLowerCase() !== siteKey) return false;
    if (critKey !== "" && r.criticality.trim().toLowerCase() !== critKey) return false;
    if (agedOnly && (r.resolved !== 0 || r.aging_days < AGED_DAYS)) return false;
    if (q !== "") {
      const hay = `${r.site_name} ${r.issue} ${r.current_status} ${r.action_required} ${r.responsibility} ${r.impact} ${r.ceo_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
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

function orderPdfSites(rows: readonly SiteIssueRow[], sites: readonly string[]): string[] {
  const openSet = new Set(rows.filter((r) => r.resolved === 0).map((r) => r.site_name.trim().toLowerCase()));
  const base = sites.length > 0 ? [...sites] : [...new Set(rows.map((r) => r.site_name))];
  return base.sort((a, b) => Number(openSet.has(b.trim().toLowerCase())) - Number(openSet.has(a.trim().toLowerCase())) || a.localeCompare(b));
}

function maybeBuildDispatchBar(
  allowedSites: readonly string[] | null,
  pdfSites: readonly string[],
  actions: SiteIssuesActions,
  targetSite: () => string,
  onPickSite: (site: string) => void,
  onDownloadPdf: (site: string) => void,
): { readonly node: HTMLElement; readonly sync: () => void } | null {
  if (allowedSites !== null) {
    if (actions.onSubmitApproval === undefined) return null;
    const submitBar = buildSiteSubmitApprovalBar({
      sites: pdfSites,
      getTargetSite: targetSite,
      onPickSite: (site) => { onPickSite(site); submitBar.sync(); },
      onSubmitApproval: actions.onSubmitApproval,
      onDownloadPdf,
      onReload: actions.reload,
    });
    return submitBar;
  }
  if (actions.onApprovePdf === undefined && actions.onSendIssuePdf === undefined && actions.onSubmitApproval === undefined && actions.isFinalApprover !== true) return null;
  const dispatchBar = buildIssuePdfDispatchBar({
    isFinalApprover: actions.isFinalApprover === true,
    approvals: actions.issueApprovals ?? [],
    sites: pdfSites,
    getTargetSite: targetSite,
    onPickSite: (site) => { onPickSite(site); dispatchBar.sync(); },
    onDownloadPdf,
    onReload: actions.reload,
    ...(actions.onApprovePdf === undefined ? {} : { onApprove: actions.onApprovePdf }),
    ...(actions.onSendIssuePdf === undefined ? {} : { onSend: actions.onSendIssuePdf }),
    ...(actions.onSubmitApproval === undefined ? {} : { onSubmitApproval: actions.onSubmitApproval }),
  });
  return dispatchBar;
}

function resolveInitialDispatchSite(
  filterVal: string,
  savedDispatch: string | undefined,
  pdfSites: readonly string[],
  fallbackSite: string,
): string {
  const cleanFilter = filterVal.trim();
  if (cleanFilter !== "") return cleanFilter;
  const saved = (savedDispatch ?? "").trim();
  const matched = saved !== "" ? pdfSites.find((s) => s.trim().toLowerCase() === saved.toLowerCase()) : undefined;
  return matched ?? pdfSites[0] ?? fallbackSite;
}

function buildExportControls(
  list: SiteIssueList,
  allowedSites: readonly string[] | null,
  sites: readonly string[],
  actions: SiteIssuesActions,
  getSiteFilter: () => string,
): {
  readonly controls: HTMLElement[];
  readonly syncDispatchSite: (site: string) => void;
  readonly downloadForSite: (site: string) => void;
  readonly dispatchBar: { readonly node: HTMLElement; readonly sync: () => void } | null;
} {
  const exporterXlsx = actions.exportXlsx ?? exportWorkbookXlsx;
  const exporterPdf = actions.exportPdf ?? downloadVariqoIssuesPdf;
  const pdfSites = orderPdfSites(list.rows, sites);
  let pickedPdfSite = resolveInitialDispatchSite(getSiteFilter(), actions.selectedDispatchSite, pdfSites, list.rows[0]?.site_name ?? "");
  const targetSite = (): string => (pickedPdfSite || getSiteFilter() || pdfSites[0] || list.rows[0]?.site_name || "").trim();
  const downloadForSite = (site: string): void => {
    const payload = resolvePdfExport(list, site, pdfSites, getSiteFilter(), allowedSites === null);
    exporterPdf(payload.filename, payload.bytes);
  };
  const dispatchBar = maybeBuildDispatchBar(
    allowedSites,
    pdfSites,
    actions,
    targetSite,
    (s) => { pickedPdfSite = s; actions.onDispatchSiteChange?.(s); },
    downloadForSite,
  );
  const controls: HTMLElement[] = [];
  if (dispatchBar === null) {
    controls.push(btn("btn btn-util btn-pdf-inline", ["Download PDF"], () => downloadForSite(targetSite()), { "data-action": "export-pdf" }));
  }
  controls.push(
    btn("btn btn-util", ["Excel"], () => {
      exporterXlsx(`Site_Escalation_Tracker_${list.as_on}.xlsx`, [buildSiteIssuesExportSheet(list)]);
    }, { "data-action": "export-xlsx" }),
  );
  if (actions.onToggleResolved !== undefined) {
    const active = actions.includeResolved === true;
    controls.push(
      btn(active ? "btn btn-util is-on" : "btn btn-util", [active ? "Hide resolved" : "Show resolved"], () => actions.onToggleResolved?.(!active), {
        "data-action": "toggle-resolved",
        "aria-pressed": active ? "true" : "false",
      }),
    );
  }
  const syncDispatchSite = (site: string): void => {
    const clean = site.trim();
    if (clean !== "") {
      pickedPdfSite = clean;
      actions.onDispatchSiteChange?.(clean);
    }
    dispatchBar?.sync();
  };
  return { controls, syncDispatchSite, downloadForSite, dispatchBar };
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
              : "Issue saved. Tap 'Send for Approval' when ready to notify admins for Vinay Sir, Prasoon Sir & Prince Sir approval.",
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

function buildCardOpts(parts: {
  readonly asOn: string;
  readonly canEnter: boolean;
  readonly isAdmin: boolean;
  readonly actions: SiteIssuesActions;
  readonly actionMsg: HTMLElement;
  readonly cb: ReturnType<typeof editorCallbacks>;
  readonly onDownloadSitePdf?: (site: string) => void;
}): CardOpts {
  const onDelete = makeDeleteHandler(parts.actions, parts.actionMsg);
  return {
    asOn: parts.asOn,
    canEnter: parts.canEnter,
    isAdmin: parts.isAdmin,
    canHold: parts.isAdmin && parts.actions.toggleHold !== undefined,
    onUpdate: parts.cb.onUpdate,
    ...(parts.cb.onEdit === undefined ? {} : { onEdit: parts.cb.onEdit }),
    ...(parts.cb.onAddForSite === undefined ? {} : { onAddForSite: parts.cb.onAddForSite }),
    ...(parts.onDownloadSitePdf === undefined ? {} : { onDownloadSitePdf: parts.onDownloadSitePdf }),
    onNoChange: makeNoChangeHandler(parts.actions, parts.actionMsg),
    onResolve: makeResolveHandler(parts.actions, parts.actionMsg),
    onToggleHold: makeHoldHandler(parts.actions, parts.actionMsg),
    ...(onDelete === undefined ? {} : { onDelete }),
  };
}

function collectAdminSites(rows: readonly SiteIssueRow[], trackedSites: readonly string[] | undefined, selectedSite = ""): string[] {
  const byLower = new Map<string, string>();
  for (const name of [...(trackedSites ?? []), ...rows.map((r) => r.site_name), selectedSite]) {
    const clean = name.trim();
    const key = clean.toLowerCase();
    if (clean !== "" && !byLower.has(key)) byLower.set(key, clean);
  }
  return [...byLower.values()].sort((a, b) => a.localeCompare(b));
}

function selectSiteOption(select: HTMLSelectElement, rawSite: string): void {
  const want = rawSite.trim().toLowerCase();
  const match = Array.from(select.options).find((o) => o.value.trim().toLowerCase() === want);
  if (match !== undefined) select.value = match.value;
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
  onSiteCleared?: () => void,
) {
  let critFilter = "";
  let agedOnly = false;
  let ceoFilterSites: readonly string[] | null = null;
  let ceoScopeLabel = "";
  const critGroup = buildCritFilterGroup((c) => { critFilter = c; redraw(); });
  const agedChip = buildAgedChip(list.rows, () => agedOnly, () => { agedOnly = !agedOnly; agedChip.sync(); redraw(); });
  const queueStrip = isAdmin
    ? buildCeoQueueStrip(list.rows, (key, scopeSites) => {
        [ceoFilterSites, ceoScopeLabel] = [scopeSites, scopeSites === null ? "" : (CEO_PDF_SCOPES[key]?.label.replace("CEO: ", "") ?? "")];
        queueStrip?.syncActive(key);
        redraw();
      })
    : null;
  const resetNonSite = (): void => {
    critFilter = "";
    agedOnly = false;
    searchInput.value = "";
    ceoFilterSites = null;
    ceoScopeLabel = "";
    queueStrip?.syncActive("all");
    critGroup.syncActive("");
    agedChip.sync();
  };
  const clearAll = (): void => {
    resetNonSite();
    filterSelect.value = filterSelect.options[0]?.value ?? "";
    onSiteCleared?.();
    redraw();
  };
  return {
    critGroup,
    agedChip,
    queueStrip,
    resetNonSite,
    clearAll,
    crit: () => critFilter,
    aged: () => agedOnly,
    ceoSites: () => ceoFilterSites,
    ceoLabel: () => ceoScopeLabel,
    toggleHigh: () => {
      critFilter = critFilter === "High" ? "" : "High";
      critGroup.syncActive(critFilter);
    },
    toggleAged: () => {
      agedOnly = !agedOnly;
      agedChip.sync();
    },
  };
}

function activeFilterLabels(
  ceoLabel: string,
  site: string,
  crit: string,
  aged: boolean,
  query: string,
): string[] {
  return [
    ceoLabel !== "" ? `${ceoLabel}'s brief` : "",
    site,
    crit !== "" ? `${crit} priority` : "",
    aged ? `Aging ${AGED_DAYS}+ days` : "",
    query.trim() !== "" ? `"${query.trim()}"` : "",
  ];
}

function handleKpiTap(
  kind: KpiKind,
  f: ReturnType<typeof createFilterBarState>,
  redraw: () => void,
  listHost: HTMLElement,
): void {
  if (kind === "high") { f.toggleHigh(); redraw(); return; }
  if (kind === "aged") { f.toggleAged(); redraw(); return; }
  if (kind === "open") { f.clearAll(); return; }
  listHost.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function editorCallbacks(editor: ReturnType<typeof createIssuesEditor>) {
  if (editor === null) {
    return {
      onUpdate: (): void => {},
      onEdit: undefined,
      onAddForSite: undefined,
      onNewIssue: (): (() => void) | null => null,
    };
  }
  return {
    onUpdate: (r: SiteIssueRow): void => editor.prefillUpdate(r),
    onEdit: (r: SiteIssueRow): void => editor.prefillEdit(r),
    onAddForSite: (site: string): void => editor.startNew(site),
    onNewIssue: (getSite: () => string): (() => void) => () => editor.startNew(getSite()),
  };
}

function bindPickSiteEvent(
  root: HTMLElement,
  filterSelect: HTMLSelectElement,
  resetNonSite: () => void,
  onSiteChanged: () => void,
  redraw: () => void,
): void {
  root.addEventListener("variqo:pick-site", (ev) => {
    resetNonSite();
    const detail = ev instanceof CustomEvent && typeof ev.detail === "string" ? ev.detail : "";
    selectSiteOption(filterSelect, detail);
    onSiteChanged();
    redraw();
  });
}

function syncSiteFilterSelect(select: HTMLSelectElement, rawSite: string | undefined): void {
  const initialSite = (rawSite ?? "").trim();
  if (initialSite !== "") selectSiteOption(select, initialSite);
}

export function siteIssuesCard(
  list: SiteIssueList,
  canEnter: boolean,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null = null,
  defaultSites: readonly string[] = allowedSites ?? [],
): HTMLElement {
  const isAdmin = allowedSites === null;
  const initialSite = (actions.selectedSite ?? "").trim();
  const sites = isAdmin ? collectAdminSites(list.rows, actions.trackedSites, initialSite) : [...allowedSites];
  const filterOpts = siteFilterOptions(sites, isAdmin);
  const showSiteFilter = filterOpts.length > 1;
  const filterSelect = sel({ name: "site_filter", "aria-label": "Filter issues by site" }, filterOpts);
  syncSiteFilterSelect(filterSelect, initialSite);
  const searchInput = el("input", { class: "lsearch", name: "issue_search", type: "search", placeholder: "Search issue, action, owner or status", "aria-label": "Search issues", enterkeyhint: "search" });
  const kpiHost = el("div", { class: "kpi-strip", "data-kpi-strip": "true" });
  const listHost = el("div", { class: "issues-list-wrap" });
  const editor = createIssuesEditor(list, canEnter, isAdmin, actions, defaultSites, sites);
  const cb = editorCallbacks(editor);

  const countPill = el("span", { class: "section-count-pill", "data-issue-count": "true" }, [`${list.rows.length}`]);
  const actionMsg = messageLine();
  const filterNote = el("div", { class: "filter-note", role: "status", hidden: "" });
  const exp = buildExportControls(list, allowedSites, sites, actions, () => filterSelect.value);
  const cardOpts = buildCardOpts({ asOn: list.as_on, canEnter, isAdmin, actions, actionMsg, cb, onDownloadSitePdf: exp.downloadForSite });
  const onSiteChanged = (): void => { actions.onSiteChange?.(filterSelect.value); exp.syncDispatchSite(filterSelect.value); };
  const f = createFilterBarState(list, isAdmin, filterSelect, searchInput, () => redraw(), onSiteChanged);
  const siteChips = showSiteFilter
    ? buildIssuesSiteChips(list.rows, sites, () => filterSelect.value, (site) => { selectSiteOption(filterSelect, site); onSiteChanged(); redraw(); })
    : null;
  const redraw = (): void => {
    siteChips?.sync();
    const visible = filterRows(list.rows, filterSelect.value, f.crit(), f.aged(), searchInput.value, f.ceoSites());
    countPill.textContent = visible.length === list.rows.length ? `${list.rows.length}` : `${visible.length} of ${list.rows.length}`;
    renderKpiStrip(kpiHost, visible, f.crit(), f.aged(), (kind) => handleKpiTap(kind, f, redraw, listHost));
    renderGroups(listHost, visible, isAdmin, cardOpts);
    renderFilterNote(filterNote, activeFilterLabels(f.ceoLabel(), showSiteFilter ? filterSelect.value : "", f.crit(), f.aged(), searchInput.value), f.clearAll);
  };

  filterSelect.addEventListener("change", () => { onSiteChanged(); redraw(); });
  searchInput.addEventListener("input", redraw);
  const onNewIssue = cb.onNewIssue(() => filterSelect.value);
  const sectionHead = buildIssuesSectionHeader({ isAdmin, filterSelect, showSiteFilter, searchInput, critNode: f.critGroup.node, agedNode: f.agedChip.node, siteChipsNode: siteChips?.node ?? null, countPill, exportControls: exp.controls, dispatchNode: exp.dispatchBar?.node ?? null, onNewIssue });
  redraw();

  const lead = isAdmin ? kpiHost : buildCheckinHeader(list.rows, list.as_on, onNewIssue ?? undefined);
  const extras = [f.queueStrip?.node, editor?.node].filter((n): n is HTMLElement => n !== undefined);
  const root = el("section", { class: "issues-workspace", "data-card": "site-issues" }, [lead, ...extras, sectionHead, filterNote, actionMsg, listHost]);
  bindPickSiteEvent(root, filterSelect, f.resetNonSite, onSiteChanged, redraw);
  return root;
}
