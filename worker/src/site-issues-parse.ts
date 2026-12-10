// Pure JSON request parsers and start-date normalization helpers for site issues.
import { isRealDate, istToday } from "./dates";
import { HttpError } from "./http";

export const DEFAULT_GM_PLANNING = "Mr. Rakesh More";
const SHORT_TEXT_MAX = 120;
const LONG_TEXT_MAX = 400;
const ALLOWED_FIELDS = new Set([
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
  "supersedes",
  "photo_key",
  "client_hold",
  "attachment_name",
  "attachment_mime",
]);
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;
const VALID_CRIT = new Set(["", "High", "Medium", "Low"]);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface SiteIssueEntryInput {
  readonly siteName: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly openedOn: string;
  readonly openedOnExplicit: boolean;
  readonly startDateProvided: boolean;
  readonly startDateUnset: 0 | 1;
  readonly criticality: "" | "High" | "Medium" | "Low";
  readonly impact: string;
  readonly currentStatus: string;
  readonly actionRequired: string;
  readonly ceoName: string;
  readonly gmPlanning: string;
  readonly resolved: 0 | 1;
  readonly supersedes: string | null;
  readonly photoKey: string;
  readonly photoKeyExplicit: boolean;
  readonly clientHold: 0 | 1 | null;
  readonly attachmentName: string;
  readonly attachmentMime: string;
}

export function bad(detail: string): HttpError {
  return new HttpError(400, "bad_entry", detail);
}

function requiredOneLine(body: Record<string, unknown>, name: string, max: number): string {
  const raw = body[name];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw bad(`${name} is required`);
  }
  const text = raw.trim();
  if (text.length > max) {
    throw bad(`${name} exceeds ${max} characters`);
  }
  if (CONTROL.test(text)) {
    throw bad(`${name} must be single-line plain text`);
  }
  return text;
}

function optionalPlainText(body: Record<string, unknown>, name: string, max: number): string {
  const raw = body[name];
  if (raw === undefined || raw === null) {
    return "";
  }
  if (typeof raw !== "string") {
    throw bad(`${name} must be a string`);
  }
  const text = raw.trim();
  if (text.length > max) {
    throw bad(`${name} exceeds ${max} characters`);
  }
  if (CONTROL.test(text)) {
    throw bad(`${name} must be single-line plain text`);
  }
  return text;
}

function optionalDate(body: Record<string, unknown>, name: string): string | null {
  const raw = body[name];
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw !== "string" || !isRealDate(raw.trim())) {
    throw bad(`${name} must be YYYY-MM-DD`);
  }
  return raw.trim();
}

export function optionalId(body: Record<string, unknown>, name: string): string | null {
  const raw = body[name];
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > SHORT_TEXT_MAX) {
    throw bad(`${name} must be a valid entry_id or omitted`);
  }
  return raw.trim();
}

function optionalPhotoKey(body: Record<string, unknown>): { readonly key: string; readonly explicit: boolean } {
  if (!Object.hasOwn(body, "photo_key") || body["photo_key"] === undefined) {
    return { key: "", explicit: false };
  }
  const raw = body["photo_key"];
  if (raw === null || raw === "") {
    return { key: "", explicit: true };
  }
  if (typeof raw !== "string" || !PHOTO_KEY_RE.test(raw.trim())) {
    throw bad("photo_key must be a valid attachment token or empty");
  }
  return { key: raw.trim(), explicit: true };
}

export function parseBoolFlag(raw: unknown, fieldName: string): 0 | 1 | null {
  if (raw === undefined || raw === null) return null;
  if (raw === false || raw === 0) return 0;
  if (raw === true || raw === 1) return 1;
  throw bad(`${fieldName} must be boolean or 0/1`);
}

