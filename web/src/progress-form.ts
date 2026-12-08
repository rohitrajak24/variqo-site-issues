// 20-second phone-first Daily Site Progress form:
// - Zero greeting, auto-carry-forward baseline, pro-rata Plan Till Date & live Today -> FTM auto-add
// - 1-tap "Edit Plans / FTM" toggle gives site team full access to adjust any plan or cumulative FTM
import {
  DEFAULT_GM_PLANNING,
  KNOWN_SITES,
  lookupSiteExecs,
  siteControlFor,
} from "./composer-helpers";
import type { SiteExecEntry } from "./client";
import { btn, el } from "./dom";
import { attachSheetDrag } from "./sheet-gesture";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import {
  buildCompactActivityRow,
  numVal,
  pctToneClass,
  round4,
  solveBaselineForSite,
  type ActivityRowControl,
} from "./progress-form-helpers";
import {
  calcPct,
  fmtCompact,
  parseRawProgressText,
  type ProgressActivity,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";

function buildPasteImportBox(
  asOn: string,
  onParsed: (parsed: ProgressReportInput) => void,
): HTMLDetailsElement {
  const ta = el("textarea", {
    name: "raw_paste",
    rows: "5",
    class: "auto-textarea",
    placeholder: "Paste site WhatsApp progress message here (e.g. SAB site progress 06.12.2026...)",
  }) as HTMLTextAreaElement;
  const notice = el("div", { class: "correction-banner", hidden: "" });
  const parseBtn = btn("btn btn-main", ["Auto-Fill & Check Math"], () => {
    const res = parseRawProgressText(ta.value, asOn);
    onParsed(res.input);
    if (res.corrections.length > 0) {
      notice.textContent = `Auto-corrected ${res.corrections.length} math mismatch(es): ${res.corrections.join(" | ")}`;
      notice.hidden = false;
    } else if (res.parsedCount > 0) {
      notice.textContent = `Parsed ${res.parsedCount} activities cleanly — all percentages verified 100%.`;
      notice.hidden = false;
    } else {
      notice.textContent = "Could not detect formatted lines. Check colons (:) and slashes (/) or fill fields below.";
      notice.hidden = false;
    }
  }, { "data-action": "parse-progress-paste" });
  return el("details", { class: "paste-import-box" }, [
    el("summary", {}, ["Paste Raw WhatsApp Progress Text (Instant Auto-Fill & Math Check)"]),
    el("div", { class: "paste-import-body" }, [ta, el("div", { class: "paste-actions" }, [parseBtn]), notice]),
  ]) as HTMLDetailsElement;
}

function buildCrSection(): {
  readonly node: HTMLElement;
  readonly syncCrPct: () => void;
  readonly setBaseFtm: (base: number) => void;
} {
  let baseFtmCr = 0;
  const mkNum = (name: string) =>
    el("input", { name, type: "number", step: "any", min: "0", inputmode: "decimal", value: "0" }) as HTMLInputElement;
  const planM = mkNum("plan_month_cr");
  const planD = mkNum("plan_till_date_cr");
  const achD = mkNum("achieved_till_date_cr");
  const dayCr = mkNum("achieved_day_cr");
  const badge = el("span", { class: "prog-pct-pill is-zero" }, ["0%"]);
  const fill = el("div", { class: "progress-bar-fill is-zero" });
  const summaryMeta = el("div", { class: "prog-cr-summary-line" }, [""]);

  const syncCrPct = (): void => {
    const pm = numVal(planM);
    const pd = numVal(planD);
    const ad = numVal(achD);
    const pct = calcPct(ad, pm);
    const tone = pctToneClass(pct);
    badge.textContent = `${pct}%`;
    badge.className = `prog-pct-pill ${tone}`;
    fill.className = `progress-bar-fill ${tone}`;
    fill.style.width = `${Math.min(pct, 100)}%`;
    summaryMeta.textContent = `Plan: ₹${fmtCompact(pm)} Cr · Till Date: ₹${fmtCompact(pd)} Cr · FTM: ₹${fmtCompact(baseFtmCr)} → ₹${fmtCompact(ad)} Cr`;
  };
  dayCr.addEventListener("input", () => {
    achD.value = String(round4(baseFtmCr + numVal(dayCr)));
    syncCrPct();
  });
  for (const inp of [planM, planD, achD]) inp.addEventListener("input", syncCrPct);

  const head = el("div", { class: "prog-cr-head" }, [
    el("span", { class: "composer-section-label" }, ["Financial Progress (₹ Cr)"]),
    badge,
  ]);
  const planGrid = el("div", { class: "prog-cr-plan-grid" }, [
    field("Plan for Month (Cr)", planM),
    field("Plan Till Date (Cr)", planD),
    field("Achieved FTM (Direct Edit)", achD),
  ]);
  return {
    node: el("div", { class: "composer-flat-group" }, [
      head,
      el("div", { class: "progress-bar-track" }, [fill]),
      summaryMeta,
      field("Achieved Today (Cr) — auto-adds to FTM", dayCr),
      planGrid,
    ]),
    syncCrPct,
    setBaseFtm: (b: number) => {
      baseFtmCr = b;
      syncCrPct();
    },
  };
}

function collectProgressInput(form: HTMLFormElement, getActivities: () => ProgressActivity[]): ProgressReportInput | string {
  const site_name = valueOf(form, "site_name");
  const report_date = valueOf(form, "report_date");
  if (site_name === "") return "Site name is required.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(report_date)) return "Valid report date is required.";
  const n = (key: string): number => {
    const v = Number(valueOf(form, key));
    return Number.isFinite(v) && v >= 0 ? v : 0;
  };
  return {
    site_name,
    report_date,
    greeting: "",
    plan_month_cr: n("plan_month_cr"),
    plan_till_date_cr: n("plan_till_date_cr"),
    achieved_till_date_cr: n("achieved_till_date_cr"),
    achieved_day_cr: n("achieved_day_cr"),
    activities: getActivities(),
    remarks: valueOf(form, "remarks"),
  };
}

function assembleProgressForm(parts: {
  readonly asOn: string;
  readonly closeBtn: HTMLButtonElement;
  readonly routingStrip: HTMLElement;
  readonly feedbackBanner: HTMLElement;
  readonly planToggleBtn: HTMLButtonElement;
  readonly pasteBox: HTMLDetailsElement;
  readonly siteNode: HTMLElement;
  readonly crNode: HTMLElement;
  readonly addActBtn: HTMLButtonElement;
  readonly actListHost: HTMLElement;
  readonly errMsg: HTMLElement;
  readonly saveBtn: HTMLButtonElement;
}): HTMLFormElement {
  return el("form", { class: "entry-form composer-card", "data-form": "site-progress" }, [
    el("div", { class: "composer-head" }, [
      el("div", { class: "composer-head-left" }, [el("h3", {}, ["Daily Site Progress"]), parts.planToggleBtn]),
      parts.closeBtn,
    ]),
    parts.routingStrip,
    parts.feedbackBanner,
    parts.pasteBox,
    el("div", { class: "composer-flat-group" }, [
      el("div", { class: "composer-section-grid" }, [
        el("div", { class: "form-field" }, [el("span", {}, ["Site"]), parts.siteNode]),
        field("Report Date", el("input", { name: "report_date", type: "date", max: parts.asOn, value: parts.asOn })),
      ]),
    ]),
    parts.crNode,
    el("div", { class: "composer-flat-group" }, [
      el("div", { class: "prog-cr-head" }, [el("span", { class: "composer-section-label" }, ["Activities (Enter Today Only)"]), parts.addActBtn]),
      parts.actListHost,
      field("Optional Note", el("input", { name: "remarks", type: "text", placeholder: "Key highlight or note for today (optional)" })),
    ]),
    parts.errMsg,
    el("div", { class: "composer-actions" }, [parts.saveBtn]),
  ]);
}

function wrapProgressShell(form: HTMLFormElement, closeBtn: HTMLButtonElement): {
  readonly shell: HTMLElement;
  readonly setOpen: (open: boolean) => void;
} {
  const shell = el("div", { class: "composer-shell", "data-progress-shell": "true" });
  const backdrop = el("div", { class: "composer-backdrop" });
  const sheet = el("div", { class: "composer-sheet", role: "dialog", "aria-modal": "true", "aria-label": "Progress form" }, [el("div", { class: "sheet-handle", "aria-hidden": "true" }), form]);
  const setOpen = (open: boolean): void => {
    shell.classList.toggle("is-open", open);
    if (typeof document !== "undefined") document.documentElement.classList.toggle("sheet-open", open);
  };
  shell.append(
    el("div", { class: "composer-launcher" }, [
      el("div", { class: "composer-launcher-copy" }, [
        el("strong", {}, ["Today's progress"]),
        el("span", {}, ["Plans and month-to-date figures carry over. Just enter today's quantities. Partner/ED approve it before 11:11."]),
      ]),
      btn("btn btn-main composer-open-btn", ["Enter progress"], () => setOpen(true), { "data-action": "open-progress-form" }),
    ]),
    backdrop,
    sheet,
  );
  closeBtn.addEventListener("click", () => setOpen(false));
  backdrop.addEventListener("click", () => setOpen(false));
  attachSheetDrag(sheet, backdrop, () => setOpen(false));
  return { shell, setOpen };
}

export interface ProgressFormOptions {
  readonly existingRows?: readonly ProgressReportRow[];
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
  readonly isAdmin?: boolean;
}

function createActivityManager() {
  const host = el("div", { class: "prog-acts-list" });
  const refs: ActivityRowControl[] = [];
  const addRow = (act: ProgressActivity, baseFtm: number): ActivityRowControl => {
    const ctrl = buildCompactActivityRow(act, baseFtm, (node) => {
      const idx = refs.findIndex((r) => r.node === node);
      if (idx >= 0) refs.splice(idx, 1);
      node.remove();
    });
    refs.push(ctrl);
    return ctrl;
  };
  const render = (bases: ReadonlyArray<{ readonly activity: ProgressActivity; readonly baseFtm: number }>): void => {
    refs.length = 0;
    for (const item of bases) addRow(item.activity, item.baseFtm);
    host.replaceChildren(...refs.map((r) => r.node));
  };
  return { host, refs, addRow, render };
}

function attachProgressSubmit(
  form: HTMLFormElement,
  errMsg: HTMLElement,
  saveBtn: HTMLButtonElement,
  readActivities: () => ProgressActivity[],
  onSave: (input: ProgressReportInput) => Promise<ProgressReportRow>,
  onSuccess: (saved: ProgressReportRow) => void,
): void {
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    hideMessage(errMsg);
    const parsed = collectProgressInput(form, readActivities);
    if (typeof parsed === "string") { showMessage(errMsg, parsed); return; }
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    onSave(parsed).then(
      (saved) => { saveBtn.disabled = false; saveBtn.textContent = "Save and send for approval"; onSuccess(saved); },
      (err: unknown) => { saveBtn.disabled = false; saveBtn.textContent = "Save and send for approval"; showMessage(errMsg, errorText(err)); },
    );
  });
}

