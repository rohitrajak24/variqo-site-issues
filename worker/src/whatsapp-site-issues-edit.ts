// Full-field interactive WhatsApp editing for Site Issues (Site Team + Admins).
import { isFinalApprover } from "./approval-gate";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { isRealDate, istToday } from "./dates";
import { listSiteIssuesForMember, saveSiteIssue, type SiteIssueRow } from "./site-issues";
import {
  sendInteractiveButtons,
  sendInteractiveList,
  sendNativeText,
} from "./whatsapp-interactive-ui";
import type { WhatsappChannel } from "./whatsapp-routes";
import { setWhatsappSessionPending, type WhatsappSessionRow } from "./whatsapp-session";

export type EditableIssueField =
  | "issue"
  | "current_status"
  | "action_required"
  | "criticality"
  | "responsibility"
  | "impact"
  | "opened_on"
  | "site_name";

export const EDITABLE_FIELD_LABELS: Readonly<Record<EditableIssueField, string>> = {
  issue: "Issue Text",
  current_status: "Status",
  action_required: "Action Required",
  criticality: "Priority",
  responsibility: "Responsibility",
  impact: "Impact",
  opened_on: "Start Date",
  site_name: "Site",
};

export const EDITABLE_FIELD_PROMPTS: Readonly<Record<EditableIssueField, string>> = {
  issue: "Send the corrected issue description:",
  current_status: "Send the latest status in 1 line:",
  action_required: "Send the action required (or 'none' to clear):",
  criticality: "Pick the priority:",
  responsibility: "Send who is responsible (name/role):",
  impact: "Send the impact on work (or 'none' to clear):",
  opened_on: "Send the start date (DD.MM.YYYY or YYYY-MM-DD, or 'none' to clear):",
  site_name: "Pick the site for this issue:",
};

export function findActorIssue(
  db: D1Database,
  actor: TeamMember,
  entryId: string,
  now: Date,
): Promise<SiteIssueRow | undefined> {
  return listSiteIssuesForMember(db, actor, null, false, now).then((list) =>
    list.rows.find((r) => r.entry_id === entryId),
  );
}

export function findCeoNameForSite(channels: readonly WhatsappChannel[], siteName: string): string {
  const clean = siteName.trim().toLowerCase();
  const ch = channels.find((c) => c.allowed_sites.some((s) => s.trim().toLowerCase() === clean));
  return ch?.ceo_name ?? "";
}

export function parseUserDate(raw: string, todayIso: string): string | null {
  const clean = raw.trim();
  let iso = "";
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(clean);
  if (isoMatch !== null) {
    iso = `${isoMatch[1]}-${isoMatch[2]!.padStart(2, "0")}-${isoMatch[3]!.padStart(2, "0")}`;
  } else {
    const dmyMatch = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(clean);
    if (dmyMatch !== null) {
      iso = `${dmyMatch[3]}-${dmyMatch[2]!.padStart(2, "0")}-${dmyMatch[1]!.padStart(2, "0")}`;
    }
  }
  if (iso === "" || !isRealDate(iso) || iso > todayIso) return null;
  return iso;
}

export async function sendIssueFieldEditMenu(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  row: SiteIssueRow,
): Promise<void> {
  const canMoveSite = actor.role === "admin" || actor.allowedSites.length > 1;
  const rows: Array<{ id: string; title: string; description: string }> = [
    { id: `iss_fld:${row.entry_id}:issue`, title: "Issue Text", description: row.issue.slice(0, 72) },
    { id: `iss_fld:${row.entry_id}:current_status`, title: "Status", description: (row.current_status || "Pending").slice(0, 72) },
    { id: `iss_fld:${row.entry_id}:criticality`, title: "Priority", description: row.criticality || "Not set" },
    { id: `iss_fld:${row.entry_id}:responsibility`, title: "Responsibility", description: (row.responsibility || "Not set").slice(0, 72) },
    { id: `iss_fld:${row.entry_id}:impact`, title: "Impact", description: (row.impact || "Not set").slice(0, 72) },
    { id: `iss_fld:${row.entry_id}:action_required`, title: "Action Required", description: (row.action_required || "Not set").slice(0, 72) },
    { id: `iss_fld:${row.entry_id}:opened_on`, title: "Start Date", description: row.opened_on || "Not set" },
  ];
  if (canMoveSite) {
    rows.push({ id: `iss_fld:${row.entry_id}:site_name`, title: "Site", description: row.site_name });
  }
  rows.push(
    { id: `iss_photo:${row.entry_id}`, title: "Attach Photo", description: row.attachment_name || "Add or replace photo/PDF" },
    { id: `iss_del_ask:${row.entry_id}`, title: "Delete Issue", description: "Remove from active tracker" },
  );
  await sendInteractiveList(env, fetcher, phone, {
    header: "Edit Issue",
    body: `${row.site_name}: ${row.issue}`.slice(0, 120),
    buttonText: "Pick Field",
    sectionTitle: "Editable Fields",
    rows: rows.slice(0, 10),
  });
}

