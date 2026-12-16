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
  sendSmartInteractiveOrTemplate,
} from "./whatsapp-interactive-ui";
import { sanitizeParam } from "./whatsapp-dispatch";
import type { WhatsappChannel } from "./whatsapp-routes";
import { getWhatsappSession, isWithinFreeWindow, normalizePhoneE164, setWhatsappSessionPending, type WhatsappSessionRow } from "./whatsapp-session";
import { sendSiteIssuesMenu, sendSubmitApprovalSitePicker, tryHandleSiteIssueAction, type SiteInboundMsg } from "./whatsapp-site-issues-flow";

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
  await sendNativeText(env, fetcher, phone, `Checked — ${label} updated for today.`);
  return true;
}

async function sendReportFieldPicker(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  report: import("./site-progress").ProgressReportOut,
): Promise<void> {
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

async function sendSiteProgressMenu(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  now: Date,
): Promise<void> {
  const list = await listSiteProgressForMember(env.DB_ISSUES, actor, env, now);
  if (list.rows.length === 0) {
    await sendNativeText(env, fetcher, phone, "No progress sheet found yet. Paste today's progress summary text to submit.");
    return;
  }
  if (list.rows.length > 1) {
    await sendInteractiveList(env, fetcher, phone, {
      header: "Daily Progress",
      body: "Select a site progress sheet to fix or delete:",
      buttonText: "Pick Sheet",
      sectionTitle: "Recent Sheets",
      rows: list.rows.slice(0, 10).map((r) => ({
        id: `prog_pick:${r.report_id}`,
        title: `${r.site_name} (${r.report_date})`.slice(0, 24),
        description: `${r.financial_pct}% achieved · ${r.approval_status}`.slice(0, 72),
      })),
    });
    return;
  }
  await sendReportFieldPicker(env, fetcher, phone, list.rows[0]!);
}

async function handleProgressPastedText(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  knownSites: readonly string[],
  rawText: string,
  now: Date,
): Promise<boolean> {
  const fallbackSite = knownSites[0] ?? actor.allowedSites[0] ?? "";
  const parsed = parseRawProgressText(rawText, fallbackSite, istYesterday(now));
  const pool = knownSites.length > 0 ? knownSites : actor.allowedSites;
  const targetSite = pool.find((s) => s.trim().toLowerCase() === parsed.input.site_name.trim().toLowerCase()) ?? parsed.input.site_name ?? fallbackSite;
  const draft: ProgressReportInput = { ...parsed.input, site_name: targetSite };
  await setWhatsappSessionPending(env.DB_ISSUES, phone, "prog_confirm", "", targetSite, now, JSON.stringify(draft));
  const pct = draft.plan_month_cr > 0 ? Math.round((draft.achieved_till_date_cr / draft.plan_month_cr) * 100) : 0;
  const fixNote = parsed.corrections.length > 0 ? ` (auto-fixed ${parsed.corrections.length} %)` : "";
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `${targetSite} (${draft.report_date}): Rs.${draft.achieved_till_date_cr}/${draft.plan_month_cr} Cr (${pct}%), ${parsed.parsedCount} items${fixNote}. Submit?`,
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
    await sendNativeText(env, fetcher, phone, `Submitted ${saved.report.site_name} progress for approval.`);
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
  await sendNativeText(env, fetcher, phone, `Updated ${report.site_name} (${edited.summary}) — sent for approval.`);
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
  if (id.startsWith("prog_pick:")) {
    const rid = id.slice(10);
    const list = await listSiteProgressForMember(env.DB_ISSUES, actor, env, now);
    const hit = list.rows.find((r) => r.report_id === rid);
    if (hit === undefined) {
      await sendNativeText(env, fetcher, phone, "Progress sheet not found.");
      return true;
    }
    await sendReportFieldPicker(env, fetcher, phone, hit);
    return true;
  }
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

async function relaySingleMemberMessage(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly m: MemberRow;
  readonly senderNorm: string;
  readonly siteLower: string;
  readonly defaultSite: string;
  readonly body: string;
  readonly pendingProg: { readonly report_id: string } | undefined;
  readonly media: { readonly bytes: Uint8Array; readonly mimeType: string; readonly filename: string } | null;
  readonly tplParams: readonly string[];
  readonly nudgeTpl: string;
  readonly now: Date;
}): Promise<void> {
  const { env, fetcher, m, senderNorm, siteLower, defaultSite, body, pendingProg, media, tplParams, nudgeTpl, now } = opts;
  const target = normalizePhoneE164(m.whatsapp_phone);
  if (target === "" || target === senderNorm) return;
  const isAdmin = m.role === "admin";
  if (!isAdmin && m.role !== "manager" && !m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) return;
  if (media !== null && (await isWithinFreeWindow(env.DB_ISSUES, target, now))) {
    await sendNativeMedia(env, fetcher, target, media, body);
  }
  const buttons = !isAdmin
    ? undefined
    : [
        { id: `adm:reply_site:${defaultSite}`, title: `Reply to ${defaultSite}`.slice(0, 20) },
        ...(pendingProg !== undefined && isFinalApprover(m)
          ? [{ id: `adm:approve:${pendingProg.report_id}`, title: `Approve ${defaultSite}`.slice(0, 20) }]
          : []),
      ];
  await sendSmartInteractiveOrTemplate(
    env,
    { refId: `VGP_${now.getTime()}`, siteName: defaultSite, channelKey: "virtual_site_group", recipientName: m.name, recipientRole: "internal", target, messageText: body, templateParams: tplParams, templateName: nudgeTpl, ...(buttons === undefined ? {} : { buttons }) },
    fetcher,
    now,
  );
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
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const tplParams = [sanitizeParam(`${defaultSite} — Site Update`, 100), sanitizeParam(body, 200), sanitizeParam(portalUrl, 200)];
  for (const m of members) {
    await relaySingleMemberMessage({ env, fetcher, m, senderNorm, siteLower, defaultSite, body, pendingProg, media, tplParams, nudgeTpl, now });
  }
  await sendNativeText(env, fetcher, msg.senderPhone, "Shared with the admin team.");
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
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "", "", "", now, "");
    await sendSiteIssuesMenu(env, fetcher, actor, msg.senderPhone, defaultSite, now, actor.allowedSites);
    return true;
  }
  if (id === "site:prog_menu" || /^(fix a number|fix progress)$/i.test(txt)) {
    await sendSiteProgressMenu(env, fetcher, actor, msg.senderPhone, now);
    return true;
  }
  if (id === "site:submit_pick") {
    await sendSubmitApprovalSitePicker(env, fetcher, actor, msg.senderPhone, now);
    return true;
  }
  if (id.startsWith("site:submit_issues:")) {
    return submitIssuesButtonAction(env, fetcher, actor, msg.senderPhone, id.slice(19).trim() || defaultSite, now);
  }
  if (id === "site:reply_admin") {
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "site_reply_admin", "", defaultSite, now, "");
    await sendNativeText(env, fetcher, msg.senderPhone, "Send your message or voice note for Vinay, Prasoon & Prince sir:");
    return true;
  }
  if (/^(hi|hello|menu|help)$/i.test(txt)) {
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "", "", "", now, "");
    await sendInteractiveButtons(env, fetcher, msg.senderPhone, {
      body: `Hi ${firstName(actor.name)} (${defaultSite}):`,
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
  if (session?.pending_action === "site_reply_admin") {
    return relayVirtualSiteGroupMessage({ env, fetcher, actor, members, defaultSite, msg, now });
  }
  if (await tryHandleSiteIssueAction({ msg, actor, channels, session, defaultSite, allSites: actor.allowedSites, env, now, fetcher })) return true;
  if (await tryHandleSharedProgressFlow({ msg, actor, session, knownSites: actor.allowedSites, env, now, fetcher })) return true;
  return relayVirtualSiteGroupMessage({ env, fetcher, actor, members, defaultSite, msg, now });
}

async function submitIssuesButtonAction(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  actor: TeamMember,
  phone: string,
  targetSite: string,
  now: Date,
): Promise<boolean> {
  try {
    const res = await submitSiteIssueForApproval(env, actor, JSON.stringify({ site_name: targetSite }), now, fetcher);
    const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
    await sendNativeText(env, fetcher, phone, `Sent ${res.site_name} Site Issue Sheet for approval (${okCount}/${res.results.length}).`);
  } catch {
    await sendNativeText(env, fetcher, phone, `Could not send ${targetSite} for approval right now.`);
  }
  return true;
}

async function tryHandleSharedProgressFlow(opts: {
  readonly msg: SiteInboundMsg;
  readonly actor: TeamMember;
  readonly session: WhatsappSessionRow | null;
  readonly knownSites: readonly string[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, actor, session, knownSites, env, now, fetcher } = opts;
  const senderPhone = normalizePhoneE164(msg.senderPhone);
  if (msg.buttonId === "prog_ok" && session?.pending_action === "prog_confirm") {
    return handleProgressConfirm(env, fetcher, actor, senderPhone, session, now);
  }
  if (await handleProgressButton(env, fetcher, actor, senderPhone, msg.buttonId, now)) return true;
  if (session?.pending_action === "site_prog_fix" && session.pending_ref_id !== "") {
    return handleProgressQuickFixReply(env, fetcher, actor, senderPhone, session, msg.messageText, now);
  }
  if (looksLikeProgressText(msg.messageText)) {
    return handleProgressPastedText(env, fetcher, actor, senderPhone, knownSites, msg.messageText, now);
  }
  return false;
}

export async function tryHandleAdminIssueSubmitAndProgress(opts: {
  readonly msg: SiteInboundMsg;
  readonly actor: TeamMember;
  readonly session: WhatsappSessionRow | null;
  readonly allSites: readonly string[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, actor, session, allSites, env, now, fetcher } = opts;
  const txt = msg.messageText.trim();
  const isProgSess = session?.pending_action === "prog_confirm" || session?.pending_action === "site_prog_fix";
  if ((msg.buttonId === "site:cancel" || /^cancel$/i.test(txt)) && isProgSess) {
    await setWhatsappSessionPending(env.DB_ISSUES, msg.senderPhone, "", "", "", now, "");
    await sendNativeText(env, fetcher, msg.senderPhone, "Cancelled.");
    return true;
  }
  if (msg.buttonId === "site:submit_pick") {
    await sendSubmitApprovalSitePicker(env, fetcher, actor, msg.senderPhone, now);
    return true;
  }
  if (msg.buttonId.startsWith("site:submit_issues:")) {
    return submitIssuesButtonAction(env, fetcher, actor, msg.senderPhone, msg.buttonId.slice(19).trim() || allSites[0] || "", now);
  }
  if (msg.buttonId === "site:prog_menu" || /^(progress|fix progress|edit progress|update progress)$/i.test(txt)) {
    await sendSiteProgressMenu(env, fetcher, actor, msg.senderPhone, now);
    return true;
  }
  return tryHandleSharedProgressFlow({ msg, actor, session, knownSites: allSites, env, now, fetcher });
}
