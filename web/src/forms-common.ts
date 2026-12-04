// Shared form controls, error formatting, and table helpers.
import { btn, el } from "./dom";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail ? `${status} ${code}: ${detail}` : `${status} ${code}`);
  }
}

export function field(label: string, control: HTMLElement): HTMLElement {
  return el("label", { class: "form-field" }, [el("span", {}, [label]), control]);
}

export function valueOf(form: HTMLFormElement, name: string): string {
  const control = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
  return control?.value.trim() ?? "";
}

export function setValue(form: HTMLFormElement, name: string, value: string): void {
  const control = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
  if (control !== null) {
    control.value = value;
  }
}

const HINTS: Readonly<Record<string, string>> = {
  not_current: "That row was already updated since loading. Reload the page and try again.",
  entry_not_found: "The row to update was not found.",
  bad_entry: "Entry rejected as written. Check the form fields.",
  forbidden: "You have read-only access and cannot submit changes.",
};

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const hint = HINTS[error.code] ?? error.detail ?? error.code;
    return `Could not save issue (${error.status}): ${hint}`;
  }
  return error instanceof Error ? error.message : "Could not save issue.";
}

export function messageLine(): HTMLElement {
  return el("p", { class: "state-error", role: "alert", hidden: "" });
}

export function showMessage(line: HTMLElement, msg: string): void {
  line.textContent = msg;
  line.hidden = false;
}

export function hideMessage(line: HTMLElement): void {
  line.textContent = "";
  line.hidden = true;
}

export function rowButton(label: string, action: string, onClick: () => void): HTMLElement {
  return btn("btn", [label], onClick, { "data-action": action });
}

export function entryTable(ariaLabel: string, caption: string, heads: readonly string[], rows: readonly HTMLElement[]): HTMLElement {
  const head = el("tr", {}, heads.map((l) => el("th", { scope: "col" }, [l])));
  return el("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": ariaLabel }, [
    el("table", {}, [el("caption", {}, [caption]), el("thead", {}, [head]), el("tbody", {}, rows)]),
  ]);
}

export function noData(message: string): HTMLElement {
  return el("p", { class: "state" }, [message]);
}
