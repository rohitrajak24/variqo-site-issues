// Fast, phone-first Daily Site Escalation composer:
// - Default High priority + live D1 CEO/GM auto-fill (Admin-only override)
// - Client responsibility, Impact & Status quick chips + Split Camera/File upload
// - Dedicated 5-second Quick-Update mode with 1-tap "Still Open / No Change"
import {
  agingDaysFrom,
  autoTextarea,
  buildCriticalityControl,
  buildResponsibilityField,
  buildTimelineControl,
  DEFAULT_GM_PLANNING,
  lookupSiteExecs,
  populateFormValues,
  siteControlFor,
  syncAutoTextareas,
} from "./composer-helpers";
import {
  buildSplitMediaControl,
  IMPACT_PRESET_CHIPS,
} from "./composer-chips";
import type { PhotoUploadResult, SiteExecEntry } from "./client";
import { btn, el } from "./dom";
import { errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";
import type { IssueCriticality, SiteIssueInput, SiteIssueRow } from "./site-issues-schema";
import { shortDay } from "./ui-format";
import { attachComposerViewport, attachSheetDrag } from "./sheet-gesture";

export { agingDaysFrom, lookupSiteExecs };

export interface ComposerActions {
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly onSaved: (verb: "added" | "updated") => void;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
}

export interface ComposerOptions {
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGm?: string;
  readonly isAdmin?: boolean;
  /** Last known owner (responsibility) for a site, used to pre-fill new issues. */
  readonly ownerForSite?: (siteName: string) => string;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCrit(value: string): value is "High" | "Medium" | "Low" {
  return value === "High" || value === "Medium" || value === "Low";
}

function cleanSingleLine(raw: string): string {
  return raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
}

function optionalAttachmentPatch(form: HTMLFormElement, supersedes: string | null): Partial<SiteIssueInput> {
  const photo_key = valueOf(form, "photo_key");
  const attachment_name = valueOf(form, "attachment_name");
  const attachment_mime = valueOf(form, "attachment_mime");
  return {
    ...(supersedes !== null || photo_key !== "" ? { photo_key } : {}),
    ...(supersedes !== null || attachment_name !== "" ? { attachment_name } : {}),
    ...(supersedes !== null || attachment_mime !== "" ? { attachment_mime } : {}),
    ...(supersedes === null ? {} : { supersedes }),
  };
}

function validateStartDate(startedOn: string, asOn: string): string | null {
  if (startedOn === "") return null;
  if (!PLAIN_DATE.test(startedOn)) return "The start date is not a valid date. Pick it again.";
  return startedOn > asOn ? "The start date can't be after today." : null;
}

function issueEntryOf(form: HTMLFormElement, supersedes: string | null, asOn: string): SiteIssueInput | string {
  const site_name = cleanSingleLine(valueOf(form, "site_name"));
  const issue = cleanSingleLine(valueOf(form, "issue"));
  const startedOn = valueOf(form, "timeline").trim();
  const critRaw = valueOf(form, "criticality");

  if (site_name === "") return "Pick a site first.";
  if (issue === "") return "Write what the issue is.";
  if (critRaw !== "" && !isValidCrit(critRaw)) return "Pick High, Medium, Low, or leave priority blank.";
  const dateErr = validateStartDate(startedOn, asOn);
  if (dateErr !== null) return dateErr;

  return {
    site_name,
    issue,
    timeline: startedOn === "" ? null : startedOn,
    opened_on: startedOn,
    responsibility: cleanSingleLine(valueOf(form, "responsibility")),
    criticality: critRaw as IssueCriticality,
    impact: cleanSingleLine(valueOf(form, "impact")),
    current_status: cleanSingleLine(valueOf(form, "current_status")),
    action_required: cleanSingleLine(valueOf(form, "action_required")),
    ceo_name: cleanSingleLine(valueOf(form, "ceo_name")),
    gm_planning: cleanSingleLine(valueOf(form, "gm_planning")),
    resolved: 0,
    ...optionalAttachmentPatch(form, supersedes),
  };
}

function createAutoFiller(
  formAccessor: () => HTMLFormElement,
  siteExecMap?: Readonly<Record<string, SiteExecEntry>>,
  defaultGm = DEFAULT_GM_PLANNING,
): {
  readonly applyForSite: (siteName: string, force?: boolean) => void;
  readonly resetTracking: () => void;
} {
  let lastAutoCeo = "";
  let lastAutoGm = "";
  const applyForSite = (siteName: string, force = false): void => {
    const execs = lookupSiteExecs(siteName, siteExecMap, defaultGm);
    const form = formAccessor();
    const curCeo = valueOf(form, "ceo_name");
    const curGm = valueOf(form, "gm_planning");
    if (execs !== null && (force || curCeo === "" || curCeo === lastAutoCeo)) {
      setValue(form, "ceo_name", execs.ceo);
      lastAutoCeo = execs.ceo;
    }
    const targetGm = execs?.gm ?? defaultGm;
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

function buildRoutingControls(isAdmin: boolean, defaultGm: string): {
  readonly node: HTMLElement;
  readonly details: HTMLDetailsElement | null;
} {
  if (!isAdmin) {
    return {
      node: el("div", { hidden: "" }, [
        el("input", { name: "ceo_name", type: "hidden", value: "" }),
        el("input", { name: "gm_planning", type: "hidden", value: defaultGm }),
      ]),
      details: null,
    };
  }
  const details = el("details", { class: "more-details" }, [
    el("summary", {}, ["Change who receives it (admin)"]),
    el("div", { class: "more-details-grid" }, [
      field("CEO (filled from site)", el("input", { name: "ceo_name", type: "text", autocomplete: "off" })),
      field("GM Planning", el("input", { name: "gm_planning", type: "text", autocomplete: "off", value: defaultGm })),
    ]),
  ]) as HTMLDetailsElement;
  return { node: details, details };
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
      const missingName = valueOf(formRef, "site_name").trim() === "" ? "site_name" : "issue";
      (formRef.querySelector(`[name="${missingName}"]`) as HTMLElement | null)?.focus?.();
      return;
    }
    const verb = supersedes === null ? "added" : "updated";
    save.disabled = true;
    save.textContent = "Saving…";
    actions.save(parsed).then(
      () => {
        save.disabled = false;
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
  chosenSite: string,
  defaultGm: string,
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
  setValue(formRef, "impact", "");
  setValue(formRef, "current_status", "");
  setValue(formRef, "action_required", "");
  setValue(formRef, "ceo_name", "");
  setValue(formRef, "gm_planning", defaultGm);
  setValue(formRef, "photo_key", "");
  setValue(formRef, "attachment_name", "");
  setValue(formRef, "attachment_mime", "");
  formRef.classList.remove("is-editing", "is-quick-update");
  autoFill.applyForSite(chosenSite, true);
}

function updateAutofillStrip(strip: HTMLElement, form: HTMLFormElement, asOn: string, defaultGm: string): void {
  const startedOn = valueOf(form, "timeline").trim();
  const ceo = valueOf(form, "ceo_name");
  const gm = valueOf(form, "gm_planning") || defaultGm;
  const ageText =
    startedOn === ""
      ? "Start date not set"
      : (() => {
          const days = agingDaysFrom(startedOn, asOn);
          return days === 0 ? `Started today (${shortDay(startedOn, asOn)})` : `Open ${days} ${days === 1 ? "day" : "days"}, since ${shortDay(startedOn, asOn)}`;
        })();
  const routeText = ceo !== "" ? `Goes to ${ceo} and ${gm} at 10:00 AM` : `Goes to ${gm} at 10:00 AM`;
  strip.replaceChildren(
    el("span", { class: "autofill-item" }, [ageText]),
    el("span", { class: "autofill-item" }, [routeText]),
  );
}

function bindSiteRefresh(
  formRef: HTMLFormElement,
  asOn: string,
  defaultGm: string,
  autofillStrip: HTMLElement,
  syncChips: (site: string) => void,
  autoFill: { readonly applyForSite: (siteName: string, force?: boolean) => void },
): void {
  const siteControl = formRef.elements.namedItem("site_name") as HTMLElement | null;
  const refreshSite = (): void => {
    const s = valueOf(formRef, "site_name");
    syncChips(s);
    autoFill.applyForSite(s);
    updateAutofillStrip(autofillStrip, formRef, asOn, defaultGm);
  };
  siteControl?.addEventListener("change", refreshSite);
  siteControl?.addEventListener("input", refreshSite);
}

interface ComposerEls {
  readonly title: HTMLElement;
  readonly modePill: HTMLElement;
  readonly quickBanner: HTMLElement;
  readonly noChangeBtn: HTMLButtonElement;
  readonly editAllDetails: HTMLDetailsElement;
  readonly detailsBlock: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly routingDetails: HTMLDetailsElement | null;
  readonly message: HTMLElement;
  readonly autofillStrip: HTMLElement;
  readonly asOn: string;
  readonly defaultGm: string;
  readonly syncAllChips: () => void;
}

function activateFullEditMode(formRef: HTMLFormElement, row: SiteIssueRow, elements: ComposerEls): void {
  formRef.classList.remove("is-quick-update");
  elements.editAllDetails.open = true;
  elements.detailsBlock.hidden = false;
  elements.quickBanner.hidden = true;
  elements.noChangeBtn.hidden = true;
  elements.title.textContent = row.resolved === 1 ? "Reopen & edit issue" : "Edit issue";
  elements.save.textContent = row.resolved === 1 ? "Reopen & save" : "Save changes";
  syncAutoTextareas(formRef);
  (formRef.querySelector('textarea[name="issue"], input[name="issue"]') as HTMLElement | null)?.focus?.();
}

function applyRowToComposer(
  formRef: HTMLFormElement,
  row: SiteIssueRow,
  elements: ComposerEls,
  syncCrit: (val: string) => void,
  syncChips: (site: string) => void,
  openSheet: () => void,
  mode: "quick" | "full" = "quick",
): void {
  populateFormValues(formRef, row);
  syncChips(row.site_name);
  syncCrit(row.criticality);
  elements.syncAllChips();
  updateAutofillStrip(elements.autofillStrip, formRef, elements.asOn, elements.defaultGm);
  formRef.classList.add("is-editing", "is-quick-update");
  if (elements.routingDetails !== null) elements.routingDetails.open = false;
  elements.modePill.textContent = row.site_name;
  elements.cancel.hidden = false;
  hideMessage(elements.message);
  const switchToFull = (): void => activateFullEditMode(formRef, row, elements);
  elements.editAllDetails.open = false;
  elements.detailsBlock.hidden = true;
  elements.quickBanner.hidden = false;
  const quickTags: HTMLElement[] = [el("span", { class: "site-pill" }, [row.site_name])];
  if (row.criticality !== "") quickTags.push(el("span", { class: "tag", "data-tone": row.criticality.toLowerCase() }, [`${row.criticality} priority`]));
  if (row.opened_on.trim() !== "") quickTags.push(el("span", { class: "tag", "data-tone": "age-ok" }, [`${row.aging_days} days`]));
  elements.quickBanner.replaceChildren(
    el("div", { class: "quick-context-meta" }, quickTags),
    el("div", { class: "quick-context-issue" }, [row.issue]),
    ...(row.current_status ? [el("div", { class: "quick-context-last" }, [`Last status: ${row.current_status}`])] : []),
    btn("btn btn-ghost btn-compact", ["Edit issue text & details"], switchToFull, { "data-action": "expand-edit-details" }),
  );
  elements.noChangeBtn.hidden = false;
  elements.title.textContent = "Update issue";
  elements.save.textContent = "Save update";
  openSheet();
  formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  if (mode === "full") {
    switchToFull();
    return;
  }
  (formRef.querySelector('textarea[name="current_status"], input[name="current_status"]') as HTMLElement | null)?.focus?.();
}

function resetComposerMode(elements: Omit<ComposerEls, "autofillStrip" | "asOn" | "defaultGm">): void {
  elements.editAllDetails.open = true;
  elements.detailsBlock.hidden = false;
  if (elements.routingDetails !== null) elements.routingDetails.open = false;
  elements.quickBanner.hidden = true;
  elements.noChangeBtn.hidden = true;
  elements.title.textContent = "New issue";
  elements.modePill.textContent = "Web · Phone · WhatsApp synced";
  elements.save.textContent = "Save issue";
  elements.cancel.hidden = true;
  hideMessage(elements.message);
}

function assembleComposerForm(parts: {
  readonly title: HTMLElement;
  readonly modePill: HTMLElement;
  readonly closeBtn: HTMLButtonElement;
  readonly autofillStrip: HTMLElement;
  readonly quickBanner: HTMLElement;
  readonly noChangeBtn: HTMLButtonElement;
  readonly siteNode: HTMLElement;
  readonly critNode: HTMLElement;
  readonly detailsBlock: HTMLElement;
  readonly routingNode: HTMLElement;
  readonly statusField: HTMLElement;
  readonly actionRequiredField: HTMLElement;
  readonly issueField: HTMLElement;
  readonly editAllDetails: HTMLDetailsElement;
  readonly message: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
}): HTMLFormElement {
  parts.editAllDetails.append(
    el("summary", { class: "edit-all-summary" }, ["Edit issue text, site & priority"]),
    el("div", { class: "composer-flat-group" }, [
      el("div", { class: "composer-grid-2 composer-top-row" }, [
        el("div", { class: "form-field" }, [el("span", {}, ["Site"]), parts.siteNode]),
        parts.critNode,
      ]),
      parts.issueField,
    ]),
  );
  const statusBox = el("div", { class: "form-field composer-box-status" }, [
    el("div", { class: "status-field-head" }, [el("span", {}, ["Latest status"]), parts.noChangeBtn]),
    parts.statusField,
  ]);
  const body = el("div", { class: "composer-body" }, [
    parts.quickBanner,
    parts.editAllDetails,
    el("div", { class: "composer-grid-2 composer-action-group" }, [parts.actionRequiredField, statusBox]),
    parts.detailsBlock,
    parts.routingNode,
    parts.autofillStrip,
    parts.message,
  ]);
  return el("form", { class: "priority-form entry-form composer-card", "data-form": "site-issues", novalidate: "" }, [
    el("div", { class: "composer-head" }, [el("div", { class: "composer-head-left" }, [parts.title, parts.modePill]), parts.closeBtn]),
    body,
    el("div", { class: "composer-actions" }, [parts.cancel, parts.save, el("span", { class: "kbd-hint" }, ["Ctrl+Enter saves"])]),
  ]);
}

function wrapComposerShell(formRef: HTMLFormElement, onLaunch: () => void): {
  readonly shell: HTMLElement;
  readonly openSheet: () => void;
  readonly closeSheet: () => void;
} {
  const backdrop = el("div", { class: "composer-backdrop" });
  const sheet = el("div", { class: "composer-sheet", role: "dialog", "aria-modal": "true", "aria-label": "Issue form" }, [el("div", { class: "sheet-handle", "aria-hidden": "true" }), formRef]);
  const shell = el("div", { class: "composer-shell", "data-composer-shell": "true" });
  const viewport = attachComposerViewport(shell, sheet, formRef);
  const openSheet = (): void => {
    shell.classList.add("is-open");
    if (typeof document !== "undefined") document.documentElement.classList.add("sheet-open");
    viewport.sync();
    syncAutoTextareas(formRef);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        viewport.sync();
        syncAutoTextareas(formRef);
      });
    }
  };
  const closeSheet = (): void => {
    shell.classList.remove("is-open");
    if (typeof document !== "undefined") document.documentElement.classList.remove("sheet-open");
    viewport.reset();
  };
  shell.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeSheet();
  });
  shell.append(btn("sr-only", ["Log an issue"], onLaunch, { "data-action": "open-composer", hidden: "", "aria-hidden": "true" }), backdrop, sheet);
  backdrop.addEventListener("click", closeSheet);
  attachSheetDrag(sheet, backdrop, closeSheet);
  return { shell, openSheet, closeSheet };
}

