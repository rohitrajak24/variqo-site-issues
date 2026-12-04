// Mobile-first Daily Site Escalation Issues card:
// - 1-tap Update (pre-fills supersedes) and 1-tap Resolve
// - Auto-calculated Aging (`aging_days`)
// - Site dropdown filter + 1-click 11-column Excel (.xlsx) export for Planning GM
import { btn, el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, noData, rowButton, setValue, showMessage, valueOf } from "./forms-common";
import type { IssueCriticality, SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { exportWorkbookXlsx, variqoSheet, xc, type XlsxRowInput, type XlsxSheet } from "./xlsx-export";

export interface SiteIssuesActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly reload: () => void;
  readonly exportXlsx?: (filename: string, sheets: readonly XlsxSheet[]) => void;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCrit(value: string): value is IssueCriticality {
  return value === "" || value === "High" || value === "Medium" || value === "Low";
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
    xc(row.timeline ?? "", "vDate"),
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

function issueEntryOf(form: HTMLFormElement, supersedes: string | null): SiteIssueInput | string {
  const site_name = valueOf(form, "site_name");
  const issue = valueOf(form, "issue");
  const timelineRaw = valueOf(form, "timeline");
  const opened_on = valueOf(form, "opened_on");
  const critRaw = valueOf(form, "criticality");

  if (site_name === "") {
    return "Site name is required.";
  }
  if (issue === "") {
    return "Issue description is required.";
  }
  if (timelineRaw !== "" && !PLAIN_DATE.test(timelineRaw)) {
    return "Timeline must be YYYY-MM-DD or left blank.";
  }
  if (opened_on !== "" && !PLAIN_DATE.test(opened_on)) {
    return "Opened date must be YYYY-MM-DD.";
  }
  if (!isCrit(critRaw)) {
    return "Criticality must be High, Medium, Low, or blank.";
  }
  return {
    site_name,
    issue,
    timeline: timelineRaw === "" ? null : timelineRaw,
    responsibility: valueOf(form, "responsibility"),
    ...(opened_on === "" ? {} : { opened_on }),
    criticality: critRaw,
    impact: valueOf(form, "impact"),
    current_status: valueOf(form, "current_status"),
    ceo_name: valueOf(form, "ceo_name"),
    gm_planning: valueOf(form, "gm_planning"),
    resolved: 0,
    ...(supersedes === null ? {} : { supersedes }),
  };
}

function buildRows(
  rows: readonly SiteIssueRow[],
  canEnter: boolean,
  onUpdate: (row: SiteIssueRow) => void,
  onResolve: (row: SiteIssueRow) => void,
): HTMLElement[] {
  return rows.map((row) => {
    const critBadge = row.criticality === "" ? "Open" : row.criticality;
    const statusText = row.resolved === 1 ? `[Resolved] ${row.current_status}`.trim() : row.current_status || "Pending";
    const cells = [
      el("td", {}, [row.site_name]),
      el("td", {}, [row.issue]),
      el("td", {}, [critBadge]),
      el("td", {}, [`${row.aging_days} days`]),
      el("td", {}, [row.timeline ?? "-"]),
      el("td", {}, [row.responsibility || "-"]),
      el("td", {}, [row.impact || "-"]),
      el("td", {}, [statusText]),
      el("td", {}, [row.ceo_name || "-"]),
      el("td", {}, [row.gm_planning || "-"]),
    ];
    if (canEnter) {
      const actionCells = [rowButton("Update", "update-issue", () => onUpdate(row))];
      if (row.resolved === 0) {
        actionCells.push(rowButton("Resolve", "resolve-issue", () => onResolve(row)));
      }
      cells.push(el("td", { class: "issue-actions" }, actionCells));
    }
    return el("tr", { "data-entry": row.entry_id, "data-site": row.site_name }, cells);
  });
}

function siteControlFor(allowedSites: readonly string[] | null): HTMLElement {
  if (allowedSites !== null) {
    const opts = allowedSites.length > 0 ? allowedSites.map((s) => [s, s] as const) : ([["", "No site assigned"]] as const);
    return sel({ name: "site_name", required: "" }, opts, "");
  }
  return el("input", { name: "site_name", type: "text", required: "", autocomplete: "off" });
}

function issueFormBlock(
  asOn: string,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null,
): { readonly node: HTMLElement; readonly prefillUpdate: (row: SiteIssueRow) => void } {
  const message = messageLine();
  const title = el("h3", {}, ["Log or update site issue"]);
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Save issue"]);
  const cancel = el("button", { type: "button", class: "btn", "data-action": "cancel-issue", hidden: "" }, ["Cancel update"]);
  const critSelect = sel({ name: "criticality" }, [
    ["", "Select criticality"],
    ["High", "High"],
    ["Medium", "Medium"],
    ["Low", "Low"],
  ]);

  const form = el("form", { class: "priority-form entry-form", "data-form": "site-issues" }, [
    title,
    field("Site", siteControlFor(allowedSites)),
    field("Issue", el("input", { name: "issue", type: "text", required: "", autocomplete: "off" })),
    field("Criticality", critSelect),
    field("Timeline (target date)", el("input", { name: "timeline", type: "date" })),
    field("Responsibility", el("input", { name: "responsibility", type: "text", autocomplete: "off" })),
    field("Issue opened on (auto-ages daily)", el("input", { name: "opened_on", type: "date", value: asOn })),
    field("Impact", el("input", { name: "impact", type: "text", autocomplete: "off" })),
    field("Current status", el("input", { name: "current_status", type: "text", autocomplete: "off" })),
    field("CEOs", el("input", { name: "ceo_name", type: "text", autocomplete: "off" })),
    field("Planning GM", el("input", { name: "gm_planning", type: "text", autocomplete: "off" })),
    message,
    save,
    cancel,
  ]);

  let supersedes: string | null = null;
  const reset = (): void => {
    supersedes = null;
    title.textContent = "Log or update site issue";
    cancel.hidden = true;
    hideMessage(message);
  };
  cancel.addEventListener("click", reset);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = issueEntryOf(form, supersedes);
    if (typeof parsed === "string") {
      showMessage(message, parsed);
      return;
    }
    save.disabled = true;
    actions.save(parsed).then(
      () => actions.reload(),
      (err: unknown) => {
        save.disabled = false;
        showMessage(message, errorText(err));
      },
    );
  });

  const prefillUpdate = (row: SiteIssueRow): void => {
    setValue(form, "site_name", row.site_name);
    setValue(form, "issue", row.issue);
    setValue(form, "criticality", row.criticality);
    setValue(form, "timeline", row.timeline ?? "");
    setValue(form, "responsibility", row.responsibility);
    setValue(form, "opened_on", row.opened_on);
    setValue(form, "impact", row.impact);
    setValue(form, "current_status", row.current_status);
    setValue(form, "ceo_name", row.ceo_name);
    setValue(form, "gm_planning", row.gm_planning);
    supersedes = row.entry_id;
    title.textContent = `Update ${row.site_name}: ${row.issue} (saved as new version)`;
    cancel.hidden = false;
    hideMessage(message);
    form.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  return { node: form, prefillUpdate };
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
        () => actions.reload(),
        (err: unknown) => showMessage(actionMsg, errorText(err)),
      );
  };
}

