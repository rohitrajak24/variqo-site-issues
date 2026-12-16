// Direct WhatsApp CRUD for Site Issues (list, create, update status, resolve, attach photo, soft-delete).
import { isFinalApprover } from "./approval-gate";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { istToday } from "./dates";
import { storeInboundClientMedia } from "./media";
import { listSiteIssuesForMember, saveSiteIssue } from "./site-issues";
import { deleteSiteIssue } from "./site-issues-delete";
import {
  findActorIssue,
  findCeoNameForSite,
  tryHandleIssueFieldEdit,
} from "./whatsapp-site-issues-edit";
import {
  fetchMetaMediaBytes,
  sendInteractiveButtons,
  sendInteractiveList,
  sendNativeText,
} from "./whatsapp-interactive-ui";
import type { WhatsappChannel } from "./whatsapp-routes";
import { setWhatsappSessionPending, type WhatsappSessionRow } from "./whatsapp-session";

export interface SiteInboundMsg {
  readonly waMessageId: string;
  readonly replyToMsgId: string;
  readonly senderPhone: string;
  readonly messageType: string;
  readonly messageText: string;
  readonly buttonId: string;
  readonly mediaId: string;
  readonly mediaFilename: string;
  readonly mediaMime: string;
}

type IssueListRow = { readonly id: string; readonly title: string; readonly description: string };

function toIssuePickRow(r: import("./site-issues").SiteIssueRow): IssueListRow {
  return {
    id: `iss_pick:${r.entry_id}`,
    title: `${r.site_name}: ${r.issue}`.slice(0, 24),
    description: `${r.criticality === "High" ? "HIGH" : r.criticality || "Open"} · ${r.aging_days}d · ${r.action_required || r.current_status || "Pending"}`.slice(0, 72),
  };
}

function buildSitePickerRows(
  listRows: readonly import("./site-issues").SiteIssueRow[],
  actor: TeamMember,
  allSites: readonly string[],
): IssueListRow[] {
  const counts = new Map<string, { site: string; count: number }>();
  for (const r of listRows) {
    if (r.resolved !== 0) continue;
    const clean = r.site_name.trim();
    const key = clean.toLowerCase();
    const prev = counts.get(key);
    counts.set(key, { site: prev?.site ?? clean, count: (prev?.count ?? 0) + 1 });
  }
  for (const s of allSites) {
    const clean = s.trim();
    const key = clean.toLowerCase();
    if (clean !== "" && !counts.has(key)) counts.set(key, { site: clean, count: 0 });
  }
  const canSubmit = listRows.length > 0 && (actor.role !== "admin" || !isFinalApprover(actor));
  const top: IssueListRow[] = [
    { id: "iss_new_pick", title: "+ Add New Issue", description: `Pick from ${allSites.length || counts.size || "tracked"} sites`.slice(0, 72) },
    ...(canSubmit ? [{ id: "site:submit_pick", title: "Send for Approval", description: "Pick a site PDF to send for final approval" }] : []),
  ];
  const ranked = [...counts.values()].sort((a, b) => b.count - a.count || a.site.localeCompare(b.site));
  const siteRows: IssueListRow[] = ranked.slice(0, 10 - top.length).map((e) => ({
    id: `iss_site:${e.site}`,
    title: e.site.slice(0, 24),
    description: `${e.count} open issue${e.count === 1 ? "" : "s"} · tap to view/edit`.slice(0, 72),
  }));
  return [...top, ...siteRows];
}

