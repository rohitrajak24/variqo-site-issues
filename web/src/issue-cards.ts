// Issue cards for the phone-first issues list: tags, facts, one-tap actions, check-in grouping.
import { btn, el } from "./dom";
import { noData } from "./forms-common";
import type { SiteIssueRow } from "./site-issues-schema";
import { byUrgency } from "./triage";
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
  if (isAdmin) {
    const ordered = [...visible].sort((a, b) => a.resolved - b.resolved || byUrgency(a, b));
    host.replaceChildren(el("div", { class: "issue-list" }, ordered.map((r) => issueCard(r, opts))));
    return;
  }
  const todo = visible.filter((r) => r.resolved === 0 && !isCheckedToday(r, opts.asOn));
  const checked = visible.filter((r) => isCheckedToday(r, opts.asOn));
  const resolved = visible.filter((r) => r.resolved === 1);
  group("To check", todo, "todo");
  group("Checked today", checked, "checked");
  group("Resolved", resolved, "resolved");
  host.replaceChildren(...groups);
}
