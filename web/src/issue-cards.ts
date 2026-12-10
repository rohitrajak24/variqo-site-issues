// Issue cards for the phone-first issues list: tags, facts, one-tap actions, check-in grouping.
import { btn, el } from "./dom";
import { noData } from "./forms-common";
import { ICONS, svgIcon } from "./mobile-nav";
import type { SiteIssueRow } from "./site-issues-schema";
import { AGED_DAYS, ageLabel, ageTone as triageAgeTone, byUrgency, groupIssuesBySite } from "./triage";
import { istDayOf, laneBar, plural, shortDay } from "./ui-format";

function ageTone(days: number): string {
  if (days >= 30) return "urgent";
  if (days >= 14) return "warn";
  return "ok";
}

function shortActor(email: string | undefined): string {
  if (!email) return "-";
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

function shortIstTime(iso: string | undefined): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(dt);
  } catch {
    return "";
  }
}

/** True when an open issue was saved (updated, confirmed or created) on the list's as-on day in IST. */
export function isCheckedToday(row: SiteIssueRow, asOn: string): boolean {
  return row.resolved === 0 && istDayOf(row.entered_utc) === asOn;
}

export interface CardOpts {
  readonly asOn: string;
  readonly canEnter: boolean;
  readonly isAdmin: boolean;
  readonly canHold: boolean;
  readonly onUpdate: (row: SiteIssueRow) => void;
  readonly onEdit?: (row: SiteIssueRow) => void;
  readonly onNoChange: (row: SiteIssueRow) => void;
  readonly onResolve: (row: SiteIssueRow) => void;
  readonly onToggleHold: (row: SiteIssueRow) => void;
  readonly onDelete?: (row: SiteIssueRow) => void;
  readonly onAddForSite?: (site: string) => void;
  readonly onDownloadSitePdf?: (site: string) => void;
}

function attachmentHref(photoKey: string): string {
  const prefix = typeof window !== "undefined" && window.location.pathname.startsWith("/issues") ? "/api/issues" : "/api/v2";
  return `${prefix}/attachments/${photoKey}`;
}

function cardTags(row: SiteIssueRow, opts: CardOpts, checked: boolean): HTMLElement {
  const isResolved = row.resolved === 1;
  const mainTags: HTMLElement[] = [el("span", { class: "site-pill" }, [row.site_name])];
  if (isResolved) {
    mainTags.push(el("span", { class: "tag", "data-tone": "closed" }, ["Resolved"]));
  } else {
    if (row.criticality !== "") {
      mainTags.push(el("span", { class: "tag", "data-tone": row.criticality.toLowerCase() }, [`${row.criticality} priority`]));
    }
    if (row.opened_on.trim() !== "") {
      mainTags.push(el("span", { class: "tag", "data-tone": `age-${ageTone(row.aging_days)}` }, [`${row.aging_days} days`]));
    }
  }
  const stateTags: HTMLElement[] = [];
  if (opts.isAdmin && !isResolved && row.client_hold === 1) {
    stateTags.push(el("span", { class: "tag", "data-tone": "held" }, ["Held from brief"]));
  }
  if (checked) stateTags.push(el("span", { class: "tag", "data-tone": "checked" }, ["Checked today"]));
  const kids = [el("div", { class: "issue-tags-main" }, mainTags)];
  if (stateTags.length > 0) kids.push(el("div", { class: "issue-tags-state" }, stateTags));
  return el("div", { class: "issue-tags" }, kids);
}

function cardFacts(row: SiteIssueRow, opts: CardOpts): HTMLElement {
  const facts: Array<readonly [string, string, string]> = [
    ["Responsibility", row.responsibility || "—", "resp"],
    ["Since", row.opened_on.trim() !== "" ? shortDay(row.opened_on, opts.asOn) : "—", "since"],
  ];
  if (opts.isAdmin) {
    facts.push(["CEO", row.ceo_name || "-", "ceo"], ["GM", row.gm_planning || "-", "gm"]);
  }
  const when = shortIstTime(row.entered_utc);
  facts.push(["Last saved by", when ? `${shortActor(row.entered_by)} · ${when}` : shortActor(row.entered_by), "saved"]);
  return el(
    "dl",
    { class: "issue-facts" },
    facts.map(([k, v, key]) => el("div", { class: "fact", "data-fact": key }, [el("dt", {}, [k]), el("dd", {}, [v])])),
  );
}