function buildPaginatedSiteIssueRows(
  scopedRows: readonly import("./site-issues").SiteIssueRow[],
  actor: TeamMember,
  targetSite: string,
  offset: number,
): IssueListRow[] {
  const top: IssueListRow[] = [
    { id: `iss_new:${targetSite}`, title: "+ Add New Issue", description: `Log a new issue on ${targetSite}`.slice(0, 72) },
  ];
  if (scopedRows.length > 0) {
    top.push(
      actor.role === "admin" && isFinalApprover(actor)
        ? { id: `adm:approve_issue:${targetSite}`, title: "Approve & Send", description: `Approve & send ${targetSite} PDF to CEO & GM`.slice(0, 72) }
        : { id: `site:submit_issues:${targetSite}`, title: "Send for Approval", description: `Send ${targetSite} PDF for final approval`.slice(0, 72) },
    );
  }
  const slots = 10 - top.length;
  if (scopedRows.length <= slots) return [...top, ...scopedRows.map(toIssuePickRow)];
  const safeOffset = Math.max(0, Math.min(offset, scopedRows.length - 1));
  const pageSize = Math.max(1, slots - 1);
  const page = scopedRows.slice(safeOffset, safeOffset + pageSize);
  const remaining = scopedRows.length - (safeOffset + page.length);
  const navRow: IssueListRow = remaining > 0
    ? { id: `iss_page:${targetSite}:${safeOffset + page.length}`, title: "More Issues ->", description: `${remaining} more on ${targetSite}`.slice(0, 72) }
    : { id: `iss_page:${targetSite}:0`, title: "Back to First", description: `Show first ${pageSize} issues on ${targetSite}`.slice(0, 72) };
  return [...top, ...page.map(toIssuePickRow), navRow];
}

function buildAllSitesIssueRows(
  scoped: readonly import("./site-issues").SiteIssueRow[],
  actor: TeamMember,
  allSites: readonly string[],
): IssueListRow[] {
  const canSubmit = scoped.length > 0 && (actor.role !== "admin" || !isFinalApprover(actor));
  return [
    { id: "iss_new_pick", title: "+ Add New Issue", description: `Pick from ${allSites.length || "tracked"} sites`.slice(0, 72) },
    ...(canSubmit ? [{ id: "site:submit_pick", title: "Send for Approval", description: "Pick a site PDF to send for final approval" }] : []),
    ...scoped.slice(0, 8).map(toIssuePickRow),
  ];
}

function buildIssueMenuListSpec(
  listRows: readonly import("./site-issues").SiteIssueRow[],
  actor: TeamMember,
  defaultSite: string,
  allSites: readonly string[],
  opts: { readonly siteFilter?: string; readonly offset?: number },
): { readonly header: string; readonly body: string; readonly buttonText: string; readonly sectionTitle: string; readonly rows: IssueListRow[] } {
  const siteFilter = (opts.siteFilter ?? "").trim();
  const isSingleSite = actor.role !== "admin" && allSites.length <= 1 && defaultSite !== "";
  if (siteFilter === "" && !isSingleSite && listRows.length > 7) {
    return {
      header: "Site Issues by Site",
      body: `${listRows.length} open issues across sites. Pick a site to view or edit:`,
      buttonText: "Choose Site",
      sectionTitle: "Sites",
      rows: buildSitePickerRows(listRows, actor, allSites),
    };
  }
  const targetSite = siteFilter || (isSingleSite ? defaultSite : "");
  const scoped = targetSite === ""
    ? listRows
    : listRows.filter((r) => r.site_name.trim().toLowerCase() === targetSite.toLowerCase());
  const rows = targetSite === ""
    ? buildAllSitesIssueRows(scoped, actor, allSites)
    : buildPaginatedSiteIssueRows(scoped, actor, targetSite, opts.offset ?? 0);
  return {
    header: targetSite === "" ? "Site Issues" : `${targetSite} Issues`.slice(0, 24),
    body: scoped.length === 0 ? "No open issues right now. Tap below to add one:" : "Select an issue to edit, update, resolve, or delete:",
    buttonText: "Choose Issue",
    sectionTitle: targetSite || "All Sites",
    rows,
  };
}

