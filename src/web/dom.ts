// Small helpers for building the page. Text always goes in as text, never as HTML.

type Child = Node | string | null | false | undefined;
type Props = {
  class?: string;
  /** Lets focus return to the same control after the page is redrawn. */
  key?: string;
  on?: { [E in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[E]) => void };
  [attribute: string]: unknown;
};

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "on") {
      for (const [type, listener] of Object.entries(value as Record<string, EventListener>)) element.addEventListener(type, listener);
    } else if (name === "key") element.dataset["key"] = String(value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  append(element, children);
  return element;
}

function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child) parent.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
}

const ICONS = {
  back: "M15 5l-7 7 7 7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  file: "M7 3h7l5 5v13H7zM14 3v5h5",
} as const;

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", name === "more" ? "icon icon-more" : "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

export function button(label: string | Node[], onClick: () => void, props: Props = {}): HTMLButtonElement {
  return h("button", { type: "button", ...props, on: { click: onClick } }, ...(typeof label === "string" ? [label] : label));
}

/** Replaces the page content and puts focus back where it was. */
export function draw(target: HTMLElement, ...children: Child[]): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && target.contains(active) ? active.dataset["key"] : undefined;
  const scrolls = new Map<string, number>();
  for (const strip of target.querySelectorAll<HTMLElement>("[data-scroll]")) scrolls.set(strip.dataset["scroll"] ?? "", strip.scrollLeft);
  target.replaceChildren();
  append(target, children);
  for (const strip of target.querySelectorAll<HTMLElement>("[data-scroll]")) strip.scrollLeft = scrolls.get(strip.dataset["scroll"] ?? "") ?? 0;
  if (key) focusKey(key);
}

export function focusKey(key: string): void {
  document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

let toastTimer = 0;

export function toast(message: string, action?: { label: string; run: () => void }): void {
  const box = document.getElementById("toast") as HTMLElement;
  const hide = (): void => box.replaceChildren();
  clearTimeout(toastTimer);
  box.replaceChildren(
    h("div", { class: "toast" }, h("span", {}, message), action && button(action.label, () => { hide(); action.run(); }), button([icon("close")], hide, { "aria-label": "Dismiss" })),
  );
  toastTimer = window.setTimeout(hide, action ? 9000 : 6000);
}

export async function copyText(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Your browser didn't allow copying.");
  }
}

export function download(name: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
