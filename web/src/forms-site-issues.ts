// Phone-first Daily Site Escalation Issues workspace:
// - 11:11 AM CEO & GM Queue Preview Strip (for Partner / ED / Projects / Rohit) + Hold/Release
// - Auto-growing Issue Composer + Show Resolved toggle + live search & priority chips
// - Universal file attachments + 1-click Variqo Orange PDF + 11-column Excel export
import type { PhotoUploadResult, SiteExecEntry } from "./client";
import { btn, el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, noData, rowButton, showMessage } from "./forms-common";
import { issueComposerBlock } from "./issue-composer";
import { buildVariqoIssuesPdfBytes, downloadVariqoIssuesPdf } from "./pdf-export";
import type { SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { exportWorkbookXlsx, variqoSheet, xc, type XlsxRowInput, type XlsxSheet } from "./xlsx-export";

export interface SiteIssuesActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly reload: (notice?: string) => void;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
  readonly toggleHold?: (entryId: string, clientHold: 0 | 1) => Promise<SiteIssueRow>;
  readonly includeResolved?: boolean;
  readonly onToggleResolved?: (include: boolean) => void;
  readonly exportXlsx?: (filename: string, sheets: readonly XlsxSheet[]) => void;
  readonly exportPdf?: (filename: string, bytes: Uint8Array) => void;
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
}

const CRIT_BADGE_CLASS: Readonly<Record<string, string>> = {
  High: "badge badge-high",
  Medium: "badge badge-med",
  Low: "badge badge-low",
};

const CEO_PDF_SCOPES: Readonly<Record<string, { readonly label: string; readonly sites: readonly string[]; readonly slug: string }>> = {
  ceo_pawan_saluja: { label: "CEO: Mr. Pawan Saluja", sites: ["SLB", "LBG", "SAB", "NAB"], slug: "Pawan_Saluja" },
  ceo_veerendra_singh: { label: "CEO: Mr. Veerendra Singh", sites: ["DBK", "VRK 11", "VRK 12"], slug: "Veerendra_Singh" },
  ceo_a_saravanan: { label: "CEO: Mr. A. Saravanan", sites: ["Jaipur Metro", "MP Ujjain"], slug: "A_Saravanan" },
};

function ageClassFor(days: number): string {
  if (days >= 30) return "age-pill age-urgent";
  if (days >= 14) return "age-pill age-warn";
  return "age-pill age-ok";
}

function shortActor(email: string | undefined): string {
  if (!email) return "-";
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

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
    xc(row.ceo_name),
    xc(row.gm_planning),
  ]);
  return variqoSheet("Escalation_Tracker", `Daily Site Escalation Issues (${list.as_on})`, headers, body, {
    colWidths: [4, 6, 18, 30, 14, 22, 12, 14, 32, 34, 22, 22],
    freezeCell: "D5",
  });
}

function buildIssueCell(row: SiteIssueRow, isAdmin: boolean): HTMLElement {
  const kids: HTMLElement[] = [el("div", { class: "issue-title" }, [row.issue])];
  if (row.impact !== "") {
    kids.push(el("div", { class: "issue-sub" }, [`Impact: ${row.impact}`]));
  }
  const metaRow: HTMLElement[] = [];
  if (isAdmin && row.resolved === 0) {
    const held = row.client_hold === 1;
    metaRow.push(
      el("span", { class: held ? "badge badge-held" : "badge badge-queued" }, [
        held ? "HELD (Skipped 11:11 AM)" : "Queued 11:11 AM",
      ]),
    );
  }
  if (row.photo_key) {
    const prefix = typeof window !== "undefined" && window.location.pathname.startsWith("/issues") ? "/api/issues" : "/api/v2";
    const label = row.attachment_name ? `File: ${row.attachment_name}` : "View Attachment";
    metaRow.push(el("a", { class: "photo-link-badge", href: `${prefix}/attachments/${row.photo_key}`, target: "_blank", rel: "noopener" }, [label]));
  }
  if (metaRow.length > 0) {
    kids.push(el("div", { class: "issue-meta-pills" }, metaRow));
  }
  return el("td", { class: "issue-cell", "data-label": "Issue" }, kids);
}