export async function sendSiteIssuesMenu(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  defaultSite: string,
  now: Date,
  allSites: readonly string[] = [],
  opts: { readonly siteFilter?: string; readonly offset?: number } = {},
): Promise<void> {
  const list = await listSiteIssuesForMember(env.DB_ISSUES, actor, null, false, now);
  await sendInteractiveList(env, fetcher, phone, buildIssueMenuListSpec(list.rows, actor, defaultSite, allSites, opts));
}

export async function sendSubmitApprovalSitePicker(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  now: Date,
): Promise<void> {
  const list = await listSiteIssuesForMember(env.DB_ISSUES, actor, null, false, now);
  const counts = new Map<string, { site: string; count: number }>();
  for (const r of list.rows) {
    if (r.resolved !== 0 || r.client_hold !== 0) continue;
    const clean = r.site_name.trim();
    const key = clean.toLowerCase();
    const prev = counts.get(key);
    counts.set(key, { site: prev?.site ?? clean, count: (prev?.count ?? 0) + 1 });
  }
  const fallback = actor.allowedSites.map((s) => ({ site: s.trim(), count: 0 })).filter((x) => x.site !== "");
  const entries = (counts.size > 0 ? [...counts.values()] : fallback).slice(0, 10);
  if (entries.length === 0) {
    await sendNativeText(env, fetcher, phone, "No open site issues available to send for approval.");
    return;
  }
  await sendInteractiveList(env, fetcher, phone, {
    header: "Send for Approval",
    body: "Pick which site's Site Issue Sheet PDF to send for Vinay Sir, Prasoon Sir & Prince Sir approval:",
    buttonText: "Pick Site",
    sectionTitle: "Sites",
    rows: entries.map((e) => ({
      id: `site:submit_issues:${e.site}`,
      title: e.site.slice(0, 24),
      description: `${e.count} open issue${e.count === 1 ? "" : "s"} · send for approval`.slice(0, 72),
    })),
  });
}

export function sendAfterIssueChangeButtons(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  siteName: string,
  body: string,
  editId?: string,
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  const actionBtn =
    actor.role === "admin" && isFinalApprover(actor)
      ? { id: `adm:approve_issue:${siteName}`, title: "Approve & Send" }
      : { id: `site:submit_issues:${siteName}`, title: "Send for Approval" };
  const buttons = [
    ...(editId !== undefined ? [{ id: `iss_edit_menu:${editId}`, title: "Add Details / Edit" }] : []),
    actionBtn,
    { id: `iss_site:${siteName}`, title: `${siteName} Issues`.slice(0, 20) },
  ];
  return sendInteractiveButtons(env, fetcher, phone, { body, buttons });
}

async function resolveIssueViaWa(env: WorkerEnv, fetcher: KeyFetcher, actor: TeamMember, phone: string, entryId: string, now: Date): Promise<void> {
  const row = await findActorIssue(env.DB_ISSUES, actor, entryId, now);
  if (row === undefined) {
    await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
    return;
  }
  await saveSiteIssue(
    env.DB_ISSUES,
    actor,
    JSON.stringify({
      site_name: row.site_name,
      issue: row.issue,
      timeline: row.timeline,
      responsibility: row.responsibility,
      opened_on: row.opened_on,
      criticality: row.criticality,
      impact: row.impact,
      current_status: row.current_status || "Resolved",
      action_required: row.action_required,
      ceo_name: row.ceo_name,
      gm_planning: row.gm_planning,
      resolved: 1,
      supersedes: row.entry_id,
    }),
    now,
  );
  await sendAfterIssueChangeButtons(env, fetcher, actor, phone, row.site_name, `Marked resolved on ${row.site_name}.`);
}

