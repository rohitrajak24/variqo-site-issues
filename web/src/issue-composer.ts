// Fast, frictionless Daily Site Escalation composer:
// - 1-tap Criticality segmented pills (High / Medium / Low)
// - 1-tap Timeline quick chips (Today, +3d, +7d, +14d, Clear)
// - Automatic Site -> CEO & Planning GM pre-fill
// - Progressive secondary details drawer + Ctrl/Cmd+Enter quick save
import { btn, el, sel } from "./dom";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import type { IssueCriticality, SiteIssueInput, SiteIssueRow } from "./site-issues-schema";

export interface ComposerActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly onSaved: (verb: "added" | "updated") => void;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

const SITE_EXEC_MAP: Readonly<Record<string, { readonly ceo: string; readonly gm: string }>> = {
  slb: { ceo: "Mr. Pawan Saluja", gm: "Mr. Rakesh More" },
  lbg: { ceo: "Mr. Pawan Saluja", gm: "Mr. Rakesh More" },
  sab: { ceo: "Mr. Pawan Saluja", gm: "Mr. Rakesh More" },
  nab: { ceo: "Mr. Pawan Saluja", gm: "Mr. Rakesh More" },
  dbk: { ceo: "Mr. Veerendra Singh", gm: "Mr. Rakesh More" },
  "vrk 11": { ceo: "Mr. Veerendra Singh", gm: "Mr. Rakesh More" },
  "vrk 12": { ceo: "Mr. Veerendra Singh", gm: "Mr. Rakesh More" },
  "jaipur metro": { ceo: "Mr. A. Saravanan", gm: "Mr. Rakesh More" },
  "mp ujjain": { ceo: "Mr. A. Saravanan", gm: "Mr. Rakesh More" },
};

const DEFAULT_GM_PLANNING = "Mr. Rakesh More";
const KNOWN_SITES = ["SLB", "LBG", "SAB", "NAB", "DBK", "VRK 11", "VRK 12", "Jaipur Metro", "MP Ujjain"] as const;

function isCrit(value: string): value is IssueCriticality {
  return value === "" || value === "High" || value === "Medium" || value === "Low";
}

