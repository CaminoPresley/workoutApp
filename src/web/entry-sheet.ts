// Editing what one person does in one set.
import { find, type Op } from "../shared/ops.ts";
import { checkEntry, formatAmount, formatLoad, LIMITS, type Amount, type AmountUnit, type Entry, type Exercise, type Load, type LoadUnit, type People } from "../shared/verifier.ts";
import { button, h, icon, toast } from "./dom.ts";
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

function numberInput(id: string, label: string, value: string): HTMLInputElement {
  const input = h("input", { id, type: "text", inputmode: "decimal", maxlength: 7, autocomplete: "off", "aria-label": label, on: { focus: () => input.select() } });
  input.value = value;
  return input;
}

type Person = 0 | 1;
type Scope = "one" | "later" | "all";
type Reopen = { draft: Entry; scope: Scope; both: boolean; all: string[]; message: string };

const describe = (entry: Entry): string => `${formatAmount(entry.amount)}, ${formatLoad(entry.load)}${entry.note ? `, "${entry.note}"` : ""}`;
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function editEntry(store: RoutineStore, exerciseId: string, setId: string, person: Person, people: People, reopen?: Reopen): void {
  const exercise = find(store.view, exerciseId)?.node as Exercise | undefined;
  const setIndex = exercise?.sets.findIndex((item) => item.id === setId) ?? -1;
  const set = exercise?.sets[setIndex];
  if (!exercise || !set) return;
  // What the numbers were when this opened. Saving only changes what is different from this.
  const was = set.entries[person];
  const draft = reopen?.draft ?? was;
  // The same for every other set that "later" or "all" could change, in the order shown now.
  const opened = new Map(exercise.sets.map((item) => [item.id, item.entries]));
  const all = reopen?.all ?? [...opened.keys()];
  let amountUnit: AmountUnit = draft.amount.unit;
  let loadUnit: LoadUnit = draft.load.unit;
  let scope: Scope = reopen?.scope ?? "one";

  const sheet = openSheet(`${exercise.name}, set ${setIndex + 1}`, (sheet) => {
    const amount = numberInput("amount", "Amount", amountUnit === "skip" ? "" : String(draft.amount.value));
    const to = numberInput("amount-to", "Top of the range (optional)", draft.amount.to === null ? "" : String(draft.amount.to));
    const load = numberInput("load", "Load", loadUnit === "none" ? "" : String(draft.load.value));
    to.placeholder = "–";
    const note = h("input", { id: "entry-note", type: "text", maxlength: LIMITS.note, autocomplete: "off" });
    note.value = draft.note;
    const both = h("input", { id: "both", type: "checkbox" });
    both.checked = reopen?.both ?? false;

    const amountRow = h("div", { class: "number-row" },
      stepper(amount, () => AMOUNT_STEP[amountUnit], "amount"),
      h("label", { for: "amount-to", class: "to" }, h("span", {}, "to"), to));
    const loadRow = h("div", { class: "number-row" }, stepper(load, () => LOAD_STEP[loadUnit], "load"));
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
      const entry = checked.value;

      const sets = (find(store.view, exerciseId)?.node as Exercise | undefined)?.sets ?? [];
      const wanted = scope === "all" ? all : scope === "later" ? all.slice(all.indexOf(setId)) : [setId];
      const targets = sets.filter((item) => wanted.includes(item.id));
      if (targets.length === 0) return sheet.fail("This set was deleted.");
      const ops: Op[] = [];
      const changed: string[] = [];
      for (const item of targets) {
        for (const who of both.checked ? ([0, 1] as const) : [person]) {
          const before = opened.get(item.id)?.[who] ?? item.entries[who];
          const main = item.id === setId && who === person;
          // Only the numbers are copied to other sets. They keep their own notes.
          const op: Op = { type: "entry", id: item.id, person: who, was: before, entry: main ? entry : { ...entry, note: before.note } };
          const now = item.entries[who];
          const clash = (["amount", "load", "note"] as const).some((key) => !equal(op.entry[key], before[key]) && !equal(now[key], before[key]) && !equal(now[key], op.entry[key]));
          // What a merge would give. Someone skipping while the other sets a load makes no sense.
          const amountAfter = equal(op.entry.amount, before.amount) ? now.amount : op.entry.amount;
          const loadAfter = equal(op.entry.load, before.load) ? now.load : op.entry.load;
          if (clash || (amountAfter.unit === "skip" && loadAfter.unit !== "none")) changed.push(`Set ${sets.indexOf(item) + 1} for ${people[who]} is now ${describe(now)}.`);
          ops.push(op);
        }
      }
      if (changed.length > 0) {
        // Show the other person's changes and let this person decide.
        const now = sets.find((item) => item.id === setId)?.entries[person];
        if (!now) return sheet.fail("This set was deleted, and others changed. Close this and open another set.");
        const pick = <K extends keyof Entry>(key: K): Entry[K] => (equal(entry[key], was[key]) ? now[key] : entry[key]);
        sheet.close();
        return editEntry(store, exerciseId, setId, person, people, {
          draft: { amount: pick("amount"), load: pick("load"), note: pick("note") },
          scope, both: both.checked, all,
          message: `Changed by someone else while you had this open: ${changed.join(" ")} Save again to use your numbers instead.`,
        });
      }
      const problem = store.edit(...ops);
      if (problem) return sheet.fail(problem);
      sheet.close();
      if (!targets.some((item) => item.id === setId)) toast("The set you opened was deleted. The other sets were changed.");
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
  if (reopen) sheet.fail(reopen.message);
}
