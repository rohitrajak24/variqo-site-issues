// CEO leadership call routing (Vinay Sir, Prasoon Sir, Prince Sir), Meta status failure logging, and Admin PDF actions.
import { FINAL_APPROVER_LABEL, isFinalApprover } from "./approval-gate";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import type { resolveLeadershipContacts } from "./automation";
import {
  resolveLeadershipCallContacts,
  sendCeoCallLeadershipPicker,
  type LeadershipCallContact,
  type LeadershipCallKey,
} from "./ceo-whatsapp-interactive";
import { istToday } from "./dates";
import type { MemberRow } from "./members";
import {
  resolveCanonicalIssueSite,
  sendSiteIssuePdfManual,
  setSiteIssueApproval,
  type SiteIssueApprovalRow,
} from "./site-issues-dispatch";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import clientMessagesInsertSql from "./sql/client_messages_insert.sql";
import siteIssueApprovalGetSql from "./sql/site_issue_approval_get.sql";
import { sanitizeParam } from "./whatsapp-dispatch";
import { firstName, sendInteractiveButtons, sendNativeText, type QuickReplyButton } from "./whatsapp-interactive-ui";
import { expireWhatsappSessionWindow, normalizePhoneE164, sendSmartWhatsapp } from "./whatsapp-session";

interface CallInboundMsg {
  readonly waMessageId: string;
  readonly senderPhone: string;
  readonly messageType: string;
  readonly messageText: string;
  readonly buttonId: string;
}

interface CallSenderInfo {
  readonly role: "ceo" | "gm" | "unknown";
  readonly name: string;
  readonly channelKey: string;
  readonly sitesCsv: string;
}

function resolveCallKeyFromMsg(buttonId: string, text: string): LeadershipCallKey | null {
  if (buttonId === "ceo:call:partner") return "partner";
  if (buttonId === "ceo:call:ed") return "ed";
  if (buttonId === "ceo:call:projects") return "projects";
  const m = /^call\s+(vinay|partner|prasoon|prasun|ed|prince|projects?)(?:\s+sir)?$/i.exec(text.trim());
  if (m === null) return null;
  const tok = m[1]!.toLowerCase();
  if (tok === "vinay" || tok === "partner") return "partner";
  if (tok === "prasoon" || tok === "prasun" || tok === "ed") return "ed";
  return "projects";
}

function mergeCallTargets(
  contact: LeadershipCallContact,
  leadership: ReturnType<typeof resolveLeadershipContacts>,
): Array<{ name: string; target: string }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; target: string }> = [];
  const add = (name: string, raw: string): void => {
    const norm = normalizePhoneE164(raw);
    if (norm !== "" && !seen.has(norm)) {
      seen.add(norm);
      out.push({ name, target: norm });
    }
  };
  add(contact.name, contact.phone);
  for (const w of leadership.waTargets) add(w.name, w.target);
  return out;
}

