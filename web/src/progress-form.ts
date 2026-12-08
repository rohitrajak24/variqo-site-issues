// 20-second phone-first Daily Site Progress form:
// - Defaults to D-1 (Yesterday) with 1-tap Yesterday / Day before chips, auto-carry-forward & live FTM auto-add
// - 1-tap "Edit plan figures" toggle gives site team full access to adjust any plan or cumulative FTM
import {
  addDaysIso,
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
  buildProgressDateControl,
  numVal,
  pctToneClass,
  round4,
  solveBaselineForSite,
  type ActivityRowControl,
} from "./progress-form-helpers";
import {
  calcPct,
  calcProRataPlanTillDate,
  fmtCompact,
  parseRawProgressText,
  type ProgressActivity,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";
import { shortDay } from "./ui-format";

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

function buildCrSection(initialDayLabel: string): {
  readonly node: HTMLElement;
  readonly syncCrPct: () => void;
  readonly setBaseFtm: (base: number) => void;
  readonly setDateLabel: (dayText: string) => void;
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
  const dayField = field(`Achieved on ${initialDayLabel} (Cr) — auto-adds to FTM`, dayCr);
  const dayLabelSpan = dayField.querySelector("span");
  return {
    node: el("div", { class: "composer-flat-group" }, [
      head,
      el("div", { class: "progress-bar-track" }, [fill]),
      summaryMeta,
      dayField,
      planGrid,
    ]),
    syncCrPct,
    setBaseFtm: (b: number) => {
      baseFtmCr = b;
      syncCrPct();
    },
    setDateLabel: (dayText: string) => {
      if (dayLabelSpan !== null) dayLabelSpan.textContent = `Achieved on ${dayText} (Cr) — auto-adds to FTM`;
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
  readonly closeBtn: HTMLButtonElement;
  readonly routingStrip: HTMLElement;
  readonly feedbackBanner: HTMLElement;
  readonly planToggleBtn: HTMLButtonElement;
  readonly pasteBox: HTMLDetailsElement;
  readonly siteNode: HTMLElement;
  readonly dateNode: HTMLElement;
  readonly crNode: HTMLElement;
  readonly actHeadLabel: HTMLElement;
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
        el("div", { class: "form-field" }, [el("span", {}, ["Progress Date (Yesterday / Day Before)"]), parts.dateNode]),
      ]),
    ]),
    parts.crNode,
    el("div", { class: "composer-flat-group" }, [
      el("div", { class: "prog-cr-head" }, [parts.actHeadLabel, parts.addActBtn]),
      parts.actListHost,
      field("Optional Note", el("input", { name: "remarks", type: "text", placeholder: "Key highlight or note for the day (optional)" })),
    ]),
    parts.errMsg,
    el("div", { class: "composer-actions" }, [parts.saveBtn]),
  ]);
}