export function addDaysIso(baseIso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  if (m === null) {
    return baseIso;
  }
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

export function lookupSiteExecs(siteName: string): { readonly ceo: string; readonly gm: string } | null {
  return SITE_EXEC_MAP[siteName.trim().toLowerCase()] ?? null;
}

function issueEntryOf(form: HTMLFormElement, supersedes: string | null): SiteIssueInput | string {
  const site_name = valueOf(form, "site_name");
  const issue = valueOf(form, "issue");
  const timelineRaw = valueOf(form, "timeline");
  const opened_on = valueOf(form, "opened_on");
  const critRaw = valueOf(form, "criticality");

  if (site_name === "") return "Site name is required.";
  if (issue === "") return "Issue description is required.";
  if (timelineRaw !== "" && !PLAIN_DATE.test(timelineRaw)) return "Timeline must be YYYY-MM-DD or left blank.";
  if (opened_on !== "" && !PLAIN_DATE.test(opened_on)) return "Opened date must be YYYY-MM-DD.";
  if (!isCrit(critRaw)) return "Criticality must be High, Medium, Low, or blank.";

  return {
    site_name,
    issue,
    timeline: timelineRaw === "" ? null : timelineRaw,
    responsibility: valueOf(form, "responsibility"),
    ...(opened_on === "" ? {} : { opened_on }),
    criticality: critRaw,
    impact: valueOf(form, "impact"),
    current_status: valueOf(form, "current_status"),
    ceo_name: valueOf(form, "ceo_name"),
    gm_planning: valueOf(form, "gm_planning"),
    resolved: 0,
    ...(supersedes === null ? {} : { supersedes }),
  };
}

function siteControlFor(
  allowedSites: readonly string[] | null,
  knownSites: readonly string[],
  onSitePick: (site: string) => void,
): { readonly node: HTMLElement; readonly syncChips: (site: string) => void } {
  if (allowedSites !== null) {
    const opts = allowedSites.length > 0 ? allowedSites.map((s) => [s, s] as const) : ([["", "No site assigned"]] as const);
    const select = sel({ name: "site_name", required: "" }, opts, "");
    if (allowedSites.length >= 2 && allowedSites.length <= 4) {
      const chipBtns = allowedSites.map((s) => ({
        site: s,
        button: btn(
          "site-chip",
          [s],
          () => {
            select.value = s;
            syncChips(s);
            onSitePick(s);
          },
          { "data-site-chip": s },
        ),
      }));
      const syncChips = (site: string): void => {
        for (const c of chipBtns) c.button.classList.toggle("is-active", c.site === site);
      };
      select.addEventListener("change", () => syncChips(select.value));
      return {
        node: el("div", { class: "site-input-wrap" }, [el("div", { class: "site-chips" }, chipBtns.map((c) => c.button)), select]),
        syncChips,
      };
    }
    return { node: select, syncChips: () => undefined };
  }
  const merged = [...new Set([...KNOWN_SITES, ...knownSites])];
  const datalist = el("datalist", { id: "variqo-site-options" }, merged.map((s) => el("option", { value: s })));
  const input = el("input", {
    name: "site_name",
    type: "text",
    required: "",
    autocomplete: "off",
    list: "variqo-site-options",
    placeholder: "Select or type site (e.g. SLB, Jaipur Metro)",
  });
  return { node: el("div", { class: "site-input-wrap" }, [input, datalist]), syncChips: () => undefined };
}

function resolveSiteChoice(preferredSite: string, allowedSites: readonly string[] | null): string {
  if (allowedSites === null) return preferredSite;
  if (preferredSite !== "" && allowedSites.includes(preferredSite)) return preferredSite;
  return allowedSites[0] ?? "";
}

function buildCriticalityControl(): {
  readonly node: HTMLElement;
  readonly syncPills: (val: string) => void;
} {
  const select = sel(
    { name: "criticality", class: "crit-select-sr", "aria-label": "Criticality" },
    [
      ["", "Select criticality"],
      ["High", "High"],
      ["Medium", "Medium"],
    ],
    "crit-select-sr",
  );
  const pills: Array<{ readonly value: string; readonly button: HTMLButtonElement }> = (["High", "Medium"] as const).map(
    (level) => {
      const button = btn("crit-pill", [level], () => {
        select.value = select.value === level ? "" : level;
        syncPills(select.value);
      }, { "data-crit-pill": level, "aria-pressed": "false" });
      return { value: level, button };
    },
  );
  const syncPills = (val: string): void => {
    for (const p of pills) {
      const active = p.value === val;
      p.button.classList.toggle("is-active", active);
      p.button.setAttribute("aria-pressed", active ? "true" : "false");
    }
  };
  select.addEventListener("change", () => syncPills(select.value));
  const row = el("div", { class: "crit-pills", role: "group", "aria-label": "Criticality" }, [
    ...pills.map((p) => p.button),
    select,
  ]);
  return { node: el("div", { class: "form-field" }, [el("span", {}, ["Criticality"]), row]), syncPills };
}

function buildTimelineControl(asOn: string, formAccessor: () => HTMLFormElement): HTMLElement {
  const dateInput = el("input", { name: "timeline", type: "date" });
  const chips: Array<readonly [string, number | null]> = [
    ["Today", 0],
    ["+3d", 3],
    ["+7d", 7],
    ["+14d", 14],
    ["Clear", null],
  ];
  const chipNodes = chips.map(([label, offset]) =>
    btn(
      "date-chip",
      [label],
      () => {
        const target = offset === null ? "" : addDaysIso(asOn, offset);
        setValue(formAccessor(), "timeline", target);
      },
      { "data-date-offset": offset === null ? "clear" : String(offset) },
    ),
  );
  return el("div", { class: "form-field" }, [
    el("span", {}, ["Target Timeline"]),
    el("div", { class: "timeline-wrap" }, [dateInput, el("div", { class: "date-chips" }, chipNodes)]),
  ]);
}

function createAutoFiller(formAccessor: () => HTMLFormElement): {
  readonly applyForSite: (siteName: string, force?: boolean) => void;
  readonly resetTracking: () => void;
} {
  let lastAutoCeo = "";
  let lastAutoGm = "";
  const applyForSite = (siteName: string, force = false): void => {
    const execs = lookupSiteExecs(siteName);
    const form = formAccessor();
    const curCeo = valueOf(form, "ceo_name");
    const curGm = valueOf(form, "gm_planning");
    if (execs !== null && (force || curCeo === "" || curCeo === lastAutoCeo)) {
      setValue(form, "ceo_name", execs.ceo);
      lastAutoCeo = execs.ceo;
    }
    const targetGm = execs?.gm ?? DEFAULT_GM_PLANNING;
    if (force || curGm === "" || curGm === lastAutoGm) {
      setValue(form, "gm_planning", targetGm);
      lastAutoGm = targetGm;
    }
  };
  return {
    applyForSite,
    resetTracking: () => {
      lastAutoCeo = "";
      lastAutoGm = "";
    },
  };
}

function populateFormValues(form: HTMLFormElement, row: SiteIssueRow): void {
  setValue(form, "site_name", row.site_name);
  setValue(form, "issue", row.issue);
  setValue(form, "criticality", row.criticality);
  setValue(form, "timeline", row.timeline ?? "");
  setValue(form, "responsibility", row.responsibility);
  setValue(form, "opened_on", row.opened_on);
  setValue(form, "impact", row.impact);
  setValue(form, "current_status", row.current_status);
  setValue(form, "ceo_name", row.ceo_name);
  setValue(form, "gm_planning", row.gm_planning);
}

function buildMoreDetails(asOn: string): HTMLDetailsElement {
  return el("details", { class: "more-details" }, [
    el("summary", {}, ["Optional details (Impact, Opened Date — CEO auto-filled, GM Planning included on all groups)"]),
    el("div", { class: "more-details-grid" }, [
      field("Impact", el("input", { name: "impact", type: "text", autocomplete: "off", placeholder: "Schedule, cost, or milestone impact" })),
      field("Issue opened on (auto-ages daily)", el("input", { name: "opened_on", type: "date", value: asOn })),
      field("CEOs (auto-filled by site)", el("input", { name: "ceo_name", type: "text", autocomplete: "off" })),
      field("Planning GM (all groups)", el("input", { name: "gm_planning", type: "text", autocomplete: "off", value: DEFAULT_GM_PLANNING })),
    ]),
  ]);
}

function attachComposerSubmit(
  formRef: HTMLFormElement,
  save: HTMLButtonElement,
  message: HTMLElement,
  actions: ComposerActions,
  getSupersedes: () => string | null,
): void {
  formRef.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      formRef.requestSubmit();
    }
  });
  formRef.addEventListener("submit", (event) => {
    event.preventDefault();
    const supersedes = getSupersedes();
    const parsed = issueEntryOf(formRef, supersedes);
    if (typeof parsed === "string") {
      showMessage(message, parsed);
      return;
    }
    const verb = supersedes === null ? "added" : "updated";
    save.disabled = true;
    save.textContent = "Saving...";
    actions.save(parsed).then(
      () => actions.onSaved(verb),
      (err: unknown) => {
        save.disabled = false;
        save.textContent = supersedes === null ? "Add issue" : "Save update";
        showMessage(message, errorText(err));
      },
    );
  });
}

