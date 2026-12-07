// Thumb-zone mobile bottom navigation bar with crisp inline stroke SVG icons (100% CSP-safe).
import { btn, el } from "./dom";

export interface MobileNavOptions {
  readonly isAdmin: boolean;
  readonly canEnter: boolean;
  readonly onOverview: () => void;
  readonly onIssues: () => void;
  readonly onOpenComposer: () => void;
  readonly onFilters: () => void;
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
  overview: "M3 13h8V3H3v10zm10 8h8V11h-8v10zM3 21h8v-6H3v6zm10-18v6h8V3h-8z",
  issues: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  plus: "M12 5v14M5 12h14",
  filters: "M22 3H2l8 9.46V19l4 2v-8.54L22 3z",
  admin: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-2.5a7.9 7.9 0 0 0 0-1l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-.9-.5L15.7 4h-3.4l-.4 2.5a7.3 7.3 0 0 0-.9.5l-2.4-1-2 3.4 2 1.6a7.9 7.9 0 0 0 0 1l-2 1.6 2 3.4 2.4-1c.3.2.6.4.9.5l.4 2.5h3.4l.4-2.5c.3-.1.6-.3.9-.5l2.4 1 2-3.4-2-1.6z",
} as const;

function navSpecsFor(opts: MobileNavOptions): NavSpec[] {
  if (opts.isAdmin) {
    return [
      { key: "overview", label: "Overview", iconPath: ICONS.overview, onTap: opts.onOverview },
      { key: "issues", label: "Issues", iconPath: ICONS.issues, onTap: opts.onIssues },
      { key: "log", label: "+ Log", iconPath: ICONS.plus, primary: true, onTap: opts.onOpenComposer },
      { key: "admin", label: "Admin", iconPath: ICONS.admin, onTap: opts.onAdmin },
    ];
  }
  if (opts.canEnter) {
    return [
      { key: "issues", label: "Issues", iconPath: ICONS.issues, onTap: opts.onIssues },
      { key: "log", label: "+ Log Issue", iconPath: ICONS.plus, primary: true, onTap: opts.onOpenComposer },
      { key: "filters", label: "Filters", iconPath: ICONS.filters, onTap: opts.onFilters },
    ];
  }
  return [
    { key: "overview", label: "Overview", iconPath: ICONS.overview, onTap: opts.onOverview },
    { key: "issues", label: "Issues", iconPath: ICONS.issues, onTap: opts.onIssues },
  ];
}

export function mobileBottomNav(opts: MobileNavOptions): HTMLElement {
  const specs = navSpecsFor(opts);
  const buttons: Array<{ readonly key: string; readonly button: HTMLButtonElement }> = [];
  const defaultActive = opts.isAdmin ? "overview" : "issues";

  const setActive = (activeKey: string): void => {
    for (const item of buttons) {
      item.button.classList.toggle("is-active", item.key === activeKey);
    }
  };

  for (const spec of specs) {
    const cls = spec.primary ? "mnav-btn mnav-primary" : spec.key === defaultActive ? "mnav-btn is-active" : "mnav-btn";
    const children = spec.primary
      ? [svgIcon(spec.iconPath), el("span", { class: "mnav-label" }, [spec.label])]
      : [svgIcon(spec.iconPath), el("span", { class: "mnav-label" }, [spec.label])];
    const button = btn(
      cls,
      children,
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
