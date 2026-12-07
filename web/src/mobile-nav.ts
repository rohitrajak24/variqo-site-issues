// Unified thumb-zone mobile bottom navigation across Site Escalations & Daily Progress.
import { btn, el } from "./dom";

export interface MobileNavOptions {
  readonly activeTab: "issues" | "progress";
  readonly isAdmin: boolean;
  readonly canEnter: boolean;
  readonly onIssues: () => void;
  readonly onProgress: () => void;
  readonly onOpenComposer: () => void;
  readonly onAdmin: () => void;
}

interface NavSpec {
  readonly key: string;
  readonly label: string;
  readonly iconPath: string;
  readonly primary?: boolean;
  readonly onTap: () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function svgIcon(pathD: string): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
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

const ICONS = {
  issues: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  progress: "M3 3v18h18M7 14l4-4 4 3 5-6",
  plus: "M12 5v14M5 12h14",
  admin: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-2.5a7.9 7.9 0 0 0 0-1l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-.9-.5L15.7 4h-3.4l-.4 2.5a7.3 7.3 0 0 0-.9.5l-2.4-1-2 3.4 2 1.6a7.9 7.9 0 0 0 0 1l-2 1.6 2 3.4 2.4-1c.3.2.6.4.9.5l.4 2.5h3.4l.4-2.5c.3-.1.6-.3.9-.5l2.4 1 2-3.4-2-1.6z",
} as const;

function navSpecsFor(opts: MobileNavOptions): NavSpec[] {
  const specs: NavSpec[] = [
    { key: "issues", label: "Issues", iconPath: ICONS.issues, onTap: opts.onIssues },
    { key: "progress", label: "Progress", iconPath: ICONS.progress, onTap: opts.onProgress },
  ];
  if (opts.canEnter) {
    specs.push({
      key: "log",
      label: opts.activeTab === "progress" ? "+ Progress" : "+ Issue",
      iconPath: ICONS.plus,
      primary: true,
      onTap: opts.onOpenComposer,
    });
  }
  if (opts.isAdmin) {
    specs.push({ key: "admin", label: "Admin", iconPath: ICONS.admin, onTap: opts.onAdmin });
  }
  return specs;
}

export function mobileBottomNav(opts: MobileNavOptions): HTMLElement {
  const specs = navSpecsFor(opts);
  const buttons: Array<{ readonly key: string; readonly button: HTMLButtonElement }> = [];
  const defaultActive = opts.activeTab;

  const setActive = (activeKey: string): void => {
    for (const item of buttons) {
      item.button.classList.toggle("is-active", item.key === activeKey);
    }
  };

  for (const spec of specs) {
    const cls = spec.primary ? "mnav-btn mnav-primary" : spec.key === defaultActive ? "mnav-btn is-active" : "mnav-btn";
    const button = btn(
      cls,
      [svgIcon(spec.iconPath), el("span", { class: "mnav-label" }, [spec.label])],
      () => {
        if (!spec.primary) setActive(spec.key);
        spec.onTap();
      },
      { "data-mnav": spec.key },
    );
    buttons.push({ key: spec.key, button });
  }

  return el("nav", { class: "mobile-bottom-nav", "aria-label": "Mobile navigation", "data-mobile-nav": "true" }, buttons.map((b) => b.button));
}
