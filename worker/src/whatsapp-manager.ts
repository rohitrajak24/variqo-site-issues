// Read-only WhatsApp command handler for the `manager` role (view/pull site PDFs only).
import type { KeyFetcher, WorkerEnv } from "./auth";
import {
  sendAdminLivePreview,
  sendScopedPdfOnWhatsapp,
  sendScopedSiteListMenu,
  sendSingleSiteIssuePdf,
  type WhatsappScopeTarget,
} from "./ceo-whatsapp-interactive";
import type { MemberRow } from "./members";
import { firstName, sendInteractiveButtons } from "./whatsapp-interactive-ui";
import { normalizePhoneE164 } from "./whatsapp-session";

export interface ManagerInboundInput {
  readonly senderPhone: string;
  readonly messageText: string;
  readonly buttonId: string;
}

const MANAGER_WRITE_PREFIXES = ["iss_", "prog_", "adm:approve", "adm:changes", "adm:reply_site", "adm:pending", "adm:issues", "adm:site_issues", "adm:resend", "site:submit"];
const MANAGER_WRITE_IDS = new Set(["site:issues", "site:no_issues", "site:prog_menu", "site:reply_admin"]);
const MANAGER_WRITE_TEXT_RE = /^(approve|approved|hold|held|reject|rejected|send|resend|issues|manage issues|edit issues|update issues|progress|fix progress|edit progress|update progress|delete|pending approvals?|approvals?)\b/i;

export function isManagerWriteAttempt(txt: string, buttonId: string): boolean {
  return (
    MANAGER_WRITE_TEXT_RE.test(txt) ||
    MANAGER_WRITE_IDS.has(buttonId) ||
    MANAGER_WRITE_PREFIXES.some((prefix) => buttonId.startsWith(prefix))
  );
}

export async function tryHandleManagerWhatsappCommand(opts: {
  readonly msg: ManagerInboundInput;
  readonly members: readonly MemberRow[];
  readonly allSites: readonly string[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, members, allSites, env, now, fetcher } = opts;
  const senderPhone = normalizePhoneE164(msg.senderPhone);
  const manager = members.find((mem) => mem.role === "manager" && normalizePhoneE164(mem.whatsapp_phone) === senderPhone);
  if (manager === undefined) return false;

  const txt = msg.messageText.trim();
  const scope: WhatsappScopeTarget = { scopeKey: "manager_preview", role: "manager", recipientName: manager.name, allowedSites: null };
  if (/^(view full pdf|pdf|full pdf)$/i.test(txt) || msg.buttonId === "mgr:full_pdf" || msg.buttonId === "adm:full_pdf") {
    await sendScopedPdfOnWhatsapp(env, scope, senderPhone, now, fetcher);
    return true;
  }
  if (/^(sites|select site)$/i.test(txt) || msg.buttonId === "mgr:sites_menu" || msg.buttonId === "adm:sites_menu") {
    await sendScopedSiteListMenu(env, scope, allSites, senderPhone, now, fetcher);
    return true;
  }
  if (/^(preview|brief|status)$/i.test(txt)) {
    await sendAdminLivePreview(env, manager.name, senderPhone, now, fetcher);
    return true;
  }
  const pickedSite = allSites.find((s) => s.trim().toLowerCase() === txt.toLowerCase());
  if (pickedSite !== undefined) {
    await sendSingleSiteIssuePdf(env, scope, pickedSite, senderPhone, now, fetcher);
    return true;
  }
  const body = isManagerWriteAttempt(txt, msg.buttonId)
    ? "Read-only access: you can view or download site PDFs below."
    : `Hi ${firstName(manager.name)} (Read-Only):`;
  await sendInteractiveButtons(env, fetcher, senderPhone, {
    body,
    buttons: [
      { id: "mgr:sites_menu", title: "Pick a Site PDF" },
      { id: "mgr:full_pdf", title: "All Site PDFs" },
    ],
  });
  return true;
}