function cardActions(row: SiteIssueRow, opts: CardOpts): HTMLElement {
  const primary: HTMLElement[] = [];
  const secondary: HTMLElement[] = [];
  const overflow: HTMLElement[] = [];
  if (row.resolved === 0) {
    primary.push(btn("btn btn-update", ["Update"], () => opts.onUpdate(row), { "data-action": "update-issue" }));
    primary.push(btn("btn btn-no-change", ["No change"], () => opts.onNoChange(row), { "data-action": "confirm-no-change", "aria-label": `No change on ${row.site_name}: ${row.issue}` }));
    secondary.push(btn("btn btn-resolve", ["Resolve"], () => opts.onResolve(row), { "data-action": "resolve-issue" }));
    if (opts.onEdit !== undefined) {
      secondary.push(btn("btn btn-ghost", ["Edit"], () => opts.onEdit!(row), { "data-action": "edit-issue" }));
    }
    if (opts.canHold) {
      const held = row.client_hold === 1;
      overflow.push(
        btn(held ? "btn btn-release" : "btn btn-hold", [held ? "Include in brief" : "Hold from brief"], () => opts.onToggleHold(row), {
          "data-action": "toggle-hold",
          "data-held": held ? "1" : "0",
        }),
      );
    }
  } else {
    primary.push(btn("btn btn-update", ["Reopen / edit"], () => (opts.onEdit ?? opts.onUpdate)(row), { "data-action": "update-issue" }));
  }
  if (opts.onDelete !== undefined) {
    overflow.push(btn("btn btn-danger-soft", ["Delete"], () => opts.onDelete!(row), { "data-action": "delete-issue" }));
  }
  if (overflow.length > 0) {
    secondary.push(
      el("details", { class: "issue-more-menu" }, [
        el("summary", { class: "btn btn-more", "aria-label": "More actions" }, ["⋯"]),
        el("div", { class: "issue-more-popover" }, overflow),
      ]),
    );
  }
  const rows = [el("div", { class: "issue-actions-primary" }, primary)];
  if (secondary.length > 0) rows.push(el("div", { class: "issue-actions-secondary" }, secondary));
  return el("div", { class: "issue-actions" }, rows);
}

function cardBodyBlocks(row: SiteIssueRow, opts: CardOpts): HTMLElement[] {
  const isResolved = row.resolved === 1;
  const blocks: HTMLElement[] = [el("h3", { class: "issue-title", "data-label": "Issue" }, [row.issue])];
  if (row.impact !== "") blocks.push(el("p", { class: "issue-impact" }, [el("span", { class: "k" }, ["Impact"]), row.impact]));
  if (row.action_required !== "") {
    blocks.push(el("div", { class: "issue-action-required" }, [el("span", { class: "k" }, ["Action required"]), el("p", {}, [row.action_required])]));
  }
  const statusText = row.current_status || "Pending status update";
  blocks.push(
    el("div", { class: row.current_status ? "issue-status" : "issue-status is-empty" }, [
      el("span", { class: "k" }, [isResolved ? "Closing note" : "Latest status"]),
      el("p", {}, [statusText]),
    ]),
  );
  blocks.push(cardFacts(row, opts));
  if (row.photo_key) {
    blocks.push(
      el("a", { class: "photo-link-badge", href: attachmentHref(row.photo_key), target: "_blank", rel: "noopener" }, [
        row.attachment_name ? `Attachment: ${row.attachment_name}` : "View attachment",
      ]),
    );
  }
  if (opts.canEnter) blocks.push(cardActions(row, opts));
  return blocks;
}

