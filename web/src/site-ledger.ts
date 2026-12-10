// Admin Overview: every open issue grouped by site in a ledger you type straight into.
// Cells save on Enter or when you leave them; the dashboard refreshes once you leave the ledger,
// so tabbing from cell to cell never loses your place.
import type { SiteExecEntry } from "./client";
import { DEFAULT_GM_PLANNING, lookupSiteExecs } from "./composer-helpers";
import { btn, el } from "./dom";
import { errorText } from "./forms-common";
import { svgIcon } from "./mobile-nav";
import type { IssueCriticality, SiteIssueInput, SiteIssueList, SiteIssueRow } from "./site-issues-schema";
import { AGED_DAYS, ageLabel, ageTone, byUrgency } from "./triage";
import { plural } from "./ui-format";

export interface LedgerActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly reload: (notice?: string) => void;
  readonly onOpen: (row: SiteIssueRow) => void;
  readonly onLogIssue?: () => void;
  readonly deleteIssue?: (entryId: string) => Promise<unknown>;
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
}

export interface Ledger {
  readonly node: HTMLElement;
  readonly showSite: (site: string) => void;
}

type TextField = "issue" | "responsibility" | "current_status" | "action_required";

interface Filters {
  site: string;
  high: boolean;
  aged: boolean;
  query: string;
}

// Filters survive the refresh that follows a save, so the admin stays where they were.
const memory: Filters & { refocusAdd: string } = { site: "", high: false, aged: false, query: "", refocusAdd: "" };

interface Ctx {
  readonly asOn: string;
  readonly actions: LedgerActions;
  readonly say: (text: string, tone?: "ok" | "error") => void;
  readonly markDirty: () => void;
}

const ICON_CHECK = "M5 12.5l4.5 4.5L19 7.5";
const ICON_TRASH = "M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5";
const ICON_OPEN = "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5";
const ICON_SEARCH = "M21 21l-4.35-4.35M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z";

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function inputFrom(row: SiteIssueRow): SiteIssueInput {
  return {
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
    ...(row.photo_key ? { photo_key: row.photo_key } : {}),
    ...(row.attachment_name ? { attachment_name: row.attachment_name } : {}),
    ...(row.attachment_mime ? { attachment_mime: row.attachment_mime } : {}),
    ...(row.client_hold === 1 ? { client_hold: 1 as const } : {}),
  };
}

function priorityOptions(current: IssueCriticality): HTMLSelectElement {
  const opts: Array<readonly [string, string]> = [["High", "High"], ["Medium", "Medium"]];
  if (current === "Low") opts.push(["Low", "Low"]);
  if (current === "") opts.unshift(["", "Not set"]);
  const select = el("select", { class: "lcell-prio", "aria-label": "Priority" }, opts.map(([v, l]) => el("option", { value: v }, [l])));
  select.value = current;
  select.dataset["prio"] = (current || "unset").toLowerCase();
  return select;
}

/** A borderless text box that saves on Enter or blur, and undoes on Escape. */
function cellBox(field: TextField, value: string, label: string, multi: boolean, placeholder = ""): HTMLInputElement | HTMLTextAreaElement {
  const attrs: Record<string, string> = multi
    ? { class: `lcell lcell-${field}`, rows: "1", "aria-label": label, spellcheck: "true" }
    : { class: `lcell lcell-${field}`, type: "text", "aria-label": label, autocomplete: "off" };
  if (placeholder !== "") attrs["placeholder"] = placeholder;
  const box = multi ? el("textarea", attrs) : el("input", attrs);
  box.value = value;
  box.dataset["field"] = field;
  box.dataset["original"] = value;
  box.addEventListener("keydown", (raw) => {
    const ev = raw as KeyboardEvent;
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      box.blur();
    } else if (ev.key === "Escape") {
      box.value = box.dataset["original"] ?? "";
      box.blur();
    }
  });
  return box;
}

