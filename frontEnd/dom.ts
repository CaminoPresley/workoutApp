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
  const keys = active instanceof HTMLElement && target.contains(active) ? nearbyKeys(active) : [];
  const scrolls = new Map<string, number>();
  for (const strip of target.querySelectorAll<HTMLElement>("[data-scroll]")) scrolls.set(strip.dataset["scroll"] ?? "", strip.scrollLeft);
  target.replaceChildren();
  append(target, children);
  for (const strip of target.querySelectorAll<HTMLElement>("[data-scroll]")) strip.scrollLeft = scrolls.get(strip.dataset["scroll"] ?? "") ?? 0;
  focusFirst(keys);
}

/** This control, then the ones after it, then the ones before it: where focus goes if it disappears. */
export function nearbyKeys(from: Element | null): string[] {
  if (!(from instanceof HTMLElement) || !from.dataset["key"]) return [];
  const all = [...document.querySelectorAll<HTMLElement>("[data-key]")];
  const index = all.indexOf(from);
  return [...all.slice(index), ...all.slice(0, index).reverse()].map((element) => element.dataset["key"] ?? "");
}

export function focusFirst(keys: readonly string[]): void {
  for (const key of keys) {
    const element = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (element) return element.focus({ preventScroll: true });
  }
}

let pressing = false;
let waiting: (() => void) | null = null;
const release = (): void => {
  pressing = false;
  // The click comes right after the finger lifts, and has to find the button still there.
  setTimeout(() => {
    if (pressing) return;
    const run = waiting;
    waiting = null;
    run?.();
  }, 30);
};
addEventListener("pointerdown", () => (pressing = true), true);
addEventListener("pointerup", release, true);
addEventListener("pointercancel", release, true);

/** Redraws now, or once the finger is lifted, so a tap is never lost to a redraw under it. */
export function redraw(run: () => void): void {
  if (pressing) waiting = run;
  else run();
}

let toastTimer = 0;

export function toast(message: string, action?: { label: string; run: () => void }): void {
  const box = document.getElementById("toast") as HTMLElement;
  const hide = (): void => box.replaceChildren();
  // Behind an open sheet it couldn't be seen or tapped.
  (document.querySelector("dialog[open]") ?? document.body).append(box);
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