function issueCard(row: SiteIssueRow, opts: CardOpts): HTMLElement {
  const isResolved = row.resolved === 1;
  const checked = isCheckedToday(row, opts.asOn);
  const attrs: Record<string, string> = {
    class: `issue-card${isResolved ? " is-resolved" : ""}${checked ? " is-checked" : ""}`,
    "data-entry": row.entry_id,
    "data-site": row.site_name,
    "data-resolved": String(row.resolved),
    "data-criticality": row.criticality || "Open",
    "data-held": row.client_hold === 1 ? "1" : "0",
  };
  return el("article", attrs, [
    cardTags(row, opts, checked),
    el("div", { class: "issue-card-body" }, cardBodyBlocks(row, opts)),
  ]);
}

export function buildCheckinHeader(rows: readonly SiteIssueRow[], asOn: string, onLogIssue?: () => void): HTMLElement {
  const open = rows.filter((r) => r.resolved === 0);
  const done = open.filter((r) => isCheckedToday(r, asOn)).length;
  const left = open.length - done;
  const hint =
    open.length === 0
      ? "No open issues on your sites. Log one if something is blocking work."
      : left === 0
        ? "All open issues are checked. Nothing else is needed today."
        : `Check the ${plural(left, "remaining issue")} before the 09:30 review. Tap No change if nothing moved.`;
  const cta = onLogIssue !== undefined
    ? [btn("btn btn-main checkin-cta", ["+ Log issue"], onLogIssue, { "data-action": "open-composer" })]
    : [];
  return el("section", { class: "checkin", "data-checkin": "true" }, [
    el("div", { class: "checkin-top" }, [
      el("div", { class: "checkin-copy" }, [
        el("p", { class: "checkin-count" }, [
          el("strong", {}, [String(done)]),
          el("span", {}, [` of ${plural(open.length, "open issue")} checked today`]),
        ]),
        el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"]),
      ]),
      ...cta,
    ]),
    laneBar(done, open.length, "Issues checked today"),
    el("p", { class: "checkin-hint" }, [hint]),
  ]);
}

function siteSectionHeader(site: string, rows: readonly SiteIssueRow[], opts: CardOpts): HTMLElement {
  const high = rows.filter((r) => r.criticality === "High").length;
  const oldest = rows.reduce((m, r) => (r.aging_days > m ? r.aging_days : m), 0);
  const badges: HTMLElement[] = [el("span", { class: "lbadge", "data-tone": "open" }, [`${rows.length} open`])];
  if (high > 0) badges.push(el("span", { class: "lbadge", "data-tone": "high" }, [`${high} high`]));
  if (oldest > 0) badges.push(el("span", { class: "lbadge", "data-tone": triageAgeTone(oldest) }, [`oldest ${ageLabel(oldest).toLowerCase()}`]));
  const rightBtns: HTMLElement[] = [];
  if (opts.onDownloadSitePdf !== undefined) {
    rightBtns.push(btn("issue-site-pdf", ["Download PDF"], () => opts.onDownloadSitePdf!(site), { "data-action": "site-export-pdf", "data-site": site }));
  }
  if (opts.canEnter && opts.onAddForSite !== undefined) {
    rightBtns.push(btn("issue-site-add", ["+ Add issue"], () => opts.onAddForSite!(site), { "data-action": "site-add-issue", "data-site": site }));
  }
  const kids: HTMLElement[] = [
    el("h3", { class: "issue-site-name" }, [site]),
    el("div", { class: "issue-site-badges" }, badges),
  ];
  if (rightBtns.length > 0) kids.push(el("div", { class: "issue-site-actions" }, rightBtns));
  return el("header", { class: "issue-site-head" }, kids);
}