async function saveIssueStatusViaWa(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  entryId: string,
  statusText: string,
  now: Date,
): Promise<void> {
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  const row = await findActorIssue(env.DB_ISSUES, actor, entryId, now);
  if (row === undefined) {
    await sendNativeText(env, fetcher, phone, "That issue was already updated or closed.");
    return;
  }
  const saved = await saveSiteIssue(
    env.DB_ISSUES,
    actor,
    JSON.stringify({
      site_name: row.site_name,
      issue: row.issue,
      timeline: row.timeline,
      responsibility: row.responsibility,
      opened_on: row.opened_on,
      criticality: row.criticality,
      impact: row.impact,
      current_status: statusText.trim().slice(0, 380),
      action_required: row.action_required,
      ceo_name: row.ceo_name,
      gm_planning: row.gm_planning,
      resolved: 0,
      supersedes: row.entry_id,
    }),
    now,
  );
  await sendAfterIssueChangeButtons(env, fetcher, actor, phone, row.site_name, `Updated on ${row.site_name}.`, saved.entry.entry_id);
}

async function tryStoreWaMedia(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  msg: SiteInboundMsg,
  actorEmail: string,
  now: Date,
): Promise<{ readonly photoKey: string; readonly name: string; readonly mime: string }> {
  if (msg.mediaId === "") return { photoKey: "", name: "", mime: "" };
  const bin = await fetchMetaMediaBytes(env, fetcher, msg.mediaId, msg.mediaFilename, msg.mediaMime);
  if (bin === null) return { photoKey: "", name: "", mime: "" };
  try {
    const saved = await storeInboundClientMedia(env, bin.bytes, bin.mimeType, bin.filename, actorEmail, now);
    return { photoKey: saved.photoKey, name: saved.cleanName, mime: saved.mime };
  } catch {
    return { photoKey: "", name: "", mime: "" };
  }
}

async function attachPhotoToIssueViaWa(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  entryId: string,
  msg: SiteInboundMsg,
  now: Date,
): Promise<void> {
  if (msg.mediaId === "") {
    await sendNativeText(env, fetcher, phone, "Please send a photo or PDF, or type Cancel.");
    return;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  const row = await findActorIssue(env.DB_ISSUES, actor, entryId, now);
  if (row === undefined) {
    await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
    return;
  }
  const saved = await tryStoreWaMedia(env, fetcher, msg, actor.email, now);
  if (saved.photoKey === "") {
    await sendNativeText(env, fetcher, phone, "Could not save that attachment. Please try again.");
    return;
  }
  const savedIssue = await saveSiteIssue(
    env.DB_ISSUES,
    actor,
    JSON.stringify({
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
      photo_key: saved.photoKey,
      attachment_name: saved.name,
      attachment_mime: saved.mime,
    }),
    now,
  );
  await sendAfterIssueChangeButtons(env, fetcher, actor, phone, row.site_name, `Attachment added to ${row.site_name} issue.`, savedIssue.entry.entry_id);
}

async function createNewIssueViaWa(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly actor: TeamMember;
  readonly channels: readonly WhatsappChannel[];
  readonly phone: string;
  readonly siteName: string;
  readonly payloadJson: string;
  readonly msg: SiteInboundMsg;
  readonly now: Date;
}): Promise<void> {
  const { env, fetcher, actor, channels, phone, siteName, payloadJson, msg, now } = opts;
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  let prio = "Medium";
  try {
    const parsed = JSON.parse(payloadJson) as { criticality?: string };
    if (parsed.criticality === "High" || parsed.criticality === "Medium" || parsed.criticality === "Low") {
      prio = parsed.criticality;
    }
  } catch {
    prio = "Medium";
  }
  const att = await tryStoreWaMedia(env, fetcher, msg, actor.email, now);
  const text = msg.messageText.trim().slice(0, 380);
  const saved = await saveSiteIssue(
    env.DB_ISSUES,
    actor,
    JSON.stringify({
      site_name: siteName,
      issue: text,
      opened_on: istToday(now),
      criticality: prio,
      current_status: "Logged via WhatsApp",
      ceo_name: findCeoNameForSite(channels, siteName),
      resolved: 0,
      ...(att.photoKey !== "" ? { photo_key: att.photoKey, attachment_name: att.name, attachment_mime: att.mime } : {}),
    }),
    now,
  );
  await sendAfterIssueChangeButtons(env, fetcher, actor, phone, siteName, `Added to ${siteName} issues.`, saved.entry.entry_id);
}

