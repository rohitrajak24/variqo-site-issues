// Admin site PDF approval status & instant/manual CEO+GM WhatsApp dispatch bar for Site Issue Sheets.
import type { IssueAudience, IssuePdfSendResult, SiteIssueApprovalRow } from "./client";
import { btn, el, sel } from "./dom";
import { errorText } from "./forms-common";
import { formatSendTargetsSummary } from "./issue-dispatch-api";

export interface IssueDispatchBarOpts {
  readonly isFinalApprover: boolean;
  readonly approvals: readonly SiteIssueApprovalRow[];
  readonly sites?: readonly string[];
  readonly getTargetSite: () => string;
  readonly onPickSite?: (site: string) => void;
  readonly onApprove?: (siteName: string, decision: "approved" | "revoked" | "feedback", feedback?: string, audience?: IssueAudience) => Promise<SiteIssueApprovalRow>;
  readonly onSend?: (siteName: string, audience: IssueAudience) => Promise<IssuePdfSendResult>;
  readonly onSubmitApproval?: (siteName: string) => Promise<IssuePdfSendResult>;
  readonly onDownloadPdf?: (siteName: string) => void;
  readonly onReload: (notice?: string) => void;
}

const AUDIENCE_LABELS: Readonly<Record<string, string>> = {
  ceo: "CEO & GM",
  ceo_only: "CEO",
  gm_only: "GM",
};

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
  badgeEl.textContent = `${site || "Site"}: Awaiting Vinay Sir, Prasoon Sir & Prince Sir approval`;
}