export function renderGroups(host: HTMLElement, visible: readonly SiteIssueRow[], isAdmin: boolean, opts: CardOpts): void {
  if (visible.length === 0) {
    host.replaceChildren(noData("No issues match. Clear the search or filters to see everything."));
    return;
  }
  const groups: HTMLElement[] = [];
  const group = (title: string, rows: readonly SiteIssueRow[], key: string, hint = ""): void => {
    if (rows.length === 0) return;
    groups.push(
      el("section", { class: "issue-group", "data-group": key }, [
        el("h3", { class: "group-title" }, [title, el("span", { class: "group-count" }, [String(rows.length)]), ...(hint !== "" ? [el("span", { class: "group-hint" }, [hint])] : [])]),
        el("div", { class: "issue-list" }, rows.map((r) => issueCard(r, opts))),
      ]),
    );
  };
  const open = visible.filter((r) => r.resolved === 0);
  const resolved = visible.filter((r) => r.resolved === 1);
  if (isAdmin) {
    const siteGroups = groupIssuesBySite(open);
    for (const [site, rows] of siteGroups) {
      const hasHigh = rows.some((r) => r.criticality === "High");
      groups.push(
        el("section", { class: "issue-site-section", "data-issue-site": site, "data-tone": hasHigh ? "high" : "open" }, [
          siteSectionHeader(site, rows, opts),
          el("div", { class: "issue-list" }, rows.map((r) => issueCard(r, opts))),
        ]),
      );
    }
    group("Resolved", [...resolved].sort(byUrgency), "resolved");
    host.replaceChildren(...groups);
    return;
  }
  const todo = open.filter((r) => !isCheckedToday(r, opts.asOn)).sort(byUrgency);
  const checked = open.filter((r) => isCheckedToday(r, opts.asOn)).sort(byUrgency);
  group("To check", todo, "todo");
  group("Checked today", checked, "checked");
  group("Resolved", [...resolved].sort(byUrgency), "resolved");
  host.replaceChildren(...groups);
}

export function buildIssuesSiteChips(
  rows: readonly SiteIssueRow[],
  sites: readonly string[],
  getSelectedSite: () => string,
  onPickSite: (site: string) => void,
): { readonly node: HTMLElement; readonly sync: () => void } {
  const host = el("div", { class: "lchips lchips-sites", role: "group", "aria-label": "Filter issues by site" });
  const open = rows.filter((r) => r.resolved === 0);
  const makeChip = (label: string, count: number, tone: string, val: string, active: boolean): HTMLButtonElement =>
    btn(
      `lchip${active ? " is-on" : ""}`,
      [el("span", { class: "lchip-dot", "aria-hidden": "true" }), label, el("span", { class: "lchip-count" }, [String(count)])],
      () => onPickSite(val),
      { "data-issue-site-chip": val, "data-tone": tone, "aria-pressed": String(active) },
    );
  const sync = (): void => {
    const activeLower = getSelectedSite().trim().toLowerCase();
    const out: HTMLElement[] = [makeChip("All sites", open.length, "all", "", activeLower === "")];
    const ranked = sites
      .map((s) => {
        const matches = open.filter((r) => r.site_name.trim().toLowerCase() === s.trim().toLowerCase());
        return { site: s, count: matches.length, hasHigh: matches.some((r) => r.criticality === "High") };
      })
      .filter((x) => x.count > 0 || (activeLower !== "" && x.site.trim().toLowerCase() === activeLower))
      .sort((a, b) => Number(b.hasHigh) - Number(a.hasHigh) || b.count - a.count || a.site.localeCompare(b.site));
    for (const item of ranked) {
      const tone = item.count === 0 ? "clear" : item.hasHigh ? "high" : "open";
      const isOn = activeLower !== "" && activeLower === item.site.trim().toLowerCase();
      out.push(makeChip(item.site, item.count, tone, isOn ? "" : item.site, isOn));
    }
    host.replaceChildren(...out);
  };
  sync();
  return { node: host, sync };
}

export function buildAgedChip(
  rows: readonly SiteIssueRow[],
  getActive: () => boolean,
  onToggle: () => void,
): { readonly node: HTMLButtonElement; readonly sync: () => void } {
  const agedCount = rows.filter((r) => r.resolved === 0 && r.aging_days >= AGED_DAYS).length;
  const chipBtn = btn(
    "lchip",
    [el("span", { class: "lchip-dot", "aria-hidden": "true" }), `Aging ${AGED_DAYS}+ days`, el("span", { class: "lchip-count" }, [String(agedCount)])],
    onToggle,
    { "data-aged-filter": "true", "data-tone": "aged", "aria-pressed": "false" },
  );
  const sync = (): void => {
    const on = getActive();
    chipBtn.classList.toggle("is-on", on);
    chipBtn.setAttribute("aria-pressed", String(on));
  };
  return { node: chipBtn, sync };
}