function resetComposerFields(
  formRef: HTMLFormElement,
  asOn: string,
  chosenSite: string,
  crit: { readonly syncPills: (val: string) => void },
  autoFill: { readonly applyForSite: (siteName: string, force?: boolean) => void; readonly resetTracking: () => void },
): void {
  autoFill.resetTracking();
  setValue(formRef, "site_name", chosenSite);
  setValue(formRef, "issue", "");
  setValue(formRef, "criticality", "");
  crit.syncPills("");
  setValue(formRef, "timeline", "");
  setValue(formRef, "responsibility", "");
  setValue(formRef, "opened_on", asOn);
  setValue(formRef, "impact", "");
  setValue(formRef, "current_status", "");
  setValue(formRef, "ceo_name", "");
  setValue(formRef, "gm_planning", DEFAULT_GM_PLANNING);
  autoFill.applyForSite(chosenSite, true);
  formRef.classList.remove("is-editing");
}

function buildResponsibilityField(knownOwners: readonly string[]): HTMLElement {
  const owners = [...new Set(knownOwners.map((o) => o.trim()).filter((o) => o !== ""))].sort();
  const datalist = el("datalist", { id: "variqo-resp-options" }, owners.map((o) => el("option", { value: o })));
  const input = el("input", {
    name: "responsibility",
    type: "text",
    autocomplete: "off",
    list: "variqo-resp-options",
    placeholder: "Owner or engineer name",
  });
  return el("label", { class: "form-field" }, [el("span", {}, ["Responsibility"]), el("div", { class: "site-input-wrap" }, [input, datalist])]);
}

function updateAutofillStrip(strip: HTMLElement, form: HTMLFormElement, openedOn: string, agingDays: number): void {
  const ceo = valueOf(form, "ceo_name") || "Auto by site";
  const gm = valueOf(form, "gm_planning") || DEFAULT_GM_PLANNING;
  strip.textContent = `Auto-fixed: Opened ${openedOn} (${agingDays}d aging) · CEO: ${ceo} · GM Planning: ${gm}`;
}

function bindSiteRefresh(
  formRef: HTMLFormElement,
  asOn: string,
  autofillStrip: HTMLElement,
  syncChips: (site: string) => void,
  autoFill: { readonly applyForSite: (siteName: string, force?: boolean) => void },
): void {
  const siteControl = formRef.elements.namedItem("site_name") as HTMLElement | null;
  const refreshSite = (): void => {
    const s = valueOf(formRef, "site_name");
    syncChips(s);
    autoFill.applyForSite(s);
    updateAutofillStrip(autofillStrip, formRef, valueOf(formRef, "opened_on") || asOn, 0);
  };
  siteControl?.addEventListener("change", refreshSite);
  siteControl?.addEventListener("input", refreshSite);
}

