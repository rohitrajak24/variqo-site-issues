// Fast, phone-friendly Daily Site Escalation composer:
// - 1-tap Site chips + Criticality mandatory pills (High / Medium)
// - Auto-growing multi-line textareas for Issue, Current Status, and Impact
// - Universal File Attachment (Photo, PDF, Excel, Word, CSV)
// - 1-tap Timeline past chips + automatic Site -> CEO & Planning GM pre-fill
import type { PhotoUploadResult } from "./client";
import { btn, el, sel } from "./dom";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import type { IssueCriticality, SiteIssueInput, SiteIssueRow } from "./site-issues-schema";

export interface ComposerActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly onSaved: (verb: "added" | "updated") => void;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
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

function isValidCrit(value: string): value is "High" | "Medium" | "Low" {
  return value === "High" || value === "Medium" || value === "Low";
}

function cleanSingleLine(raw: string): string {
  return raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
}

export function addDaysIso(baseIso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  if (m === null) return baseIso;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

export function lookupSiteExecs(siteName: string): { readonly ceo: string; readonly gm: string } | null {
  return SITE_EXEC_MAP[siteName.trim().toLowerCase()] ?? null;
}

export function agingDaysFrom(startIso: string, asOnIso: string): number {
  const toDay = (iso: string): number | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    return m === null ? null : Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000;
  };
  const a = toDay(startIso);
  const b = toDay(asOnIso);
  return a === null || b === null || b < a ? 0 : b - a;
}

function issueEntryOf(form: HTMLFormElement, supersedes: string | null, asOn: string): SiteIssueInput | string {
  const site_name = cleanSingleLine(valueOf(form, "site_name"));
  const issue = cleanSingleLine(valueOf(form, "issue"));
  const startedOn = valueOf(form, "timeline") || asOn;
  const critRaw = valueOf(form, "criticality");
  const photo_key = valueOf(form, "photo_key");
  const attachment_name = valueOf(form, "attachment_name");
  const attachment_mime = valueOf(form, "attachment_mime");

  if (site_name === "") return "Site name is required.";
  if (issue === "") return "Issue description is required.";
  if (!isValidCrit(critRaw)) return "Please tap High or Medium priority before saving.";
  if (!PLAIN_DATE.test(startedOn)) return "Timeline (issue start date) must be a valid date.";
  if (startedOn > asOn) return "Timeline (issue start date) cannot be in the future.";

  return {
    site_name,
    issue,
    timeline: startedOn,
    opened_on: startedOn,
    responsibility: cleanSingleLine(valueOf(form, "responsibility")),
    criticality: critRaw as IssueCriticality,
    impact: cleanSingleLine(valueOf(form, "impact")),
    current_status: cleanSingleLine(valueOf(form, "current_status")),
    ceo_name: cleanSingleLine(valueOf(form, "ceo_name")),
    gm_planning: cleanSingleLine(valueOf(form, "gm_planning")),
    resolved: 0,
    ...(photo_key === "" ? {} : { photo_key }),
    ...(attachment_name === "" ? {} : { attachment_name }),
    ...(attachment_mime === "" ? {} : { attachment_mime }),
    ...(supersedes === null ? {} : { supersedes }),
  };
}

function autoTextarea(attrs: Record<string, string>): HTMLTextAreaElement {
  const ta = el("textarea", { rows: "2", class: "auto-textarea", ...attrs }) as HTMLTextAreaElement;
  const resize = (): void => {
    ta.style.height = "auto";
    if (ta.scrollHeight > 0) ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  };
  ta.addEventListener("input", resize);
  return ta;
}

