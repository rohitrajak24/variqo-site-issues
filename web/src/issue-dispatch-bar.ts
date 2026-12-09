// Admin site PDF approval status & manual CEO/self WhatsApp dispatch bar for Site Issue Sheets.
import type { IssuePdfSendResult, SiteIssueApprovalRow } from "./client";
import { btn, el } from "./dom";
import { errorText } from "./forms-common";

export interface IssueDispatchBarOpts {
  readonly isFinalApprover: boolean;
  readonly approvals: readonly SiteIssueApprovalRow[];
  readonly getTargetSite: () => string;
  readonly onApprove?: (siteName: string, decision: "approved" | "revoked") => Promise<SiteIssueApprovalRow>;
  readonly onSend?: (siteName: string, audience: "ceo" | "self") => Promise<IssuePdfSendResult>;
  readonly onReload: (notice?: string) => void;
}

function findApproval(rows: readonly SiteIssueApprovalRow[], site: string): SiteIssueApprovalRow | undefined {
  const want = site.trim().toLowerCase();
  return rows.find((r) => r.site_name.trim().toLowerCase() === want);
}

function fmtShortIst(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }).format(dt);
  } catch {
    return "";
  }
}

function renderApprovalBadge(badgeEl: HTMLElement, site: string, row: SiteIssueApprovalRow | undefined): void {
  if (row?.status === "approved") {
    const by = row.approved_by_name ? `Approved by ${row.approved_by_name}` : "Approved";
    const timeTag = fmtShortIst(row.approved_utc);
    const sentTime = row.last_sent_utc ? fmtShortIst(row.last_sent_utc) : "";
    badgeEl.className = row.last_sent_utc ? "badge badge-low" : "badge badge-queued";
    badgeEl.textContent = `${site}: ${by}${timeTag ? ` · ${timeTag}` : ""}${sentTime ? ` · Sent ${sentTime}` : ""}`;
    return;
  }
  badgeEl.className = "badge badge-med";
  badgeEl.textContent = `${site || "Site"}: Awaiting Vinay Sir / Prasoon Sir approval`;
}

function wireApproveButtons(
  opts: IssueDispatchBarOpts,
  statusEl: HTMLElement,
): { readonly approveBtn: HTMLButtonElement; readonly revokeBtn: HTMLButtonElement } {
  const runDecision = (decision: "approved" | "revoked", targetBtn: HTMLButtonElement): void => {
    const site = opts.getTargetSite();
    if (!site || opts.onApprove === undefined) return;
    targetBtn.disabled = true;
    void opts.onApprove(site, decision).then(
      (saved) => opts.onReload(decision === "approved" ? `Approved ${saved.site_name} Site Issue Sheet PDF` : `Revoked approval for ${saved.site_name} PDF`),
      (err: unknown) => { targetBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  };
  const approveBtn = btn("btn btn-resolve", ["Approve Site PDF"], () => runDecision("approved", approveBtn), { "data-action": "approve-issue-pdf" });
  const revokeBtn = btn("btn btn-ghost", ["Revoke Approval"], () => runDecision("revoked", revokeBtn), { "data-action": "revoke-issue-pdf" });
  return { approveBtn, revokeBtn };
}

function wireSendButtons(
  opts: IssueDispatchBarOpts,
  approvals: readonly SiteIssueApprovalRow[],
  statusEl: HTMLElement,
  sync: () => void,
): { readonly sendCeoBtn: HTMLButtonElement; readonly testSelfBtn: HTMLButtonElement } {
  const sendCeoBtn = btn("btn btn-main", ["Send PDF to CEO"], () => {
    const site = opts.getTargetSite();
    const row = findApproval(approvals, site);
    if (!site || opts.onSend === undefined || row?.status !== "approved") return;
    const msg = `Send ${site} Site Issue Sheet PDF (approved by ${row.approved_by_name || "Partner/ED"}) to CEO & GM on WhatsApp now?`;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    sendCeoBtn.disabled = true;
    void opts.onSend(site, "ceo").then(
      (res) => {
        const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
        opts.onReload(`Sent ${site} PDF to CEO/GM: ${okCount}/${res.results.length} (${res.transport})`);
      },
      (err: unknown) => { sync(); statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "send-issue-ceo" });

  const testSelfBtn = btn("btn btn-ghost", ["Test PDF on WhatsApp"], () => {
    const site = opts.getTargetSite();
    if (!site || opts.onSend === undefined) return;
    testSelfBtn.disabled = true;
    void opts.onSend(site, "self").then(
      (res) => {
        testSelfBtn.disabled = false;
        const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
        statusEl.textContent = `${site} test PDF: ${okCount}/${res.results.length} dispatched (${res.transport})`;
        statusEl.hidden = false;
      },
      (err: unknown) => { testSelfBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "send-issue-self" });
  return { sendCeoBtn, testSelfBtn };
}

export function buildIssuePdfDispatchBar(opts: IssueDispatchBarOpts): { readonly node: HTMLElement; readonly sync: () => void } {
  const badgeEl = el("span", { class: "badge badge-med", "data-issue-approval-badge": "true" }, []);
  const statusEl = el("p", { class: "prog-card-feedback", hidden: "" });
  const { approveBtn, revokeBtn } = wireApproveButtons(opts, statusEl);

  const sync = (): void => {
    const site = opts.getTargetSite();
    const row = site ? findApproval(opts.approvals, site) : undefined;
    const approved = row?.status === "approved";
    renderApprovalBadge(badgeEl, site, row);
    approveBtn.hidden = !opts.isFinalApprover || approved || opts.onApprove === undefined;
    approveBtn.disabled = false;
    approveBtn.textContent = site ? `Approve ${site} PDF` : "Approve PDF";
    revokeBtn.hidden = !opts.isFinalApprover || !approved || opts.onApprove === undefined;
    revokeBtn.disabled = false;
    sendCeoBtn.hidden = opts.onSend === undefined;
    sendCeoBtn.disabled = !approved || site === "";
    sendCeoBtn.textContent = approved ? (row?.last_sent_utc ? "Resend PDF to CEO" : "Send PDF to CEO") : "Send to CEO (Needs Approval)";
    sendCeoBtn.title = approved ? "Send approved PDF to CEO & GM now" : "Requires final approval from Vinay Sir or Prasoon Sir";
    testSelfBtn.hidden = opts.onSend === undefined;
  };

  const { sendCeoBtn, testSelfBtn } = wireSendButtons(opts, opts.approvals, statusEl, sync);
  sync();
  const node = el("div", { class: "pdf-dispatch-bar", "data-card": "issue-pdf-dispatch" }, [
    el("div", { class: "pdf-dispatch-status" }, [badgeEl]),
    el("div", { class: "pdf-dispatch-actions" }, [approveBtn, revokeBtn, sendCeoBtn, testSelfBtn]),
    statusEl,
  ]);
  return { node, sync };
}