function applyRowToComposer(
  formRef: HTMLFormElement,
  row: SiteIssueRow,
  elements: {
    readonly title: HTMLElement;
    readonly modePill: HTMLElement;
    readonly save: HTMLButtonElement;
    readonly cancel: HTMLButtonElement;
    readonly moreDetails: HTMLDetailsElement;
    readonly message: HTMLElement;
    readonly autofillStrip: HTMLElement;
  },
  syncCrit: (val: string) => void,
  syncChips: (site: string) => void,
): void {
  populateFormValues(formRef, row);
  syncChips(row.site_name);
  syncCrit(row.criticality);
  updateAutofillStrip(elements.autofillStrip, formRef, row.opened_on, row.aging_days);
  formRef.classList.add("is-editing");
  elements.moreDetails.open = true;
  elements.title.textContent = `Updating: ${row.site_name}`;
  elements.modePill.textContent = "Edit Mode";
  elements.save.textContent = "Save update";
  elements.cancel.hidden = false;
  hideMessage(elements.message);
  formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  (formRef.querySelector('input[name="current_status"]') as HTMLInputElement | null)?.focus?.();
}

export function issueComposerBlock(
  asOn: string,
  actions: ComposerActions,
  allowedSites: readonly string[] | null,
  knownSites: readonly string[],
  knownOwners: readonly string[] = [],
): {
  readonly node: HTMLElement;
  readonly prefillUpdate: (row: SiteIssueRow) => void;
  readonly startNew: (preferredSite?: string) => void;
} {
  const message = messageLine();
  const title = el("h3", {}, ["Quick Log Site Issue"]);
  const modePill = el("span", { class: "composer-mode" }, ["New Issue"]);
  const autofillStrip = el("div", { class: "autofill-strip", "data-autofill": "summary" }, [""]);
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Add issue"]);
  const cancel = el("button", { type: "button", class: "btn", "data-action": "cancel-issue", hidden: "" }, ["Cancel update"]);
  const crit = buildCriticalityControl();
  const moreDetails = buildMoreDetails(asOn);
  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  const autoFill = createAutoFiller(getForm);
  const siteUi = siteControlFor(allowedSites, knownSites, (picked) => {
    autoFill.applyForSite(picked);
    updateAutofillStrip(autofillStrip, getForm(), valueOf(getForm(), "opened_on") || asOn, 0);
  });

  const formRef = el("form", { class: "priority-form entry-form composer-card", "data-form": "site-issues" }, [
    el("div", { class: "composer-head" }, [title, modePill]),
    autofillStrip,
    el("div", { class: "form-field" }, [el("span", {}, ["Site"]), siteUi.node]),
    crit.node,
    field("Issue / Blocker", el("input", { name: "issue", type: "text", required: "", autocomplete: "off", placeholder: "Describe the site blocker or escalation..." })),
    field("Current status / Action taken", el("input", { name: "current_status", type: "text", autocomplete: "off", placeholder: "Latest progress or action required..." })),
    buildResponsibilityField(knownOwners),
    buildTimelineControl(asOn, getForm),
    moreDetails,
    message,
    el("div", { class: "composer-actions" }, [save, cancel, el("span", { class: "kbd-hint" }, ["Ctrl+Enter to save"])]),
  ]);
  ref.form = formRef;

  let supersedes: string | null = null;
  bindSiteRefresh(formRef, asOn, autofillStrip, siteUi.syncChips, autoFill);

  const resetToNew = (preferredSite = ""): void => {
    supersedes = null;
    const chosen = resolveSiteChoice(preferredSite, allowedSites);
    resetComposerFields(formRef, asOn, chosen, crit, autoFill);
    siteUi.syncChips(chosen);
    updateAutofillStrip(autofillStrip, formRef, asOn, 0);
    moreDetails.open = false;
    title.textContent = "Quick Log Site Issue";
    modePill.textContent = "New Issue";
    save.textContent = "Add issue";
    cancel.hidden = true;
    hideMessage(message);
  };

  resetToNew();
  cancel.addEventListener("click", () => resetToNew());
  attachComposerSubmit(formRef, save, message, actions, () => supersedes);

  return {
    node: formRef,
    prefillUpdate: (row: SiteIssueRow): void => {
      autoFill.resetTracking();
      supersedes = row.entry_id;
      applyRowToComposer(formRef, row, { title, modePill, save, cancel, moreDetails, message, autofillStrip }, crit.syncPills, siteUi.syncChips);
    },
    startNew: (preferredSite = ""): void => {
      resetToNew(preferredSite);
      formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      (formRef.querySelector('input[name="issue"]') as HTMLInputElement | null)?.focus?.();
    },
  };
}