function buildComposerInputs(
  asOn: string,
  defaultSites: readonly string[],
  knownSites: readonly string[],
  knownOwners: readonly string[],
  opts: {
    readonly isAdmin: boolean;
    readonly defaultGm: string;
    readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
    readonly getForm: () => HTMLFormElement;
    readonly refreshStrip: () => void;
    readonly autoFill: { readonly applyForSite: (s: string, force?: boolean) => void };
    readonly uploadPhoto: ComposerActions["uploadPhoto"];
    readonly message: HTMLElement;
  },
) {
  const crit = buildCriticalityControl();
  const routing = buildRoutingControls(opts.isAdmin, opts.defaultGm);
  const siteUi = siteControlFor(defaultSites, knownSites, () => opts.getForm().elements.namedItem("site_name") as HTMLInputElement, (s) => {
    opts.autoFill.applyForSite(s);
    opts.refreshStrip();
  }, opts.isAdmin);
  const respUi = buildResponsibilityField(knownOwners);
  const timelineUi = buildTimelineControl(asOn, opts.getForm, opts.refreshStrip);
  const photoUi = buildSplitMediaControl(opts.getForm, opts.uploadPhoto, opts.message);
  const issueField = field("What is the issue?", autoTextarea({ name: "issue", required: "", placeholder: "e.g. Pier P14 drawing revision not received", enterkeyhint: "next" }));
  const statusInput = autoTextarea({ name: "current_status", placeholder: "e.g. Consultant promised the drawing by 5 pm today", enterkeyhint: "done" });
  const actionRequiredField = el("label", { class: "form-field composer-box-action" }, [
    el("span", {}, ["Action required"]),
    autoTextarea({ name: "action_required", placeholder: "e.g. Issue revised drawing by Friday", enterkeyhint: "next" }),
  ]);
  const impactInput = el("input", {
    name: "impact",
    type: "text",
    autocomplete: "off",
    list: "variqo-impact-options",
    placeholder: "e.g. Pier cap crew idle, 4-day delay",
    enterkeyhint: "next",
  }) as HTMLInputElement;
  const noChangeBtn = btn("btn btn-no-change", ["No change, still open"], () => {
    if (statusInput.value.trim() === "") statusInput.value = "Still open — follow-up ongoing (no change)";
    opts.getForm().requestSubmit();
  }, { "data-action": "quick-no-change", hidden: "" });
  return { crit, routing, siteUi, respUi, timelineUi, photoUi, issueField, statusInput, actionRequiredField, impactInput, noChangeBtn };
}