function buildRowActionCells(
  row: SiteIssueRow,
  opts: {
    readonly canHold: boolean;
    readonly onUpdate: (row: SiteIssueRow) => void;
    readonly onNoChange: (row: SiteIssueRow) => void;
    readonly onResolve: (row: SiteIssueRow) => void;
    readonly onToggleHold: (row: SiteIssueRow) => void;
  },
): HTMLElement {
  const actionCells = [rowButton("Update", "update-issue", () => opts.onUpdate(row))];
  if (row.resolved === 0) {
    actionCells.push(btn("btn btn-no-change", ["No Change"], () => opts.onNoChange(row), { "data-action": "confirm-no-change" }));
    if (opts.canHold) {
      const held = row.client_hold === 1;
      actionCells.push(
        btn(held ? "btn btn-release" : "btn btn-hold", [held ? "Include" : "Hold"], () => opts.onToggleHold(row), {
          "data-action": "toggle-hold",
          "data-held": held ? "1" : "0",
        }),
      );
    }
    actionCells.push(btn("btn btn-resolve", ["Resolve"], () => opts.onResolve(row), { "data-action": "resolve-issue" }));
  }
  return el("td", { class: "issue-actions", "data-label": "Actions" }, actionCells);
}

function priorityBadgeFor(row: SiteIssueRow): { readonly label: string; readonly cls: string } {
  if (row.resolved === 1) return { label: "CLOSED", cls: "badge badge-closed" };
  if (row.criticality === "High") return { label: "HIGH PRIORITY", cls: "badge badge-high" };
  if (row.criticality === "Medium") return { label: "MEDIUM PRIORITY", cls: "badge badge-med" };
  return { label: row.criticality || "Open", cls: CRIT_BADGE_CLASS[row.criticality] ?? "badge badge-open" };
}

