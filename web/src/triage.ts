// Urgency helpers shared by the Overview site ledger and the admin Issues list.
import type { SiteIssueRow } from "./site-issues-schema";

export const AGED_DAYS = 14;

const PRIORITY_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2 };

/** High priority first, then the longest open. */
export function byUrgency(a: SiteIssueRow, b: SiteIssueRow): number {
  return (PRIORITY_RANK[a.criticality] ?? 3) - (PRIORITY_RANK[b.criticality] ?? 3) || b.aging_days - a.aging_days || a.site_name.localeCompare(b.site_name);
}

/** Group rows site-wise: most urgent sites first (High count -> oldest aging -> open count -> A-Z), with High+oldest first inside each site. */
export function groupIssuesBySite(rows: readonly SiteIssueRow[], forceSite = ""): Array<readonly [string, SiteIssueRow[]]> {
  const byKey = new Map<string, { name: string; rows: SiteIssueRow[] }>();
  if (forceSite.trim() !== "") {
    byKey.set(forceSite.trim().toLowerCase(), { name: forceSite.trim(), rows: [] });
  }
  for (const r of rows) {
    const cleanName = r.site_name.trim() || r.site_name;
    const key = cleanName.toLowerCase();
    const bucket = byKey.get(key) ?? { name: cleanName, rows: [] };
    bucket.rows.push(r);
    byKey.set(key, bucket);
  }
  const highCount = (rs: readonly SiteIssueRow[]): number => rs.filter((r) => r.criticality === "High").length;
  const maxAge = (rs: readonly SiteIssueRow[]): number => rs.reduce((m, r) => (r.aging_days > m ? r.aging_days : m), 0);
  return [...byKey.values()]
    .map((b): readonly [string, SiteIssueRow[]] => [b.name, [...b.rows].sort(byUrgency)])
    .sort((a, b) => highCount(b[1]) - highCount(a[1]) || maxAge(b[1]) - maxAge(a[1]) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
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