export function buildCritFilterGroup(onSelect: (crit: string) => void): { readonly node: HTMLElement; readonly syncActive: (crit: string) => void } {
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

export function buildIssuesSectionHeader(parts: {
  readonly isAdmin: boolean;
  readonly filterSelect: HTMLSelectElement;
  readonly showSiteFilter: boolean;
  readonly searchInput: HTMLInputElement;
  readonly critNode: HTMLElement;
  readonly agedNode: HTMLButtonElement;
  readonly siteChipsNode: HTMLElement | null;
  readonly countPill: HTMLElement;
  readonly exportControls: readonly HTMLElement[];
  readonly dispatchNode: HTMLElement | null;
  readonly onNewIssue: (() => void) | null;
}): HTMLElement {
  parts.filterSelect.classList.add("sr-only");
  const searchWrap = el("label", { class: "lsearch-wrap issues-search-wrap" }, [
    el("span", { class: "lsearch-icon", "aria-hidden": "true" }, [svgIcon("M21 21l-4.35-4.35M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z", 16)]),
    parts.searchInput,
  ]);
  const dockKids: HTMLElement[] = [
    parts.filterSelect,
    el("div", { class: "issues-dock-row" }, [searchWrap, parts.critNode, parts.agedNode]),
  ];
  if (parts.siteChipsNode !== null) {
    dockKids.push(el("div", { class: "ltoolbar-sites" }, [el("span", { class: "ltoolbar-label" }, ["Sites"]), parts.siteChipsNode]));
  }
  const filterDock = el("div", { class: "issues-filter-dock", "data-card": "issues-filter-dock" }, dockKids);
  const titleMetaKids: HTMLElement[] = [el("h2", {}, [parts.isAdmin ? "All issues" : "Your site issues"]), parts.countPill];
  if (parts.isAdmin) titleMetaKids.push(el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"]));
  const rightActions: HTMLElement[] = [...parts.exportControls];
  if (parts.isAdmin && parts.onNewIssue !== null) {
    rightActions.push(btn("btn btn-main btn-new", ["+ Log issue"], parts.onNewIssue, { "data-action": "new-issue" }));
  }
  const titleKids: HTMLElement[] = [el("div", { class: "issues-title-meta" }, titleMetaKids)];
  if (rightActions.length > 0) titleKids.push(el("div", { class: "issues-title-actions" }, rightActions));
  const headKids: HTMLElement[] = [el("div", { class: "issues-title-row" }, titleKids)];
  if (parts.dispatchNode !== null) headKids.push(parts.dispatchNode);
  headKids.push(filterDock);
  return el("div", { class: "issues-section-head" }, headKids);
}

export const CEO_PDF_SCOPES: Readonly<Record<string, { readonly label: string; readonly sites: readonly string[]; readonly slug: string }>> = {
  ceo_pawan_saluja: { label: "CEO: Mr. Pawan Saluja", sites: ["SLB", "LBG", "SAB", "NAB"], slug: "Pawan_Saluja" },
  ceo_veerendra_singh: { label: "CEO: Mr. Veerendra Singh", sites: ["DBK", "VRK 11", "VRK 12"], slug: "Veerendra_Singh" },
  ceo_a_saravanan: { label: "CEO: Mr. A. Saravanan", sites: ["Jaipur Metro", "MP Ujjain"], slug: "A_Saravanan" },
};

export type KpiKind = "open" | "high" | "aged" | "sites";

export function renderKpiStrip(host: HTMLElement, visible: readonly SiteIssueRow[], activeCrit: string, agedOnly: boolean, onTapKpi: (kind: KpiKind) => void): void {
  const open = visible.filter((r) => r.resolved === 0);
  const highCount = open.filter((r) => r.criticality === "High").length;
  const agedCount = open.filter((r) => r.aging_days >= AGED_DAYS).length;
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
        `kpi-card${(kind === "high" && activeCrit === "High") || (kind === "aged" && agedOnly) ? " is-active" : ""}`,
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

export function buildCeoQueueStrip(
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
