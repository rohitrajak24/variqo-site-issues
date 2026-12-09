// Urgency helpers shared by the Overview site ledger and the admin Issues list.
import type { SiteIssueRow } from "./site-issues-schema";

export const AGED_DAYS = 14;

const PRIORITY_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2 };

/** High priority first, then the longest open. */
export function byUrgency(a: SiteIssueRow, b: SiteIssueRow): number {
  return (PRIORITY_RANK[a.criticality] ?? 3) - (PRIORITY_RANK[b.criticality] ?? 3) || b.aging_days - a.aging_days || a.site_name.localeCompare(b.site_name);
}

export function ageLabel(days: number): string {
  if (days <= 0) return "Today";
  if (days === 1) return "1 day";
  return `${days} days`;
}

export function ageTone(days: number): "fresh" | "warn" | "old" {
  if (days >= 30) return "old";
  if (days >= AGED_DAYS) return "warn";
  return "fresh";
}