function createComposerEls() {
  return {
    message: messageLine(),
    title: el("h3", {}, ["New issue"]),
    modePill: el("span", { class: "composer-mode" }, ["Web · Phone · WhatsApp synced"]),
    autofillStrip: el("div", { class: "autofill-strip", "data-autofill": "summary" }, [""]),
    quickBanner: el("div", { class: "quick-context-banner", hidden: "" }),
    save: el("button", { type: "submit", class: "btn btn-main btn-save" }, ["Save issue"]) as HTMLButtonElement,
    cancel: el("button", { type: "button", class: "btn", "data-action": "cancel-issue", hidden: "" }, ["Cancel"]) as HTMLButtonElement,
    closeBtn: el("button", { type: "button", class: "btn-icon-close", "data-action": "close-composer", "aria-label": "Close issue form" }, ["✕"]) as HTMLButtonElement,
    editAllDetails: el("details", { class: "edit-all-details", open: "" }) as HTMLDetailsElement,
  };
}

function buildDetailsBlock(
  impactInput: HTMLElement,
  respNode: HTMLElement,
  timelineNode: HTMLElement,
  photoNode: HTMLElement,
): HTMLElement {
  const impactDatalist = el("datalist", { id: "variqo-impact-options" }, IMPACT_PRESET_CHIPS.map((v) => el("option", { value: v })));
  const impactField = el("label", { class: "form-field composer-box-impact" }, [
    el("span", {}, ["Impact on work"]),
    impactInput,
    impactDatalist,
  ]);
  return el("div", { class: "composer-details-block", "data-section": "issue-details" }, [
    el("div", { class: "composer-section-kicker" }, ["Impact, owner & evidence"]),
    el("div", { class: "composer-grid-2" }, [impactField, respNode]),
    el("div", { class: "composer-grid-2" }, [timelineNode, photoNode]),
  ]);
}

