// Strict final approval authority: Vinay Sir (Partner), Prasoon Sir (ED), and Prince Sir (Projects) can grant final PDF approval.
import { hasAllSiteReadScope } from "./auth";
import type { MemberRow } from "./members";
import { normalizePhoneE164 } from "./whatsapp-session";

export const FINAL_APPROVER_EMAILS: ReadonlySet<string> = new Set([
  "partner@variqo.in",
  "ed@variqo.in",
  "projects@variqo.in",
]);

export const FINAL_APPROVER_LABEL = "Vinay Sir (Partner), Prasoon Sir (ED), or Prince Sir (Projects)";

export function isFinalApprover(member: { readonly email: string }): boolean {
  return FINAL_APPROVER_EMAILS.has(member.email.trim().toLowerCase());
}

export interface PartnerEdReviewer {
  readonly email: string;
  readonly name: string;
  readonly label: string;
  readonly phone: string;
}

export function resolvePartnerEdReviewers(members: readonly MemberRow[]): PartnerEdReviewer[] {
  const out: PartnerEdReviewer[] = [];
  for (const m of members) {
    if (m.role !== "admin") continue;
    const em = m.email.trim().toLowerCase();
    const nm = m.name.trim().toLowerCase();
    const phone = normalizePhoneE164(m.whatsapp_phone);
    if (em === "partner@variqo.in" || nm === "partner" || nm === "partner sir") {
      out.push({ email: m.email, name: m.name, label: m.name.trim() || "Partner", phone });
    } else if (em === "ed@variqo.in" || nm === "ed" || nm === "ed sir") {
      out.push({ email: m.email, name: m.name, label: m.name.trim() || "ED", phone });
    } else if (em === "projects@variqo.in") {
      out.push({ email: m.email, name: m.name, label: m.name.trim() || "Projects", phone });
    }
  }
  return out;
}

export interface AdminWhatsappContact {
  readonly email: string;
  readonly name: string;
  readonly label: string;
  readonly phone: string;
  readonly isFinalApprover: boolean;
}

export function resolveAllAdminContacts(members: readonly MemberRow[]): AdminWhatsappContact[] {
  const seen = new Set<string>();
  const out: AdminWhatsappContact[] = [];
  for (const m of members) {
    if (!hasAllSiteReadScope(m.role)) continue;
    const phone = normalizePhoneE164(m.whatsapp_phone);
    if (phone === "" || seen.has(phone)) continue;
    seen.add(phone);
    out.push({
      email: m.email,
      name: m.name,
      label: m.name.trim() || m.email,
      phone,
      isFinalApprover: isFinalApprover(m),
    });
  }
  return out;
}
