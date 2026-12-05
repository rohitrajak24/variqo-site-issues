// Beautified, phone-first Daily Site Escalation Issues workspace:
// - Top KPI strip (Open, High Priority, Aged 14+ Days, Active Sites)
// - Fast Issue Composer above the table (1-tap Criticality pills, Timeline chips, Site->CEO auto-fill)
// - Live search + Site dropdown + Criticality filter chips + 1-tap Update & Resolve
// - 1-click Variqo-Format Executive PDF export + 11-column Excel (.xlsx) export
import type { PhotoUploadResult } from "./client";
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
  readonly exportXlsx?: (filename: string, sheets: readonly XlsxSheet[]) => void;
  readonly exportPdf?: (filename: string, bytes: Uint8Array) => void;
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

function buildIssueCell(row: SiteIssueRow): HTMLElement {
  const kids: HTMLElement[] = [el("div", { class: "issue-title" }, [row.issue])];
  if (row.impact !== "") {
    kids.push(el("div", { class: "issue-sub" }, [`Impact: ${row.impact}`]));
  }
  if (row.photo_key) {
    const prefix = typeof window !== "undefined" && window.location.pathname.startsWith("/issues") ? "/api/issues" : "/api/v2";
    kids.push(el("a", { class: "photo-link-badge", href: `${prefix}/photos/${row.photo_key}`, target: "_blank", rel: "noopener" }, ["View Photo"]));
  }
  return el("td", { class: "issue-cell", "data-label": "Issue" }, kids);
}

function buildRows(
  rows: readonly SiteIssueRow[],
  canEnter: boolean,
  onUpdate: (row: SiteIssueRow) => void,
  onResolve: (row: SiteIssueRow) => void,
): HTMLElement[] {
  return rows.map((row) => {
    const critLabel = row.criticality === "" ? "Open" : row.criticality;
    const critClass = CRIT_BADGE_CLASS[row.criticality] ?? "badge badge-open";
    const statusText = row.resolved === 1 ? `[Resolved] ${row.current_status}`.trim() : row.current_status || "Pending";
    const cells = [
      el("td", { "data-label": "Site" }, [el("span", { class: "site-pill" }, [row.site_name])]),
      buildIssueCell(row),
      el("td", { "data-label": "Priority" }, [el("span", { class: critClass }, [critLabel])]),
      el("td", { "data-label": "Aging" }, [el("span", { class: ageClassFor(row.aging_days) }, [`${row.aging_days} days`])]),
      el("td", { class: "num-cell", "data-label": "Timeline" }, [row.opened_on]),
      el("td", { "data-label": "Responsibility" }, [row.responsibility || "-"]),
      el("td", { "data-label": "Impact" }, [row.impact || "-"]),
      el("td", { "data-label": "Status" }, [statusText]),
      el("td", { "data-label": "CEO" }, [row.ceo_name || "-"]),
      el("td", { "data-label": "GM Planning" }, [row.gm_planning || "-"]),
      el("td", { "data-label": "Updated By" }, [el("span", { class: "user-pill", title: row.entered_by ?? "" }, [shortActor(row.entered_by)])]),
    ];
    if (canEnter) {
      const updateBtn = rowButton("Update", "update-issue", () => onUpdate(row));
      const actionCells = [updateBtn];
      if (row.resolved === 0) {
        const resolveBtn = btn("btn btn-resolve", ["Resolve"], () => onResolve(row), { "data-action": "resolve-issue" });
        actionCells.push(resolveBtn);
      }
      cells.push(el("td", { class: "issue-actions", "data-label": "Actions" }, actionCells));
    }
    return el("tr", { "data-entry": row.entry_id, "data-site": row.site_name }, cells);
  });
}