function wireApproveButtons(
  opts: IssueDispatchBarOpts,
  audSel: HTMLSelectElement,
  statusEl: HTMLElement,
): { readonly approveBtn: HTMLButtonElement; readonly feedbackBtn: HTMLButtonElement; readonly revokeBtn: HTMLButtonElement } {
  const approveBtn = btn("btn btn-resolve", ["Approve & Send PDF"], () => {
    const site = opts.getTargetSite();
    if (!site || opts.onApprove === undefined) return;
    const aud = (audSel.value || "ceo") as IssueAudience;
    const audLabel = AUDIENCE_LABELS[aud] ?? "CEO & GM";
    const msg = `Approve ${site} Site Issue Sheet and automatically send PDF to ${audLabel} now (with copy to all admins)?`;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    approveBtn.disabled = true;
    void opts.onApprove(site, "approved", undefined, aud).then(
      (saved) => {
        const tail = saved.dispatch_summary ? ` — ${saved.dispatch_summary}` : "";
        opts.onReload(`Approved ${saved.site_name} PDF${tail}`);
      },
      (err: unknown) => { approveBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "approve-issue-pdf" });

  const feedbackBtn = btn("btn btn-hold", ["Hold / Feedback"], () => {
    const site = opts.getTargetSite();
    if (!site || opts.onApprove === undefined) return;
    let feedback = "";
    if (typeof window !== "undefined" && typeof window.prompt === "function") {
      const entered = window.prompt(`Enter requested changes for ${site} site team:`, "");
      if (entered === null) return;
      feedback = entered.trim();
    }
    feedbackBtn.disabled = true;
    void opts.onApprove(site, "feedback", feedback).then(
      (saved) => opts.onReload(`Sent requested changes for ${saved.site_name} to site team & admins on WhatsApp`),
      (err: unknown) => { feedbackBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "feedback-issue-pdf" });

  const revokeBtn = btn("btn btn-ghost", ["Revoke"], () => {
    const site = opts.getTargetSite();
    if (!site || opts.onApprove === undefined) return;
    revokeBtn.disabled = true;
    void opts.onApprove(site, "revoked").then(
      (saved) => opts.onReload(`Revoked approval for ${saved.site_name} PDF`),
      (err: unknown) => { revokeBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "revoke-issue-pdf" });
  return { approveBtn, feedbackBtn, revokeBtn };
}

function buildAudienceSelect(): HTMLSelectElement {
  return sel(
    { name: "issue_send_audience", class: "dispatch-aud-select", "aria-label": "Send recipient" },
    [
      ["ceo", "Both (CEO + GM)"],
      ["ceo_only", "CEO only"],
      ["gm_only", "GM only"],
    ],
  );
}

function wireSendButton(
  opts: IssueDispatchBarOpts,
  approvals: readonly SiteIssueApprovalRow[],
  audSel: HTMLSelectElement,
  statusEl: HTMLElement,
  sync: () => void,
): HTMLButtonElement {
  const sendCeoBtn = btn("btn btn-main", ["Send PDF"], () => {
    const site = opts.getTargetSite();
    const row = findApproval(approvals, site);
    if (!site || opts.onSend === undefined || row?.status !== "approved") return;
    const aud = (audSel.value || "ceo") as IssueAudience;
    const audLabel = AUDIENCE_LABELS[aud] ?? "CEO & GM";
    const msg = `Send ${site} Site Issue Sheet PDF (approved by ${row.approved_by_name || "Partner/ED"}) to ${audLabel} on WhatsApp now (with copy to all admins)?`;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    sendCeoBtn.disabled = true;
    void opts.onSend(site, aud).then(
      (res) => {
        sendCeoBtn.disabled = false;
        opts.onReload(formatSendTargetsSummary(res.results, `Sent ${site} PDF to ${audLabel} + admin copy`, res.transport));
      },
      (err: unknown) => { sync(); statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "send-issue-ceo" });
  return sendCeoBtn;
}

function buildSiteSubmitButton(
  getTargetSite: () => string,
  onSubmitApproval: ((siteName: string) => Promise<IssuePdfSendResult>) | undefined,
  statusEl: HTMLElement,
  onReload: (notice?: string) => void,
): HTMLButtonElement {
  const submitBtn = btn("btn btn-main", ["Send for Approval"], () => {
    const site = getTargetSite();
    if (!site || onSubmitApproval === undefined) return;
    const msg = `Send ${site} Site Issue Sheet PDF to the admin team for Vinay Sir, Prasoon Sir & Prince Sir approval now?`;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    submitBtn.disabled = true;
    void onSubmitApproval(site).then(
      (res) => {
        submitBtn.disabled = false;
        const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
        onReload(`Sent ${site} PDF to the admin team for Vinay Sir, Prasoon Sir & Prince Sir approval (${okCount}/${res.results.length})`);
      },
      (err: unknown) => { submitBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "submit-issue-approval" });
  return submitBtn;
}

export function buildSiteSubmitApprovalBar(opts: {
  readonly sites?: readonly string[];
  readonly getTargetSite: () => string;
  readonly onPickSite?: (site: string) => void;
  readonly onSubmitApproval: (siteName: string) => Promise<IssuePdfSendResult>;
  readonly onDownloadPdf?: (siteName: string) => void;
  readonly onReload: (notice?: string) => void;
}): { readonly node: HTMLElement; readonly sync: () => void } {
  const badgeEl = el("span", { class: "badge badge-med", "data-issue-submit-badge": "true" }, []);
  const statusEl = el("p", { class: "prog-card-feedback", hidden: "" });
  const submitBtn = buildSiteSubmitButton(opts.getTargetSite, opts.onSubmitApproval, statusEl, opts.onReload);
  const pdfBtn = opts.onDownloadPdf !== undefined
    ? btn("btn btn-pdf-inline", ["Download PDF"], () => opts.onDownloadPdf!(opts.getTargetSite()), { "data-action": "export-pdf" })
    : null;
  const siteList = opts.sites ?? [];
  const siteSel = siteList.length > 1
    ? sel({ name: "submit_site", class: "pdf-dispatch-site", "aria-label": "Select site PDF" }, siteList.map((s) => [s, s] as const))
    : null;
  siteSel?.addEventListener("change", () => opts.onPickSite?.(siteSel.value));
  const sync = (): void => {
    const site = opts.getTargetSite();
    if (siteSel !== null && site !== "") siteSel.value = site;
    badgeEl.textContent = `${site || "Site"}: Ready for Vinay Sir, Prasoon Sir & Prince Sir approval`;
    submitBtn.disabled = site === "";
    if (pdfBtn !== null) pdfBtn.disabled = site === "";
  };
  sync();
  const statusKids: HTMLElement[] = siteSel !== null ? [siteSel, badgeEl, el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"])] : [badgeEl, el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"])];
  const actionKids: HTMLElement[] = pdfBtn !== null ? [pdfBtn, submitBtn] : [submitBtn];
  const node = el("div", { class: "pdf-dispatch-bar", "data-card": "site-issue-submit-bar" }, [
    el("div", { class: "pdf-dispatch-status" }, statusKids),
    el("div", { class: "pdf-dispatch-actions" }, actionKids),
    statusEl,
  ]);
  return { node, sync };
}

function syncControlsState(opts: {
  readonly isFinalApprover: boolean;
  readonly hasApprove: boolean;
  readonly hasSend: boolean;
  readonly hasSubmitApproval: boolean;
  readonly site: string;
  readonly row: SiteIssueApprovalRow | undefined;
  readonly approveBtn: HTMLButtonElement;
  readonly feedbackBtn: HTMLButtonElement;
  readonly revokeBtn: HTMLButtonElement;
  readonly submitBtn: HTMLButtonElement;
  readonly audSel: HTMLSelectElement;
  readonly sendCeoBtn: HTMLButtonElement;
  readonly pdfBtn: HTMLButtonElement | null;
}): void {
  const approved = opts.row?.status === "approved";
  const canApprove = opts.isFinalApprover && opts.hasApprove;
  const noSite = opts.site === "";
  opts.approveBtn.hidden = !canApprove || approved;
  opts.approveBtn.disabled = false;
  opts.approveBtn.textContent = noSite ? "Approve & Send PDF" : `Approve & Send ${opts.site} PDF`;
  opts.feedbackBtn.hidden = !canApprove;
  opts.feedbackBtn.disabled = noSite;
  opts.revokeBtn.hidden = !canApprove || !approved;
  opts.revokeBtn.disabled = false;
  opts.submitBtn.hidden = opts.isFinalApprover || approved || !opts.hasSubmitApproval;
  opts.submitBtn.disabled = noSite;
  opts.audSel.hidden = !(approved ? opts.hasSend : canApprove);
  opts.sendCeoBtn.hidden = !opts.hasSend || !approved;
  opts.sendCeoBtn.disabled = !approved || noSite;
  opts.sendCeoBtn.textContent = opts.row?.last_sent_utc ? "Resend PDF" : "Send PDF";
  opts.sendCeoBtn.title = approved ? "Send approved PDF now" : "Requires final approval from Vinay Sir, Prasoon Sir, or Prince Sir";
  if (opts.pdfBtn !== null) opts.pdfBtn.disabled = noSite;
}

export function buildIssuePdfDispatchBar(opts: IssueDispatchBarOpts): { readonly node: HTMLElement; readonly sync: () => void } {
  const badgeEl = el("span", { class: "badge badge-med", "data-issue-approval-badge": "true" }, []);
  const statusEl = el("p", { class: "prog-card-feedback", hidden: "" });
  const audSel = buildAudienceSelect();
  const { approveBtn, feedbackBtn, revokeBtn } = wireApproveButtons(opts, audSel, statusEl);
  const submitBtn = buildSiteSubmitButton(opts.getTargetSite, opts.onSubmitApproval, statusEl, opts.onReload);
  const pdfBtn = opts.onDownloadPdf !== undefined
    ? btn("btn btn-pdf-inline", ["Download PDF"], () => opts.onDownloadPdf!(opts.getTargetSite()), { "data-action": "export-pdf" })
    : null;
  const siteList = opts.sites ?? [];
  const siteSel = siteList.length > 1
    ? sel({ name: "dispatch_site", class: "pdf-dispatch-site", "aria-label": "Select site PDF" }, siteList.map((s) => [s, s] as const))
    : null;
  siteSel?.addEventListener("change", () => opts.onPickSite?.(siteSel.value));

  const sync = (): void => {
    const site = opts.getTargetSite();
    if (siteSel !== null && site !== "") siteSel.value = site;
    const row = site ? findApproval(opts.approvals, site) : undefined;
    renderApprovalBadge(badgeEl, site, row);
    syncControlsState({
      isFinalApprover: opts.isFinalApprover,
      hasApprove: opts.onApprove !== undefined,
      hasSend: opts.onSend !== undefined,
      hasSubmitApproval: opts.onSubmitApproval !== undefined,
      site,
      row,
      approveBtn,
      feedbackBtn,
      revokeBtn,
      submitBtn,
      audSel,
      sendCeoBtn,
      pdfBtn,
    });
  };

  const sendCeoBtn = wireSendButton(opts, opts.approvals, audSel, statusEl, sync);
  sync();
  const statusKids: HTMLElement[] = siteSel !== null ? [siteSel, badgeEl] : [badgeEl];
  const actionKids: HTMLElement[] = [
    ...(pdfBtn !== null ? [pdfBtn] : []),
    approveBtn,
    feedbackBtn,
    revokeBtn,
    submitBtn,
    audSel,
    sendCeoBtn,
  ];
  const node = el("div", { class: "pdf-dispatch-bar", "data-card": "issue-pdf-dispatch" }, [
    el("div", { class: "pdf-dispatch-status" }, statusKids),
    el("div", { class: "pdf-dispatch-actions" }, actionKids),
    statusEl,
  ]);
  return { node, sync };
}