async function dispatchLeaderCallAlert(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly now: Date;
  readonly msg: CallInboundMsg;
  readonly sender: CallSenderInfo;
  readonly contact: LeadershipCallContact;
  readonly leadership: ReturnType<typeof resolveLeadershipContacts>;
}): Promise<void> {
  const { env, fetcher, now, msg, sender, contact, leadership } = opts;
  const shortWho = `${firstName(sender.name)} sir`;
  const roleLabel = sender.role === "ceo" ? `CEO (${sender.sitesCsv})` : "Planning GM (All Sites)";
  const urgentText = `${shortWho} (${roleLabel}) requested a call with ${contact.label}.`;
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const urgentTpl = (env.META_WHATSAPP_URGENT_TEMPLATE_NAME ?? "variqo_client_reply_urgent_v1").trim() || "variqo_client_reply_urgent_v1";
  const tplParams = [
    sanitizeParam(`Call request for ${contact.label} from ${shortWho}`, 140),
    sanitizeParam(msg.senderPhone, 40),
    sanitizeParam(urgentText, 240),
    sanitizeParam(`${portalUrl}/`, 200),
  ];
  const statuses: string[] = [];
  for (const target of mergeCallTargets(contact, leadership)) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: `CALL_${now.getTime()}`,
        siteName: sender.sitesCsv || "CLIENT-CALL",
        channelKey: sender.channelKey || "urgent_reply",
        recipientName: target.name,
        recipientRole: "internal",
        target: target.target,
        messageText: urgentText,
        templateParams: tplParams,
        templateName: urgentTpl,
        otherCeoSites: [],
      },
      fetcher,
      now,
    );
    statuses.push(`${target.name}:${res.status}`);
  }
  await sendNativeText(
    env,
    fetcher,
    msg.senderPhone,
    `Noted sir — ${contact.label} (${contact.phone}) has been informed and will call you shortly.`,
  );
  const msgId = `CM${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const nowUtc = now.toISOString();
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(clientMessagesInsertSql).bind(msgId, msg.waMessageId, msg.senderPhone, sender.name, sender.role, sender.channelKey, sender.sitesCsv, msg.messageType, msg.messageText, "", "", "", statuses.join(", ") || "no_targets", "", nowUtc),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowUtc, msg.senderPhone, "client_call_requested", msgId, JSON.stringify({ sender_name: sender.name, target_leader: contact.label })),
  ]);
}

export async function tryHandleCeoCallAction(opts: {
  readonly msg: CallInboundMsg;
  readonly sender: CallSenderInfo;
  readonly members: readonly MemberRow[];
  readonly leadership: ReturnType<typeof resolveLeadershipContacts>;
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, sender, members, leadership, env, now, fetcher } = opts;
  if (sender.role !== "ceo" && sender.role !== "gm") return false;
  const txt = msg.messageText.trim();
  if (msg.buttonId === "ceo:call_menu" || /^(call|call\s+leadership|call\s+me)$/i.test(txt)) {
    await sendCeoCallLeadershipPicker(env, fetcher, msg.senderPhone, members);
    return true;
  }
  const key = resolveCallKeyFromMsg(msg.buttonId, txt);
  if (key === null) return false;
  const contact = resolveLeadershipCallContacts(members).find((c) => c.key === key);
  if (contact === undefined) {
    await sendCeoCallLeadershipPicker(env, fetcher, msg.senderPhone, members);
    return true;
  }
  await dispatchLeaderCallAlert({ env, fetcher, now, msg, sender, contact, leadership });
  return true;
}

function objField(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function arrField(val: unknown): Array<Record<string, unknown>> {
  return Array.isArray(val) ? (val as Array<Record<string, unknown>>) : [];
}

function extractFailedStatuses(rawBody: string): Array<{ readonly wamid: string; readonly recipient: string; readonly errors: unknown[] }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const out: Array<{ readonly wamid: string; readonly recipient: string; readonly errors: unknown[] }> = [];
  for (const e of arrField(objField(parsed)["entry"])) {
    for (const c of arrField(e["changes"])) {
      for (const st of arrField(objField(c["value"])["statuses"])) {
        if (st["status"] !== "failed") continue;
        out.push({
          wamid: typeof st["id"] === "string" ? st["id"] : "",
          recipient: typeof st["recipient_id"] === "string" ? st["recipient_id"] : "",
          errors: Array.isArray(st["errors"]) ? st["errors"] : [],
        });
      }
    }
  }
  return out;
}

function hasReengagementError(errors: readonly unknown[]): boolean {
  return errors.some((e) => {
    const code = objField(e)["code"];
    return code === 131047 || code === "131047";
  });
}

export async function recordMetaStatusFailures(db: D1Database, rawBody: string, now: Date): Promise<void> {
  const failed = extractFailedStatuses(rawBody);
  if (failed.length === 0) return;
  const nowUtc = now.toISOString();
  await db.batch(
    failed.map((f) =>
      db.prepare(auditLogInsertSql).bind(nowUtc, "meta:webhook", "whatsapp_delivery_failed", `${f.recipient}/${f.wamid}`, JSON.stringify(f)),
    ),
  );
  const expiredPhones = new Set<string>();
  for (const f of failed) {
    if (hasReengagementError(f.errors)) {
      const clean = normalizePhoneE164(f.recipient);
      if (clean !== "") expiredPhones.add(clean);
    }
  }
  for (const phone of expiredPhones) {
    await expireWhatsappSessionWindow(db, phone, now);
  }
}

export async function sendAdminSitePdfActions(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  admin: MemberRow,
  siteName: string,
  now: Date,
): Promise<void> {
  const row = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, istToday(now)).first<SiteIssueApprovalRow>();
  const approved = row !== null && row.status === "approved" && isFinalApprover({ email: row.approved_by });
  const approver = isFinalApprover(admin);
  const buttons: QuickReplyButton[] = approver
    ? approved
      ? [
          { id: `adm:resend_issue:${siteName}`, title: "Resend to CEO & GM" },
          { id: `adm:changes_issue:${siteName}`, title: "Hold / Feedback" },
          { id: `adm:site_issues:${siteName}`, title: "Edit Issues" },
        ]
      : [
          { id: `adm:approve_issue:${siteName}`, title: "Approve & Send" },
          { id: `adm:changes_issue:${siteName}`, title: "Hold / Feedback" },
          { id: `adm:site_issues:${siteName}`, title: "Edit Issues" },
        ]
    : approved
      ? [
          { id: `adm:resend_issue:${siteName}`, title: "Resend to CEO & GM" },
          { id: `adm:site_issues:${siteName}`, title: "Edit Issues" },
        ]
      : [
          { id: `site:submit_issues:${siteName}`, title: "Send for Approval" },
          { id: `adm:site_issues:${siteName}`, title: "Edit Issues" },
        ];
  const body = approved
    ? `${siteName} is approved today (by ${row?.approved_by_name || "Approver"}).`
    : `${siteName} is awaiting final approval.`;
  await sendInteractiveButtons(env, fetcher, admin.whatsapp_phone, { body, buttons });
}

export async function handleResendIssueFromWhatsapp(opts: {
  readonly env: WorkerEnv;
  readonly reviewer: { readonly email: string; readonly name: string; readonly phone: string };
  readonly siteName: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, reviewer, siteName, now, fetcher } = opts;
  const canonical = await resolveCanonicalIssueSite(env, siteName, now);
  if (canonical === null) {
    await sendNativeText(env, fetcher, reviewer.phone, `Could not match site '${siteName.trim()}', sir. Please check the site name and try again.`);
    return;
  }
  const actor: TeamMember = { email: reviewer.email, name: reviewer.name, role: "admin", allowedSites: [] };
  const row = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(canonical, istToday(now)).first<SiteIssueApprovalRow>();
  const approved = row !== null && row.status === "approved" && isFinalApprover({ email: row.approved_by });
  if (!approved) {
    if (!isFinalApprover({ email: reviewer.email })) {
      await sendNativeText(env, fetcher, reviewer.phone, `Final approval from ${FINAL_APPROVER_LABEL} is required before sending ${canonical} to CEO & GM.`);
      return;
    }
    const res = await setSiteIssueApproval(env, actor, JSON.stringify({ site_name: canonical, decision: "approved" }), now, fetcher);
    const sent = (res.dispatch?.results ?? []).filter((r) => r.status === "sent" || r.status === "queued").length;
    const tail = sent > 0 ? " & sent to CEO & GM" : " (will send once CEO/GM numbers are added)";
    await sendNativeText(env, fetcher, reviewer.phone, `Done — ${canonical} Site Issue Sheet approved${tail}.`);
    return;
  }
  try {
    const out = await sendSiteIssuePdfManual(env, actor, JSON.stringify({ site_name: canonical, audience: "both" }), now, fetcher);
    const sent = out.results.filter((r) => r.status === "sent" || r.status === "queued").length;
    const tail = sent > 0 ? "sent to CEO & GM" : "could not deliver (check CEO/GM numbers)";
    await sendNativeText(env, fetcher, reviewer.phone, `Done — ${canonical} Site Issue Sheet ${tail}.`);
  } catch {
    await sendNativeText(env, fetcher, reviewer.phone, `No CEO or GM WhatsApp route configured for ${canonical}.`);
  }
}