function siteControlFor(
  defaultSites: readonly string[],
  knownSites: readonly string[],
  getInput: () => HTMLInputElement,
  onSitePick: (site: string) => void,
): { readonly node: HTMLElement; readonly syncChips: (site: string) => void } {
  const merged = [...new Set([...defaultSites, ...KNOWN_SITES, ...knownSites])];
  const datalist = el("datalist", { id: "variqo-site-options" }, merged.map((s) => el("option", { value: s })));
  const input = el("input", {
    name: "site_name",
    type: "text",
    required: "",
    autocomplete: "off",
    list: "variqo-site-options",
    placeholder: "Select or type site (e.g. SLB, Jaipur Metro)",
  });
  const chipBtns = defaultSites.map((s) => ({
    site: s,
    button: btn(
      "site-chip",
      [s],
      () => {
        getInput().value = s;
        syncChips(s);
        onSitePick(s);
      },
      { "data-site-chip": s },
    ),
  }));
  const syncChips = (site: string): void => {
    const clean = site.trim().toLowerCase();
    for (const c of chipBtns) c.button.classList.toggle("is-active", c.site.toLowerCase() === clean);
  };
  const children: HTMLElement[] = [];
  if (chipBtns.length > 0) children.push(el("div", { class: "site-chips" }, chipBtns.map((c) => c.button)));
  children.push(input, datalist);
  return { node: el("div", { class: "site-input-wrap" }, children), syncChips };
}

function resolveSiteChoice(preferredSite: string, defaultSites: readonly string[]): string {
  return preferredSite !== "" ? preferredSite : (defaultSites[0] ?? "");
}

function buildCriticalityControl(): { readonly node: HTMLElement; readonly syncPills: (val: string) => void } {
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
  const row = el("div", { class: "crit-pills", role: "group", "aria-label": "Criticality" }, [...pills.map((p) => p.button), select]);
  return { node: el("div", { class: "form-field" }, [el("span", {}, ["Priority (required: High or Medium)"]), row]), syncPills };
}

function buildTimelineControl(asOn: string, formAccessor: () => HTMLFormElement, onChange: () => void): HTMLElement {
  const dateInput = el("input", { name: "timeline", type: "date", max: asOn, value: asOn });
  dateInput.addEventListener("input", onChange);
  dateInput.addEventListener("change", onChange);
  const chips: Array<readonly [string, number]> = [
    ["Today", 0],
    ["Yesterday", -1],
    ["3d ago", -3],
    ["7d ago", -7],
    ["15d ago", -15],
    ["30d ago", -30],
  ];
  const chipNodes = chips.map(([label, offset]) =>
    btn(
      "date-chip",
      [label],
      () => {
        setValue(formAccessor(), "timeline", addDaysIso(asOn, offset));
        onChange();
      },
      { "data-date-offset": String(offset) },
    ),
  );
  return el("div", { class: "form-field" }, [
    el("span", {}, ["Timeline (date the issue started) — aging counts from here"]),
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
  setValue(form, "timeline", row.opened_on);
  setValue(form, "responsibility", row.responsibility);
  setValue(form, "impact", row.impact);
  setValue(form, "current_status", row.current_status);
  setValue(form, "ceo_name", row.ceo_name);
  setValue(form, "gm_planning", row.gm_planning);
  setValue(form, "photo_key", row.photo_key ?? "");
  setValue(form, "attachment_name", row.attachment_name ?? "");
  setValue(form, "attachment_mime", row.attachment_mime ?? "");
}

function buildPhotoControl(
  getForm: () => HTMLFormElement,
  uploadPhoto: ((file: File, siteName: string) => Promise<PhotoUploadResult>) | undefined,
  errMsg: HTMLElement,
): { readonly node: HTMLElement; readonly syncPhoto: (photoKey: string, fileName?: string, mime?: string) => void } {
  const hiddenInput = el("input", { name: "photo_key", type: "hidden", value: "" }) as HTMLInputElement;
  const nameInput = el("input", { name: "attachment_name", type: "hidden", value: "" }) as HTMLInputElement;
  const mimeInput = el("input", { name: "attachment_mime", type: "hidden", value: "" }) as HTMLInputElement;
  const fileInput = el("input", {
    type: "file",
    accept: "image/*,.pdf,.xlsx,.xls,.docx,.doc,.pptx,.csv,.txt",
    class: "photo-file-input",
    "data-photo-input": "true",
  }) as HTMLInputElement;
  const statusEl = el("span", { class: "photo-status" }, ["Optional photo, PDF, or file (max 15 MB)"]);
  const clearBtn = btn("btn btn-clear-photo", ["Remove"], () => {
    fileInput.value = "";
    syncPhoto("", "", "");
  }, { hidden: "" });
  const syncPhoto = (photoKey: string, fileName = "", mime = ""): void => {
    hiddenInput.value = photoKey;
    nameInput.value = fileName;
    mimeInput.value = mime;
    clearBtn.hidden = photoKey === "";
    statusEl.textContent = photoKey !== "" ? `Attached: ${fileName || photoKey}` : "Optional photo, PDF, or file (max 15 MB)";
  };
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file === undefined || uploadPhoto === undefined) return;
    hideMessage(errMsg);
    statusEl.textContent = `Uploading ${file.name}...`;
    fileInput.disabled = true;
    uploadPhoto(file, valueOf(getForm(), "site_name")).then(
      (res) => {
        fileInput.disabled = false;
        syncPhoto(res.photo_key, res.attachment_name || file.name, res.content_type || file.type);
      },
      (err: unknown) => {
        fileInput.disabled = false;
        syncPhoto(hiddenInput.value, nameInput.value, mimeInput.value);
        showMessage(errMsg, errorText(err));
      },
    );
  });
  return {
    node: el("div", { class: "form-field photo-field" }, [
      el("span", {}, ["Attach Photo, PDF, or File (sent to Leadership & Client CEO/GM)"]),
      hiddenInput,
      nameInput,
      mimeInput,
      el("div", { class: "photo-row" }, [fileInput, statusEl, clearBtn]),
    ]),
    syncPhoto,
  };
}

