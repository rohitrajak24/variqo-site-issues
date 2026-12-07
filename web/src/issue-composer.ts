// Fast, phone-friendly collapsible Daily Site Escalation composer sheet:
// - Starts collapsed so KPIs & issues load immediately on mobile & desktop
// - 1-tap Site chips for everyone + Tactile High/Medium priority cards
// - Grouped sections + Auto-growing textareas + Sticky thumb Save bar
import {
  agingDaysFrom,
  autoTextarea,
  buildCriticalityControl,
  buildPhotoControl,
  buildResponsibilityField,
  buildTimelineControl,
  composerSection,
  DEFAULT_GM_PLANNING,
  lookupSiteExecs,
  populateFormValues,
  siteControlFor,
} from "./composer-helpers";
import type { PhotoUploadResult } from "./client";
import { btn, el } from "./dom";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import type { IssueCriticality, SiteIssueInput, SiteIssueRow } from "./site-issues-schema";

export { agingDaysFrom, lookupSiteExecs };

export interface ComposerActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly onSaved: (verb: "added" | "updated") => void;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCrit(value: string): value is "High" | "Medium" | "Low" {
  return value === "High" || value === "Medium" || value === "Low";
}

function cleanSingleLine(raw: string): string {
  return raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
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
  closeSheet: () => void,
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
      () => {
        closeSheet();
        actions.onSaved(verb);
      },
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

interface ComposerEls {
  readonly title: HTMLElement;
  readonly modePill: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly moreDetails: HTMLDetailsElement;
  readonly message: HTMLElement;
  readonly autofillStrip: HTMLElement;
  readonly asOn: string;
}

function applyRowToComposer(
  formRef: HTMLFormElement,
  row: SiteIssueRow,
  elements: ComposerEls,
  syncCrit: (val: string) => void,
  syncChips: (site: string) => void,
  openSheet: () => void,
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
  openSheet();
  formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  (formRef.querySelector('textarea[name="current_status"], input[name="current_status"]') as HTMLElement | null)?.focus?.();
}

function resetComposerMode(elements: Omit<ComposerEls, "autofillStrip" | "asOn">): void {
  elements.moreDetails.open = false;
  elements.title.textContent = "Quick Log Site Issue";
  elements.modePill.textContent = "New Issue";
  elements.save.textContent = "Save issue";
  elements.cancel.hidden = true;
  hideMessage(elements.message);
}

function buildLauncherBar(onOpen: () => void): HTMLElement {
  return el("div", { class: "composer-launcher" }, [
    el("div", { class: "composer-launcher-copy" }, [
      el("strong", {}, ["Need to log a site issue?"]),
      el("span", {}, ["Quick 15-second mobile entry · Auto-routes to CEO & GM at 11:11 AM"]),
    ]),
    btn("btn btn-main composer-open-btn", ["+ Log Site Issue"], onOpen, { "data-action": "open-composer" }),
  ]);
}

function assembleComposerForm(parts: {
  readonly title: HTMLElement;
  readonly modePill: HTMLElement;
  readonly closeBtn: HTMLButtonElement;
  readonly autofillStrip: HTMLElement;
  readonly siteNode: HTMLElement;
  readonly critNode: HTMLElement;
  readonly knownOwners: readonly string[];
  readonly asOn: string;
  readonly getForm: () => HTMLFormElement;
  readonly refreshStrip: () => void;
  readonly photoNode: HTMLElement;
  readonly moreDetails: HTMLDetailsElement;
  readonly message: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
}): HTMLFormElement {
  return el("form", { class: "priority-form entry-form composer-card", "data-form": "site-issues" }, [
    el("div", { class: "composer-head" }, [el("div", { class: "composer-head-left" }, [parts.title, parts.modePill]), parts.closeBtn]),
    parts.autofillStrip,
    composerSection("1. Site & Priority", [el("div", { class: "form-field" }, [el("span", {}, ["Site"]), parts.siteNode]), parts.critNode]),
    composerSection("2. Issue & Latest Status", [
      field("Issue / Blocker", autoTextarea({ name: "issue", required: "", placeholder: "Describe the site blocker or escalation..." })),
      field("Current status / Action taken", autoTextarea({ name: "current_status", placeholder: "Latest progress or action required..." })),
      field("Impact", el("input", { name: "impact", type: "text", autocomplete: "off", placeholder: "Schedule, cost, or milestone impact" })),
    ]),
    composerSection("3. Owner, Date & Attachment", [
      buildResponsibilityField(parts.knownOwners),
      buildTimelineControl(parts.asOn, parts.getForm, parts.refreshStrip),
      parts.photoNode,
    ]),
    parts.moreDetails,
    parts.message,
    el("div", { class: "composer-actions" }, [parts.save, parts.cancel, el("span", { class: "kbd-hint" }, ["Ctrl+Enter to save"])]),
  ]);
}

function wrapComposerShell(formRef: HTMLFormElement, onLaunch: () => void): {
  readonly shell: HTMLElement;
  readonly openSheet: () => void;
  readonly closeSheet: () => void;
} {
  const backdrop = el("div", { class: "composer-backdrop" });
  const sheet = el("div", { class: "composer-sheet" }, [el("div", { class: "sheet-handle", "aria-hidden": "true" }), formRef]);
  const shell = el("div", { class: "composer-shell", "data-composer-shell": "true" });
  const openSheet = (): void => shell.classList.add("is-open");
  const closeSheet = (): void => shell.classList.remove("is-open");
  shell.append(buildLauncherBar(onLaunch), backdrop, sheet);
  backdrop.addEventListener("click", closeSheet);
  return { shell, openSheet, closeSheet };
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
  readonly openNew: (preferredSite?: string) => void;
  readonly close: () => void;
} {
  const message = messageLine();
  const title = el("h3", {}, ["Quick Log Site Issue"]);
  const modePill = el("span", { class: "composer-mode" }, ["New Issue"]);
  const autofillStrip = el("div", { class: "autofill-strip", "data-autofill": "summary" }, [""]);
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Save issue"]);
  const cancel = el("button", { type: "button", class: "btn", "data-action": "cancel-issue", hidden: "" }, ["Cancel update"]);
  const closeBtn = el("button", { type: "button", class: "btn-icon-close", "data-action": "close-composer", "aria-label": "Close issue form" }, ["✕"]);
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
  const formRef = assembleComposerForm({
    title, modePill, closeBtn, autofillStrip, siteNode: siteUi.node, critNode: crit.node, knownOwners, asOn, getForm, refreshStrip, photoNode: photoUi.node, moreDetails, message, save, cancel,
  });
  ref.form = formRef;
  let supersedes: string | null = null;
  let opener = (): void => {};
  const { shell, openSheet, closeSheet } = wrapComposerShell(formRef, () => opener());
  bindSiteRefresh(formRef, asOn, autofillStrip, siteUi.syncChips, autoFill);
  const editEls: ComposerEls = { title, modePill, save, cancel, moreDetails, message, autofillStrip, asOn };
  const resetToNew = (preferredSite = ""): void => {
    supersedes = null;
    const chosen = preferredSite !== "" ? preferredSite : (defaultSites[0] ?? "");
    resetComposerFields(formRef, asOn, chosen, crit, autoFill);
    photoUi.syncPhoto("", "", "");
    siteUi.syncChips(chosen);
    refreshStrip();
    resetComposerMode(editEls);
  };
  const startNew = (preferredSite = ""): void => {
    resetToNew(preferredSite);
    openSheet();
    formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    (formRef.querySelector('textarea[name="issue"], input[name="issue"]') as HTMLElement | null)?.focus?.();
  };
  opener = () => startNew();
  resetToNew();
  cancel.addEventListener("click", () => { resetToNew(); closeSheet(); });
  closeBtn.addEventListener("click", closeSheet);
  attachComposerSubmit(formRef, save, message, actions, () => supersedes, asOn, closeSheet);
  return {
    node: shell,
    prefillUpdate: (row: SiteIssueRow): void => {
      autoFill.resetTracking();
      supersedes = row.entry_id;
      applyRowToComposer(formRef, row, editEls, crit.syncPills, siteUi.syncChips, openSheet);
      photoUi.syncPhoto(row.photo_key ?? "", row.attachment_name ?? "", row.attachment_mime ?? "");
    },
    startNew,
    openNew: startNew,
    close: closeSheet,
  };
}