function buildRows(
  rows: readonly SiteIssueRow[],
  opts: {
    readonly canEnter: boolean;
    readonly isAdmin: boolean;
    readonly canHold: boolean;
    readonly onUpdate: (row: SiteIssueRow) => void;
    readonly onNoChange: (row: SiteIssueRow) => void;
    readonly onResolve: (row: SiteIssueRow) => void;
    readonly onToggleHold: (row: SiteIssueRow) => void;
  },
): HTMLElement[] {
  return rows.map((row) => {
    const isResolved = row.resolved === 1;
    const badge = priorityBadgeFor(row);
    const statusText = isResolved ? `[Resolved] ${row.current_status}`.trim() : row.current_status || "Pending";
    const cells = [
      el("td", { "data-label": "Site" }, [el("span", { class: "site-pill" }, [row.site_name])]),
      buildIssueCell(row, opts.isAdmin),
      el("td", { "data-label": "Priority" }, [el("span", { class: badge.cls }, [badge.label])]),
      el("td", { "data-label": "Aging" }, [el("span", { class: isResolved ? "age-pill age-ok" : ageClassFor(row.aging_days) }, [isResolved ? "Closed" : `${row.aging_days} days`])]),
      el("td", { class: "num-cell", "data-label": "Start Date" }, [row.opened_on]),
      el("td", { "data-label": "Responsibility" }, [row.responsibility || "-"]),
      el("td", { "data-label": "Impact" }, [row.impact || "-"]),
      el("td", { "data-label": "Current Status" }, [statusText]),
      el("td", { "data-label": "CEO" }, [row.ceo_name || "-"]),
      el("td", { "data-label": "GM Planning" }, [row.gm_planning || "-"]),
      el("td", { "data-label": "Updated By" }, [el("span", { class: "user-pill", title: row.entered_by ?? "" }, [shortActor(row.entered_by)])]),
    ];
    if (opts.canEnter) {
      cells.push(buildRowActionCells(row, opts));
    }
    const trAttrs: Record<string, string> = {
      "data-entry": row.entry_id,
      "data-site": row.site_name,
      "data-resolved": String(row.resolved),
      "data-criticality": row.criticality || "Open",
      "data-held": row.client_hold === 1 ? "1" : "0",
    };
    if (isResolved) trAttrs["class"] = "is-resolved";
    return el("tr", trAttrs, cells);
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
        criticality: row.criticality || "High",
        impact: row.impact,
        current_status: row.current_status || "Still open — no change",
        ceo_name: row.ceo_name,
        gm_planning: row.gm_planning,
        resolved: 0,
        supersedes: row.entry_id,
      })
      .then(
        () => actions.reload(`Confirmed ${row.site_name} still open (today's compliance updated)`),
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
        ceo_name: row.ceo_name,
        gm_planning: row.gm_planning,
        resolved: 1,
        supersedes: row.entry_id,
      })
      .then(
        () => actions.reload(`Resolved issue on ${row.site_name}`),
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
        () => actions.reload(nextHold === 1 ? `Held ${row.site_name} issue from 11:11 AM client brief` : `Included ${row.site_name} issue in 11:11 AM client brief`),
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
      const hay = `${r.site_name} ${r.issue} ${r.current_status} ${r.responsibility} ${r.impact} ${r.ceo_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderKpiStrip(
  host: HTMLElement,
  visible: readonly SiteIssueRow[],
  activeCrit: string,
  onTapKpi: (kind: "open" | "high" | "aged" | "sites") => void,
): void {
  const highCount = visible.filter((r) => r.criticality === "High").length;
  const agedCount = visible.filter((r) => r.aging_days >= 14).length;
  const siteCount = new Set(visible.map((r) => r.site_name)).size;
  const cards: Array<readonly ["open" | "high" | "aged" | "sites", string, number, string]> = [
    ["open", "Open Issues", visible.length, "kpi-card"],
    ["high", "High Priority", highCount, activeCrit === "High" ? "kpi-card kpi-danger is-active" : "kpi-card kpi-danger"],
    ["aged", "Aged 14+ Days", agedCount, "kpi-card kpi-warn"],
    ["sites", "Active Sites", siteCount, "kpi-card"],
  ];
  host.replaceChildren(
    ...cards.map(([kind, label, val, cls]) =>
      btn(
        cls,
        [el("span", { class: "kpi-label" }, [label]), el("strong", { class: "kpi-value" }, [String(val)])],
        () => onTapKpi(kind),
        { "data-kpi": kind },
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
    { key: "all", label: "GM Planning (All Sites)", sites: null },
    ...Object.entries(CEO_PDF_SCOPES).map(([key, info]) => ({ key, label: info.label.replace("CEO: ", ""), sites: info.sites })),
  ];
  const buttons = items.map((item) => {
    const scoped = item.sites === null ? openRows : openRows.filter((r) => item.sites!.some((s) => s.toLowerCase() === r.site_name.trim().toLowerCase()));
    const ready = scoped.filter((r) => r.client_hold !== 1).length;
    const held = scoped.length - ready;
    const meta = held > 0 ? `${ready} ready · ${held} held` : `${ready} queued 11:11 AM`;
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
        el("strong", {}, ["11:11 AM Client Dispatch Preview (Tap a CEO to inspect exact outgoing brief)"]),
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
  scope: string,
  visibleRows: readonly SiteIssueRow[],
  siteFilterValue: string,
): { readonly filename: string; readonly bytes: Uint8Array } {
  const ceoScope = CEO_PDF_SCOPES[scope];
  if (ceoScope !== undefined) {
    const siteSet = new Set(ceoScope.sites.map((s) => s.toLowerCase()));
    const scopedRows = list.rows.filter((r) => r.resolved === 0 && r.client_hold !== 1 && siteSet.has(r.site_name.trim().toLowerCase()));
    return {
      filename: `Variqo_Escalation_Brief_${ceoScope.slug}_${list.as_on}.pdf`,
      bytes: buildVariqoIssuesPdfBytes({ title: "VARIQO - DAILY SITE ESCALATION BRIEF", scopeLabel: `${ceoScope.label} (${ceoScope.sites.join(", ")})`, asOn: list.as_on, rows: scopedRows, showCeoCol: false }),
    };
  }
  const isAllGm = scope === "gm_all";
  const rows = isAllGm ? list.rows.filter((r) => r.resolved === 0 && r.client_hold !== 1) : visibleRows;
  const scopeLabel = isAllGm ? "All Sites - Planning GM Roll-Up" : siteFilterValue ? `Site: ${siteFilterValue}` : "Filtered View";
  return {
    filename: `Variqo_Escalation_Brief_${list.as_on}.pdf`,
    bytes: buildVariqoIssuesPdfBytes({ title: "VARIQO - DAILY SITE ESCALATION BRIEF", scopeLabel, asOn: list.as_on, rows, showCeoCol: true }),
  };
}

function buildExportControls(
  list: SiteIssueList,
  allowedSites: readonly string[] | null,
  actions: SiteIssuesActions,
  getVisible: () => readonly SiteIssueRow[],
  getSiteFilter: () => string,
): HTMLElement[] {
  const exporterXlsx = actions.exportXlsx ?? exportWorkbookXlsx;
  const exporterPdf = actions.exportPdf ?? downloadVariqoIssuesPdf;
  const scopeSel =
    allowedSites === null
      ? sel({ name: "pdf_scope", "aria-label": "PDF Scope" }, [
          ["filtered", "Filtered view"],
          ["gm_all", "All Sites - Planning GM"],
          ["ceo_pawan_saluja", "CEO: Mr. Pawan Saluja"],
          ["ceo_veerendra_singh", "CEO: Mr. Veerendra Singh"],
          ["ceo_a_saravanan", "CEO: Mr. A. Saravanan"],
        ])
      : null;

  const pdfBtn = btn("btn btn-pdf", ["Download Variqo PDF"], () => {
    const payload = resolvePdfExport(list, scopeSel?.value ?? "filtered", getVisible(), getSiteFilter());
    exporterPdf(payload.filename, payload.bytes);
  }, { "data-action": "export-pdf" });
  const excelBtn = btn("btn", ["Export Excel (.xlsx)"], () => {
    exporterXlsx(`Site_Escalation_Tracker_${list.as_on}.xlsx`, [buildSiteIssuesExportSheet(list)]);
  });
  const out: HTMLElement[] = scopeSel !== null ? [field("PDF Scope", scopeSel), pdfBtn, excelBtn] : [pdfBtn, excelBtn];
  if (actions.onToggleResolved !== undefined) {
    const active = actions.includeResolved === true;
    out.push(
      btn(active ? "btn btn-main" : "btn", [active ? "Hide Resolved" : "Show Resolved"], () => actions.onToggleResolved?.(!active), {
        "data-action": "toggle-resolved",
      }),
    );
  }
  return out;
}

function buildSectionHeader(
  filterSelect: HTMLSelectElement,
  searchInput: HTMLInputElement,
  critNode: HTMLElement,
  countPill: HTMLElement,
  exportControls: readonly HTMLElement[],
  onNewIssue: (() => void) | null,
): HTMLElement {
  const filterBar = el("div", { class: "filter-bar" }, [field("Search", searchInput), field("Site filter", filterSelect), critNode]);
  const exportBar = el("div", { class: "export-bar" }, exportControls);
  const titleBtns: HTMLElement[] = [el("div", { class: "issues-title-meta" }, [el("h2", {}, ["Site Escalations"]), countPill])];
  if (onNewIssue !== null) {
    titleBtns.push(btn("btn btn-main", ["+ Add New Issue"], onNewIssue, { "data-action": "new-issue" }));
  }
  return el("div", { class: "issues-section-head" }, [el("div", { class: "issues-title-row" }, titleBtns), filterBar, exportBar]);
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
  return issueComposerBlock(
    list.as_on,
    {
      save: actions.save,
      onSaved: (verb) => actions.reload(verb === "added" ? "Saved — queued for 10:00 AM review & 11:11 AM brief" : "Issue update saved"),
      ...(actions.uploadPhoto === undefined ? {} : { uploadPhoto: actions.uploadPhoto }),
    },
    defaultSites,
    sites,
    owners,
    {
      isAdmin,
      ...(actions.siteExecMap === undefined ? {} : { siteExecMap: actions.siteExecMap }),
      ...(actions.defaultGm === undefined ? {} : { defaultGm: actions.defaultGm }),
    },
  );
}

export function siteIssuesCard(
  list: SiteIssueList,
  canEnter: boolean,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null = null,
  defaultSites: readonly string[] = allowedSites ?? [],
): HTMLElement {
  const isAdmin = allowedSites === null;
  const sites = allowedSites !== null ? [...allowedSites] : [...new Set(list.rows.map((r) => r.site_name))].sort();
  const filterOpts: readonly (readonly [string, string])[] =
    allowedSites !== null && sites.length === 1 ? [[sites[0] ?? "", sites[0] ?? ""]] : [["", "All assigned sites"], ...sites.map((s) => [s, s] as const)];
  const filterSelect = sel({ name: "site_filter", "aria-label": "Filter issues by site" }, filterOpts);
  const searchInput = el("input", { name: "issue_search", type: "search", placeholder: "Search issue, responsibility, status...", "aria-label": "Search issues" });
  const kpiHost = el("div", { class: "kpi-strip" });
  const tableHost = el("div", { class: "issues-table-wrap" });
  const editor = createIssuesEditor(list, canEnter, isAdmin, actions, defaultSites, sites);

  let critFilter = "";
  let ceoFilterSites: readonly string[] | null = null;
  let currentVisible: readonly SiteIssueRow[] = list.rows;
  const countPill = el("span", { class: "section-count-pill", "data-issue-count": "true" }, [`${list.rows.length}`]);
  const actionMsg = messageLine();
  const handleNoChange = makeNoChangeHandler(actions, actionMsg);
  const handleResolve = makeResolveHandler(actions, actionMsg);
  const handleHold = makeHoldHandler(actions, actionMsg);
  const critGroup = buildCritFilterGroup((c) => { critFilter = c; redraw(); });
  const queueStrip = isAdmin ? buildCeoQueueStrip(list.rows, (key, scopeSites) => { ceoFilterSites = scopeSites; queueStrip?.syncActive(key); redraw(); }) : null;
  const handleTapKpi = (kind: "open" | "high" | "aged" | "sites"): void => {
    if (kind === "high") critFilter = critFilter === "High" ? "" : "High";
    else if (kind === "open") { critFilter = ""; filterSelect.value = ""; searchInput.value = ""; ceoFilterSites = null; queueStrip?.syncActive("all"); }
    else { tableHost.scrollIntoView?.({ behavior: "smooth", block: "nearest" }); return; }
    critGroup.syncActive(critFilter);
    redraw();
  };
  const redraw = (): void => {
    currentVisible = filterRows(list.rows, filterSelect.value, critFilter, searchInput.value, ceoFilterSites);
    countPill.textContent = `${currentVisible.length} shown`;
    renderKpiStrip(kpiHost, currentVisible, critFilter, handleTapKpi);
    if (currentVisible.length === 0) { tableHost.replaceChildren(noData("No matching site issues.")); return; }
    const heads = ["Site", "Issue", "Criticality", "Aging", "Start Date", "Responsibility", "Impact", "Current Status", "CEOs", "Planning GM", "Updated By", ...(canEnter ? ["Actions"] : [])];
    tableHost.replaceChildren(entryTable("Daily site escalation issues", `Showing ${currentVisible.length} issue(s) as on ${list.as_on} — tap Update to revise status`, heads, buildRows(currentVisible, { canEnter, isAdmin, canHold: isAdmin && actions.toggleHold !== undefined, onUpdate: (r) => editor?.prefillUpdate(r), onNoChange: handleNoChange, onResolve: handleResolve, onToggleHold: handleHold })));
  };

  filterSelect.addEventListener("change", redraw);
  searchInput.addEventListener("input", redraw);
  const exportControls = buildExportControls(list, allowedSites, actions, () => currentVisible, () => filterSelect.value);
  const sectionHead = buildSectionHeader(filterSelect, searchInput, critGroup.node, countPill, exportControls, editor !== null ? () => editor.startNew(filterSelect.value) : null);
  redraw();

  const children: HTMLElement[] = [kpiHost];
  if (queueStrip !== null) children.push(queueStrip.node);
  if (editor !== null) children.push(editor.node);
  children.push(sectionHead, actionMsg, tableHost);
  return el("section", { class: "card form-card", "data-card": "site-issues" }, children);
}
