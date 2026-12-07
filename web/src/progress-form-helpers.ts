// Auto-carry-forward baseline solver and compact 1-line activity row builder for Daily Progress.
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
  asOn: string,
  existingRows: readonly ProgressReportRow[],
): ProgressBaseline {
  const key = siteName.trim().toLowerCase();
  const latest = key === "" ? undefined : existingRows.find((r) => r.site_name.trim().toLowerCase() === key);
  if (latest === undefined) return freshBaseline(siteName, asOn, DEFAULT_HIGHWAY_ACTIVITIES, true);
  if (latest.report_date === asOn) return sameDayBaseline(latest);
  if (latest.report_date.slice(0, 7) !== asOn.slice(0, 7)) {
    const resetActs = latest.activities.map((a) => ({ name: a.name, unit: a.unit, plan_ftm: 0, ach_ftm: 0, ach_day: 0 }));
    return freshBaseline(latest.site_name, asOn, resetActs, true);
  }
  const carried = latest.activities.map((a) => ({ ...a, ach_day: 0 }));
  return {
    input: {
      site_name: latest.site_name,
      report_date: asOn,
      greeting: "",
      plan_month_cr: latest.plan_month_cr,
      plan_till_date_cr: calcProRataPlanTillDate(latest.plan_month_cr, asOn),
      achieved_till_date_cr: latest.achieved_till_date_cr,
      achieved_day_cr: 0,
      activities: carried,
      remarks: "",
    },
    baseFtmCr: latest.achieved_till_date_cr,
    activityBases: carried.map((a) => ({ activity: a, baseFtm: a.ach_ftm })),
    openPlanEditor: false,
    feedbackNote: "",
    statusLabel: "",
  };
}

export interface ActivityRowControl {
  readonly node: HTMLElement;
  readonly read: () => ProgressActivity;
  readonly addTodayToFtm: () => void;
}

export function buildCompactActivityRow(
  act: ProgressActivity,
  baseFtm: number,
  onRemove: (row: HTMLElement) => void,
): ActivityRowControl {
  const nameIn = el("input", { type: "text", class: "prog-act-name", value: act.name, placeholder: "Activity" }) as HTMLInputElement;
  const unitIn = el("input", { type: "text", class: "prog-act-unit", value: act.unit, placeholder: "Unit" }) as HTMLInputElement;
  const planIn = el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.plan_ftm) }) as HTMLInputElement;
  const achIn = el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.ach_ftm) }) as HTMLInputElement;
  const dayIn = el("input", {
    type: "number",
    step: "any",
    min: "0",
    inputmode: "decimal",
    class: "prog-today-input",
    placeholder: "0",
    value: act.ach_day > 0 ? String(act.ach_day) : "",
  }) as HTMLInputElement;
  const titleEl = el("strong", { class: "prog-act-label" }, [`${act.name}${act.unit ? ` (${act.unit})` : ""}`]);
  const metaEl = el("span", { class: "prog-act-meta" }, [""]);
  const pctBadge = el("span", { class: "prog-pct-pill" }, ["0%"]);
  const barFill = el("div", { class: "progress-bar-fill" });

  const syncDisplay = (): void => {
    titleEl.textContent = `${nameIn.value.trim() || "Activity"}${unitIn.value.trim() ? ` (${unitIn.value.trim()})` : ""}`;
    const p = numVal(planIn);
    const a = numVal(achIn);
    const pct = calcPct(a, p);
    const tone = pctToneClass(pct);
    pctBadge.textContent = `${pct}%`;
    pctBadge.className = `prog-pct-pill ${tone}`;
    barFill.className = `progress-bar-fill ${tone}`;
    barFill.style.width = `${Math.min(pct, 100)}%`;
    metaEl.textContent = `Plan ${fmtCompact(p)} · FTM ${fmtCompact(baseFtm)} → ${fmtCompact(a)}`;
  };
  dayIn.addEventListener("input", () => {
    achIn.value = String(round4(baseFtm + numVal(dayIn)));
    syncDisplay();
  });
  for (const inp of [nameIn, unitIn, planIn, achIn]) inp.addEventListener("input", syncDisplay);
  syncDisplay();

  const row = el("div", { class: "prog-act-card", "data-prog-activity": "true" }, []);
  const rmBtn = btn("btn-icon-close", ["✕"], () => onRemove(row), { "aria-label": `Remove ${act.name || "activity"}` });
  row.append(
    el("div", { class: "prog-act-compact-row" }, [
      el("div", { class: "prog-act-info" }, [
        el("div", { class: "prog-act-title-line" }, [titleEl, pctBadge]),
        metaEl,
        el("div", { class: "progress-bar-track" }, [barFill]),
      ]),
      el("label", { class: "prog-today-box" }, [el("span", {}, ["Today"]), dayIn]),
    ]),
    el("div", { class: "prog-act-plan-fields" }, [
      el("div", { class: "prog-act-top" }, [nameIn, unitIn, rmBtn]),
      el("div", { class: "prog-act-nums" }, [field("Plan FTM", planIn), field("Ach FTM (Direct Edit)", achIn)]),
    ]),
  );

  return {
    node: row,
    read: () => ({
      name: nameIn.value.trim() || "Activity",
      unit: unitIn.value.trim(),
      plan_ftm: numVal(planIn),
      ach_ftm: numVal(achIn),
      ach_day: numVal(dayIn),
    }),
    addTodayToFtm: () => {
      const today = numVal(dayIn);
      if (today > 0) {
        achIn.value = String(round4(numVal(achIn) + today));
        syncDisplay();
      }
    },
  };
}
