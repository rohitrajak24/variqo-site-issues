// Phone-first Daily Site Progress form with Raw WhatsApp Paste Auto-Fill, Math Check & 1-Tap Carry-Forward.
import { KNOWN_SITES, siteControlFor } from "./composer-helpers";
import { btn, el } from "./dom";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import {
  calcPct,
  DEFAULT_HIGHWAY_ACTIVITIES,
  parseRawProgressText,
  type ProgressActivity,
  type ProgressReportInput,
  type ProgressReportRow,
} from "./progress-parser";

function pctToneClass(pct: number): string {
  if (pct >= 70) return "is-green";
  if (pct >= 35) return "is-amber";
  if (pct > 0) return "is-red";
  return "is-zero";
}

function numVal(input: HTMLInputElement): number {
  const n = Number(input.value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function buildActivityRowNode(
  act: ProgressActivity,
  onRemove: (row: HTMLElement) => void,
): {
  readonly node: HTMLElement;
  readonly read: () => ProgressActivity;
  readonly addTodayToFtm: () => void;
} {
  const nameIn = el("input", { type: "text", class: "prog-act-name", value: act.name, placeholder: "Activity (e.g. WMM)" }) as HTMLInputElement;
  const unitIn = el("input", { type: "text", class: "prog-act-unit", value: act.unit, placeholder: "Unit (MT)" }) as HTMLInputElement;
  const planIn = el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.plan_ftm) }) as HTMLInputElement;
  const achIn = el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.ach_ftm) }) as HTMLInputElement;
  const dayIn = el("input", { type: "number", step: "any", min: "0", inputmode: "decimal", value: String(act.ach_day) }) as HTMLInputElement;
  const pctBadge = el("span", { class: "prog-pct-pill" }, ["0%"]);
  const barFill = el("div", { class: "progress-bar-fill" });

  const syncPct = (): void => {
    const pct = calcPct(numVal(achIn), numVal(planIn));
    pctBadge.textContent = `${pct}%`;
    const tone = pctToneClass(pct);
    pctBadge.className = `prog-pct-pill ${tone}`;
    barFill.className = `progress-bar-fill ${tone}`;
    barFill.style.width = `${Math.min(pct, 100)}%`;
  };
  planIn.addEventListener("input", syncPct);
  achIn.addEventListener("input", syncPct);
  syncPct();

  const row = el("div", { class: "prog-act-card", "data-prog-activity": "true" }, []);
  const rmBtn = btn("btn-icon-close", ["✕"], () => onRemove(row), { "aria-label": `Remove ${act.name || "activity"}` });
  row.append(
    el("div", { class: "prog-act-top" }, [nameIn, unitIn, pctBadge, rmBtn]),
    el("div", { class: "progress-bar-track" }, [barFill]),
    el("div", { class: "prog-act-nums" }, [
      field("Plan FTM", planIn),
      field("Ach FTM", achIn),
      field("Today", dayIn),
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
        achIn.value = String(Math.round((numVal(achIn) + today) * 10_000) / 10_000);
        syncPct();
      }
    },
  };
}

function buildPasteImportBox(
  asOn: string,
  onParsed: (parsed: ProgressReportInput, corrections: readonly string[]) => void,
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
    onParsed(res.input, res.corrections);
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
  ]);
}

