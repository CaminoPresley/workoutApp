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

const describe = (entry: Entry): string => `${formatAmount(entry.amount)}, ${formatLoad(entry.load)}${entry.note ? `, "${entry.note}"` : ""}`;
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function editEntry(store: RoutineStore, exerciseId: string, setId: string, person: Person, people: People): void {
  const exercise = find(store.view, exerciseId)?.node as Exercise | undefined;
  const setIndex = exercise?.sets.findIndex((item) => item.id === setId) ?? -1;
  const set = exercise?.sets[setIndex];
  if (!exercise || !set) return;
  // Every set as this person last saw it: when this opened, or in the message about a conflict.
  // Saving only changes what is different from this.
  const base = new Map(exercise.sets.map((item) => [item.id, structuredClone(item.entries)]));
  const all = [...base.keys()];
  const first = set.entries[person];
  let amountUnit: AmountUnit = first.amount.unit;
  let loadUnit: LoadUnit = first.load.unit;
  let scope: Scope = "one";

  openSheet(`${exercise.name}, set ${setIndex + 1}`, (sheet) => {
    const amount = numberInput("amount", "Amount", "");
    const to = numberInput("amount-to", "Top of the range (optional)", "");
    const load = numberInput("load", "Load", "");
    to.placeholder = "–";
    const note = h("input", { id: "entry-note", type: "text", maxlength: LIMITS.note, autocomplete: "off" });
    const both = h("input", { id: "both", type: "checkbox" });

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
    const amountChoices = choices("amount-unit", "Amount", AMOUNTS, amountUnit, (unit) => { amountUnit = unit; refresh(); });
    const loadChoices = choices("load-unit", "Load", LOADS, loadUnit, (unit) => { loadUnit = unit; refresh(); if (unit !== "none") load.focus(); });
    loadBlock.append(loadChoices, loadRow);
    const fill = (entry: Entry): void => {
      amountUnit = entry.amount.unit;
      loadUnit = entry.load.unit;
      amount.value = amountUnit === "skip" ? "" : String(entry.amount.value);
      to.value = entry.amount.to === null ? "" : String(entry.amount.to);
      load.value = loadUnit === "none" ? "" : String(entry.load.value);
      note.value = entry.note;
      for (const input of amountChoices.querySelectorAll("input")) input.checked = input.value === amountUnit;
      for (const input of loadChoices.querySelectorAll("input")) input.checked = input.value === loadUnit;
      refresh();
    };
    fill(first);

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
      const chosen = scope === "all" ? all : scope === "later" ? all.slice(all.indexOf(setId)) : [setId];
      const targets = sets.filter((item) => chosen.includes(item.id));
      const onlyThis = scope === "one" && !both.checked;
      if (targets.length === 0) return sheet.fail("This set was deleted.");
      const ops: Op[] = [];
      const news: string[] = [];
      let draft = entry;
      for (const item of targets) {
        for (const who of both.checked ? ([0, 1] as const) : [person]) {
          const was = base.get(item.id)?.[who];
          if (!was) continue;
          const now = item.entries[who];
          const main = item.id === setId && who === person;
          // Only the numbers are copied to other sets. They keep their own notes.
          const wanted: Entry = main ? entry : { ...entry, note: was.note };
          const after = <K extends keyof Entry>(key: K): Entry[K] => (equal(wanted[key], was[key]) ? now[key] : wanted[key]);
          const clashes = (["amount", "load", "note"] as const).filter((key) => !equal(wanted[key], was[key]) && !equal(now[key], was[key]) && !equal(now[key], wanted[key]));
          // Someone skipping the set while the other gives it a load can't be merged. It's one or the other.
          const mismatch = after("amount").unit === "skip" && after("load").unit !== "none";
          if (clashes.length > 0 || mismatch) {
            news.push(`Set ${sets.indexOf(item) + 1} for ${people[who]} is now ${describe(now)}.`);
            // Fields this person didn't touch show the newer value. Not the numbers when more sets are
            // chosen, or they would be copied to those, and not when they can't go with a skip.
            const typedNumbers = !equal(entry.amount, was.amount) || !equal(entry.load, was.load);
            const skips = entry.amount.unit === "skip" || now.amount.unit === "skip";
            const numbers = !onlyThis || (typedNumbers && skips) ? entry : { amount: after("amount"), load: after("load") };
            if (main) draft = { amount: numbers.amount, load: numbers.load, note: after("note") };
            base.get(item.id)?.splice(who, 1, structuredClone(now));
          }
          ops.push({ type: "entry", id: item.id, person: who, was: structuredClone(was), entry: wanted });
        }
      }
      if (ops.length === 0) return sheet.fail("This set was deleted.");
      if (news.length > 0) {
        fill(draft);
        return sheet.fail(`Changed by someone else while you had this open: ${news.join(" ")} Save again to use your numbers instead.`);
      }
      const problem = store.edit(...ops);
      if (problem) return sheet.fail(problem);
      sheet.close();
      if (!targets.some((item) => item.id === setId)) toast("The set you opened was deleted. The other sets were changed.");
    };

    return [
      h("p", { class: `who who-${person}` }, people[person]),
      form(save, "Save",
        h("div", { class: "block" }, amountChoices, amountRow),
        loadBlock,
        h("label", { for: "entry-note" }, `Note for ${people[person]} on this set`), note,
        all.length > 1 ? choices("scope", "Use these numbers for", [["one", "This set"], ["later", "This and later"], ["all", "All sets"]] as const, scope, (value) => (scope = value)) : null,
        h("label", { class: "check", for: "both" }, both, `Also set ${people[person === 0 ? 1 : 0]} to these numbers`)),
    ];
  });
}