function rowActions(rowEl: HTMLElement, current: () => SiteIssueRow, ctx: Ctx): HTMLElement {
  const resolve = btn("licon licon-ok", [svgIcon(ICON_CHECK, 16)], () => {
    const row = current();
    rowEl.classList.add("is-saving");
    ctx.actions.save({ ...inputFrom(row), current_status: row.current_status || "Resolved", resolved: 1 }).then(
      () => ctx.actions.reload(`Resolved: ${row.site_name} issue closed`),
      (err: unknown) => {
        rowEl.classList.remove("is-saving");
        ctx.say(errorText(err), "error");
      },
    );
  }, { "data-action": "ledger-resolve", "aria-label": "Mark resolved", title: "Mark resolved" });
  const open = btn("licon", [svgIcon(ICON_OPEN, 16)], () => ctx.actions.onOpen(current()), { "data-action": "ledger-open", "aria-label": "Open full card", title: "Open full card" });
  const kids: HTMLElement[] = [resolve, open];
  const del = ctx.actions.deleteIssue;
  if (del !== undefined) {
    kids.push(btn("licon licon-del", [svgIcon(ICON_TRASH, 16)], () => {
      const row = current();
      if (typeof window.confirm === "function" && !window.confirm(`Delete "${row.issue}" at ${row.site_name}? This can't be undone.`)) return;
      rowEl.classList.add("is-saving");
      del(row.entry_id).then(
        () => ctx.actions.reload(`Deleted: ${row.site_name} issue removed`),
        (err: unknown) => {
          rowEl.classList.remove("is-saving");
          ctx.say(errorText(err), "error");
        },
      );
    }, { "data-action": "ledger-delete", "aria-label": "Delete issue", title: "Delete issue" }));
  }
  return el("div", { class: "lrow-actions" }, kids);
}

function saveCell(rowEl: HTMLElement, getRow: () => SiteIssueRow, setRow: (r: SiteIssueRow) => void, patch: Partial<SiteIssueInput>, ctx: Ctx, undo: () => void): void {
  rowEl.classList.add("is-saving");
  ctx.actions.save({ ...inputFrom(getRow()), ...patch }).then(
    (saved) => {
      setRow(saved);
      rowEl.dataset["entryRow"] = saved.entry_id;
      rowEl.classList.remove("is-saving");
      rowEl.classList.add("is-saved");
      window.setTimeout(() => rowEl.classList.remove("is-saved"), 1200);
      ctx.markDirty();
    },
    (err: unknown) => {
      rowEl.classList.remove("is-saving");
      undo();
      ctx.say(errorText(err), "error");
    },
  );
}

function ledgerRow(start: SiteIssueRow, ctx: Ctx): HTMLElement {
  let row = start;
  const rowEl = el("div", { class: "lrow", role: "row", "data-entry-row": row.entry_id, "data-criticality": row.criticality || "Open" });
  const getRow = (): SiteIssueRow => row;
  const setRow = (r: SiteIssueRow): void => { row = r; };
  const prio = priorityOptions(row.criticality);
  prio.addEventListener("change", () => {
    const before = row.criticality;
    prio.dataset["prio"] = (prio.value || "unset").toLowerCase();
    saveCell(rowEl, getRow, setRow, { criticality: prio.value as IssueCriticality }, ctx, () => { prio.value = before; prio.dataset["prio"] = (before || "unset").toLowerCase(); });
  });
  const boxes = [
    cellBox("issue", row.issue, `Issue at ${row.site_name}`, true),
    cellBox("responsibility", row.responsibility, "Responsibility", true, "Who follows up"),
    cellBox("current_status", row.current_status, "Latest status", true, "Latest status"),
    cellBox("action_required", row.action_required, "Action required", true, "Next action (optional)"),
  ];
  for (const box of boxes) {
    box.addEventListener("change", () => {
      const field = box.dataset["field"] as TextField;
      const value = clean(box.value);
      const before = box.dataset["original"] ?? "";
      if (field === "issue" && value === "") {
        box.value = before;
        ctx.say("An issue can't be blank. Use the bin to delete it instead.", "error");
        return;
      }
      if (value === before) return;
      box.value = value;
      box.dataset["original"] = value;
      saveCell(rowEl, getRow, setRow, { [field]: value }, ctx, () => { box.value = before; box.dataset["original"] = before; });
    });
  }
  const [issueBox, whoBox, statusBox, actionBox] = boxes;
  const hasStart = row.opened_on.trim() !== "";
  const age = el(
    "span",
    { class: "lcell-age", "data-age": hasStart ? ageTone(row.aging_days) : "unset", title: hasStart ? `Open since ${row.opened_on}` : "Start date not set" },
    [hasStart ? ageLabel(row.aging_days) : "—"],
  );
  rowEl.append(
    el("div", { class: "lcol lcol-prio" }, [prio]),
    el("div", { class: "lcol lcol-issue" }, [issueBox!]),
    el("div", { class: "lcol lcol-action", "data-label": "Action required" }, [actionBox!]),
    el("div", { class: "lcol lcol-status", "data-label": "Latest status" }, [statusBox!]),
    el("div", { class: "lcol lcol-who", "data-label": "Responsibility" }, [whoBox!]),
    el("div", { class: "lcol lcol-age" }, [age]),
    rowActions(rowEl, getRow, ctx),
  );
  return rowEl;
}