function renderSiteIssueTable(
  host: HTMLElement,
  list: SiteIssueList,
  selectedSite: string,
  canEnter: boolean,
  onUpdate: (row: SiteIssueRow) => void,
  onResolve: (row: SiteIssueRow) => void,
): void {
  const visible = selectedSite === "" ? list.rows : list.rows.filter((r) => r.site_name === selectedSite);
  if (visible.length === 0) {
    host.replaceChildren(noData("No open site issues logged yet."));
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
    ...(canEnter ? [""] : []),
  ];
  host.replaceChildren(
    entryTable(
      "Daily site escalation issues",
      `Open issues as on ${list.as_on}; each update creates an append-only row and auto-ages daily`,
      heads,
      buildRows(visible, canEnter, onUpdate, onResolve),
    ),
  );
}

export function siteIssuesCard(
  list: SiteIssueList,
  canEnter: boolean,
  actions: SiteIssuesActions,
  allowedSites: readonly string[] | null = null,
): HTMLElement {
  const sites =
    allowedSites !== null ? [...allowedSites] : [...new Set(list.rows.map((r) => r.site_name))].sort();
  const filterOpts: readonly (readonly [string, string])[] =
    allowedSites !== null && sites.length === 1
      ? [[sites[0] ?? "", sites[0] ?? ""]]
      : [["", "All assigned sites"], ...sites.map((s) => [s, s] as const)];
  const filterSelect = sel(
    { name: "site_filter", "aria-label": "Filter issues by site" },
    filterOpts,
  );
  const exporter = actions.exportXlsx ?? exportWorkbookXlsx;
  const exportBtn = btn("btn", ["Export Excel (.xlsx)"], () => {
    exporter(`Site_Escalation_Tracker_${list.as_on}.xlsx`, [buildSiteIssuesExportSheet(list)]);
  });
  const toolbar = el("div", { class: "form-toolbar" }, [field("Site filter", filterSelect), exportBtn]);
  const tableHost = el("div", {});
  const editor = canEnter ? issueFormBlock(list.as_on, actions, allowedSites) : null;
  const actionMsg = messageLine();
  const handleResolve = makeResolveHandler(actions, actionMsg);
  const redraw = (selectedSite: string): void =>
    renderSiteIssueTable(tableHost, list, selectedSite, canEnter, (r) => editor?.prefillUpdate(r), handleResolve);

  filterSelect.addEventListener("change", () => redraw(filterSelect.value));
  redraw("");

  const children: HTMLElement[] = [
    el("h2", {}, ["Daily site escalation issues"]),
    toolbar,
    actionMsg,
    tableHost,
  ];
  if (editor !== null) {
    children.push(editor.node);
  }
  return el("section", { class: "card form-card", "data-card": "site-issues" }, children);
}
