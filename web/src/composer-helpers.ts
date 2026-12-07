// Helper controls for the phone-first Daily Site Escalation composer.
import type { SiteExecEntry } from "./client";
import { CLIENT_ROLE_CHIPS, buildChipStrip } from "./composer-chips";
import { btn, el } from "./dom";
import { setValue, valueOf } from "./forms-common";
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

export function lookupSiteExecs(
  siteName: string,
  dynamicMap?: Readonly<Record<string, SiteExecEntry>>,
  defaultGm = DEFAULT_GM_PLANNING,
): { readonly ceo: string; readonly gm: string } | null {
  const key = siteName.trim().toLowerCase();
  if (key === "") return null;
  const dyn = dynamicMap?.[key];
  if (dyn !== undefined) return { ceo: dyn.ceo, gm: dyn.gm || defaultGm };
  return SITE_EXEC_MAP[key] ?? null;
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
  allowFreeInput = true,
): { readonly node: HTMLElement; readonly syncChips: (site: string) => void } {
  const merged = [...new Set([...defaultSites, ...KNOWN_SITES, ...knownSites])];
  const chipSites = defaultSites.length > 0 ? defaultSites : merged;
  const datalist = el("datalist", { id: "variqo-site-options" }, merged.map((s) => el("option", { value: s })));
  const singleLocked = !allowFreeInput && defaultSites.length === 1;
  const input = el("input", {
    name: "site_name",
    type: "text",
    required: "",
    autocomplete: "off",
    list: "variqo-site-options",
    placeholder: "Select or type site (e.g. SLB, Jaipur Metro)",
    ...(singleLocked ? { class: "site-input-collapsed" } : {}),
  }) as HTMLInputElement;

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
  const chipRowKids: HTMLElement[] = chipBtns.map((c) => c.button);
  if (singleLocked) {
    const changeBtn = btn("site-change-link", ["Change"], () => {
      input.classList.toggle("site-input-collapsed");
      if (!input.classList.contains("site-input-collapsed")) input.focus();
    }, { "data-action": "toggle-site-input" });
    chipRowKids.push(changeBtn);
  }
  const children: HTMLElement[] = [];
  if (chipRowKids.length > 0) children.push(el("div", { class: "site-chips" }, chipRowKids));
  children.push(input, datalist);
  return { node: el("div", { class: "site-input-wrap" }, children), syncChips };
}

export function buildCriticalityControl(): { readonly node: HTMLElement; readonly syncPills: (val: string) => void } {
  const select = el("select", { name: "criticality", class: "crit-select-sr", "aria-label": "Criticality" }, [
    el("option", { value: "" }, ["Select criticality"]),
    el("option", { value: "High" }, ["High"]),
    el("option", { value: "Medium" }, ["Medium"]),
  ]) as HTMLSelectElement;
  const pills: Array<{ readonly value: string; readonly button: HTMLButtonElement }> = (["High", "Medium"] as const).map(
    (level) => {
      const dotCls = level === "High" ? "crit-dot crit-dot-high" : "crit-dot crit-dot-med";
      const button = btn(
        "crit-pill",
        [el("span", { class: dotCls, "aria-hidden": "true" }), el("span", { class: "crit-pill-text" }, [level])],
        () => {
          select.value = level;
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
  return { node: el("div", { class: "form-field" }, [el("span", {}, ["Priority (default High)"]), row]), syncPills };
}

export function buildTimelineControl(
  asOn: string,
  formAccessor: () => HTMLFormElement,
  onChange: () => void,
): { readonly node: HTMLElement; readonly syncLabel: () => void } {
  const dateInput = el("input", { name: "timeline", type: "date", max: asOn, value: asOn }) as HTMLInputElement;
  const summaryEl = el("span", { class: "timeline-summary-text" }, [`Started: Today (0d)`]);
  const syncLabel = (): void => {
    const val = dateInput.value || asOn;
    const days = agingDaysFrom(val, asOn);
    summaryEl.textContent = days === 0 ? `Started: Today (0d)` : `Started: ${val} (${days}d ago)`;
  };
  const fire = (): void => {
    syncLabel();
    onChange();
  };
  dateInput.addEventListener("input", fire);
  dateInput.addEventListener("change", fire);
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
        fire();
      },
      { "data-date-offset": String(offset) },
    ),
  );
  const details = el("details", { class: "timeline-expander" }, [
    el("summary", { class: "timeline-expander-summary" }, [summaryEl, el("span", { class: "timeline-change-pill" }, ["Change"])]),
    el("div", { class: "timeline-wrap" }, [dateInput, el("div", { class: "date-chips" }, chipNodes)]),
  ]);
  return { node: details, syncLabel };
}

export function buildResponsibilityField(
  knownOwners: readonly string[],
  getForm: () => HTMLFormElement,
): { readonly node: HTMLElement; readonly syncChips: () => void } {
  const recent = [...new Set(knownOwners.map((o) => o.trim()).filter((o) => o !== ""))];
  const presets = [...new Set([...CLIENT_ROLE_CHIPS, ...recent])].slice(0, 10);
  const datalist = el("datalist", { id: "variqo-resp-options" }, presets.map((o) => el("option", { value: o })));
  const input = el("input", {
    name: "responsibility",
    type: "text",
    autocomplete: "off",
    list: "variqo-resp-options",
    placeholder: "Client action owner (e.g. Project Director, CPM, Name)",
  }) as HTMLInputElement;
  const strip = buildChipStrip(presets, () => (getForm().elements.namedItem("responsibility") as HTMLInputElement | null) ?? input, "resp-chip");
  input.addEventListener("input", strip.sync);
  return {
    node: el("div", { class: "form-field" }, [
      el("span", {}, ["Responsibility (Client Team / Owner)"]),
      strip.node,
      el("div", { class: "site-input-wrap" }, [input, datalist]),
    ]),
    syncChips: strip.sync,
  };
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
  setValue(form, "criticality", row.criticality || "High");
  setValue(form, "timeline", row.opened_on);
  setValue(form, "responsibility", row.responsibility);
  setValue(form, "impact", row.impact);
  setValue(form, "current_status", row.current_status);
  setValue(form, "ceo_name", row.ceo_name);
  setValue(form, "gm_planning", row.gm_planning);
  setValue(form, "photo_key", row.photo_key ?? "");
  setValue(form, "attachment_name", row.attachment_name ?? "");
  setValue(form, "attachment_mime", row.attachment_mime ?? "");
  void valueOf;
}