function quickAdd(site: string, ctx: Ctx): HTMLElement {
  const prio = priorityOptions("High");
  const issue = el("input", { class: "lcell lcell-issue", type: "text", name: "ledger_new_issue", placeholder: `New issue at ${site}`, "aria-label": `New issue at ${site}`, autocomplete: "off", enterkeyhint: "done" });
  const who = el("input", { class: "lcell lcell-responsibility", type: "text", placeholder: "Responsibility", "aria-label": "Responsibility for the new issue", autocomplete: "off", enterkeyhint: "done" });
  const form = el("form", { class: "lrow lrow-add", "data-ledger-add": site });
  const add = el("button", { class: "ladd-btn", type: "submit" }, ["Add"]);
  prio.addEventListener("change", () => { prio.dataset["prio"] = prio.value.toLowerCase(); });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = clean(issue.value);
    if (text === "") {
      issue.focus();
      ctx.say(`Type the issue at ${site} first.`, "error");
      return;
    }
    const execs = lookupSiteExecs(site, ctx.actions.siteExecMap, ctx.actions.defaultGm ?? DEFAULT_GM_PLANNING);
    form.classList.add("is-saving");
    ctx.actions.save({
      site_name: site, issue: text, timeline: ctx.asOn, opened_on: ctx.asOn, responsibility: clean(who.value),
      criticality: prio.value as IssueCriticality, impact: "", current_status: "", action_required: "",
      ceo_name: execs?.ceo ?? "", gm_planning: execs?.gm ?? ctx.actions.defaultGm ?? DEFAULT_GM_PLANNING, resolved: 0,
    }).then(
      () => {
        memory.refocusAdd = site;
        ctx.actions.reload(`Added: new issue at ${site}`);
      },
      (err: unknown) => {
        form.classList.remove("is-saving");
        ctx.say(errorText(err), "error");
      },
    );
  });
  form.append(
    el("div", { class: "lcol lcol-prio" }, [prio]),
    el("div", { class: "lcol lcol-issue" }, [issue]),
    el("div", { class: "lcol lcol-who" }, [who]),
    el("div", { class: "lcol lcol-add" }, [add]),
  );
  return form;
}

function bandBadges(rows: readonly SiteIssueRow[]): HTMLElement[] {
  if (rows.length === 0) return [el("span", { class: "lbadge", "data-tone": "clear" }, ["All clear"])];
  const high = rows.filter((r) => r.criticality === "High").length;
  const oldest = Math.max(0, ...rows.map((r) => r.aging_days));
  const out: HTMLElement[] = [el("span", { class: "lbadge", "data-tone": "open" }, [`${rows.length} open`])];
  if (high > 0) out.push(el("span", { class: "lbadge", "data-tone": "high" }, [`${high} high`]));
  if (oldest > 0) out.push(el("span", { class: "lbadge", "data-tone": ageTone(oldest) }, [`oldest ${ageLabel(oldest).toLowerCase()}`]));
  return out;
}

function siteBand(site: string, rows: readonly SiteIssueRow[], ctx: Ctx): HTMLElement {
  const high = rows.filter((r) => r.criticality === "High").length;
  const tone = rows.length === 0 ? "clear" : high > 0 ? "high" : "open";
  const section = el("section", { class: "lsite", "data-ledger-site": site, "data-tone": tone });
  const addRow = quickAdd(site, ctx);
  addRow.hidden = rows.length > 0 && memory.refocusAdd !== site;
  const showAdd = (): void => {
    addRow.hidden = false;
    addRow.querySelector("input")?.focus();
  };
  addRow.addEventListener("keydown", (ev) => {
    const input = addRow.querySelector("input");
    if (ev.key === "Escape" && rows.length > 0 && input !== null && input.value.trim() === "") addRow.hidden = true;
  });
  section.append(
    el("header", { class: "lband" }, [
      el("h4", { class: "lband-name" }, [site]),
      el("div", { class: "lband-meta" }, bandBadges(rows)),
      btn("lband-add", ["+ Add issue"], showAdd, { "data-action": "ledger-focus-add" }),
    ]),
    el("div", { class: "lrows", role: "rowgroup" }, [...[...rows].sort(byUrgency).map((r) => ledgerRow(r, ctx)), addRow]),
  );
  return section;
}

