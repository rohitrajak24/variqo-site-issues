// IST (+05:30) plain-date helpers for opened_on aging math.
const IST_OFFSET_MS = 330 * 60 * 1000;
const MS_PER_DAY = 86_400_000;
const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function two(value: number): string {
  return String(value).padStart(2, "0");
}

export function istToday(now: Date): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${two(ist.getUTCMonth() + 1)}-${two(ist.getUTCDate())}`;
}

export function istYesterday(now: Date): string {
  return istToday(new Date(now.getTime() - MS_PER_DAY));
}

function dayNumber(date: string): number | null {
  const parts = date.match(PLAIN_DATE);
  if (parts === null) {
    return null;
  }
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const value = Date.UTC(year, month - 1, day);
  const back = new Date(value);
  const real = back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day;
  return real ? value / MS_PER_DAY : null;
}

export function daysBetween(from: string, to: string): number | null {
  const start = dayNumber(from);
  const end = dayNumber(to);
  return start === null || end === null ? null : end - start;
}

export function isRealDate(date: string): boolean {
  return dayNumber(date) !== null;
}