function buildCrSection(onAddToday: () => void): {
  readonly node: HTMLElement;
  readonly syncCrPct: () => void;
} {
  const mkNum = (name: string) =>
    el("input", { name, type: "number", step: "any", min: "0", inputmode: "decimal", value: "0" }) as HTMLInputElement;
  const planM = mkNum("plan_month_cr");
  const planD = mkNum("plan_till_date_cr");
  const achD = mkNum("achieved_till_date_cr");
  const dayCr = mkNum("achieved_day_cr");
  const badge = el("span", { class: "prog-pct-pill is-zero" }, ["0%"]);
  const fill = el("div", { class: "progress-bar-fill is-zero" });

  const syncCrPct = (): void => {
    const pct = calcPct(numVal(achD), numVal(planM));
    badge.textContent = `${pct}%`;
    const tone = pctToneClass(pct);
    badge.className = `prog-pct-pill ${tone}`;
    fill.className = `progress-bar-fill ${tone}`;
    fill.style.width = `${Math.min(pct, 100)}%`;
  };
  planM.addEventListener("input", syncCrPct);
  achD.addEventListener("input", syncCrPct);

  const rollBtn = btn("btn btn-ghost", ["+ Roll Today into FTM"], () => {
    const t = numVal(dayCr);
    if (t > 0) {
      achD.value = String(Math.round((numVal(achD) + t) * 10_000) / 10_000);
      syncCrPct();
    }
    onAddToday();
  }, { "data-action": "roll-today-ftm" });

  const head = el("div", { class: "prog-cr-head" }, [
    el("span", { class: "composer-section-label" }, ["2. Financial Progress (₹ Cr)"]),
    el("div", { class: "prog-cr-meta" }, [badge, rollBtn]),
  ]);
  const grid = el("div", { class: "prog-cr-grid" }, [
    field("Plan for Month (Cr)", planM),
    field("Plan Till Date (Cr)", planD),
    field("Achieved Till Date (Cr)", achD),
    field("Achieved Today (Cr)", dayCr),
  ]);
  return { node: el("div", { class: "composer-section" }, [head, el("div", { class: "progress-bar-track" }, [fill]), grid]), syncCrPct };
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
    greeting: valueOf(form, "greeting") || "Jai Suraksha, Jai Gunvatta",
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
  readonly pasteBox: HTMLDetailsElement;
  readonly siteNode: HTMLElement;
  readonly crNode: HTMLElement;
  readonly addActBtn: HTMLButtonElement;
  readonly actListHost: HTMLElement;
  readonly errMsg: HTMLElement;
  readonly saveBtn: HTMLButtonElement;
}): HTMLFormElement {
  return el("form", { class: "entry-form composer-card", "data-form": "site-progress" }, [
    el("div", { class: "composer-head" }, [el("div", { class: "composer-head-left" }, [el("h3", {}, ["Daily Site Progress Entry"]), el("span", { class: "composer-mode" }, ["Auto % + PNG Card"])]), parts.closeBtn]),
    parts.pasteBox,
    el("div", { class: "composer-section" }, [
      el("div", { class: "composer-section-label" }, ["1. Site, Date & Greeting"]),
      el("div", { class: "composer-section-grid" }, [
        el("div", { class: "form-field" }, [el("span", {}, ["Site"]), parts.siteNode]),
        field("Report Date", el("input", { name: "report_date", type: "date", max: parts.asOn, value: parts.asOn })),
        field("Greeting", el("input", { name: "greeting", type: "text", value: "Jai Suraksha, Jai Gunvatta" })),
        field("Optional Note", el("input", { name: "remarks", type: "text", placeholder: "Key highlight for today (optional)" })),
      ]),
    ]),
    parts.crNode,
    el("div", { class: "composer-section" }, [
      el("div", { class: "prog-cr-head" }, [el("span", { class: "composer-section-label" }, ["3. Activity Quantities (Auto-Calculates %)"]), parts.addActBtn]),
      parts.actListHost,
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
  const setOpen = (open: boolean): void => { shell.classList.toggle("is-open", open); };
  shell.append(
    el("div", { class: "composer-launcher" }, [
      el("div", { class: "composer-launcher-copy" }, [el("strong", {}, ["Log or Paste Daily Site Progress"]), el("span", {}, ["Auto-calculates all % · Generates Visual Scorecard PNG for WhatsApp"])]),
      btn("btn btn-main composer-open-btn", ["+ Log / Paste Daily Progress"], () => setOpen(true), { "data-action": "open-progress-form" }),
    ]),
    backdrop,
    el("div", { class: "composer-sheet" }, [el("div", { class: "sheet-handle", "aria-hidden": "true" }), form]),
  );
  closeBtn.addEventListener("click", () => setOpen(false));
  backdrop.addEventListener("click", () => setOpen(false));
  return { shell, setOpen };
}

export function progressFormBlock(
  asOn: string,
  defaultSites: readonly string[],
  knownSites: readonly string[],
  onSave: (input: ProgressReportInput) => Promise<ProgressReportRow>,
  onSaved: (row: ProgressReportRow) => void,
): {
  readonly node: HTMLElement;
  readonly setOpen: (open: boolean) => void;
  readonly prefill: (data: ProgressReportInput) => void;
} {
  const errMsg = messageLine();
  const actListHost = el("div", { class: "prog-acts-list" });
  const rowRefs: Array<{ readonly node: HTMLElement; readonly read: () => ProgressActivity; readonly addTodayToFtm: () => void }> = [];
  const makeActRow = (act: ProgressActivity) => {
    const ctrl = buildActivityRowNode(act, (node) => {
      const idx = rowRefs.findIndex((r) => r.node === node);
      if (idx >= 0) rowRefs.splice(idx, 1);
      node.remove();
    });
    rowRefs.push(ctrl);
    return ctrl;
  };
  const renderActivities = (acts: readonly ProgressActivity[]): void => {
    rowRefs.length = 0;
    for (const act of acts.length > 0 ? acts : DEFAULT_HIGHWAY_ACTIVITIES) makeActRow(act);
    actListHost.replaceChildren(...rowRefs.map((r) => r.node));
  };

  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  const siteUi = siteControlFor(defaultSites, [...KNOWN_SITES, ...knownSites], () => getForm().elements.namedItem("site_name") as HTMLInputElement, () => {});
  const crSec = buildCrSection(() => { for (const r of rowRefs) r.addTodayToFtm(); });

  const applyInput = (data: ProgressReportInput): void => {
    const f = getForm();
    const sName = data.site_name || defaultSites[0] || "";
    setValue(f, "site_name", sName);
    siteUi.syncChips(sName);
    setValue(f, "report_date", data.report_date || asOn);
    setValue(f, "greeting", data.greeting || "Jai Suraksha, Jai Gunvatta");
    setValue(f, "plan_month_cr", String(data.plan_month_cr));
    setValue(f, "plan_till_date_cr", String(data.plan_till_date_cr));
    setValue(f, "achieved_till_date_cr", String(data.achieved_till_date_cr));
    setValue(f, "achieved_day_cr", String(data.achieved_day_cr));
    setValue(f, "remarks", data.remarks);
    crSec.syncCrPct();
    renderActivities(data.activities);
  };

  const addActBtn = btn("btn btn-ghost", ["+ Add Activity"], () => { actListHost.appendChild(makeActRow({ name: "", unit: "MT", plan_ftm: 0, ach_ftm: 0, ach_day: 0 }).node); });
  const saveBtn = el("button", { type: "submit", class: "btn btn-main" }, ["Save & Generate Visual Card"]) as HTMLButtonElement;
  const closeBtn = el("button", { type: "button", class: "btn-icon-close", "data-action": "close-progress-form", "aria-label": "Close progress form" }, ["✕"]);
  const form = assembleProgressForm({ asOn, closeBtn, pasteBox: buildPasteImportBox(asOn, applyInput), siteNode: siteUi.node, crNode: crSec.node, addActBtn, actListHost, errMsg, saveBtn });
  ref.form = form;
  const { shell, setOpen } = wrapProgressShell(form, closeBtn);
  renderActivities(DEFAULT_HIGHWAY_ACTIVITIES);
  if (defaultSites[0]) { setValue(form, "site_name", defaultSites[0]); siteUi.syncChips(defaultSites[0]); }
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    hideMessage(errMsg);
    const parsed = collectProgressInput(form, () => rowRefs.map((r) => r.read()));
    if (typeof parsed === "string") { showMessage(errMsg, parsed); return; }
    saveBtn.disabled = true;
    saveBtn.textContent = "Generating Card...";
    onSave(parsed).then(
      (saved) => { saveBtn.disabled = false; saveBtn.textContent = "Save & Generate Visual Card"; setOpen(false); onSaved(saved); },
      (err: unknown) => { saveBtn.disabled = false; saveBtn.textContent = "Save & Generate Visual Card"; showMessage(errMsg, errorText(err)); },
    );
  });
  return { node: shell, setOpen, prefill: (data) => { applyInput(data); setOpen(true); } };
}