function buildMoreDetails(): HTMLDetailsElement {
  return el("details", { class: "more-details" }, [
    el("summary", {}, ["Routing override (CEO auto-filled by site · GM Planning included on all groups)"]),
    el("div", { class: "more-details-grid" }, [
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
  asOn: string,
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
    const parsed = issueEntryOf(formRef, supersedes, asOn);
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
        save.textContent = supersedes === null ? "Save issue" : "Save update";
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
  setValue(formRef, "timeline", asOn);
  setValue(formRef, "responsibility", "");
  setValue(formRef, "impact", "");
  setValue(formRef, "current_status", "");
  setValue(formRef, "ceo_name", "");
  setValue(formRef, "gm_planning", DEFAULT_GM_PLANNING);
  setValue(formRef, "photo_key", "");
  setValue(formRef, "attachment_name", "");
  setValue(formRef, "attachment_mime", "");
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

function updateAutofillStrip(strip: HTMLElement, form: HTMLFormElement, asOn: string): void {
  const startedOn = valueOf(form, "timeline") || asOn;
  const ceo = valueOf(form, "ceo_name") || "Auto by site";
  const gm = valueOf(form, "gm_planning") || DEFAULT_GM_PLANNING;
  strip.textContent = `Auto-fixed: Aging ${agingDaysFrom(startedOn, asOn)}d (since ${startedOn}) · CEO: ${ceo} · GM Planning: ${gm}`;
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
    updateAutofillStrip(autofillStrip, formRef, asOn);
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
    readonly asOn: string;
  },
  syncCrit: (val: string) => void,
  syncChips: (site: string) => void,
): void {
  populateFormValues(formRef, row);
  syncChips(row.site_name);
  syncCrit(row.criticality);
  updateAutofillStrip(elements.autofillStrip, formRef, elements.asOn);
  formRef.classList.add("is-editing");
  elements.moreDetails.open = false;
  elements.title.textContent = `Updating: ${row.site_name}`;
  elements.modePill.textContent = "Edit Mode";
  elements.save.textContent = "Save update";
  elements.cancel.hidden = false;
  hideMessage(elements.message);
  formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  (formRef.querySelector('textarea[name="current_status"], input[name="current_status"]') as HTMLElement | null)?.focus?.();
}

function resetComposerMode(elements: {
  readonly title: HTMLElement;
  readonly modePill: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly moreDetails: HTMLDetailsElement;
  readonly message: HTMLElement;
}): void {
  elements.moreDetails.open = false;
  elements.title.textContent = "Quick Log Site Issue";
  elements.modePill.textContent = "New Issue";
  elements.save.textContent = "Save issue";
  elements.cancel.hidden = true;
  hideMessage(elements.message);
}

export function issueComposerBlock(
  asOn: string,
  actions: ComposerActions,
  defaultSites: readonly string[],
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
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Save issue"]);
  const cancel = el("button", { type: "button", class: "btn", "data-action": "cancel-issue", hidden: "" }, ["Cancel update"]);
  const crit = buildCriticalityControl();
  const moreDetails = buildMoreDetails();
  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  const autoFill = createAutoFiller(getForm);
  const refreshStrip = (): void => updateAutofillStrip(autofillStrip, getForm(), asOn);
  const siteUi = siteControlFor(defaultSites, knownSites, () => getForm().elements.namedItem("site_name") as HTMLInputElement, (s) => {
    autoFill.applyForSite(s);
    refreshStrip();
  });
  const photoUi = buildPhotoControl(getForm, actions.uploadPhoto, message);
  const formRef = el("form", { class: "priority-form entry-form composer-card", "data-form": "site-issues" }, [
    el("div", { class: "composer-head" }, [title, modePill]),
    autofillStrip,
    el("div", { class: "form-field" }, [el("span", {}, ["Site"]), siteUi.node]),
    crit.node,
    field("Issue / Blocker", autoTextarea({ name: "issue", required: "", placeholder: "Describe the site blocker or escalation..." })),
    field("Current status / Action taken", autoTextarea({ name: "current_status", placeholder: "Latest progress or action required..." })),
    field("Impact", el("input", { name: "impact", type: "text", autocomplete: "off", placeholder: "Schedule, cost, or milestone impact" })),
    buildResponsibilityField(knownOwners),
    buildTimelineControl(asOn, getForm, refreshStrip),
    photoUi.node,
    moreDetails,
    message,
    el("div", { class: "composer-actions" }, [save, cancel, el("span", { class: "kbd-hint" }, ["Ctrl+Enter to save"])]),
  ]);
  ref.form = formRef;
  let supersedes: string | null = null;
  bindSiteRefresh(formRef, asOn, autofillStrip, siteUi.syncChips, autoFill);
  const editEls = { title, modePill, save, cancel, moreDetails, message, autofillStrip, asOn };
  const resetToNew = (preferredSite = ""): void => {
    supersedes = null;
    const chosen = resolveSiteChoice(preferredSite, defaultSites);
    resetComposerFields(formRef, asOn, chosen, crit, autoFill);
    photoUi.syncPhoto("", "", "");
    siteUi.syncChips(chosen);
    refreshStrip();
    resetComposerMode(editEls);
  };
  resetToNew();
  cancel.addEventListener("click", () => resetToNew());
  attachComposerSubmit(formRef, save, message, actions, () => supersedes, asOn);
  return {
    node: formRef,
    prefillUpdate: (row: SiteIssueRow): void => {
      autoFill.resetTracking();
      supersedes = row.entry_id;
      applyRowToComposer(formRef, row, editEls, crit.syncPills, siteUi.syncChips);
      photoUi.syncPhoto(row.photo_key ?? "", row.attachment_name ?? "", row.attachment_mime ?? "");
    },
    startNew: (preferredSite = ""): void => {
      resetToNew(preferredSite);
      formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      (formRef.querySelector('textarea[name="issue"], input[name="issue"]') as HTMLElement | null)?.focus?.();
    },
  };
}
