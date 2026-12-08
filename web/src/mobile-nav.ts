// Thumb-zone bottom navigation (phones) for the role-based workspace tabs.
import { btn, el } from "./dom";

export type WorkspaceTab = "overview" | "issues" | "progress" | "admin";

export interface MobileNavOptions {
  readonly activeTab: WorkspaceTab;
  readonly isAdmin: boolean;
  readonly canEnter: boolean;
  readonly onTab: (tab: WorkspaceTab) => void;
  readonly onOpenComposer: () => void;
}

interface NavSpec {
  readonly key: WorkspaceTab | "log";
  readonly label: string;
  readonly iconPath: string;
  readonly primary?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function svgIcon(pathD: string, size = 22): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

export const ICONS = {
  overview: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  issues: "M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2",
  progress: "M3 3v18h18M7 15l4-4 3 3 6-7",
  plus: "M12 5v14M5 12h14",
  admin: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
  list: "M9 4h6v3H9zM8 5.5H6v14.5h12V5.5h-2M9 12h6M9 16h4",
  alert: "M12 4l9 16H3zM12 10v4M12 17.2v.3",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M12 7.5v4.5l3 2",
  pin: "M12 21s-6.5-5.8-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.2 12 21 12 21zM12 8a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5",
} as const;

export function tabLabel(tab: WorkspaceTab, isAdmin: boolean): string {
  if (tab === "issues") return isAdmin ? "Issues" : "Today";
  if (tab === "overview") return "Overview";
  if (tab === "progress") return "Progress";
  return "Admin";
}

function navSpecsFor(opts: MobileNavOptions): NavSpec[] {
  const specs: NavSpec[] = [];
  if (opts.isAdmin) specs.push({ key: "overview", label: tabLabel("overview", true), iconPath: ICONS.overview });
  specs.push({ key: "issues", label: tabLabel("issues", opts.isAdmin), iconPath: ICONS.issues });
  if (opts.canEnter) {
    specs.push({ key: "log", label: opts.activeTab === "progress" ? "Progress" : "Issue", iconPath: ICONS.plus, primary: true });
  }
  specs.push({ key: "progress", label: tabLabel("progress", opts.isAdmin), iconPath: ICONS.progress });
  if (opts.isAdmin) specs.push({ key: "admin", label: tabLabel("admin", true), iconPath: ICONS.admin });
  return specs;
}

export function mobileBottomNav(opts: MobileNavOptions): HTMLElement {
  const specs = navSpecsFor(opts);
  const buttons: Array<{ readonly key: string; readonly button: HTMLButtonElement }> = [];

  const setActive = (activeKey: string): void => {
    for (const item of buttons) {
      const on = item.key === activeKey;
      item.button.classList.toggle("is-active", on);
      if (item.key !== "log") item.button.setAttribute("aria-current", on ? "page" : "false");
    }
  };

  for (const spec of specs) {
    const cls = spec.primary ? "mnav-btn mnav-primary" : "mnav-btn";
    const label = spec.primary ? el("span", { class: "mnav-label" }, [el("span", { class: "sr-only" }, ["New "]), spec.label]) : el("span", { class: "mnav-label" }, [spec.label]);
    const button = btn(
      cls,
      [el("span", { class: "mnav-icon" }, [svgIcon(spec.iconPath)]), label],
      () => {
        if (spec.key === "log") {
          opts.onOpenComposer();
          return;
        }
        setActive(spec.key);
        opts.onTab(spec.key);
      },
      { "data-mnav": spec.key },
    );
    buttons.push({ key: spec.key, button });
  }
  setActive(opts.activeTab);

  return el("nav", { class: "mobile-bottom-nav", "aria-label": "Main", "data-mobile-nav": "true" }, buttons.map((b) => b.button));
}