function makeResolveHandler(
  actions: SiteIssuesActions,
  actionMsg: HTMLElement,
): (row: SiteIssueRow) => void {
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

function filterRows(
  rows: readonly SiteIssueRow[],
  selectedSite: string,
  selectedCrit: string,
  searchQuery: string,
): readonly SiteIssueRow[] {
  const q = searchQuery.trim().toLowerCase();
  return rows.filter((r) => {
    if (selectedSite !== "" && r.site_name !== selectedSite) return false;
    if (selectedCrit !== "" && r.criticality !== selectedCrit) return false;
    if (q !== "") {
      const hay = `${r.site_name} ${r.issue} ${r.current_status} ${r.responsibility} ${r.impact} ${r.ceo_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderKpiStrip(host: HTMLElement, visible: readonly SiteIssueRow[]): void {
  const highCount = visible.filter((r) => r.criticality === "High").length;
  const agedCount = visible.filter((r) => r.aging_days >= 14).length;
  const siteCount = new Set(visible.map((r) => r.site_name)).size;
  const cards: Array<readonly [string, number, string]> = [
    ["Open Issues", visible.length, "kpi-card"],
    ["High Priority", highCount, "kpi-card kpi-danger"],
    ["Aged 14+ Days", agedCount, "kpi-card kpi-warn"],
    ["Active Sites", siteCount, "kpi-card"],
  ];
  host.replaceChildren(
    ...cards.map(([label, val, cls]) =>
      el("div", { class: cls }, [el("span", { class: "kpi-label" }, [label]), el("strong", { class: "kpi-value" }, [String(val)])]),
    ),
  );
}

function renderSiteIssueTable(
  host: HTMLElement,
  visible: readonly SiteIssueRow[],
  asOn: string,
  canEnter: boolean,
  onUpdate: (row: SiteIssueRow) => void,
  onResolve: (row: SiteIssueRow) => void,
): void {
  if (visible.length === 0) {
    host.replaceChildren(noData("No matching open site issues."));
    return;
  }
  const heads = [
    "Site",
    "Issue",
    "Criticality",
    "Aging",
    "Timeline",
    "Responsibility",
    "Impact",
    "Current status",
    "CEOs",
    "Planning GM",
    "Updated By",
    ...(canEnter ? ["Actions"] : []),
  ];
  host.replaceChildren(
    entryTable(
      "Daily site escalation issues",
      `Showing ${visible.length} open issue(s) as on ${asOn} — tap Update to revise status or + Add New Issue to log another`,
      heads,
      buildRows(visible, canEnter, onUpdate, onResolve),
    ),
  );
}

function buildCritFilterGroup(onSelect: (crit: string) => void): HTMLElement {
  let active = "";
  const buttons: Array<{ readonly value: string; readonly node: HTMLButtonElement }> = (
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
        active = val;
        for (const b of buttons) b.node.classList.toggle("is-active", b.value === active);
        onSelect(active);
      },
      { "data-crit-filter": val || "all" },
    );
    return { value: val, node };
  });
  return el("div", { class: "form-field" }, [
    el("span", {}, ["Priority"]),
    el("div", { class: "filter-chips", role: "group", "aria-label": "Filter by priority" }, buttons.map((b) => b.node)),
  ]);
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
    const scopedRows = list.rows.filter((r) => siteSet.has(r.site_name.trim().toLowerCase()));
    return {
      filename: `Variqo_Escalation_Brief_${ceoScope.slug}_${list.as_on}.pdf`,
      bytes: buildVariqoIssuesPdfBytes({
        title: "VARIQO - DAILY SITE ESCALATION BRIEF",
        scopeLabel: `${ceoScope.label} (${ceoScope.sites.join(", ")})`,
        asOn: list.as_on,
        rows: scopedRows,
        showCeoCol: false,
      }),
    };
  }
  const isAllGm = scope === "gm_all";
  const rows = isAllGm ? list.rows : visibleRows;
  const scopeLabel = isAllGm ? "All Sites - Planning GM Roll-Up" : siteFilterValue ? `Site: ${siteFilterValue}` : "Filtered View";
  return {
    filename: `Variqo_Escalation_Brief_${list.as_on}.pdf`,
    bytes: buildVariqoIssuesPdfBytes({
      title: "VARIQO - DAILY SITE ESCALATION BRIEF",
      scopeLabel,
      asOn: list.as_on,
      rows,
      showCeoCol: true,
    }),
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

  const pdfBtn = btn(
    "btn btn-pdf",
    ["Download Variqo PDF"],
    () => {
      const payload = resolvePdfExport(list, scopeSel?.value ?? "filtered", getVisible(), getSiteFilter());
      exporterPdf(payload.filename, payload.bytes);
    },
    { "data-action": "export-pdf" },
  );
  const excelBtn = btn("btn", ["Export Excel (.xlsx)"], () => {
    exporterXlsx(`Site_Escalation_Tracker_${list.as_on}.xlsx`, [buildSiteIssuesExportSheet(list)]);
  });
  return scopeSel !== null ? [field("PDF Scope", scopeSel), pdfBtn, excelBtn] : [pdfBtn, excelBtn];
}

export function siteIssuesCard(
  list: SiteIssueList,
  canEnter: boolean,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null = null,
  defaultSites: readonly string[] = allowedSites ?? [],
): HTMLElement {
  const sites =
    allowedSites !== null ? [...allowedSites] : [...new Set(list.rows.map((r) => r.site_name))].sort();
  const filterOpts: readonly (readonly [string, string])[] =
    allowedSites !== null && sites.length === 1
      ? [[sites[0] ?? "", sites[0] ?? ""]]
      : [["", "All assigned sites"], ...sites.map((s) => [s, s] as const)];
  const filterSelect = sel({ name: "site_filter", "aria-label": "Filter issues by site" }, filterOpts);
  const searchInput = el("input", {
    name: "issue_search",
    type: "search",
    placeholder: "Search issue, owner, status...",
    "aria-label": "Search issues",
  });

  const kpiHost = el("div", { class: "kpi-strip" });
  const tableHost = el("div", { class: "issues-table-wrap" });
  const owners = list.rows.map((r) => r.responsibility);
  const editor = canEnter
    ? issueComposerBlock(
        list.as_on,
        {
          save: actions.save,
          onSaved: (verb) => actions.reload(verb === "added" ? "New issue logged and queued for CEO alert" : "Issue update saved"),
          ...(actions.uploadPhoto === undefined ? {} : { uploadPhoto: actions.uploadPhoto }),
        },
        defaultSites,
        sites,
        owners,
      )
    : null;

  let critFilter = "";
  let currentVisible: readonly SiteIssueRow[] = list.rows;
  const actionMsg = messageLine();
  const handleResolve = makeResolveHandler(actions, actionMsg);
  const redraw = (): void => {
    currentVisible = filterRows(list.rows, filterSelect.value, critFilter, searchInput.value);
    renderKpiStrip(kpiHost, currentVisible);
    renderSiteIssueTable(tableHost, currentVisible, list.as_on, canEnter, (r) => editor?.prefillUpdate(r), handleResolve);
  };

  filterSelect.addEventListener("change", redraw);
  searchInput.addEventListener("input", redraw);

  const toolbarItems: HTMLElement[] = [
    field("Site filter", filterSelect),
    field("Search", searchInput),
    buildCritFilterGroup((c) => {
      critFilter = c;
      redraw();
    }),
    ...buildExportControls(list, allowedSites, actions, () => currentVisible, () => filterSelect.value),
  ];
  if (editor !== null) {
    toolbarItems.push(
      btn("btn btn-main", ["+ Add New Issue"], () => editor.startNew(filterSelect.value), { "data-action": "new-issue" }),
    );
  }
  redraw();

  const children: HTMLElement[] = [kpiHost];
  if (editor !== null) {
    children.push(editor.node);
  }
  children.push(
    el("div", { class: "issues-section-head" }, [el("h2", {}, ["Open Site Escalations"]), el("div", { class: "form-toolbar" }, toolbarItems)]),
    actionMsg,
    tableHost,
  );
  return el("section", { class: "card form-card", "data-card": "site-issues" }, children);
}
