// Helper controls and visual sections for the phone-first Daily Site Escalation composer.
import type { PhotoUploadResult } from "./client";
import { btn, el, sel } from "./dom";
import { errorText, hideMessage, setValue, showMessage, valueOf } from "./forms-common";
import type { SiteIssueRow } from "./site-issues-schema";

export const SITE_EXEC_MAP: Readonly<Record<string, { readonly ceo: string; readonly gm: string }>> = {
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

export const DEFAULT_GM_PLANNING = "Mr. Rakesh More";
export const KNOWN_SITES = ["SLB", "LBG", "SAB", "NAB", "DBK", "VRK 11", "VRK 12", "Jaipur Metro", "MP Ujjain"] as const;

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

export function autoTextarea(attrs: Record<string, string>): HTMLTextAreaElement {
  const ta = el("textarea", { rows: "2", class: "auto-textarea", ...attrs }) as HTMLTextAreaElement;
  const resize = (): void => {
    ta.style.height = "auto";
    if (ta.scrollHeight > 0) ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  };
  ta.addEventListener("input", resize);
  return ta;
}

export function siteControlFor(
  defaultSites: readonly string[],
  knownSites: readonly string[],
  getInput: () => HTMLInputElement,
  onSitePick: (site: string) => void,
): { readonly node: HTMLElement; readonly syncChips: (site: string) => void } {
  const merged = [...new Set([...defaultSites, ...KNOWN_SITES, ...knownSites])];
  const chipSites = defaultSites.length > 0 ? defaultSites : merged;
  const datalist = el("datalist", { id: "variqo-site-options" }, merged.map((s) => el("option", { value: s })));
  const input = el("input", {
    name: "site_name",
    type: "text",
    required: "",
    autocomplete: "off",
    list: "variqo-site-options",
    placeholder: "Select or type site (e.g. SLB, Jaipur Metro)",
  });
  const chipBtns = chipSites.map((s) => ({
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

export function buildCriticalityControl(): { readonly node: HTMLElement; readonly syncPills: (val: string) => void } {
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
      const dotCls = level === "High" ? "crit-dot crit-dot-high" : "crit-dot crit-dot-med";
      const button = btn(
        "crit-pill",
        [el("span", { class: dotCls, "aria-hidden": "true" }), el("span", { class: "crit-pill-text" }, [level])],
        () => {
          select.value = select.value === level ? "" : level;
          syncPills(select.value);
        },
        { "data-crit-pill": level, "aria-pressed": "false" },
      );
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

export function buildTimelineControl(asOn: string, formAccessor: () => HTMLFormElement, onChange: () => void): HTMLElement {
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

export function buildPhotoControl(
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
  const dropPrompt = el("span", { class: "photo-drop-prompt" }, ["Tap to attach Photo, PDF, or File"]);
  const statusEl = el("span", { class: "photo-status" }, ["Optional (max 15 MB)"]);
  const clearBtn = btn("btn btn-clear-photo", ["Remove"], () => {
    fileInput.value = "";
    syncPhoto("", "", "");
  }, { hidden: "" });
  const syncPhoto = (photoKey: string, fileName = "", mime = ""): void => {
    hiddenInput.value = photoKey;
    nameInput.value = fileName;
    mimeInput.value = mime;
    clearBtn.hidden = photoKey === "";
    dropPrompt.textContent = photoKey !== "" ? `Replace attachment` : "Tap to attach Photo, PDF, or File";
    statusEl.textContent = photoKey !== "" ? `Attached: ${fileName || photoKey}` : "Optional (max 15 MB)";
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
  const dropzone = el("label", { class: "photo-dropzone" }, [dropPrompt, fileInput]);
  return {
    node: el("div", { class: "form-field photo-field" }, [
      el("span", {}, ["Attach Photo, PDF, or File (sent to Leadership & Client CEO/GM)"]),
      hiddenInput,
      nameInput,
      mimeInput,
      el("div", { class: "photo-row" }, [dropzone, statusEl, clearBtn]),
    ]),
    syncPhoto,
  };
}

export function buildResponsibilityField(knownOwners: readonly string[]): HTMLElement {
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

export function composerSection(title: string, children: readonly HTMLElement[]): HTMLElement {
  return el("div", { class: "composer-section" }, [
    el("div", { class: "composer-section-label" }, [title]),
    el("div", { class: "composer-section-grid" }, children),
  ]);
}

export function populateFormValues(form: HTMLFormElement, row: SiteIssueRow): void {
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
