// Site-team WhatsApp entrypoint: 1-tap check-in, direct Progress submit/fix, Issues CRUD & Virtual Group relay.
import { isFinalApprover } from "./approval-gate";
import { notifyApproversOfProgressSubmission } from "./approver-notify";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { recordSiteNoIssuesCheckin } from "./compliance";
import { istYesterday } from "./dates";
import { HttpError } from "./http";
import { listActiveMemberContacts, type MemberRow } from "./members";
import { applyQuickProgressEdit, looksLikeProgressText, parseRawProgressText, type ProgressReportInput } from "./progress-parser";
import { listSiteProgressForMember, saveSiteProgress } from "./site-progress";
import { deleteSiteProgress } from "./site-progress-delete";
import { submitSiteIssueForApproval } from "./site-issues-dispatch";
import {
  fetchMetaMediaBytes,
  firstName,
  sendInteractiveButtons,
  sendInteractiveList,
  sendNativeMedia,
  sendNativeText,
} from "./whatsapp-interactive-ui";
import type { WhatsappChannel } from "./whatsapp-routes";
import { getWhatsappSession, normalizePhoneE164, setWhatsappSessionPending, type WhatsappSessionRow } from "./whatsapp-session";
import { sendSiteIssuesMenu, tryHandleSiteIssueAction, type SiteInboundMsg } from "./whatsapp-site-issues-flow";

function memberToTeamMember(m: MemberRow): TeamMember {
  return {
    email: m.email,
    name: m.name,
    role: m.role,
    allowedSites: m.allowed_sites,
    whatsappPhone: m.whatsapp_phone,
  };
}

async function handleNoIssuesCheckin(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  now: Date,
): Promise<boolean> {
  const sites = actor.allowedSites;
  for (const s of sites) {
    await recordSiteNoIssuesCheckin(env.DB_ISSUES, s, actor.email, now);
  }
  const label = sites.join(", ") || "your site";
  await sendNativeText(env, fetcher, phone, `Got it ${firstName(actor.name)}, ${label} marked checked for today.`);
  return true;
}

async function sendSiteProgressMenu(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  now: Date,
): Promise<void> {
  const list = await listSiteProgressForMember(env.DB_ISSUES, actor, env, now);
  const report = list.rows[0];
  if (report === undefined) {
    await sendNativeText(env, fetcher, phone, "No progress sheet found yet. Paste today's progress summary text to submit.");
    return;
  }
  const rows = [
    { id: `prog_fix:${report.report_id}:financial`, title: "Financial (Cr)", description: `Achieved ${report.achieved_till_date_cr}/${report.plan_month_cr} Cr (${report.financial_pct}%)`.slice(0, 72) },
    ...report.activities.slice(0, 7).map((a, idx) => ({
      id: `prog_fix:${report.report_id}:act:${idx}`,
      title: a.name.slice(0, 24),
      description: `Ach ${a.ach_ftm}/${a.plan_ftm} · Today +${a.ach_day}`.slice(0, 72),
    })),
    { id: `prog_fix:${report.report_id}:remarks`, title: "Remarks", description: (report.remarks || "Update note").slice(0, 72) },
    { id: `prog_del_ask:${report.report_id}`, title: "Delete Sheet", description: `Remove ${report.site_name} (${report.report_date})`.slice(0, 72) },
  ];
  await sendInteractiveList(env, fetcher, phone, {
    header: `${report.site_name} (${report.report_date})`,
    body: "Tap any field to fix a number, or choose Delete Sheet:",
    buttonText: "Pick Field",
    sectionTitle: "Progress Fields",
    rows,
  });
}

async function handleProgressPastedText(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  defaultSite: string,
  rawText: string,
  now: Date,
): Promise<boolean> {
  const parsed = parseRawProgressText(rawText, defaultSite, istYesterday(now));
  const targetSite = actor.allowedSites.find((s) => s.toLowerCase() === parsed.input.site_name.toLowerCase()) ?? defaultSite;
  const draft: ProgressReportInput = { ...parsed.input, site_name: targetSite };
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "prog_confirm", "", targetSite, now, JSON.stringify(draft));
  const pct = draft.plan_month_cr > 0 ? Math.round((draft.achieved_till_date_cr / draft.plan_month_cr) * 100) : 0;
  const fixNote = parsed.corrections.length > 0 ? ` (auto-fixed ${parsed.corrections.length} %)` : "";
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `Got ${targetSite} (${draft.report_date}): Rs.${draft.achieved_till_date_cr}/${draft.plan_month_cr} Cr (${pct}%), ${parsed.parsedCount} activities${fixNote}. Submit for review?`,
    buttons: [
      { id: "prog_ok", title: "Confirm & Submit" },
      { id: "site:cancel", title: "Cancel" },
    ],
  });
  return true;
}