async function handleIssueButtonPart1(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  id: string,
  now: Date,
): Promise<boolean> {
  if (id.startsWith("iss_pick:")) {
    const row = await findActorIssue(env.DB_ISSUES, actor, id.slice(9), now);
    if (row === undefined) {
      await sendNativeText(env, fetcher, phone, "That issue is no longer open.");
      return true;
    }
    const prioTag = [row.criticality || "Open", row.aging_days > 0 ? `${row.aging_days}d` : ""].filter((x) => x !== "").join(" · ");
    const lines = [
      `*${row.site_name}* (${prioTag})`,
      `*${row.issue}*`,
      ...(row.action_required ? [`Action Required: ${row.action_required.slice(0, 140)}`] : []),
      `Status: ${row.current_status || "Pending"}`,
    ];
    await sendInteractiveButtons(env, fetcher, phone, {
      body: lines.join("\n"),
      buttons: [
        { id: `iss_edit_menu:${row.entry_id}`, title: "Edit Issue" },
        { id: `iss_upd:${row.entry_id}`, title: "Update Status" },
        { id: `iss_more:${row.entry_id}`, title: "Resolve / Delete" },
      ],
    });
    return true;
  }
  if (id.startsWith("iss_res:")) {
    await resolveIssueViaWa(env, fetcher, actor, phone, id.slice(8), now);
    return true;
  }
  if (id.startsWith("iss_upd:")) {
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_iss_upd", id.slice(8), "", now, "");
    await sendNativeText(env, fetcher, phone, "Send the latest status in 1 line:");
    return true;
  }
  if (id.startsWith("iss_more:")) {
    const eid = id.slice(9);
    await sendInteractiveButtons(env, fetcher, phone, {
      body: "Choose an action:",
      buttons: [
        { id: `iss_res:${eid}`, title: "Mark Resolved" },
        { id: `iss_photo:${eid}`, title: "Attach Photo" },
        { id: `iss_del_ask:${eid}`, title: "Delete Issue" },
      ],
    });
    return true;
  }
  return false;
}

async function handleIssueButtonPart2(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  id: string,
  defaultSite: string,
  allSites: readonly string[],
  now: Date,
): Promise<boolean> {
  if (id.startsWith("iss_site:")) {
    await sendSiteIssuesMenu(env, fetcher, actor, phone, defaultSite, now, allSites, { siteFilter: id.slice(9) });
    return true;
  }
  if (id.startsWith("iss_page:")) {
    const rest = id.slice(9);
    const colon = rest.lastIndexOf(":");
    const site = colon > 0 ? rest.slice(0, colon) : defaultSite;
    const offset = colon > 0 ? Number.parseInt(rest.slice(colon + 1), 10) || 0 : 0;
    await sendSiteIssuesMenu(env, fetcher, actor, phone, defaultSite, now, allSites, { siteFilter: site, offset });
    return true;
  }
  if (id === "iss_new_pick") {
    const sites = (actor.role === "admin" ? allSites : actor.allowedSites).slice(0, 10);
    await sendInteractiveList(env, fetcher, phone, {
      header: "New Issue",
      body: "Pick which site this issue is for:",
      buttonText: "Pick Site",
      sectionTitle: "Sites",
      rows: sites.map((s) => ({ id: `iss_new:${s}`, title: s.slice(0, 24), description: `Log new issue on ${s}`.slice(0, 72) })),
    });
    return true;
  }
  if (id.startsWith("iss_photo:")) {
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_iss_photo", id.slice(10), "", now, "");
    await sendNativeText(env, fetcher, phone, "Send the photo or PDF now:");
    return true;
  }
  if (id.startsWith("iss_del_ask:")) {
    const eid = id.slice(12);
    await sendInteractiveButtons(env, fetcher, phone, {
      body: "Delete this issue permanently from active lists?",
      buttons: [
        { id: `iss_del_ok:${eid}`, title: "Confirm Delete" },
        { id: "site:cancel", title: "Cancel" },
      ],
    });
    return true;
  }
  if (id.startsWith("iss_del_ok:")) {
    const res = await deleteSiteIssue(env.DB_ISSUES, actor, JSON.stringify({ entry_id: id.slice(11), reason: "Deleted via WhatsApp" }), now);
    await sendAfterIssueChangeButtons(env, fetcher, actor, phone, res.site_name, `Deleted from ${res.site_name}.`);
    return true;
  }
  if (id.startsWith("iss_new:")) {
    const site = id.slice(8) || defaultSite;
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_iss_new_prio", "", site, now, "");
    await sendInteractiveButtons(env, fetcher, phone, {
      body: `Priority for new ${site} issue:`,
      buttons: [
        { id: "iss_new_p:High", title: "High" },
        { id: "iss_new_p:Medium", title: "Medium" },
        { id: "iss_new_p:Low", title: "Low" },
      ],
    });
    return true;
  }
  return false;
}

