// One routine: pick a week and a day, then read or edit its exercises.
import { ChangedError, cloneNode, find, type AnyNode, type Op } from "../shared/ops.ts";
import { LIMITS, newId, readMarkdown, writeMarkdown, type Day, type Entry, type Exercise, type People, type Week, type WorkoutSet } from "../shared/verifier.ts";
import { ApiError, client, errorText } from "./client.ts";
import { button, download, draw, h, icon, redraw, toast } from "./dom.ts";
import { editEntry } from "./entry-sheet.ts";
import { askText, confirmSheet, form, openSheet } from "./sheet.ts";
import type { RoutineStore } from "./store.ts";

const STATUS = {
  saved: "Saved",
  saving: "Saving…",
  offline: "Can't reach the site. Your edits are kept on this device and will be sent when it's back.",
  "signed-out": "You're signed out. Your edits are kept on this device. Reload to sign in and send them.",
  deleted: "This routine was deleted.",
} as const;

const blankEntry = (): Entry => ({ amount: { unit: "reps", value: 10, to: null }, load: { unit: "none", value: 0 }, note: "" });
const blankSet = (): WorkoutSet => ({ id: newId(), note: "", entries: [blankEntry(), blankEntry()] });

export function routinePage(main: HTMLElement, store: RoutineStore, people: People): void {
  const memory = `place:${store.view.id}`;
  let [weekId = "", dayId = ""] = (localStorage.getItem(memory) ?? "").split("/");

  const edit = (...ops: Op[]): boolean => {
    const problem = store.edit(...ops);
    if (problem) toast(problem);
    return problem === null;
  };
  const go = (week: Week | undefined, day: Day | undefined): void => {
    weekId = week?.id ?? "";
    dayId = day?.id ?? "";
    localStorage.setItem(memory, `${weekId}/${dayId}`);
    render();
  };
  const showCurrentTabs = (): void => {
    for (const tab of main.querySelectorAll('.strip [aria-current="true"]')) tab.scrollIntoView({ block: "nearest", inline: "center" });
  };

  // ------------------------------------------------------------ menus

  /** Saves text. If the other person changed it meanwhile, shows theirs and lets a second save replace it. */
  const saveText = (id: string, field: "name" | "note", opened: string): ((value: string) => string | null) => {
    let was = opened;
    return (value) => {
      const problem = store.edit({ type: "text", id, field, was, value });
      if (problem !== ChangedError.text) return problem;
      const target: { name?: string; note: string } | undefined = id === store.view.id ? store.view : find(store.view, id)?.node;
      was = target?.[field] ?? "";
      return was === "" ? "Someone else removed this while you had it open. Save again to put yours in." : `Someone else changed this to "${was}" while you had it open. Save again to replace it with yours.`;
    };
  };

  const editNote = (id: string, note: string, what: string): void =>
    askText({ title: `Note for ${what}`, label: "Note", value: note, max: LIMITS.note, multiline: true, hint: "Leave it empty to remove the note." }, saveText(id, "note", note));

  const rename = (id: string, name: string, what: string): void =>
    askText({ title: `Rename ${what}`, label: "Name", value: name, max: LIMITS.name }, saveText(id, "name", name));

  const remove = async (id: string, what: string): Promise<void> => {
    // Undo puts this copy back, so it must include what the other person just changed.
    await store.refresh();
    const found = find(store.view, id);
    if (!found) return;
    const { kind, node, siblings, index, parentId } = found;
    if (kind === "week" && store.view.weeks.length === 1) return toast("A routine needs at least one week.");
    const before = siblings[index + 1]?.id ?? null;
    if (edit({ type: "remove", id, kind, was: node })) toast(`Deleted ${what}.`, { label: "Undo", run: () => void edit({ type: "insert", parentId, before, kind, node }) });
  };

  const duplicate = (id: string): AnyNode | null => {
    const found = find(store.view, id);
    if (!found) return null;
    const node = cloneNode(found.node);
    return edit({ type: "insert", parentId: found.parentId, before: found.siblings[found.index + 1]?.id ?? null, kind: found.kind, node }) ? node : null;
  };

  /** The "more" menu shared by weeks, days, exercises and sets. */
  const menu = (id: string, what: string, extra: { label: string; run: () => void }[] = [], sideways = false): void => {
    openSheet(what, (sheet) => {
      const item = (label: string, run: () => void, danger = false): HTMLElement =>
        button(label, () => { sheet.close(); run(); }, { class: danger ? "menu-item danger-text" : "menu-item" });
      const back = button([icon("up"), document.createTextNode(sideways ? "Move earlier" : "Move up")], () => move(-1));
      const forward = button([icon("down"), document.createTextNode(sideways ? "Move later" : "Move down")], () => move(1));
      const refresh = (): void => {
        const found = find(store.view, id);
        back.disabled = !found || found.index === 0;
        forward.disabled = !found || found.index === found.siblings.length - 1;
      };
      const move = (by: number): void => {
        const found = find(store.view, id);
        // The other person may have moved it since this menu opened.
        const canMove = found && found.index + by >= 0 && found.index + by < found.siblings.length;
        if (canMove) edit({ type: "move", id, before: found.siblings[found.index + (by < 0 ? -1 : 2)]?.id ?? null });
        refresh();
      };
      refresh();
      return [
        h("div", { class: "menu" },
          ...extra.map((entry) => item(entry.label, entry.run)),
          item("Note", () => editNote(id, find(store.view, id)?.node.note ?? "", what)),
          item("Duplicate", () => {
            const copy = duplicate(id);
            if (copy && "days" in copy) go(copy, copy.days[0]);
            else if (copy && "exercises" in copy) go(currentWeek(), copy);
          }),
          h("div", { class: "row" }, back, forward),
          item("Delete", () => void remove(id, what), true)),
      ];
    });
  };

  const currentWeek = (): Week | undefined => store.view.weeks.find((week) => week.id === weekId) ?? store.view.weeks[0];

  const routineMenu = (): void => {
    const { id, name, note, weeks } = store.view;
    const onlyWeek = weeks.length === 1 ? weeks[0] : undefined;
    openSheet("Routine", (sheet) => {
      const item = (label: string, run: () => void, danger = false): HTMLElement =>
        button(label, () => { sheet.close(); run(); }, { class: danger ? "menu-item danger-text" : "menu-item" });
      return [
        h("div", { class: "menu" },
          item("Rename", () => rename(id, name, "routine")),
          item("Note", () => editNote(id, note, "the routine")),
          onlyWeek ? item("Note for the week", () => editNote(onlyWeek.id, onlyWeek.note, "the week")) : null,
          item("Add a week", addWeek),
          item("Download as .md", () => {
            const file = name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").toLowerCase() || "routine";
            const text = writeMarkdown(store.view, people);
            download(`${file}.md`, text, "text/markdown");
            const check = readMarkdown(text, people);
            if (!check.ok) toast(`Downloaded, but this file can't be uploaded again yet. ${check.problems[0]?.where}: ${check.problems[0]?.message}`);
          }),
          item("Delete routine", () =>
            confirmSheet(`Delete ${name}?`, "This deletes every week in it, for both of you. It can't be undone.", "Delete routine", async () => {
              try {
                await client.remove(id);
              } catch (error) {
                // Already deleted by the other person is just as good.
                if (!(error instanceof ApiError && error.status === 404)) return toast(errorText(error));
              }
              localStorage.removeItem(memory);
              location.hash = "#/";
            }), true)),
      ];
    });
  };

  // ------------------------------------------------------------ adding

  function addWeek(): void {
    const { id, weeks } = store.view;
    const last = weeks.at(-1);
    const insert = (node: Week): void => {
      if (edit({ type: "insert", parentId: id, before: null, kind: "week", node })) go(node, node.days[0]);
    };
    openSheet("Add a week", (sheet) => [
      h("div", { class: "menu" },
        last ? button(`Copy week ${weeks.length}`, () => { sheet.close(); insert(cloneNode(last)); }, { class: "menu-item" }) : h("span"),
        button("Start with an empty week", () => { sheet.close(); insert({ id: newId(), note: "", days: [] }); }, { class: "menu-item" })),
    ]);
  }

  const addDay = (week: Week): void =>
    askText({ title: "Add a day", label: "Name, such as Push or Monday", value: "", max: LIMITS.name, save: "Add day" }, (name) => {
      const node: Day = { id: newId(), name, note: "", exercises: [] };
      const problem = store.edit({ type: "insert", parentId: week.id, before: null, kind: "day", node });
      if (!problem) go(week, node);
      return problem;
    });

  const addExercise = (day: Day): void => {
    openSheet("Add an exercise", (sheet) => {
      const name = h("input", { id: "exercise-name", type: "text", maxlength: LIMITS.name, autocomplete: "off", autofocus: true });
      const count = h("input", { id: "set-count", type: "text", inputmode: "numeric", maxlength: 2, autocomplete: "off" });
      count.value = "3";
      return [
        form(() => {
          const sets = /^\d{1,2}$/.test(count.value.trim()) ? Number(count.value) : 0;
          if (sets < 1 || sets > LIMITS.sets) return sheet.fail(`Enter between 1 and ${LIMITS.sets} sets.`);
          const node: Exercise = { id: newId(), name: name.value, note: "", sets: Array.from({ length: sets }, blankSet) };
          const problem = store.edit({ type: "insert", parentId: day.id, before: null, kind: "exercise", node });
          if (problem) sheet.fail(problem);
          else sheet.close();
        }, "Add exercise", h("label", { for: "exercise-name" }, "Name"), name, h("label", { for: "set-count" }, "Sets"), count),
      ];
    });
  };

  const addSet = (exercise: Exercise): void => {
    const last = exercise.sets.at(-1);
    const node = last ? cloneNode(last) : blankSet();
    node.note = "";
    for (const entry of node.entries) entry.note = "";
    edit({ type: "insert", parentId: exercise.id, before: null, kind: "set", node });
  };

  // ------------------------------------------------------------ drawing

  const noteBlock = (id: string, note: string, what: string): HTMLElement | null =>
    note === "" ? null : button(note, () => editNote(id, note, what), { class: "note", key: `note-${id}`, "aria-label": `Note for ${what}: ${note}` });

  const cell = (exercise: Exercise, set: WorkoutSet, index: number, person: 0 | 1): HTMLElement => {
    const { amount, load, note } = set.entries[person];
    const range = amount.to === null ? `${amount.value}` : `${amount.value}–${amount.to}`;
    const parts = amount.unit === "skip"
      ? [h("span", { class: "skip" }, "Skip")]
      : [
          h("span", {}, h("b", {}, range), ` ${amount.unit}`),
          load.unit === "none" ? null
          : load.unit === "notch" ? h("span", {}, "notch ", h("b", {}, `${load.value}`))
          : h("span", {}, h("b", {}, `${load.value}`), ` ${load.unit}`),
        ];
    return h("td", {}, h("button",
      { type: "button", class: `cell cell-${person}`, key: `entry-${set.id}-${person}`, on: { click: () => editEntry(store, exercise.id, set.id, person, people) } },
      h("span", { class: "visually-hidden" }, `Set ${index + 1}, ${people[person]}: `),
      h("span", { class: "numbers" }, ...parts),
      note ? h("small", {}, note) : null));
  };

  const setRows = (exercise: Exercise, set: WorkoutSet, index: number): HTMLElement[] => {
    const what = `set ${index + 1}`;
    const row = h("tr", {},
      h("th", { scope: "row" }, button(`${index + 1}`, () => menu(set.id, `${exercise.name}, ${what}`), { class: "set-number", key: `set-${set.id}`, "aria-label": `Options for ${what}` })),
      cell(exercise, set, index, 0),
      cell(exercise, set, index, 1));
    const note = noteBlock(set.id, set.note, what);
    return note ? [row, h("tr", { class: "note-row" }, h("td"), h("td", { colspan: 2 }, note))] : [row];
  };

  const exerciseBlock = (exercise: Exercise): HTMLElement =>
    h("section", { class: "exercise", "aria-labelledby": `name-${exercise.id}` },
      h("header", {},
        h("h2", { id: `name-${exercise.id}` }, exercise.name),
        button([icon("more")], () => menu(exercise.id, exercise.name, [{ label: "Rename", run: () => rename(exercise.id, exercise.name, "exercise") }]), { class: "icon-button", key: `menu-${exercise.id}`, "aria-label": `Options for ${exercise.name}` })),
      noteBlock(exercise.id, exercise.note, exercise.name),
      exercise.sets.length === 0 ? null : h("table", {},
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, h("span", { class: "visually-hidden" }, "Set")), ...people.map((name, person) => h("th", { scope: "col", class: `who who-${person}` }, name)))),
        h("tbody", {}, ...exercise.sets.flatMap((set, index) => setRows(exercise, set, index)))),
      button([icon("plus"), document.createTextNode("Add set")], () => addSet(exercise), { class: "quiet", key: `add-set-${exercise.id}` }));

  const strip = (label: string, name: string, items: { key: string; text: string; title: string; current: boolean; pick: () => void }[], add: () => void, addLabel: string, options: HTMLElement | null): HTMLElement =>
    h("div", { class: "level" },
      h("nav", { class: "strip", "aria-label": label, "data-scroll": name },
        name === "weeks" ? h("span", {}, "Week") : null,
        ...items.map((item) => button(item.text, item.pick, { key: item.key, "aria-current": item.current ? "true" : null, "aria-label": item.title })),
        button([icon("plus")], add, { class: "strip-add", key: `add-${name}`, "aria-label": addLabel })),
      options);

  let shown = "";
  function render(): void {
    const routine = store.view;
    if (store.status === "deleted") {
      draw(main, h("section", { class: "empty" }, h("h1", {}, "This routine was deleted"), h("a", { class: "button", href: "#/" }, "Back to your routines")));
      return;
    }
    const week = currentWeek();
    const weekIndex = week ? routine.weeks.indexOf(week) : 0;
    const day = week?.days.find((item) => item.id === dayId) ?? week?.days[0];
    const many = routine.weeks.length > 1;

    const pickWeek = (next: Week): void => {
      // Stay on the same day of the week when it exists there too.
      const position = day && week ? week.days.indexOf(day) : 0;
      go(next, next.days.find((item) => item.name === day?.name) ?? next.days[position] ?? next.days[0]);
    };

    draw(main,
      h("header", { class: "bar" },
        h("a", { class: "icon-button", href: "#/", "aria-label": "Back to your routines", "data-key": "back" }, icon("back")),
        h("h1", {}, routine.name),
        h("span", { class: `status status-${store.status}`, role: "status" }, store.status === "saved" || store.status === "saving" ? STATUS[store.status] : ""),
        button([icon("more")], routineMenu, { class: "icon-button", key: "routine-menu", "aria-label": "Options for this routine" })),
      store.status === "offline" || store.status === "signed-out"
        ? h("div", { class: "banner", role: "alert" }, h("span", {}, STATUS[store.status]), store.status === "offline" ? button("Try now", () => store.retryNow()) : button("Reload", () => location.reload()))
        : null,
      noteBlock(routine.id, routine.note, "the routine"),
      many && week
        ? h("div", {},
            strip("Weeks", "weeks", routine.weeks.map((item, index) => ({ key: `week-${item.id}`, text: `${index + 1}`, title: `Week ${index + 1}`, current: item === week, pick: () => pickWeek(item) })), addWeek, "Add a week",
              button([icon("more")], () => menu(week.id, `Week ${weekIndex + 1}`, [], true), { class: "icon-button", key: "week-menu", "aria-label": `Options for week ${weekIndex + 1}` })),
            noteBlock(week.id, week.note, `week ${weekIndex + 1}`))
        : null,
      week
        ? h("div", {},
            strip("Days", "days", week.days.map((item) => ({ key: `day-${item.id}`, text: item.name, title: item.name, current: item === day, pick: () => go(week, item) })), () => addDay(week), "Add a day",
              day ? button([icon("more")], () => menu(day.id, day.name, [{ label: "Rename", run: () => rename(day.id, day.name, "day") }], true), { class: "icon-button", key: "day-menu", "aria-label": `Options for ${day.name}` }) : null),
            many ? null : noteBlock(week.id, week.note, "the week"))
        : null,
      day && week
        ? h("div", { class: "day" },
            noteBlock(day.id, day.note, day.name),
            h("div", { class: "exercises" }, ...day.exercises.map(exerciseBlock)),
            button([icon("plus"), document.createTextNode("Add exercise")], () => addExercise(day), { class: "add", key: "add-exercise" }))
        : h("section", { class: "empty" }, h("h2", {}, "No days yet"), h("p", {}, "Add your first workout day, such as Push or Monday."), week ? button("Add a day", () => addDay(week), { class: "primary", key: "first-day" }) : null));
    // Another week or day is showing, whether picked here or because the last one was deleted.
    const now = `${week?.id}/${day?.id}`;
    if (now !== shown) showCurrentTabs();
    shown = now;
  }

  render();
  store.open(() => redraw(render));
}
