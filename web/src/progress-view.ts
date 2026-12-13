// Executive Daily Site Progress gallery: Zero greeting, approval badges, feedback banners & Admin review actions.
import type { ProgressAudience, ProgressList, ProgressSendResult, SiteExecEntry } from "./client";
import { addDaysIso } from "./composer-helpers";
import { btn, el, sel } from "./dom";
import { errorText, noData } from "./forms-common";
import { formatSendTargetsSummary } from "./issue-dispatch-api";
import { progressFormBlock } from "./progress-form";
import {
  calcPct,
  calcProRataPlanTillDate,
  fmtCompact,
  fmtDateBadge,
  formatProgressWhatsappText,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";
import { shortDay } from "./ui-format";

function pctToneClass(pct: number): string {
  if (pct >= 70) return "is-green";
  if (pct >= 35) return "is-amber";
  if (pct > 0) return "is-red";
  return "is-zero";
}

function approvalBadgeFor(row: ProgressReportRow): { readonly label: string; readonly cls: string } {
  if (row.approval_status === "approved") {
    const by = row.reviewed_by ? `Approved by ${row.reviewed_by}` : "Approved";
    if (row.dispatched_to_ceo_at) return { label: `${by} · Sent to CEO`, cls: "badge badge-low" };
    return { label: `${by} · Queued 10:00 AM`, cls: "badge badge-queued" };
  }
  if (row.approval_status === "held") {
    return { label: `Held${row.reviewed_by ? ` by ${row.reviewed_by}` : ""}`, cls: "badge badge-held" };
  }
  if (row.approval_status === "rejected") {
    return { label: `Rejected${row.reviewed_by ? ` by ${row.reviewed_by}` : ""}`, cls: "badge badge-high" };
  }
  return { label: "Waiting for Partner/ED", cls: "badge badge-med" };
}

const PROGRESS_AUD_LABELS: Readonly<Record<string, string>> = {
  ceo: "CEO & GM",
  ceo_only: "CEO",
  gm_only: "GM",
};

function appendReviewButtons(
  actions: HTMLElement[],
  row: ProgressReportRow,
  statusEl: HTMLElement,
  opts: {
    readonly onReview: (reportId: string, decision: "approved" | "held" | "rejected", feedback: string) => Promise<ProgressReportRow>;
    readonly onReviewed?: (msg: string) => void;
  },
): void {
  const triggerReview = (decision: "approved" | "held" | "rejected", b: HTMLButtonElement): void => {
    let fb = "";
    if (decision === "approved") {
      const msg = `Approve ${row.site_name} Daily Progress and automatically send PDF to CEO & GM now (with copy to all admins)?`;
      if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    } else if (typeof window !== "undefined" && typeof window.prompt === "function") {
      const entered = window.prompt(`Enter feedback for ${row.site_name} site team (${decision}):`, row.review_feedback ?? "");
      if (entered === null) return;
      fb = entered.trim();
    }
    b.disabled = true;
    void opts.onReview(row.report_id, decision, fb).then(
      (res) => {
        const msg =
          decision === "approved" && res.dispatched_to_ceo_at
            ? `${row.site_name} approved & sent to CEO + GM`
            : `${row.site_name} marked ${decision}`;
        opts.onReviewed?.(msg);
      },
      (err: unknown) => { b.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  };
  if (row.approval_status !== "approved") {
    const appBtn = btn("btn btn-resolve", ["Approve & Send"], () => triggerReview("approved", appBtn), { "data-action": "review-approve" });
    actions.push(appBtn);
  }
  const holdBtn = btn("btn btn-hold", ["Hold"], () => triggerReview("held", holdBtn), { "data-action": "review-hold" });
  const rejBtn = btn("btn btn-danger-soft", ["Reject"], () => triggerReview("rejected", rejBtn), { "data-action": "review-reject" });
  actions.push(holdBtn, rejBtn);
}

function appendProgressSendButtons(
  actions: HTMLElement[],
  row: ProgressReportRow,
  statusEl: HTMLElement,
  opts: {
    readonly onSendWa: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onReviewed?: (msg: string) => void;
  },
): void {
  const isApproved = row.approval_status === "approved";
  const audSel = sel(
    { name: "progress_send_audience", class: "dispatch-aud-select", "aria-label": "Send recipient", "data-progress-audience": "true" },
    [
      ["ceo", "Both (CEO + GM)"],
      ["ceo_only", "CEO only"],
      ["gm_only", "GM only"],
    ],
  );
  audSel.hidden = !isApproved;
  const ceoLabel = isApproved ? (row.dispatched_to_ceo_at ? "Resend PDF" : "Send PDF") : "Send (Needs Approval)";
  const ceoBtn = btn("btn btn-main", [ceoLabel], () => {
    if (!isApproved) return;
    const aud = (audSel.value || "ceo") as ProgressAudience;
    const audLabel = PROGRESS_AUD_LABELS[aud] ?? "CEO & GM";
    const msg = `Send ${row.site_name} Daily Progress PDF (approved by ${row.reviewed_by || "Partner/ED"}) to ${audLabel} on WhatsApp now (with copy to all admins)?`;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    ceoBtn.disabled = true;
    void opts.onSendWa(row.report_id, aud).then(
      (res) => {
        ceoBtn.disabled = false;
        const summary = formatSendTargetsSummary(res.results, `Sent ${row.site_name} PDF to ${audLabel} + admin copy`, res.transport);
        statusEl.textContent = summary;
        statusEl.hidden = false;
        opts.onReviewed?.(summary);
      },
      (err: unknown) => { ceoBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "send-progress-ceo", title: isApproved ? "Send approved PDF now" : "Requires final approval from Vinay Sir or Prasoon Sir" });
  ceoBtn.disabled = !isApproved;
  const selfBtn = btn("btn btn-ghost", ["Test WhatsApp"], () => {
    selfBtn.disabled = true;
    void opts.onSendWa(row.report_id, "self").then(
      (res) => {
        selfBtn.disabled = false;
        const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
        statusEl.textContent = `My WhatsApp: ${okCount}/${res.results.length} dispatched (${res.transport})`;
        statusEl.hidden = false;
      },
      (err: unknown) => { selfBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
    );
  }, { "data-action": "send-progress-self" });
  actions.push(audSel, ceoBtn, selfBtn);
}

function appendAdminProgressActions(
  actions: HTMLElement[],
  row: ProgressReportRow,
  statusEl: HTMLElement,
  opts: {
    readonly canApprove: boolean;
    readonly onSendWa?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onReview?: (reportId: string, decision: "approved" | "held" | "rejected", feedback: string) => Promise<ProgressReportRow>;
    readonly onReviewed?: (msg: string) => void;
  },
): void {
  if (opts.onReview !== undefined && opts.canApprove) {
    appendReviewButtons(actions, row, statusEl, {
      onReview: opts.onReview,
      ...(opts.onReviewed === undefined ? {} : { onReviewed: opts.onReviewed }),
    });
  }
  if (opts.onSendWa !== undefined) {
    appendProgressSendButtons(actions, row, statusEl, {
      onSendWa: opts.onSendWa,
      ...(opts.onReviewed === undefined ? {} : { onReviewed: opts.onReviewed }),
    });
  }
}

function buildProgressCardActions(
  row: ProgressReportRow,
  statusEl: HTMLElement,
  opts: {
    readonly isAdmin: boolean;
    readonly canApprove: boolean;
    readonly canEnter: boolean;
    readonly asOn: string;
    readonly onCarryForward: (input: ProgressReportInput) => void;
    readonly onSendWa?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onReview?: (reportId: string, decision: "approved" | "held" | "rejected", feedback: string) => Promise<ProgressReportRow>;
    readonly onReviewed?: (msg: string) => void;
    readonly onDelete?: (reportId: string) => Promise<unknown>;
    readonly onDeleted?: (msg: string) => void;
    readonly onToast: (msg: string) => void;
  },
): HTMLElement[] {
  const actions: HTMLElement[] = [];
  const pdfHref = row.pdf_url || (row.card_url.includes("/progress/card") ? row.card_url.replace("/progress/card", "/progress/pdf") : "");
  if (pdfHref !== "") actions.push(el("a", { class: "btn btn-pdf", href: pdfHref, target: "_blank", rel: "noopener" }, ["PDF"]));
  actions.push(
    btn("btn", ["Copy Text"], () => {
      const txt = row.whatsapp_text || formatProgressWhatsappText(row);
      if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
        void navigator.clipboard.writeText(txt).then(() => opts.onToast(`Copied ${row.site_name} WhatsApp progress text`));
      }
    }, { "data-action": "copy-progress-text" }),
  );
  if (opts.canEnter) {
    const defaultDate = addDaysIso(opts.asOn, -1);
    const isEditableTarget =
      row.report_date === defaultDate ||
      row.report_date === opts.asOn ||
      row.approval_status === "rejected" ||
      row.approval_status === "held";
    actions.push(
      btn("btn", [isEditableTarget ? `Edit ${shortDay(row.report_date, opts.asOn)}` : "Carry Forward"], () => {
        opts.onCarryForward({
          site_name: row.site_name,
          report_date: isEditableTarget ? row.report_date : defaultDate,
          greeting: "",
          plan_month_cr: row.plan_month_cr,
          plan_till_date_cr: isEditableTarget ? row.plan_till_date_cr : calcProRataPlanTillDate(row.plan_month_cr, defaultDate),
          achieved_till_date_cr: row.achieved_till_date_cr,
          achieved_day_cr: isEditableTarget ? row.achieved_day_cr : 0,
          activities: row.activities.map((a) => ({ ...a, ach_day: isEditableTarget ? a.ach_day : 0 })),
          remarks: isEditableTarget ? row.remarks : "",
        });
      }, { "data-action": "carry-forward" }),
    );
  }
  if (opts.isAdmin) appendAdminProgressActions(actions, row, statusEl, opts);
  if (opts.onDelete !== undefined && (opts.isAdmin || (opts.canEnter && !row.dispatched_to_ceo_at))) {
    const delBtn = btn("btn btn-danger-soft", ["Delete"], () => {
      const ok = typeof window !== "undefined" && typeof window.confirm === "function"
        ? window.confirm(`Delete ${row.site_name} (${row.report_date}) progress sheet?`)
        : true;
      if (!ok) return;
      delBtn.disabled = true;
      void opts.onDelete!(row.report_id).then(
        () => opts.onDeleted?.(`Deleted ${row.site_name} (${row.report_date}) progress sheet`),
        (err: unknown) => { delBtn.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
      );
    }, { "data-action": "delete-progress" });
    actions.push(delBtn);
  }
  return actions;
}

function renderProgressCardTile(
  row: ProgressReportRow,
  opts: {
    readonly isAdmin: boolean;
    readonly canApprove: boolean;
    readonly canEnter: boolean;
    readonly asOn: string;
    readonly onCarryForward: (input: ProgressReportInput) => void;
    readonly onSendWa?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onReview?: (reportId: string, decision: "approved" | "held" | "rejected", feedback: string) => Promise<ProgressReportRow>;
    readonly onReviewed?: (msg: string) => void;
    readonly onDelete?: (reportId: string) => Promise<unknown>;
    readonly onDeleted?: (msg: string) => void;
    readonly onToast: (msg: string) => void;
  },
): HTMLElement {
  const finPct = calcPct(row.achieved_till_date_cr, row.plan_month_cr);
  const finTone = pctToneClass(finPct);
  const appBadge = approvalBadgeFor(row);
  const statusEl = el("div", { class: "prog-card-feedback", hidden: "" });
  const visibleActs = row.activities.filter((a) => a.hidden !== true);
  const hiddenCount = row.activities.length - visibleActs.length;
  const actNodes = visibleActs.map((a) => {
    const pct = calcPct(a.ach_ftm, a.plan_ftm);
    const tone = pctToneClass(pct);
    const fill = el("div", { class: `progress-bar-fill ${tone}` });
    fill.style.width = `${Math.min(pct, 100)}%`;
    return el("div", { class: "prog-act-summary" }, [
      el("div", { class: "prog-act-summary-top" }, [
        el("span", { class: "prog-act-summary-name" }, [`${a.name}${a.unit ? ` (${a.unit})` : ""}`]),
        el("span", { class: `prog-pct-pill ${tone}` }, [`${pct}%`]),
      ]),
      el("div", { class: "progress-bar-track" }, [fill]),
      el("div", { class: "prog-act-summary-nums" }, [
        `Ach: ${fmtCompact(a.ach_ftm)} / ${fmtCompact(a.plan_ftm)} · Day: ${a.ach_day > 0 ? `+${fmtCompact(a.ach_day)}` : "0"}`,
      ]),
    ]);
  });
  const crFill = el("div", { class: `progress-bar-fill ${finTone}` });
  crFill.style.width = `${Math.min(finPct, 100)}%`;

  const cardKids: HTMLElement[] = [
    el("div", { class: "prog-card-header" }, [
      el("div", { class: "prog-card-title-row" }, [
        el("span", { class: "site-pill" }, [row.site_name]),
        el("span", { class: "prog-date-pill" }, [fmtDateBadge(row.report_date)]),
        el("span", { class: appBadge.cls, "data-approval-badge": row.approval_status ?? "pending" }, [appBadge.label]),
      ]),
      el("span", { class: `prog-pct-pill prog-pct-lg ${finTone}` }, [`${finPct}%`]),
    ]),
  ];
  if (row.review_feedback) {
    cardKids.push(el("div", { class: "feedback-banner", "data-review-feedback": "true" }, [`Feedback (${row.reviewed_by || "Leadership"}): ${row.review_feedback}`]));
  }
  cardKids.push(
    el("div", { class: "prog-hero-cr" }, [
      el("div", { class: "prog-hero-cr-nums" }, [el("strong", {}, [`₹${fmtCompact(row.achieved_till_date_cr)} Cr`]), el("span", {}, [` / ₹${fmtCompact(row.plan_month_cr)} Cr Monthly Plan`])]),
      el("div", { class: "progress-bar-track" }, [crFill]),
      el("div", { class: "prog-hero-sub" }, [el("span", {}, [`Plan Till Date: ₹${fmtCompact(row.plan_till_date_cr)} Cr`]), el("span", {}, [`On ${shortDay(row.report_date, opts.asOn)}: +₹${fmtCompact(row.achieved_day_cr)} Cr`])]),
    ]),
    el("div", { class: "prog-acts-summary-grid" }, actNodes),
    ...(hiddenCount > 0 ? [el("p", { class: "muted prog-hidden-note" }, [`${hiddenCount} parameter${hiddenCount === 1 ? "" : "s"} hidden from PDF`])] : []),
    el("p", { class: "muted", "data-progress-actor": "true" }, [`Last saved by ${row.entered_by.split("@")[0] || row.entered_by}`]),
    statusEl,
    el("div", { class: "prog-card-actions" }, buildProgressCardActions(row, statusEl, opts)),
  );
  return el("article", { class: "card progress-card", "data-progress-card": row.report_id, "data-site": row.site_name }, cardKids);
}

function progressFormOptsFor(
  existingRows: readonly ProgressReportRow[],
  isAdmin: boolean,
  actions: {
    readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
    readonly defaultGm?: string;
    readonly selectedSite?: string;
    readonly onSiteChange?: (site: string) => void;
  },
) {
  return {
    existingRows,
    isAdmin,
    ...(actions.siteExecMap === undefined ? {} : { siteExecMap: actions.siteExecMap }),
    ...(actions.defaultGm === undefined ? {} : { defaultGm: actions.defaultGm }),
    ...(actions.selectedSite === undefined ? {} : { initialSite: actions.selectedSite }),
    ...(actions.onSiteChange === undefined ? {} : { onSiteChange: actions.onSiteChange }),
  };
}

export function dailyProgressSection(
  list: ProgressList,
  canEnter: boolean,
  isAdmin: boolean,
  defaultSites: readonly string[],
  actions: {
    readonly save: (input: ProgressReportInput) => Promise<ProgressReportRow>;
    readonly reload: (notice?: string) => void;
    readonly isFinalApprover?: boolean;
    readonly sendWhatsapp?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly reviewProgress?: (reportId: string, decision: "approved" | "held" | "rejected", feedback: string) => Promise<ProgressReportRow>;
    readonly deleteProgress?: (reportId: string) => Promise<unknown>;
    readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
    readonly defaultGm?: string;
    readonly selectedSite?: string;
    readonly onSiteChange?: (site: string) => void;
  },
): HTMLElement {
  const canApprove = actions.isFinalApprover ?? isAdmin;
  const gallery = el("div", { class: "progress-gallery" });
  const knownSites = [...new Set(list.rows.map((r) => r.site_name))];
  const toastEl = el("div", { class: "toast-ok", role: "status", hidden: "" });
  const showToast = (m: string): void => { toastEl.textContent = m; toastEl.hidden = false; };
  const formUi = canEnter
    ? progressFormBlock(
        list.as_on,
        defaultSites,
        knownSites,
        actions.save,
        (saved) => {
          actions.onSiteChange?.(saved.site_name);
          actions.reload(`Saved ${saved.site_name} daily progress (${saved.financial_pct}%) — sent to admin team for Vinay Sir & Prasoon Sir approval`);
        },
        progressFormOptsFor(list.rows, isAdmin, actions),
      )
    : null;
  if (formUi !== null && list.rows.length === 0) formUi.setOpen(true);

  if (list.rows.length === 0) {
    gallery.replaceChildren(noData("No progress reports yet. Enter yesterday's quantities, or paste the WhatsApp report and it fills the form."));
  } else {
    gallery.replaceChildren(
      ...list.rows.map((row) =>
        renderProgressCardTile(row, {
          isAdmin,
          canApprove,
          canEnter,
          asOn: list.as_on,
          onCarryForward: (pref) => formUi?.prefill(pref),
          ...(actions.sendWhatsapp === undefined ? {} : { onSendWa: actions.sendWhatsapp }),
          ...(actions.reviewProgress === undefined ? {} : { onReview: actions.reviewProgress }),
          onReviewed: (msg) => actions.reload(msg),
          ...(actions.deleteProgress === undefined ? {} : { onDelete: actions.deleteProgress, onDeleted: (msg) => actions.reload(msg) }),
          onToast: showToast,
        }),
      ),
    );
  }

  const parts: HTMLElement[] = [toastEl];
  if (formUi !== null) parts.push(formUi.node);
  if (list.rows.length > 0) {
    parts.push(
      el("div", { class: "issues-title-row" }, [
        el("div", { class: "issues-title-meta" }, [
          el("h2", {}, ["Site progress"]),
          el("span", { class: "section-count-pill" }, [String(list.rows.length)]),
          el("span", { class: "wa-sync-pill" }, ["Web · Phone · WhatsApp synced"]),
        ]),
      ]),
    );
  }
  parts.push(gallery);
  return el("section", { class: "progress-workspace", "data-card": "daily-progress" }, parts);
}
