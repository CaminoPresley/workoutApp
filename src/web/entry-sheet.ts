// Editing what one person does in one set.
import { find, type Op } from "../shared/ops.ts";
import { checkEntry, LIMITS, type Amount, type AmountUnit, type Entry, type Exercise, type Load, type LoadUnit, type People, type WorkoutSet } from "../shared/verifier.ts";
import { button, h, icon } from "./dom.ts";
import { choices, form, openSheet, problemText } from "./sheet.ts";
import type { RoutineStore } from "./store.ts";

const AMOUNTS = [["reps", "Reps"], ["min", "Minutes"], ["sec", "Seconds"], ["skip", "Skip"]] as const;
const LOADS = [["lb", "Pounds"], ["notch", "Notch"], ["in", "Inches"], ["none", "None"]] as const;
const LOAD_STEP: Record<LoadUnit, number> = { lb: 5, notch: 1, in: 1, none: 0 };
const AMOUNT_STEP: Record<AmountUnit, number> = { reps: 1, min: 1, sec: 5, skip: 0 };

/** Reads a typed number. Accepts a comma as the decimal point. NaN when it isn't a plain number. */
function number(text: string): number {
  const clean = text.trim().replace(",", ".");
  return /^\d{1,4}(\.\d{1,2})?$/.test(clean) ? Number(clean) : Number.NaN;
}

function stepper(input: HTMLInputElement, step: () => number, what: string): HTMLElement {
  const change = (direction: 1 | -1): void => {
    const current = number(input.value);
    const next = (Number.isNaN(current) ? 0 : current) + direction * step();
    input.value = String(Math.max(0, Math.round(next * 100) / 100));
  };
  return h("div", { class: "stepper" },
    button([icon("minus")], () => change(-1), { "aria-label": `Less ${what}` }),
    input,
    button([icon("plus")], () => change(1), { "aria-label": `More ${what}` }));
}

function numberInput(id: string, value: string): HTMLInputElement {
  const input = h("input", { id, type: "text", inputmode: "decimal", maxlength: 7, autocomplete: "off", on: { focus: () => input.select() } });
  input.value = value;
  return input;
}

export function editEntry(store: RoutineStore, exercise: Exercise, set: WorkoutSet, person: 0 | 1, people: People): void {
  const setIndex = exercise.sets.findIndex((item) => item.id === set.id);
  const entry = set.entries[person];
  let amountUnit: AmountUnit = entry.amount.unit;
  let loadUnit: LoadUnit = entry.load.unit;
  let scope: "one" | "later" | "all" = "one";

  openSheet(`${exercise.name}, set ${setIndex + 1}`, (sheet) => {
    const amount = numberInput("amount", amountUnit === "skip" ? "" : String(entry.amount.value));
    const to = numberInput("amount-to", entry.amount.to === null ? "" : String(entry.amount.to));
    const load = numberInput("load", loadUnit === "none" ? "" : String(entry.load.value));
    const note = h("input", { id: "entry-note", type: "text", maxlength: LIMITS.note, autocomplete: "off" });
    note.value = entry.note;
    const both = h("input", { id: "both", type: "checkbox" });

    const amountRow = h("div", { class: "number-row" },
      stepper(amount, () => AMOUNT_STEP[amountUnit], "amount"), h("label", { for: "amount-to", class: "to" }, "to"), to);
    const loadRow = h("div", { class: "number-row" }, stepper(load, () => LOAD_STEP[loadUnit], "load"));
    amount.setAttribute("aria-label", "Amount");
    to.setAttribute("aria-label", "Top of the range (optional)");
    to.placeholder = "–";
    load.setAttribute("aria-label", "Load");
    const loadBlock = h("div", { class: "block" });
    const refresh = (): void => {
      amountRow.hidden = amountUnit === "skip";
      loadBlock.hidden = amountUnit === "skip";
      loadRow.hidden = loadUnit === "none";
    };
    loadBlock.append(choices("load-unit", "Load", LOADS, loadUnit, (unit) => { loadUnit = unit; refresh(); if (unit !== "none") load.focus(); }), loadRow);
    refresh();

    const read = (): Entry => {
      const skipped = amountUnit === "skip";
      const amountValue: Amount = skipped ? { unit: "skip", value: 0, to: null } : { unit: amountUnit, value: number(amount.value), to: to.value.trim() === "" ? null : number(to.value) };
      const loadValue: Load = skipped || loadUnit === "none" ? { unit: "none", value: 0 } : { unit: loadUnit, value: number(load.value) };
      return { amount: amountValue, load: loadValue, note: note.value };
    };

    const save = (): void => {
      const typed = read();
      if (Number.isNaN(typed.amount.value) || Number.isNaN(typed.amount.to)) return sheet.fail("Enter the amount as a number, with at most two decimals.");
      if (Number.isNaN(typed.load.value)) return sheet.fail("Enter the load as a number, with at most two decimals.");
      const checked = checkEntry(typed);
      if (!checked.ok) return sheet.fail(problemText(checked.problems));
      // Look the sets up again: the other person may have changed them while this was open.
      const latest = find(store.view, exercise.id)?.node;
      const all = latest && "sets" in latest ? latest.sets : [];
      const position = all.findIndex((item) => item.id === set.id);
      if (position === -1) return sheet.fail("This set was deleted.");
      const sets = scope === "all" ? all : scope === "later" ? all.slice(position) : all.slice(position, position + 1);
      const targets = both.checked ? ([0, 1] as const) : [person];
      const ops: Op[] = sets.flatMap((item) => targets.map((who): Op => {
        // A note belongs to the one set it was written for, so other sets keep their own.
        const same = item.id === set.id && who === person;
        return { type: "entry", id: item.id, person: who, entry: { ...checked.value, note: same ? checked.value.note : item.entries[who].note } };
      }));
      const problem = store.edit(...ops);
      if (problem) sheet.fail(problem);
      else sheet.close();
    };

    return [
      h("p", { class: `who who-${person}` }, people[person]),
      form(save, "Save",
        h("div", { class: "block" }, choices("amount-unit", "Amount", AMOUNTS, amountUnit, (unit) => { amountUnit = unit; refresh(); }), amountRow),
        loadBlock,
        h("label", { for: "entry-note" }, `Note for ${people[person]} on this set`), note,
        exercise.sets.length > 1 ? choices("scope", "Use these numbers for", [["one", "This set"], ["later", "This and later"], ["all", "All sets"]] as const, scope, (value) => (scope = value)) : null,
        h("label", { class: "check", for: "both" }, both, `Also set ${people[person === 0 ? 1 : 0]} to these numbers`)),
    ];
  });
}