async function tryHandlePendingIssueInput(opts: {
  readonly msg: SiteInboundMsg;
  readonly actor: TeamMember;
  readonly channels: readonly WhatsappChannel[];
  readonly session: WhatsappSessionRow | null;
  readonly defaultSite: string;
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, actor, channels, session, defaultSite, env, now, fetcher } = opts;
  const phone = msg.senderPhone;
  const id = msg.buttonId;
  if (id.startsWith("iss_new_p:")) {
    const site = session?.pending_site || defaultSite;
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_iss_new_text", "", site, now, JSON.stringify({ criticality: id.slice(10) }));
    await sendNativeText(env, fetcher, phone, `Send the ${site} issue in 1 line (or a photo with caption):`);
    return true;
  }
  if (session?.pending_action === "site_iss_upd" && session.pending_ref_id !== "") {
    await saveIssueStatusViaWa(env, fetcher, actor, phone, session.pending_ref_id, msg.messageText, now);
    return true;
  }
  if (session?.pending_action === "site_iss_photo" && session.pending_ref_id !== "") {
    await attachPhotoToIssueViaWa(env, fetcher, actor, phone, session.pending_ref_id, msg, now);
    return true;
  }
  if (session?.pending_action === "site_iss_new_text") {
    await createNewIssueViaWa({ env, fetcher, actor, channels, phone, siteName: session.pending_site || defaultSite, payloadJson: session.pending_payload_json, msg, now });
    return true;
  }
  return false;
}

export async function tryHandleSiteIssueAction(opts: {
  readonly msg: SiteInboundMsg;
  readonly actor: TeamMember;
  readonly channels: readonly WhatsappChannel[];
  readonly session: WhatsappSessionRow | null;
  readonly defaultSite: string;
  readonly allSites?: readonly string[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, actor, channels, session, defaultSite, env, now, fetcher } = opts;
  const allSites = opts.allSites ?? actor.allowedSites;
  const phone = msg.senderPhone;
  const id = msg.buttonId;
  if (await handleIssueButtonPart1(env, fetcher, actor, phone, id, now)) return true;
  if (await handleIssueButtonPart2(env, fetcher, actor, phone, id, defaultSite, allSites, now)) return true;
  if (await tryHandleIssueFieldEdit({ env, fetcher, actor, channels, allSites, session, phone, buttonId: id, messageText: msg.messageText, now })) {
    return true;
  }
  return tryHandlePendingIssueInput({ msg, actor, channels, session, defaultSite, env, now, fetcher });
}
