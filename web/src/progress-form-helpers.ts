// Auto-carry-forward baseline solver, D-1/D-2 date picker, and compact 1-line activity row builder for Daily Progress.
import { addDaysIso } from "./composer-helpers";
import { btn, el } from "./dom";
import { field } from "./forms-common";
import {
  calcPct,
  calcProRataPlanTillDate,
  DEFAULT_HIGHWAY_ACTIVITIES,
  fmtCompact,
  type ProgressActivity,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";
import { shortDay } from "./ui-format";

export interface ActivityBaseline {
  readonly activity: ProgressActivity;
  readonly baseFtm: number;
}

export interface ProgressBaseline {
  readonly input: ProgressReportInput;
  readonly baseFtmCr: number;
  readonly activityBases: readonly ActivityBaseline[];
  readonly openPlanEditor: boolean;
  readonly feedbackNote: string;
  readonly statusLabel: string;
}

export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export function pctToneClass(pct: number): string {
  if (pct >= 70) return "is-green";
  if (pct >= 35) return "is-amber";
  if (pct > 0) return "is-red";
  return "is-zero";
}

export function numVal(input: HTMLInputElement): number {
  const n = Number(input.value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function freshBaseline(siteName: string, asOn: string, acts: readonly ProgressActivity[], openPlanEditor: boolean): ProgressBaseline {
  return {
    input: { site_name: siteName, report_date: asOn, greeting: "", plan_month_cr: 0, plan_till_date_cr: 0, achieved_till_date_cr: 0, achieved_day_cr: 0, activities: [...acts], remarks: "" },
    baseFtmCr: 0,
    activityBases: acts.map((a) => ({ activity: a, baseFtm: 0 })),
    openPlanEditor,
    feedbackNote: "",
    statusLabel: "",
  };
}

function sameDayBaseline(latest: ProgressReportRow): ProgressBaseline {
  const baseCr = Math.max(0, round4(latest.achieved_till_date_cr - latest.achieved_day_cr));
  const needsFix = latest.approval_status === "rejected" || latest.approval_status === "held";
  return {
    input: { ...latest, greeting: "" },
    baseFtmCr: baseCr,
    activityBases: latest.activities.map((a) => ({ activity: a, baseFtm: Math.max(0, round4(a.ach_ftm - a.ach_day)) })),
    openPlanEditor: false,
    feedbackNote: latest.review_feedback ?? "",
    statusLabel: needsFix ? `Returned (${latest.approval_status}) by ${latest.reviewed_by || "Leadership"}` : "",
  };
}

export function solveBaselineForSite(
  siteName: string,
  targetDate: string,
  existingRows: readonly ProgressReportRow[],
): ProgressBaseline {
  const key = siteName.trim().toLowerCase();
  const siteRows = key === "" ? [] : existingRows.filter((r) => r.site_name.trim().toLowerCase() === key);
  if (siteRows.length === 0) return freshBaseline(siteName, targetDate, DEFAULT_HIGHWAY_ACTIVITIES, true);
  const exact = siteRows.find((r) => r.report_date === targetDate);
  if (exact !== undefined) return sameDayBaseline(exact);
  const prior = siteRows.find((r) => r.report_date < targetDate) ?? siteRows[0]!;
  if (prior.report_date.slice(0, 7) !== targetDate.slice(0, 7)) {
    const resetActs = prior.activities.map((a) => ({ name: a.name, unit: a.unit, plan_ftm: 0, ach_ftm: 0, ach_day: 0, ...(a.hidden === true ? { hidden: true } : {}) }));
    return freshBaseline(prior.site_name, targetDate, resetActs, true);
  }
  const carried = prior.activities.map((a) => ({ ...a, ach_day: 0 }));
  return {
    input: {
      site_name: prior.site_name,
      report_date: targetDate,
      greeting: "",
      plan_month_cr: prior.plan_month_cr,
      plan_till_date_cr: calcProRataPlanTillDate(prior.plan_month_cr, targetDate),
      achieved_till_date_cr: prior.achieved_till_date_cr,
      achieved_day_cr: 0,
      activities: carried,
      remarks: "",
    },
    baseFtmCr: prior.achieved_till_date_cr,
    activityBases: carried.map((a) => ({ activity: a, baseFtm: a.ach_ftm })),
    openPlanEditor: false,
    feedbackNote: "",
    statusLabel: "",
  };
}

export function buildProgressDateControl(
  asOn: string,
  defaultDate: string,
  onDateChange: (iso: string) => void,
): {
  readonly node: HTMLElement;
  readonly input: HTMLInputElement;
  readonly syncChips: (iso: string) => void;
} {
  const yesterday = addDaysIso(asOn, -1);
  const dayBefore = addDaysIso(asOn, -2);
  const dateInput = el("input", { name: "report_date", type: "date", max: asOn, value: defaultDate }) as HTMLInputElement;
  const presets: ReadonlyArray<readonly [string, string, string]> = [
    ["-1", yesterday, `Yesterday (${shortDay(yesterday, asOn)})`],
    ["-2", dayBefore, `Day before (${shortDay(dayBefore, asOn)})`],
  ];
  const buttons = presets.map(([offset, iso, label]) => ({
    iso,
    button: btn("date-chip", [label], () => {
      dateInput.value = iso;
      syncChips(iso);
      onDateChange(iso);
    }, { "data-progress-date-offset": offset, "data-progress-date": iso, "aria-pressed": "false" }),
  }));
  const syncChips = (iso: string): void => {
    for (const b of buttons) {
      const on = b.iso === iso;
      b.button.classList.toggle("is-active", on);
      b.button.setAttribute("aria-pressed", on ? "true" : "false");
    }
  };
  const onInput = (): void => {
    syncChips(dateInput.value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) onDateChange(dateInput.value);
  };
  dateInput.addEventListener("input", onInput);
  dateInput.addEventListener("change", onInput);
  syncChips(defaultDate);
  return {
    node: el("div", { class: "prog-date-wrap" }, [el("div", { class: "date-chips" }, buttons.map((b) => b.button)), dateInput]),
    input: dateInput,
    syncChips,
  };
}

export interface ActivityRowControl {
  readonly node: HTMLElement;
  readonly label: () => string;
  readonly isHidden: () => boolean;
  readonly setHidden: (next: boolean) => void;
  readonly read: () => ProgressActivity;
  readonly addTodayToFtm: () => void;
}

function eyeOffIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94", "M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19", "M1 1l22 22"]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function trashIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2", "M10 11v6", "M14 11v6"]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function bindActivityDisplay(
  inputs: { readonly nameIn: HTMLInputElement; readonly unitIn: HTMLInputElement; readonly planIn: HTMLInputElement; readonly achIn: HTMLInputElement; readonly dayIn: HTMLInputElement },
  ui: { readonly titleEl: HTMLElement; readonly metaEl: HTMLElement; readonly pctBadge: HTMLElement; readonly barFill: HTMLElement },
  baseFtm: number,
): void {
  const syncDisplay = (): void => {
    ui.titleEl.textContent = `${inputs.nameIn.value.trim() || "Activity"}${inputs.unitIn.value.trim() ? ` (${inputs.unitIn.value.trim()})` : ""}`;
    const p = numVal(inputs.planIn);
    const a = numVal(inputs.achIn);
    const pct = calcPct(a, p);
    const tone = pctToneClass(pct);
    ui.pctBadge.textContent = `${pct}%`;
    ui.pctBadge.className = `prog-pct-pill ${tone}`;
    ui.barFill.className = `progress-bar-fill ${tone}`;
    ui.barFill.style.width = `${Math.min(pct, 100)}%`;
    ui.metaEl.textContent = `Plan ${fmtCompact(p)} · FTM ${fmtCompact(baseFtm)} → ${fmtCompact(a)}`;
  };
  inputs.dayIn.addEventListener("input", () => {
    inputs.achIn.value = String(round4(baseFtm + numVal(inputs.dayIn)));
    syncDisplay();
  });
  for (const inp of [inputs.nameIn, inputs.unitIn, inputs.planIn, inputs.achIn]) inp.addEventListener("input", syncDisplay);
  syncDisplay();
}

function createActivityInputs(act: ProgressActivity) {
  return {
    nameIn: el("input", { type: "text", class: "prog-act-name", value: act.name, placeholder: "Activity" }) as HTMLInputElement,
    unitIn: el("input", { type: "text", class: "prog-act-unit", value: act.unit, placeholder: "Unit" }) as HTMLInputElement,
    planIn: el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.plan_ftm) }) as HTMLInputElement,
    achIn: el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.ach_ftm) }) as HTMLInputElement,
    dayIn: el("input", {
      type: "number",
      step: "any",
      min: "0",
      inputmode: "decimal",
      class: "prog-today-input",
      placeholder: "0",
      value: act.ach_day > 0 ? String(act.ach_day) : "",
    }) as HTMLInputElement,
  };
}