function wrapProgressShell(
  form: HTMLFormElement,
  closeBtn: HTMLButtonElement,
  asOn: string,
  defaultDate: string,
): {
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
  const yLbl = shortDay(defaultDate, asOn);
  const d2Lbl = shortDay(addDaysIso(asOn, -2), asOn);
  shell.append(
    el("div", { class: "composer-launcher" }, [
      el("div", { class: "composer-launcher-copy" }, [
        el("strong", {}, [`Daily site progress (${yLbl})`]),
        el("span", {}, [`Defaults to yesterday (${yLbl}); tap ${d2Lbl} for 2 days back. Review 09:30 AM · CEO send 10:00 AM.`]),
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

function bindDirtyTracking(form: HTMLFormElement, onDirty: () => void): void {
  const dirtyFields = new Set(["plan_month_cr", "plan_till_date_cr", "achieved_till_date_cr", "achieved_day_cr", "remarks"]);
  form.addEventListener("input", (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (dirtyFields.has(t.name) || t.closest("[data-prog-activity]") !== null) onDirty();
  });
}

function writeProgressFields(
  f: HTMLFormElement,
  data: ProgressReportInput,
  ctx: {
    readonly defaultSite: string;
    readonly defaultDate: string;
    readonly defaultGm: string;
    readonly opts: ProgressFormOptions;
    readonly routingStrip: HTMLElement;
    readonly syncSiteChips: (s: string) => void;
    readonly syncDateUi: (iso: string) => void;
    readonly setBaseFtm: (b: number) => void;
    readonly renderActs: (bases: ReadonlyArray<{ readonly activity: ProgressActivity; readonly baseFtm: number }>) => void;
    readonly baseCr?: number;
    readonly actBases?: ReadonlyArray<{ readonly activity: ProgressActivity; readonly baseFtm: number }>;
  },
): void {
  const sName = data.site_name || ctx.defaultSite;
  const effectiveDate = data.report_date || ctx.defaultDate;
  setValue(f, "site_name", sName);
  ctx.syncSiteChips(sName);
  const execs = lookupSiteExecs(sName, ctx.opts.siteExecMap, ctx.defaultGm);
  ctx.routingStrip.textContent = execs !== null ? `Once approved, goes to ${execs.ceo} and ${execs.gm} at 10:00 AM` : `Once approved, goes to ${ctx.defaultGm} at 10:00 AM`;
  setValue(f, "report_date", effectiveDate);
  ctx.syncDateUi(effectiveDate);
  setValue(f, "plan_month_cr", String(data.plan_month_cr));
  setValue(f, "plan_till_date_cr", String(data.plan_till_date_cr));
  setValue(f, "achieved_till_date_cr", String(data.achieved_till_date_cr));
  setValue(f, "achieved_day_cr", String(data.achieved_day_cr));
  setValue(f, "remarks", data.remarks);
  ctx.setBaseFtm(ctx.baseCr ?? Math.max(0, round4(data.achieved_till_date_cr - data.achieved_day_cr)));
  ctx.renderActs(ctx.actBases ?? data.activities.map((a) => ({ activity: a, baseFtm: Math.max(0, round4(a.ach_ftm - a.ach_day)) })));
}

function createProgressChrome(
  asOn: string,
  defaultDate: string,
  onTogglePlan: () => void,
  onAddActivity: () => void,
) {
  const errMsg = messageLine();
  const routingStrip = el("div", { class: "autofill-strip", "data-progress-routing": "true" }, [""]);
  const feedbackBanner = el("div", { class: "feedback-banner", hidden: "" }, [""]);
  const planToggleBtn = btn("btn btn-ghost btn-compact", ["Edit plan figures"], onTogglePlan, { "data-action": "toggle-plan-edit" });
  const actHeadLabel = el("span", { class: "composer-section-label" }, [`Activities (Enter ${shortDay(defaultDate, asOn)} Qty Only)`]);
  const addActBtn = btn("btn btn-ghost btn-compact", ["Add activity"], onAddActivity);
  const saveBtn = el("button", { type: "submit", class: "btn btn-main btn-save" }, ["Save and send for approval"]) as HTMLButtonElement;
  const closeBtn = el("button", { type: "button", class: "btn-icon-close", "data-action": "close-progress-form", "aria-label": "Close progress form" }, ["✕"]);
  return { errMsg, routingStrip, feedbackBanner, planToggleBtn, actHeadLabel, addActBtn, saveBtn, closeBtn };
}

function updateFeedbackBanner(elBanner: HTMLElement, statusLabel: string, feedbackNote: string): void {
  elBanner.textContent = feedbackNote !== "" ? `${statusLabel || "Leadership feedback"}: "${feedbackNote}"` : "";
  elBanner.hidden = feedbackNote === "";
}

function bindSiteEvents(form: HTMLFormElement, onSite: (site: string) => void): void {
  const siteInputEl = form.elements.namedItem("site_name") as HTMLInputElement | null;
  siteInputEl?.addEventListener("change", () => onSite(siteInputEl.value));
  siteInputEl?.addEventListener("input", () => onSite(siteInputEl.value));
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
  const defaultDate = addDaysIso(asOn, -1);
  const acts = createActivityManager();
  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  let isDirty = false;
  const setPlanEditing = (next: boolean): void => {
    ref.form?.classList.toggle("is-plan-editing", next);
    ui.planToggleBtn.textContent = next ? "Done editing plan" : "Edit plan figures";
  };
  const ui = createProgressChrome(
    asOn,
    defaultDate,
    () => setPlanEditing(!(ref.form?.classList.contains("is-plan-editing") ?? false)),
    () => {
      setPlanEditing(true);
      acts.host.appendChild(acts.addRow({ name: "", unit: "MT", plan_ftm: 0, ach_ftm: 0, ach_day: 0 }, 0).node);
    },
  );
  const crSec = buildCrSection(shortDay(defaultDate, asOn));
  const siteUi = siteControlFor(defaultSites, [...KNOWN_SITES, ...knownSites], () => getForm().elements.namedItem("site_name") as HTMLInputElement, (s) => applyBaseline(s), opts.isAdmin ?? true);
  const dateUi = buildProgressDateControl(asOn, defaultDate, (newDate) => handleDateChange(newDate));
  const syncDateUi = (iso: string): void => {
    const lbl = shortDay(iso, asOn);
    dateUi.syncChips(iso);
    crSec.setDateLabel(lbl);
    ui.actHeadLabel.textContent = `Activities (Enter ${lbl} Qty Only)`;
  };
  const applyInput = (data: ProgressReportInput, baseCr?: number, actBases?: ReadonlyArray<{ readonly activity: ProgressActivity; readonly baseFtm: number }>): void => {
    writeProgressFields(getForm(), data, {
      defaultSite: defaultSites[0] || "", defaultDate, defaultGm, opts, routingStrip: ui.routingStrip, syncSiteChips: siteUi.syncChips, syncDateUi, setBaseFtm: crSec.setBaseFtm, renderActs: acts.render,
      ...(baseCr === undefined ? {} : { baseCr }),
      ...(actBases === undefined ? {} : { actBases }),
    });
    isDirty = false;
  };
  const applyBaseline = (site: string, targetDate?: string): void => {
    const curDate = ref.form ? valueOf(ref.form, "report_date") : "";
    const dateToUse = targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : (curDate || defaultDate);
    const base = solveBaselineForSite(site, dateToUse, existingRows);
    applyInput(base.input, base.baseFtmCr, base.activityBases);
    setPlanEditing(base.openPlanEditor);
    updateFeedbackBanner(ui.feedbackBanner, base.statusLabel, base.feedbackNote);
  };
  const handleDateChange = (newDate: string): void => {
    syncDateUi(newDate);
    if (!isDirty) { applyBaseline(valueOf(getForm(), "site_name"), newDate); return; }
    const pm = Number(valueOf(getForm(), "plan_month_cr"));
    if (Number.isFinite(pm) && pm > 0) { setValue(getForm(), "plan_till_date_cr", String(calcProRataPlanTillDate(pm, newDate))); crSec.syncCrPct(); }
  };
  const form = assembleProgressForm({
    closeBtn: ui.closeBtn, routingStrip: ui.routingStrip, feedbackBanner: ui.feedbackBanner, planToggleBtn: ui.planToggleBtn, pasteBox: buildPasteImportBox(defaultDate, (d) => applyInput(d)), siteNode: siteUi.node, dateNode: dateUi.node, crNode: crSec.node, actHeadLabel: ui.actHeadLabel, addActBtn: ui.addActBtn, actListHost: acts.host, errMsg: ui.errMsg, saveBtn: ui.saveBtn,
  });
  ref.form = form;
  bindDirtyTracking(form, () => { isDirty = true; });
  bindSiteEvents(form, (site) => applyBaseline(site));
  const { shell, setOpen } = wrapProgressShell(form, ui.closeBtn, asOn, defaultDate);
  applyBaseline(defaultSites[0] || knownSites[0] || "", defaultDate);
  attachProgressSubmit(form, ui.errMsg, ui.saveBtn, () => acts.refs.map((r) => r.read()), onSave, (saved) => { setOpen(false); onSaved(saved); });
  return { node: shell, setOpen, prefill: (data) => { applyInput(data); setOpen(true); } };
}
