// Executive Daily Site Progress gallery: Scorecard tiles, auto-% bars, PNG preview, Carry Forward & 1-tap WhatsApp send.
import type { ProgressAudience, ProgressList, ProgressSendResult } from "./client";
import { btn, el } from "./dom";
import { errorText, noData } from "./forms-common";
import { progressFormBlock } from "./progress-form";
import {
  calcPct,
  fmtCompact,
  fmtDateBadge,
  formatProgressWhatsappText,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";

function pctToneClass(pct: number): string {
  if (pct >= 70) return "is-green";
  if (pct >= 35) return "is-amber";
  if (pct > 0) return "is-red";
  return "is-zero";
}

function buildProgressCardActions(
  row: ProgressReportRow,
  statusEl: HTMLElement,
  opts: {
    readonly isAdmin: boolean;
    readonly canEnter: boolean;
    readonly asOn: string;
    readonly onCarryForward: (input: ProgressReportInput) => void;
    readonly onSendWa?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onToast: (msg: string) => void;
  },
): HTMLElement[] {
  const actions: HTMLElement[] = [];
  const pdfHref = row.pdf_url || (row.card_url.includes("/progress/card") ? row.card_url.replace("/progress/card", "/progress/pdf") : "");
  if (pdfHref !== "") {
    actions.push(el("a", { class: "btn btn-pdf", href: pdfHref, target: "_blank", rel: "noopener" }, ["Download PDF"]));
  }
  if (row.card_url !== "") {
    actions.push(el("a", { class: "btn", href: row.card_url, target: "_blank", rel: "noopener" }, ["View PNG Card"]));
  }
  actions.push(
    btn("btn", ["Copy WhatsApp Text"], () => {
      const txt = row.whatsapp_text || formatProgressWhatsappText(row);
      if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
        void navigator.clipboard.writeText(txt).then(() => opts.onToast(`Copied ${row.site_name} WhatsApp progress text`));
      }
    }, { "data-action": "copy-progress-text" }),
  );
  if (opts.canEnter) {
    actions.push(
      btn("btn", ["Carry Forward"], () => {
        opts.onCarryForward({
          site_name: row.site_name, report_date: opts.asOn, greeting: row.greeting,
          plan_month_cr: row.plan_month_cr, plan_till_date_cr: row.plan_till_date_cr,
          achieved_till_date_cr: row.achieved_till_date_cr, achieved_day_cr: 0,
          activities: row.activities.map((a) => ({ ...a, ach_day: 0 })), remarks: "",
        });
      }, { "data-action": "carry-forward" }),
    );
  }
  if (opts.isAdmin && opts.onSendWa !== undefined) {
    const triggerSend = (aud: ProgressAudience, label: string, b: HTMLButtonElement): void => {
      b.disabled = true;
      void opts.onSendWa!(row.report_id, aud).then(
        (res) => {
          b.disabled = false;
          const okCount = res.results.filter((r) => r.status === "sent" || r.status === "queued").length;
          statusEl.textContent = `${label}: ${okCount}/${res.results.length} dispatched (${res.transport})`;
          statusEl.hidden = false;
        },
        (err: unknown) => { b.disabled = false; statusEl.textContent = errorText(err); statusEl.hidden = false; },
      );
    };
    const selfBtn = btn("btn btn-main", ["Test to My WhatsApp"], () => triggerSend("self", "My WhatsApp", selfBtn), { "data-action": "send-progress-self" });
    const leadBtn = btn("btn", ["Send to Leadership"], () => triggerSend("leadership", "Leadership", leadBtn), { "data-action": "send-progress-leadership" });
    const ceoBtn = btn("btn", ["Send to CEO"], () => triggerSend("ceo", "CEO", ceoBtn), { "data-action": "send-progress-ceo" });
    actions.push(selfBtn, leadBtn, ceoBtn);
  }
  return actions;
}