async function handleProgressConfirm(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  session: WhatsappSessionRow,
  now: Date,
): Promise<boolean> {
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  try {
    const saved = await saveSiteProgress(env, actor, session.pending_payload_json, now);
    if (saved.resubmitted_from !== undefined || !isFinalApprover(actor)) {
      const members = await listActiveMemberContacts(env.DB_ISSUES).catch(() => []);
      await notifyApproversOfProgressSubmission({
        env,
        members,
        report: saved.report,
        actorName: actor.name,
        isResubmission: saved.resubmitted_from !== undefined,
        now,
        fetcher,
      }).catch(() => {});
    }
    await sendNativeText(env, fetcher, phone, `Submitted ${saved.report.site_name} progress for review.`);
  } catch {
    await sendNativeText(env, fetcher, phone, "Could not save progress. Please check the numbers and try again.");
  }
  return true;
}

async function handleProgressQuickFixReply(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  session: WhatsappSessionRow,
  valueText: string,
  now: Date,
): Promise<boolean> {
  const list = await listSiteProgressForMember(env.DB_ISSUES, actor, env, now);
  const report = list.rows.find((r) => r.report_id === session.pending_ref_id);
  if (report === undefined) {
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
    await sendNativeText(env, fetcher, phone, "Progress report not found.");
    return true;
  }
  let fieldKey: string;
  try {
    fieldKey = (JSON.parse(session.pending_payload_json) as { field?: string }).field ?? "financial";
  } catch {
    fieldKey = "financial";
  }
  const edited = applyQuickProgressEdit(report, fieldKey, valueText);
  if ("error" in edited) {
    await sendNativeText(env, fetcher, phone, edited.error);
    return true;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "", "", "", now, "");
  const saved = await saveSiteProgress(env, actor, JSON.stringify(edited.updated), now);
  if (saved.resubmitted_from !== undefined || !isFinalApprover(actor)) {
    const members = await listActiveMemberContacts(env.DB_ISSUES).catch(() => []);
    await notifyApproversOfProgressSubmission({
      env,
      members,
      report: saved.report,
      actorName: actor.name,
      isResubmission: saved.resubmitted_from !== undefined,
      now,
      fetcher,
    }).catch(() => {});
  }
  await sendNativeText(env, fetcher, phone, `Updated ${report.site_name} (${edited.summary}) and sent for review.`);
  return true;
}

async function handleProgressButton(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  id: string,
  now: Date,
): Promise<boolean> {
  if (id.startsWith("prog_fix:")) {
    const rest = id.slice(9);
    const colon = rest.indexOf(":");
    const rid = rest.slice(0, colon);
    const field = rest.slice(colon + 1);
    await setWhatsappSessionPending(env.DB_ISSUES, phone, "site_prog_fix", rid, "", now, JSON.stringify({ field }));
    const hint = field === "remarks" ? "Send the updated remark:" : "Send today's value (or 'plan / ach / today'):";
    await sendNativeText(env, fetcher, phone, hint);
    return true;
  }
  if (id.startsWith("prog_del_ask:")) {
    const rid = id.slice(13);
    await sendInteractiveButtons(env, fetcher, phone, {
      body: "Delete this progress sheet?",
      buttons: [
        { id: `prog_del_ok:${rid}`, title: "Confirm Delete" },
        { id: "site:cancel", title: "Cancel" },
      ],
    });
    return true;
  }
  if (id.startsWith("prog_del_ok:")) {
    try {
      const res = await deleteSiteProgress(env.DB_ISSUES, actor, JSON.stringify({ report_id: id.slice(12), reason: "Deleted via WhatsApp" }), now);
      await sendNativeText(env, fetcher, phone, `Deleted ${res.site_name} progress sheet.`);
    } catch (err) {
      const msg = err instanceof HttpError && err.status === 403 ? (err.detail ?? "Already dispatched to CEO; ask an admin to delete") : "Could not delete progress sheet.";
      await sendNativeText(env, fetcher, phone, msg);
    }
    return true;
  }
  return false;
}

async function relayVirtualSiteGroupMessage(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly actor: TeamMember;
  readonly members: readonly MemberRow[];
  readonly defaultSite: string;
  readonly msg: SiteInboundMsg;
  readonly now: Date;
}): Promise<boolean> {
  const { env, fetcher, actor, members, defaultSite, msg, now } = opts;
  await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "", "", "", now, "");
  const siteLower = defaultSite.trim().toLowerCase();
  const senderNorm = normalizePhoneE164(msg.senderPhone);
  const media = msg.mediaId !== "" ? await fetchMetaMediaBytes(env, fetcher, msg.mediaId, msg.mediaFilename, msg.mediaMime) : null;
  const body = `${firstName(actor.name)} (${defaultSite}): ${msg.messageText.startsWith("[") && media !== null ? "sent a file/voice note" : `"${msg.messageText}"`}`;

  const list = await listSiteProgressForMember(env.DB_ISSUES, actor, env, now);
  const pendingProg = list.rows.find((r) => r.site_name.trim().toLowerCase() === siteLower && r.approval_status !== "approved");

  for (const m of members) {
    const target = normalizePhoneE164(m.whatsapp_phone);
    if (target === "" || target === senderNorm) continue;
    if (m.role === "admin") {
      if (media !== null) await sendNativeMedia(env, fetcher, target, media, body);
      const btns = [{ id: `adm:reply_site:${defaultSite}`, title: `Reply to ${defaultSite}`.slice(0, 20) }];
      if (pendingProg !== undefined) btns.push({ id: `adm:approve:${pendingProg.report_id}`, title: `Approve ${defaultSite}`.slice(0, 20) });
      await sendInteractiveButtons(env, fetcher, target, { body, buttons: btns });
    } else if (m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) {
      if (media !== null) await sendNativeMedia(env, fetcher, target, media, body);
      await sendNativeText(env, fetcher, target, body);
    }
  }
  await sendNativeText(env, fetcher, msg.senderPhone, "Shared with Vinay & Prasoon sir.");
  return true;
}

