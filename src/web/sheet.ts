// The panel that slides up for editing. It uses the browser's own <dialog>, which handles
// Escape, focus and the backdrop.
import type { Problem } from "../shared/verifier.ts";
import { button, focusFirst, h, icon, nearbyKeys } from "./dom.ts";

export type Sheet = { close: () => void; fail: (message: string) => void };

export function openSheet(title: string, build: (sheet: Sheet) => Node[]): Sheet {
  const keys = nearbyKeys(document.activeElement);
  const error = h("p", { class: "error", role: "alert", hidden: true });
  const heading = h("h2", { id: "sheet-title" }, title);
  const dialog = h("dialog", { class: "sheet", "aria-labelledby": "sheet-title" });
  const sheet: Sheet = {
    close: () => dialog.close(),
    fail: (message) => {
      error.textContent = message;
      error.hidden = false;
      error.scrollIntoView({ block: "nearest" });
    },
  };
  dialog.append(
    h("header", {}, heading, button([icon("close")], sheet.close, { class: "icon-button", "aria-label": "Close" })),
    h("div", { class: "sheet-body" }, ...build(sheet), error),
  );
  let pressedBackdrop = false;
  dialog.addEventListener("pointerdown", (event) => (pressedBackdrop = event.target === dialog));
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && pressedBackdrop) dialog.close();
  });
  dialog.addEventListener("close", () => {
    const toast = dialog.querySelector("#toast");
    if (toast) document.body.append(toast);
    dialog.remove();
    if (!document.querySelector("dialog[open]")) focusFirst(keys);
  });
  document.body.append(dialog);
  dialog.showModal();
  return sheet;
}

export function problemText(problems: readonly Problem[]): string {
  return problems.map((problem) => problem.message).join(" ");
}

type TextOptions = { title: string; label: string; value: string; max: number; multiline?: boolean; save?: string; hint?: string };

/** Asks for one piece of text. `onSave` returns a problem to show, or null to close. */
export function askText(options: TextOptions, onSave: (value: string) => string | null | Promise<string | null>): void {
  openSheet(options.title, (sheet) => {
    const shared = { id: "ask-text", name: "text", maxlength: options.max, autocomplete: "off", autofocus: true };
    const input = options.multiline ? h("textarea", { ...shared, rows: 5 }) : h("input", { ...shared, type: "text" });
    input.value = options.value;
    return [
      form(async () => {
        const problem = await onSave(input.value);
        if (problem) sheet.fail(problem);
        else sheet.close();
      }, options.save ?? "Save", h("label", { for: "ask-text" }, options.label), input, options.hint ? h("p", { class: "hint" }, options.hint) : null),
    ];
  });
}

/** A form that can't be sent twice while it is still saving. */
export function form(submit: () => void | Promise<void>, label: string, ...fields: (Node | null)[]): HTMLFormElement {
  const save = h("button", { type: "submit", class: "primary" }, label);
  return h(
    "form",
    {
      novalidate: true,
      on: {
        submit: async (event) => {
          event.preventDefault();
          if (save.disabled) return;
          save.disabled = true;
          try {
            await submit();
          } finally {
            save.disabled = false;
          }
        },
      },
    },
    ...fields,
    save,
  );
}

export function confirmSheet(title: string, text: string, action: string, run: () => void | Promise<void>): void {
  openSheet(title, (sheet) => [
    h("p", {}, text),
    h("div", { class: "row" }, button("Cancel", sheet.close), button(action, async () => { await run(); sheet.close(); }, { class: "danger" })),
  ]);
}

/** A row of choices where exactly one is picked. */
export function choices<T extends string>(name: string, label: string, options: readonly (readonly [T, string])[], value: T, onChange: (value: T) => void): HTMLElement {
  return h(
    "fieldset",
    { class: "choices" },
    h("legend", {}, label),
    h("div", {}, ...options.map(([option, text]) => {
      const input = h("input", { type: "radio", name, id: `${name}-${option}`, value: option, on: { change: () => onChange(option) } });
      input.checked = option === value;
      return h("label", { for: `${name}-${option}` }, input, h("span", {}, text));
    })),
  );
}
