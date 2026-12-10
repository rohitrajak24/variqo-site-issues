// Structured before/after diff & action classification for Site Issues audit_log entries.
export interface SiteIssueSnapshot {
  readonly site_name: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly opened_on: string;
  readonly criticality: string;
  readonly impact: string;
  readonly current_status: string;
  readonly action_required: string;
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: number;
  readonly photo_key: string;
  readonly client_hold: number;
}

export interface FieldChange {
  readonly from: string | number | null;
  readonly to: string | number | null;
}

const TRACKED_FIELDS: ReadonlyArray<keyof SiteIssueSnapshot> = [
  "site_name",
  "issue",
  "timeline",
  "responsibility",
  "opened_on",
  "criticality",
  "impact",
  "current_status",
  "action_required",
  "ceo_name",
  "gm_planning",
  "resolved",
  "photo_key",
  "client_hold",
];

export function diffSiteIssueChanges(
  prev: SiteIssueSnapshot,
  next: SiteIssueSnapshot,
): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const key of TRACKED_FIELDS) {
    if (prev[key] !== next[key]) {
      changes[key] = { from: prev[key], to: next[key] };
    }
  }
  return changes;
}

export function resolveIssueAuditAction(prev: SiteIssueSnapshot | null, nextResolved: 0 | 1): string {
  if (prev === null) return "issue_created";
  if (nextResolved === 1) return "issue_resolved";
  if (prev.resolved === 1 && nextResolved === 0) return "issue_reopened";
  return "issue_updated";
}

export function snapshotFromFields(row: SiteIssueSnapshot): SiteIssueSnapshot {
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
    resolved: row.resolved,
    photo_key: row.photo_key,
    client_hold: row.client_hold,
  };
}

export function buildIssueAuditDetail(opts: {
  readonly issueKey: string;
  readonly supersedes: string | null;
  readonly prev: SiteIssueSnapshot | null;
  readonly next: SiteIssueSnapshot;
}): string {
  const { issueKey, supersedes, prev, next } = opts;
  const payload: Record<string, unknown> = {
    site_name: next.site_name,
    issue_key: issueKey,
    issue: next.issue,
    criticality: next.criticality,
    impact: next.impact,
    current_status: next.current_status,
    action_required: next.action_required,
    responsibility: next.responsibility,
    opened_on: next.opened_on,
    timeline: next.timeline,
    ceo_name: next.ceo_name,
    gm_planning: next.gm_planning,
    photo_key: next.photo_key,
    supersedes,
    resolved: next.resolved,
    client_hold: next.client_hold,
  };
  if (prev !== null) {
    payload["changes"] = diffSiteIssueChanges(prev, next);
  }
  return JSON.stringify(payload);
}