function buildUpdatedPayload(
  row: SiteIssueRow,
  field: EditableIssueField,
  value: string,
  channels: readonly WhatsappChannel[],
): Record<string, unknown> {
  const base: Record<string, unknown> = {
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
  };
  if ((field === "impact" || field === "action_required") && /^(none|clear)$/i.test(value.trim())) {
    base[field] = "";
  } else if (field === "opened_on") {
    base["opened_on"] = value;
    base["timeline"] = value === "" ? null : value;
  } else if (field === "site_name") {
    base["site_name"] = value;
    const routedCeo = findCeoNameForSite(channels, value);
    if (routedCeo !== "") base["ceo_name"] = routedCeo;
  } else {
    base[field] = value;
  }
  return base;
}

export async function saveEditedIssueField(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly actor: TeamMember;
  readonly channels: readonly WhatsappChannel[];
  readonly phone: string;
  readonly entryId: string;
  readonly field: EditableIssueField;
  readonly value: string;
  readonly now: Date;
}): Promise<void> {
  const { env, fetcher, actor, channels, phone, entryId, field, value, now } = opts;
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  const row = await findActorIssue(env.DB_ISSUES, actor, entryId, now);
  if (row === undefined) {
    await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
    return;
  }
  const clean = value.trim().slice(0, field === "issue" || field === "current_status" || field === "impact" || field === "action_required" ? 380 : 110);
  if ((field === "issue" || field === "responsibility") && clean === "") {
    await sendNativeText(env, fetcher, phone, `${EDITABLE_FIELD_LABELS[field]} cannot be empty.`);
    return;
  }
  const payload = buildUpdatedPayload(row, field, clean, channels);
  const saved = await saveSiteIssue(env.DB_ISSUES, actor, JSON.stringify(payload), now);
  const actionBtn =
    actor.role === "admin" && isFinalApprover(actor)
      ? { id: `adm:approve_issue:${saved.entry.site_name}`, title: "Approve & Send" }
      : { id: `site:submit_issues:${saved.entry.site_name}`, title: "Send for Approval" };
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `Updated ${EDITABLE_FIELD_LABELS[field]} on ${saved.entry.site_name}.`,
    buttons: [
      { id: `iss_edit_menu:${saved.entry.entry_id}`, title: "Edit More" },
      actionBtn,
      { id: `iss_site:${saved.entry.site_name}`, title: `${saved.entry.site_name} Issues`.slice(0, 20) },
    ],
  });
}

