// Small display helpers shared by the redesigned views (dates, IST day, lane bar).
import { el } from "./dom";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const IST_OFFSET_MS = 330 * 60 * 1000;

function parseIsoDay(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m === null ? null : new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** "2026-12-08" -> "8 Dec" (or "8 Dec 2025" when the year differs from `refIso`). */
export function shortDay(iso: string, refIso = iso): string {
  const d = parseIsoDay(iso);
  if (d === null) return iso;
  const base = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ""}`;
  return refIso.slice(0, 4) === iso.slice(0, 4) ? base : `${base} ${d.getUTCFullYear()}`;
}

/** "2026-12-08" -> "Tue 8 Dec". */
export function longDay(iso: string): string {
  const d = parseIsoDay(iso);
  if (d === null) return iso;
  return `${WEEKDAYS[d.getUTCDay()] ?? ""} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ""}`;
}

/** Calendar day in India for a UTC timestamp, as YYYY-MM-DD. */
export function istDayOf(isoUtc: string | undefined): string {
  if (isoUtc === undefined || isoUtc === "") return "";
  const t = Date.parse(isoUtc);
  if (Number.isNaN(t)) return "";
  return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Short IST time like "9:37 am" for a UTC timestamp. */
export function istTime(isoUtc: string): string {
  const t = Date.parse(isoUtc);
  if (Number.isNaN(t)) return isoUtc;
  const d = new Date(t + IST_OFFSET_MS);
  const h = d.getUTCHours();
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "am" : "pm"}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Segmented "lane marking" bar: one dash per item, filled dashes are done. */
export function laneBar(done: number, total: number, label: string): HTMLElement {
  const count = Math.max(total, 1);
  const segments = Array.from({ length: Math.min(count, 24) }, (_, i) => {
    const filled = total > 24 ? i < Math.round((done / total) * 24) : i < done;
    return el("span", { class: filled ? "lane-seg is-done" : "lane-seg" });
  });
  return el(
    "div",
    {
      class: "lane",
      role: "progressbar",
      "aria-label": label,
      "aria-valuemin": "0",
      "aria-valuemax": String(total),
      "aria-valuenow": String(done),
    },
    segments,
  );
}