export function buildCompactActivityRow(
  act: ProgressActivity,
  baseFtm: number,
  onRemove: (row: HTMLElement) => void,
  onToggleHide?: () => void,
): ActivityRowControl {
  let hidden = act.hidden === true;
  const inputs = createActivityInputs(act);
  const { nameIn, unitIn, planIn, achIn, dayIn } = inputs;
  const titleEl = el("strong", { class: "prog-act-label" }, [`${act.name}${act.unit ? ` (${act.unit})` : ""}`]);
  const metaEl = el("span", { class: "prog-act-meta" }, [""]);
  const pctBadge = el("span", { class: "prog-pct-pill" }, ["0%"]);
  const barFill = el("div", { class: "progress-bar-fill" });

  bindActivityDisplay(inputs, { titleEl, metaEl, pctBadge, barFill }, baseFtm);

  const row = el("div", { class: "prog-act-card", "data-prog-activity": "true" }, []);
  row.hidden = hidden;
  const setHidden = (next: boolean): void => {
    hidden = next;
    row.hidden = next;
    onToggleHide?.();
  };
  const hideBtn = btn("prog-hide-btn", [eyeOffIcon()], () => setHidden(!hidden), {
    "data-action": "toggle-hide-activity",
    "aria-label": `Hide ${act.name || "parameter"} from form & PDF`,
    title: "Hide from form & PDF",
  });
  const delBtn = btn("prog-del-btn", [trashIcon()], () => onRemove(row), {
    "data-action": "delete-activity",
    "aria-label": `Delete ${act.name || "activity"}`,
    title: "Delete activity",
  });
  const tools = el("span", { class: "prog-act-row-tools" }, [hideBtn, delBtn]);
  const rmBtn = btn("btn-icon-close", ["✕"], () => onRemove(row), { "aria-label": `Remove ${act.name || "activity"}` });
  row.append(
    el("div", { class: "prog-act-compact-row" }, [
      el("div", { class: "prog-act-info" }, [
        el("div", { class: "prog-act-title-line" }, [titleEl, pctBadge, tools]),
        metaEl,
        el("div", { class: "progress-bar-track" }, [barFill]),
      ]),
      el("label", { class: "prog-today-box" }, [el("span", {}, ["For day"]), dayIn]),
    ]),
    el("div", { class: "prog-act-plan-fields" }, [
      el("div", { class: "prog-act-top" }, [nameIn, unitIn, rmBtn]),
      el("div", { class: "prog-act-nums" }, [field("Plan FTM", planIn), field("Ach FTM (Direct Edit)", achIn)]),
    ]),
  );

  return {
    node: row,
    label: () => `${nameIn.value.trim() || "Activity"}${unitIn.value.trim() ? ` (${unitIn.value.trim()})` : ""}`,
    isHidden: () => hidden,
    setHidden,
    read: () => ({
      name: nameIn.value.trim() || "Activity",
      unit: unitIn.value.trim(),
      plan_ftm: numVal(planIn),
      ach_ftm: numVal(achIn),
      ach_day: numVal(dayIn),
      ...(hidden ? { hidden: true } : {}),
    }),
    addTodayToFtm: () => {
      const today = numVal(dayIn);
      if (today > 0) {
        achIn.value = String(round4(numVal(achIn) + today));
        achIn.dispatchEvent(new Event("input"));
      }
    },
  };
}