export function issueComposerBlock(
  asOn: string,
  actions: ComposerActions,
  defaultSites: readonly string[],
  knownSites: readonly string[],
  knownOwners: readonly string[] = [],
  opts: ComposerOptions = {},
): {
  readonly node: HTMLElement;
  readonly prefillUpdate: (row: SiteIssueRow) => void;
  readonly prefillEdit: (row: SiteIssueRow) => void;
  readonly startNew: (preferredSite?: string) => void;
  readonly openNew: (preferredSite?: string) => void;
  readonly close: () => void;
} {
  const defaultGm = opts.defaultGm ?? DEFAULT_GM_PLANNING;
  const isAdmin = opts.isAdmin ?? true;
  const base = createComposerEls();
  const ref: { form: HTMLFormElement | null } = { form: null };
  const getForm = (): HTMLFormElement => ref.form as HTMLFormElement;
  const autoFill = createAutoFiller(getForm, opts.siteExecMap, defaultGm);
  const refreshStrip = (): void => updateAutofillStrip(base.autofillStrip, getForm(), asOn, defaultGm);
  const ui = buildComposerInputs(asOn, defaultSites, knownSites, knownOwners, {
    isAdmin, defaultGm, getForm, refreshStrip, autoFill, uploadPhoto: actions.uploadPhoto, message: base.message,
    ...(opts.siteExecMap === undefined ? {} : { siteExecMap: opts.siteExecMap }),
  });

  const detailsBlock = buildDetailsBlock(ui.impactInput, ui.respUi.node, ui.timelineUi.node, ui.photoUi.node);
  const formRef = assembleComposerForm({
    ...base, noChangeBtn: ui.noChangeBtn, siteNode: ui.siteUi.node, critNode: ui.crit.node, detailsBlock, routingNode: ui.routing.node, statusField: ui.statusInput, actionRequiredField: ui.actionRequiredField, issueField: ui.issueField,
  });
  ref.form = formRef;
  let supersedes: string | null = null;
  let opener = (): void => {};
  const { shell, openSheet, closeSheet } = wrapComposerShell(formRef, () => opener());
  bindSiteRefresh(formRef, asOn, defaultGm, base.autofillStrip, ui.siteUi.syncChips, autoFill);
  const syncAllChips = (): void => { ui.respUi.syncChips(); ui.timelineUi.syncLabel(); };
  const editEls: ComposerEls = { ...base, noChangeBtn: ui.noChangeBtn, detailsBlock, routingDetails: ui.routing.details, asOn, defaultGm, syncAllChips };
  const resetToNew = (preferredSite = ""): void => {
    supersedes = null;
    const chosen = preferredSite !== "" ? preferredSite : (defaultSites[0] ?? "");
    resetComposerFields(formRef, chosen, defaultGm, ui.crit, autoFill);
    ui.photoUi.syncPhoto("", "", "");
    ui.siteUi.syncChips(chosen);
    syncAllChips();
    refreshStrip();
    resetComposerMode(editEls);
    syncAutoTextareas(formRef);
  };
  const startNew = (preferredSite = ""): void => {
    resetToNew(preferredSite);
    openSheet();
    formRef.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    (formRef.querySelector('textarea[name="issue"], input[name="issue"]') as HTMLElement | null)?.focus?.();
  };
  opener = () => startNew();
  resetToNew();
  base.cancel.addEventListener("click", () => { resetToNew(); closeSheet(); });
  base.closeBtn.addEventListener("click", closeSheet);
  attachComposerSubmit(formRef, base.save, base.message, actions, () => supersedes, asOn, closeSheet);
  const prefill = (row: SiteIssueRow, mode: "quick" | "full"): void => {
    autoFill.resetTracking();
    supersedes = row.entry_id;
    applyRowToComposer(formRef, row, editEls, ui.crit.syncPills, ui.siteUi.syncChips, openSheet, mode);
    ui.photoUi.syncPhoto(row.photo_key ?? "", row.attachment_name ?? "", row.attachment_mime ?? "");
  };
  return { node: shell, prefillUpdate: (row) => prefill(row, "quick"), prefillEdit: (row) => prefill(row, "full"), startNew, openNew: startNew, close: closeSheet };
}