function filterRows(rows: readonly SiteIssueRow[], f: Filters): SiteIssueRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (r.resolved !== 0) return false;
    if (f.site !== "" && r.site_name !== f.site) return false;
    if (f.high && r.criticality !== "High") return false;
    if (f.aged && r.aging_days < AGED_DAYS) return false;
    if (q === "") return true;
    return `${r.site_name} ${r.issue} ${r.responsibility} ${r.current_status} ${r.action_required} ${r.impact}`.toLowerCase().includes(q);
  });
}

function groupBySite(rows: readonly SiteIssueRow[], forceSite: string): Array<readonly [string, SiteIssueRow[]]> {
  const by = new Map<string, SiteIssueRow[]>();
  if (forceSite !== "") by.set(forceSite, []);
  for (const r of rows) {
    const list = by.get(r.site_name) ?? [];
    list.push(r);
    by.set(r.site_name, list);
  }
  const high = (rs: readonly SiteIssueRow[]): number => rs.filter((r) => r.criticality === "High").length;
  return [...by.entries()].sort((a, b) => high(b[1]) - high(a[1]) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

function chip(label: string, count: number | null, active: boolean, onClick: () => void, attrs: Record<string, string>): HTMLButtonElement {
  const kids: Array<Node | string> = [];
  if (attrs["data-tone"] !== undefined) kids.push(el("span", { class: "lchip-dot", "aria-hidden": "true" }));
  kids.push(label);
  if (count !== null) kids.push(el("span", { class: "lchip-count" }, [String(count)]));
  return btn(`lchip${active ? " is-on" : ""}`, kids, onClick, { "aria-pressed": String(active), ...attrs });
}

interface Toolbar {
  readonly node: HTMLElement;
  readonly redraw: () => void;
}

function buildToolbar(open: readonly SiteIssueRow[], sites: readonly string[], f: Filters, onChange: () => void): Toolbar {
  const search = el("input", { type: "search", class: "lsearch", name: "ledger_search", placeholder: "Search issue, action, person or status", "aria-label": "Search open issues", enterkeyhint: "search" });
  search.value = f.query;
  search.addEventListener("input", () => { f.query = search.value; onChange(); });
  const searchWrap = el("label", { class: "lsearch-wrap" }, [el("span", { class: "lsearch-icon", "aria-hidden": "true" }, [svgIcon(ICON_SEARCH, 16)]), search]);
  const siteRow = el("div", { class: "lchips lchips-sites", role: "group", "aria-label": "Filter by site" });
  const toggles = el("div", { class: "lchips lchips-urgency", role: "group", "aria-label": "Quick filters" });
  const redraw = (): void => {
    const stats = (s: string): { count: number; tone: string } => {
      const rows = open.filter((r) => r.site_name === s);
      const tone = rows.length === 0 ? "clear" : rows.some((r) => r.criticality === "High") ? "high" : "open";
      return { count: rows.length, tone };
    };
    siteRow.replaceChildren(
      chip("All sites", open.length, f.site === "", () => { f.site = ""; onChange(); }, { "data-ledger-chip": "", "data-tone": "all" }),
      ...sites.map((s) => {
        const st = stats(s);
        return chip(s, st.count, f.site === s, () => { f.site = f.site === s ? "" : s; onChange(); }, { "data-ledger-chip": s, "data-tone": st.tone });
      }),
    );
    toggles.replaceChildren(
      chip("High priority", open.filter((r) => r.criticality === "High").length, f.high, () => { f.high = !f.high; onChange(); }, { "data-ledger-toggle": "high", "data-tone": "high" }),
      chip(`Aging ${AGED_DAYS}+ days`, open.filter((r) => r.aging_days >= AGED_DAYS).length, f.aged, () => { f.aged = !f.aged; onChange(); }, { "data-ledger-toggle": "aged", "data-tone": "aged" }),
    );
  };
  const sitesBar = el("div", { class: "ltoolbar-sites" }, [el("span", { class: "ltoolbar-label" }, ["Sites"]), siteRow]);
  return { node: el("div", { class: "ltoolbar" }, [el("div", { class: "ltoolbar-row" }, [searchWrap, toggles]), sitesBar]), redraw };
}

const HEAD_COLS: ReadonlyArray<readonly [string, string, boolean]> = [
  ["prio", "Priority", true],
  ["issue", "Issue", false],
  ["action", "Action required", true],
  ["status", "Latest status", true],
  ["who", "Responsibility", false],
  ["age", "Aging", true],
  ["actions", "Actions", false],
];

function ledgerHead(): HTMLElement {
  return el(
    "div",
    { class: "lhead", "aria-hidden": "true" },
    HEAD_COLS.map(([col, label, hasDot]) =>
      el("span", { class: "lhead-col", "data-col": col }, [...(hasDot ? [el("i", { class: "lhead-dot", "aria-hidden": "true" })] : []), label]),
    ),
  );
}

/** The site ledger: filter chips, then one band per site with editable rows and a quick-add row. */
export function siteLedger(list: SiteIssueList, trackedSites: readonly string[], actions: LedgerActions): Ledger {
  const open = list.rows.filter((r) => r.resolved === 0);
  const sites = [...new Set([...open.map((r) => r.site_name), ...trackedSites])].sort((a, b) => open.filter((r) => r.site_name === b).length - open.filter((r) => r.site_name === a).length || a.localeCompare(b));
  const f: Filters = memory;
  const message = el("p", { class: "lmsg", role: "status", hidden: "" });
  const summary = el("p", { class: "lsummary" });
  const body = el("div", { class: "lbody" });
  let dirty = false;
  const ctx: Ctx = {
    asOn: list.as_on,
    actions,
    say: (text, tone = "ok") => {
      message.textContent = text;
      message.dataset["tone"] = tone;
      message.hidden = false;
    },
    markDirty: () => {
      // If focus already left the ledger while the save was in flight, refresh now; otherwise on leaving.
      if (typeof document !== "undefined" && !node.contains(document.activeElement)) {
        actions.reload("Saved your changes");
        return;
      }
      dirty = true;
    },
  };
  const render = (): void => {
    toolbar.redraw();
    const visible = filterRows(list.rows, f);
    const groups = groupBySite(visible, f.site);
    const filtered = f.site !== "" || f.high || f.aged || f.query.trim() !== "";
    summary.replaceChildren(`${plural(visible.length, "open issue")} at ${plural(groups.filter(([, rs]) => rs.length > 0).length, "site")}`, ...(filtered ? [btn("lclear", ["Clear filters"], () => { Object.assign(f, { site: "", high: false, aged: false, query: "" }); search().value = ""; render(); }, { "data-action": "ledger-clear" })] : []));
    body.replaceChildren(...(groups.length > 0 ? [ledgerHead(), ...groups.map(([s, rs]) => siteBand(s, rs, ctx))] : [el("p", { class: "lempty" }, ["No open issues match. Clear the filters to see everything."])]));
  };
  const toolbar = buildToolbar(open, sites, f, () => render());
  const search = (): HTMLInputElement => toolbar.node.querySelector("input.lsearch") as HTMLInputElement;
  const headKids: HTMLElement[] = [el("div", { class: "ledger-head-copy" }, [el("h3", {}, ["Issues by site"]), el("p", {}, ["Click any cell to edit · Enter saves, Esc undoes"])])];
  if (actions.onLogIssue !== undefined) {
    headKids.push(btn("btn btn-main ledger-log-btn", ["+ Log issue"], actions.onLogIssue, { "data-action": "ledger-log-issue" }));
  }
  const node = el("section", { class: "ledger", "data-card": "site-ledger" }, [
    el("div", { class: "ledger-head" }, headKids),
    toolbar.node,
    summary,
    message,
    body,
  ]);
  node.addEventListener("focusout", (ev) => {
    const next = ev.relatedTarget;
    if (dirty && !(next instanceof Node && node.contains(next))) {
      dirty = false;
      actions.reload("Saved your changes");
    }
  });
  render();
  if (memory.refocusAdd !== "") {
    const site = memory.refocusAdd;
    memory.refocusAdd = "";
    queueMicrotask(() => Array.from(node.querySelectorAll<HTMLFormElement>("form[data-ledger-add]")).find((x) => x.dataset["ledgerAdd"] === site)?.querySelector("input")?.focus());
  }
  return {
    node,
    showSite: (site) => {
      Object.assign(f, { site, high: false, aged: false, query: "" });
      search().value = "";
      render();
      node.scrollIntoView?.({ behavior: "smooth", block: "start" });
    },
  };
}

/** Tests and sign-out start from a clean slate. */
export function resetLedgerFilters(): void {
  Object.assign(memory, { site: "", high: false, aged: false, query: "", refocusAdd: "" });
}