async function handleFieldPickerTap(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly actor: TeamMember;
  readonly allSites: readonly string[];
  readonly phone: string;
  readonly entryId: string;
  readonly field: EditableIssueField;
  readonly now: Date;
}): Promise<boolean> {
  const { env, fetcher, actor, allSites, phone, entryId, field, now } = opts;
  const row = await findActorIssue(env.DB_ISSUES, actor, entryId, now);
  if (row === undefined) {
    await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
    return true;
  }
  if (field === "criticality") {
    await sendInteractiveButtons(env, fetcher, phone, {
      body: `Current priority is ${row.criticality || "Not set"}. Pick new priority:`,
      buttons: [
        { id: `iss_set_p:${entryId}:High`, title: "High" },
        { id: `iss_set_p:${entryId}:Medium`, title: "Medium" },
        { id: `iss_set_p:${entryId}:Low`, title: "Low" },
      ],
    });
    return true;
  }
  if (field === "site_name") {
    const sites = (actor.role === "admin" ? allSites : actor.allowedSites).slice(0, 10);
    await sendInteractiveList(env, fetcher, phone, {
      header: "Move Issue",
      body: `Pick the correct site for "${row.issue.slice(0, 60)}":`,
      buttonText: "Pick Site",
      sectionTitle: "Sites",
      rows: sites.map((s) => ({ id: `iss_set_site:${entryId}:${s}`, title: s.slice(0, 24), description: s === row.site_name ? "Current site" : `Move to ${s}`.slice(0, 72) })),
    });
    return true;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_iss_field", entryId, row.site_name, now, JSON.stringify({ field }));
  const curVal = String(row[field] ?? "").trim();
  const suffix = curVal !== "" && field !== "opened_on" ? `\nCurrent: ${curVal.slice(0, 100)}` : "";
  await sendNativeText(env, fetcher, phone, `${EDITABLE_FIELD_PROMPTS[field]}${suffix}`);
  return true;
}

function isEditableField(val: string): val is EditableIssueField {
  return val in EDITABLE_FIELD_LABELS;
}

function parseEditFieldPayload(rawJson: string): EditableIssueField {
  try {
    const parsed = JSON.parse(rawJson) as { field?: string };
    return typeof parsed.field === "string" && isEditableField(parsed.field) ? parsed.field : "issue";
  } catch {
    return "issue";
  }
}

function resolveEditedFieldValue(field: EditableIssueField, messageText: string, todayIso: string): string | null {
  if (field !== "opened_on") return messageText;
  if (/^(none|clear)$/i.test(messageText.trim())) return "";
  return parseUserDate(messageText, todayIso);
}

export async function tryHandleIssueFieldEdit(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly actor: TeamMember;
  readonly channels: readonly WhatsappChannel[];
  readonly allSites: readonly string[];
  readonly session: WhatsappSessionRow | null;
  readonly phone: string;
  readonly buttonId: string;
  readonly messageText: string;
  readonly now: Date;
}): Promise<boolean> {
  const { env, fetcher, actor, channels, allSites, session, phone, buttonId, messageText, now } = opts;
  if (buttonId.startsWith("iss_edit_menu:")) {
    const row = await findActorIssue(env.DB_ISSUES, actor, buttonId.slice(14), now);
    if (row === undefined) {
      await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
      return true;
    }
    await sendIssueFieldEditMenu(env, fetcher, actor, phone, row);
    return true;
  }
  if (buttonId.startsWith("iss_fld:")) {
    const rest = buttonId.slice(8);
    const colon = rest.indexOf(":");
    const entryId = rest.slice(0, colon);
    const field = rest.slice(colon + 1);
    return isEditableField(field) ? handleFieldPickerTap({ env, fetcher, actor, allSites, phone, entryId, field, now }) : false;
  }
  if (buttonId.startsWith("iss_set_p:") || buttonId.startsWith("iss_set_site:")) {
    const isPrio = buttonId.startsWith("iss_set_p:");
    const rest = buttonId.slice(isPrio ? 10 : 13);
    const colon = rest.indexOf(":");
    await saveEditedIssueField({ env, fetcher, actor, channels, phone, entryId: rest.slice(0, colon), field: isPrio ? "criticality" : "site_name", value: rest.slice(colon + 1), now });
    return true;
  }
  if (session?.pending_action === "site_iss_field" && session.pending_ref_id !== "") {
    const field = parseEditFieldPayload(session.pending_payload_json);
    const val = resolveEditedFieldValue(field, messageText, istToday(now));
    if (val === null) {
      await sendNativeText(env, fetcher, phone, "Please send date as DD.MM.YYYY or YYYY-MM-DD (or 'none' to clear), or type Cancel:");
      return true;
    }
    await saveEditedIssueField({ env, fetcher, actor, channels, phone, entryId: session.pending_ref_id, field, value: val, now });
    return true;
  }
  return false;
}