function renderProgressCardTile(
  row: ProgressReportRow,
  opts: {
    readonly isAdmin: boolean;
    readonly canEnter: boolean;
    readonly asOn: string;
    readonly onCarryForward: (input: ProgressReportInput) => void;
    readonly onSendWa?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
    readonly onToast: (msg: string) => void;
  },
): HTMLElement {
  const finPct = calcPct(row.achieved_till_date_cr, row.plan_month_cr);
  const finTone = pctToneClass(finPct);
  const statusEl = el("div", { class: "prog-card-feedback", hidden: "" });
  const actNodes = row.activities.map((a) => {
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
        `Ach: ${fmtCompact(a.ach_ftm)} / ${fmtCompact(a.plan_ftm)} · Today: ${a.ach_day > 0 ? `+${fmtCompact(a.ach_day)}` : "0"}`,
      ]),
    ]);
  });
  const crFill = el("div", { class: `progress-bar-fill ${finTone}` });
  crFill.style.width = `${Math.min(finPct, 100)}%`;
  const actions = buildProgressCardActions(row, statusEl, opts);

  return el("article", { class: "card progress-card", "data-progress-card": row.report_id, "data-site": row.site_name }, [
    el("div", { class: "prog-card-header" }, [
      el("div", {}, [
        el("div", { class: "prog-card-title-row" }, [el("span", { class: "site-pill" }, [row.site_name]), el("span", { class: "prog-date-pill" }, [fmtDateBadge(row.report_date)])]),
        el("div", { class: "prog-greeting" }, [`${row.greeting} 🙏`]),
      ]),
      el("span", { class: `prog-pct-pill prog-pct-lg ${finTone}` }, [`${finPct}%`]),
    ]),
    el("div", { class: "prog-hero-cr" }, [
      el("div", { class: "prog-hero-cr-nums" }, [el("strong", {}, [`₹${fmtCompact(row.achieved_till_date_cr)} Cr`]), el("span", {}, [` / ₹${fmtCompact(row.plan_month_cr)} Cr Monthly Plan`])]),
      el("div", { class: "progress-bar-track" }, [crFill]),
      el("div", { class: "prog-hero-sub" }, [el("span", {}, [`Plan Till Date: ₹${fmtCompact(row.plan_till_date_cr)} Cr`]), el("span", {}, [`Today: +₹${fmtCompact(row.achieved_day_cr)} Cr`])]),
    ]),
    el("div", { class: "prog-acts-summary-grid" }, actNodes),
    statusEl,
    el("div", { class: "prog-card-actions" }, actions),
  ]);
}

export function dailyProgressSection(
  list: ProgressList,
  canEnter: boolean,
  isAdmin: boolean,
  defaultSites: readonly string[],
  actions: {
    readonly save: (input: ProgressReportInput) => Promise<ProgressReportRow>;
    readonly reload: (notice?: string) => void;
    readonly sendWhatsapp?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
  },
): HTMLElement {
  const gallery = el("div", { class: "progress-gallery" });
  const knownSites = [...new Set(list.rows.map((r) => r.site_name))];
  const toastEl = el("div", { class: "toast-ok", role: "status", hidden: "" });
  const showToast = (m: string): void => {
    toastEl.textContent = m;
    toastEl.hidden = false;
  };

  const formUi = canEnter
    ? progressFormBlock(list.as_on, defaultSites, knownSites, actions.save, (saved) => actions.reload(`Saved ${saved.site_name} daily progress (${saved.financial_pct}%)`))
    : null;
  if (formUi !== null && list.rows.length === 0) formUi.setOpen(true);

  if (list.rows.length === 0) {
    gallery.replaceChildren(noData("No daily site progress reports logged yet. Paste a WhatsApp report or fill the form above."));
  } else {
    gallery.replaceChildren(
      ...list.rows.map((row) =>
        renderProgressCardTile(row, {
          isAdmin,
          canEnter,
          asOn: list.as_on,
          onCarryForward: (pref) => formUi?.prefill(pref),
          ...(actions.sendWhatsapp === undefined ? {} : { onSendWa: actions.sendWhatsapp }),
          onToast: showToast,
        }),
      ),
    );
  }

  const parts: HTMLElement[] = [toastEl];
  if (formUi !== null) parts.push(formUi.node);
  const firstPdf = list.rows[0]?.pdf_url ?? (list.rows[0]?.card_url?.includes("/progress/card") ? list.rows[0].card_url.replace("/progress/card", "/progress/pdf") : "");
  const combinedPdfHref = firstPdf ? firstPdf.split("?")[0] ?? "" : "";
  if (combinedPdfHref !== "" && list.rows.length > 0) {
    parts.push(
      el("div", { class: "issues-title-row", style: "margin-bottom:12px" }, [
        el("h2", { style: "margin:0;font-size:1.05rem" }, [`Daily Site Progress Scorecards (${list.rows.length})`]),
        el("a", { class: "btn btn-pdf", href: combinedPdfHref, target: "_blank", rel: "noopener", "data-action": "export-progress-pdf" }, ["Download Combined Progress PDF"]),
      ]),
    );
  }
  parts.push(gallery);
  return el("section", { class: "progress-workspace", "data-card": "daily-progress" }, parts);
}