export function progressFormBlock(
  asOn: string,
  defaultSites: readonly string[],
  knownSites: readonly string[],
  onSave: (input: ProgressReportInput) => Promise<ProgressReportRow>,
  onSaved: (row: ProgressReportRow) => void,
  opts: ProgressFormOptions = {},
): {
  readonly node: HTMLElement;
  readonly setOpen: (open: boolean) => void;
  readonly prefill: (data: ProgressReportInput) => void;
} {
  const existingRows = opts.existingRows ?? [];
  const defaultGm = opts.defaultGm ?? DEFAULT_GM_PLANNING;
  const errMsg = messageLine();
  const routingStrip = el("div", { class: "autofill-strip", "data-progress-routing": "true" }, [""]);
  const feedbackBanner = el("div", { class: "feedback-banner", hidden: "" }, [""]);
  const acts = createActivityManager();
  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  let planEditing = false;
  const planToggleBtn = btn("btn btn-ghost btn-compact", ["Edit plan figures"], () => setPlanEditing(!planEditing), { "data-action": "toggle-plan-edit" });
  const setPlanEditing = (next: boolean): void => {
    planEditing = next;
    ref.form?.classList.toggle("is-plan-editing", next);
    planToggleBtn.textContent = next ? "Done editing plan" : "Edit plan figures";
  };

  const crSec = buildCrSection();
  const siteUi = siteControlFor(defaultSites, [...KNOWN_SITES, ...knownSites], () => getForm().elements.namedItem("site_name") as HTMLInputElement, (s) => applyBaseline(s), opts.isAdmin ?? true);

  const applyInput = (data: ProgressReportInput, baseCr?: number, actBases?: ReadonlyArray<{ readonly activity: ProgressActivity; readonly baseFtm: number }>): void => {
    const f = getForm();
    const sName = data.site_name || defaultSites[0] || "";
    setValue(f, "site_name", sName);
    siteUi.syncChips(sName);
    const execs = lookupSiteExecs(sName, opts.siteExecMap, defaultGm);
    routingStrip.textContent = execs !== null ? `Once approved, goes to ${execs.ceo} and ${execs.gm} at 11:11` : `Once approved, goes to ${defaultGm} at 11:11`;
    setValue(f, "report_date", data.report_date || asOn);
    setValue(f, "plan_month_cr", String(data.plan_month_cr));
    setValue(f, "plan_till_date_cr", String(data.plan_till_date_cr));
    setValue(f, "achieved_till_date_cr", String(data.achieved_till_date_cr));
    setValue(f, "achieved_day_cr", String(data.achieved_day_cr));
    setValue(f, "remarks", data.remarks);
    crSec.setBaseFtm(baseCr ?? Math.max(0, round4(data.achieved_till_date_cr - data.achieved_day_cr)));
    acts.render(actBases ?? data.activities.map((a) => ({ activity: a, baseFtm: Math.max(0, round4(a.ach_ftm - a.ach_day)) })));
  };

  const applyBaseline = (site: string): void => {
    const base = solveBaselineForSite(site, asOn, existingRows);
    applyInput(base.input, base.baseFtmCr, base.activityBases);
    setPlanEditing(base.openPlanEditor);
    feedbackBanner.textContent = base.feedbackNote !== "" ? `${base.statusLabel || "Leadership feedback"}: "${base.feedbackNote}"` : "";
    feedbackBanner.hidden = base.feedbackNote === "";
  };

  const addActBtn = btn("btn btn-ghost btn-compact", ["Add activity"], () => {
    setPlanEditing(true);
    acts.host.appendChild(acts.addRow({ name: "", unit: "MT", plan_ftm: 0, ach_ftm: 0, ach_day: 0 }, 0).node);
  });
  const saveBtn = el("button", { type: "submit", class: "btn btn-main btn-save" }, ["Save and send for approval"]) as HTMLButtonElement;
  const closeBtn = el("button", { type: "button", class: "btn-icon-close", "data-action": "close-progress-form", "aria-label": "Close progress form" }, ["✕"]);
  const form = assembleProgressForm({
    asOn, closeBtn, routingStrip, feedbackBanner, planToggleBtn, pasteBox: buildPasteImportBox(asOn, (d) => applyInput(d)), siteNode: siteUi.node, crNode: crSec.node, addActBtn, actListHost: acts.host, errMsg, saveBtn,
  });
  ref.form = form;
  const siteInputEl = form.elements.namedItem("site_name") as HTMLInputElement | null;
  siteInputEl?.addEventListener("change", () => applyBaseline(siteInputEl.value));
  siteInputEl?.addEventListener("input", () => applyBaseline(siteInputEl.value));
  const { shell, setOpen } = wrapProgressShell(form, closeBtn);
  applyBaseline(defaultSites[0] || knownSites[0] || "");
  attachProgressSubmit(form, errMsg, saveBtn, () => acts.refs.map((r) => r.read()), onSave, (saved) => { setOpen(false); onSaved(saved); });
  return { node: shell, setOpen, prefill: (data) => { applyInput(data); setOpen(true); } };
}