async function handleSiteCommonControls(opts: {
  readonly msg: SiteInboundMsg;
  readonly actor: TeamMember;
  readonly defaultSite: string;
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, actor, defaultSite, env, now, fetcher } = opts;
  const txt = msg.messageText.trim();
  const id = msg.buttonId;
  if (id === "site:cancel" || /^cancel$/i.test(txt)) {
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "", "", "", now, "");
    await sendNativeText(env, fetcher, msg.senderPhone, "Cancelled.");
    return true;
  }
  if (id === "site:no_issues" || /^no new issues today$/i.test(txt)) {
    return handleNoIssuesCheckin(env, fetcher, actor, msg.senderPhone, now);
  }
  if (id === "site:issues" || /^(issues|edit issues|manage issues|update issues)$/i.test(txt)) {
    await sendSiteIssuesMenu(env, fetcher, actor, msg.senderPhone, defaultSite, now, actor.allowedSites);
    return true;
  }
  if (id === "site:prog_menu" || /^(fix a number|fix progress)$/i.test(txt)) {
    await sendSiteProgressMenu(env, fetcher, actor, msg.senderPhone, now);
    return true;
  }
  if (id.startsWith("site:submit_issues:")) {
    const targetSite = id.slice(19).trim() || defaultSite;
    try {
      const res = await submitSiteIssueForApproval(env, actor, JSON.stringify({ site_name: targetSite }), now, fetcher);
      const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
      await sendNativeText(env, fetcher, msg.senderPhone, `Sent ${res.site_name} Site Issue Sheet PDF to Vinay Sir & Prasoon Sir for final approval (${okCount}/${res.results.length}).`);
    } catch {
      await sendNativeText(env, fetcher, msg.senderPhone, `Could not send ${targetSite} for approval right now.`);
    }
    return true;
  }
  if (id === "site:reply_admin") {
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "site_reply_admin", "", defaultSite, now, "");
    await sendNativeText(env, fetcher, msg.senderPhone, "Send your message or voice note for Vinay & Prasoon sir:");
    return true;
  }
  if (/^(hi|hello|menu|help)$/i.test(txt)) {
    await sendInteractiveButtons(env, fetcher, msg.senderPhone, {
      body: `Hi ${firstName(actor.name)}, how can I help with ${defaultSite}?`,
      buttons: [
        { id: "site:issues", title: "Update Issues" },
        { id: "site:prog_menu", title: "Fix Progress" },
        { id: "site:no_issues", title: "No New Issues Today" },
      ],
    });
    return true;
  }
  return false;
}

export async function tryHandleSiteTeamWebhook(
  msg: SiteInboundMsg,
  members: readonly MemberRow[],
  channels: readonly WhatsappChannel[],
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const senderPhone = normalizePhoneE164(msg.senderPhone);
  const member = members.find((m) => m.role === "editor" && normalizePhoneE164(m.whatsapp_phone) === senderPhone);
  if (member === undefined) return false;

  const actor = memberToTeamMember(member);
  const defaultSite = actor.allowedSites[0] ?? "";
  const session = await getWhatsappSession(env.DB_ISSUES, senderPhone);

  if (await handleSiteCommonControls({ msg, actor, defaultSite, env, now, fetcher })) return true;
  if (await tryHandleSiteIssueAction({ msg, actor, channels, session, defaultSite, allSites: actor.allowedSites, env, now, fetcher })) return true;
  if (msg.buttonId === "prog_ok" && session?.pending_action === "prog_confirm") {
    return handleProgressConfirm(env, fetcher, actor, senderPhone, session, now);
  }
  if (await handleProgressButton(env, fetcher, actor, senderPhone, msg.buttonId, now)) return true;
  if (session?.pending_action === "site_prog_fix" && session.pending_ref_id !== "") {
    return handleProgressQuickFixReply(env, fetcher, actor, senderPhone, session, msg.messageText, now);
  }
  if (looksLikeProgressText(msg.messageText)) {
    return handleProgressPastedText(env, fetcher, actor, senderPhone, defaultSite, msg.messageText, now);
  }
  return relayVirtualSiteGroupMessage({ env, fetcher, actor, members, defaultSite, msg, now });
}
