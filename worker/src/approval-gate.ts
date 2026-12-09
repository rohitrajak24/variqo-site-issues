// Strict final approval authority: only Vinay Sir (Partner) or Prasoon Sir (ED) can grant final PDF approval.
export const FINAL_APPROVER_EMAILS: ReadonlySet<string> = new Set([
  "partner@variqo.in",
  "ed@variqo.in",
]);

export const FINAL_APPROVER_LABEL = "Vinay Sir (Partner) or Prasoon Sir (ED)";

export function isFinalApprover(member: { readonly email: string }): boolean {
  return FINAL_APPROVER_EMAILS.has(member.email.trim().toLowerCase());
}
