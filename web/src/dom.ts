// Minimal DOM helper; text is always set via DOM Text nodes, never innerHTML.

export type Child = Node | string;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string>> = {},
  children: readonly Child[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

export function sel(
  attrs: Readonly<Record<string, string>>,
  opts: readonly (readonly [string, string])[],
  cls = "sc-mini-select",
): HTMLSelectElement {
  return el(
    "select",
    { ...(cls ? { class: cls } : {}), ...attrs },
    opts.map(([v, l]) => el("option", { value: v }, [l])),
  );
}

export function btn(
  cls: string,
  children: readonly Child[],
  onClick: (ev: MouseEvent) => void,
  attrs: Readonly<Record<string, string>> = {},
): HTMLButtonElement {
  const node = el("button", { type: "button", ...(cls ? { class: cls } : {}), ...attrs }, children);
  node.addEventListener("click", onClick);
  return node;
}