function parseJsonObject(rawBody: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw bad("body is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw bad("body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function parseStartDateInput(body: Record<string, unknown>, now: Date): {
  readonly timeline: string | null;
  readonly openedOn: string;
  readonly openedOnExplicit: boolean;
  readonly startDateProvided: boolean;
  readonly startDateUnset: 0 | 1;
} {
  const hasKey = Object.hasOwn(body, "opened_on") || Object.hasOwn(body, "timeline");
  const timeline = optionalDate(body, "timeline");
  const openedExplicit = optionalDate(body, "opened_on");
  const dateProvided = openedExplicit !== null || timeline !== null;
  return {
    timeline,
    openedOn: openedExplicit ?? timeline ?? istToday(now),
    openedOnExplicit: openedExplicit !== null,
    startDateProvided: dateProvided || hasKey,
    startDateUnset: !dateProvided && hasKey ? 1 : 0,
  };
}

export function parseSiteIssueEntry(textBody: string, now: Date): SiteIssueEntryInput {
  const body = parseJsonObject(textBody);
  if (Object.keys(body).some((k) => !ALLOWED_FIELDS.has(k))) {
    throw bad("body contains an undeclared field");
  }
  const crit = optionalPlainText(body, "criticality", 16);
  if (!VALID_CRIT.has(crit)) {
    throw bad("criticality must be High, Medium, Low, or blank");
  }
  const date = parseStartDateInput(body, now);
  const photo = optionalPhotoKey(body);
  return {
    siteName: requiredOneLine(body, "site_name", SHORT_TEXT_MAX),
    issue: requiredOneLine(body, "issue", LONG_TEXT_MAX),
    timeline: date.timeline,
    responsibility: optionalPlainText(body, "responsibility", SHORT_TEXT_MAX),
    openedOn: date.openedOn,
    openedOnExplicit: date.openedOnExplicit,
    startDateProvided: date.startDateProvided,
    startDateUnset: date.startDateUnset,
    criticality: crit as "" | "High" | "Medium" | "Low",
    impact: optionalPlainText(body, "impact", LONG_TEXT_MAX),
    currentStatus: optionalPlainText(body, "current_status", LONG_TEXT_MAX),
    actionRequired: optionalPlainText(body, "action_required", LONG_TEXT_MAX),
    ceoName: optionalPlainText(body, "ceo_name", SHORT_TEXT_MAX),
    gmPlanning: optionalPlainText(body, "gm_planning", SHORT_TEXT_MAX) || DEFAULT_GM_PLANNING,
    resolved: parseBoolFlag(body["resolved"], "resolved") ?? 0,
    supersedes: optionalId(body, "supersedes"),
    photoKey: photo.key,
    photoKeyExplicit: photo.explicit,
    clientHold: parseBoolFlag(body["client_hold"], "client_hold"),
    attachmentName: optionalPlainText(body, "attachment_name", SHORT_TEXT_MAX),
    attachmentMime: optionalPlainText(body, "attachment_mime", SHORT_TEXT_MAX),
  };
}

export function resolveSupersededStartDate(
  prev: { readonly opened_on: string; readonly start_date_unset?: number },
  entry: Pick<SiteIssueEntryInput, "startDateProvided" | "startDateUnset" | "openedOnExplicit" | "openedOn" | "timeline">,
): { readonly openedOn: string; readonly startDateUnset: 0 | 1 } {
  const prevUnset: 0 | 1 = prev.start_date_unset === 1 ? 1 : 0;
  const startDateUnset: 0 | 1 = entry.startDateProvided ? entry.startDateUnset : prevUnset;
  const useEntryDate = startDateUnset === 1 || entry.openedOnExplicit || (prevUnset === 1 && entry.timeline !== null);
  return {
    openedOn: useEntryDate ? entry.openedOn : prev.opened_on,
    startDateUnset,
  };
}

export function parseHoldRequest(rawBody: string): { readonly targetId: string; readonly hold: 0 | 1 } {
  const body = parseJsonObject(rawBody);
  const targetId = optionalId(body, "entry_id");
  const hold = parseBoolFlag(body["client_hold"], "client_hold");
  if (targetId === null || hold === null) {
    throw bad("entry_id and client_hold (0 or 1) are required");
  }
  return { targetId, hold };
}
