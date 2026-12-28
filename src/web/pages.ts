// The smaller pages: the list of routines, uploading a file, the docs and the names.
import type { State } from "../shared/api.ts";
import { checkPeople, describeProblem, LIMITS, mixesUpNames, newId, readMarkdown, type People, type Problem, type Routine } from "../shared/verifier.ts";
import { client, errorText } from "./client.ts";
import { docsZip, FOLDER, loadDocs } from "./docs-files.ts";
import { button, copyText, download, draw, h, icon, plural, toast } from "./dom.ts";
import { renderMarkdown } from "./markdown.ts";
import { askText, form, openSheet, problemText } from "./sheet.ts";

const bar = (title: string): HTMLElement =>
  h("header", { class: "bar" }, h("a", { class: "icon-button", href: "#/", "aria-label": "Back to your routines" }, icon("back")), h("h1", {}, title));

function ago(time: number): string {
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days < 1) return "Edited today";
  if (days < 7) return `Edited ${plural(days, "day")} ago`;
  return `Edited ${new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

// ---------------------------------------------------------------- names

function namesForm(current: People | null, labels: People, label: string, done: (state: State) => void, fail: (message: string) => void): HTMLFormElement {
  const inputs = (current ?? ["", ""]).map((name, index) => {
    const input = h("input", { id: `name-${index}`, type: "text", maxlength: LIMITS.person, autocomplete: "off" });
    input.value = name;
    return input;
  });
  return form(async () => {
    const names = checkPeople(inputs.map((input) => input.value));
    if (!names.ok) return fail(problemText(names.problems));
    if (current && mixesUpNames(current, names.value)) return fail("This gives someone the other person's name. Each color's numbers stay where they are, so they would belong to the wrong person.");
    try {
      done(await client.setPeople(current, names.value));
    } catch (error) {
      fail(errorText(error));
    }
  }, label, h("label", { for: "name-0" }, labels[0]), inputs[0] as Node, h("label", { for: "name-1" }, labels[1]), inputs[1] as Node);
}

export function welcomePage(main: HTMLElement, done: (state: State) => void): void {
  const error = h("p", { class: "error", role: "alert", hidden: true });
  draw(main,
    h("section", { class: "welcome" },
      h("h1", {}, "Who's working out?"),
      h("p", {}, "Every set has numbers for both of you. You can change the names later."),
      namesForm(null, ["You", "Your workout partner"], "Continue", done, (message) => { error.textContent = message; error.hidden = false; }),
      error));
}

function editNames(people: People, done: (state: State) => void): void {
  openSheet("Names", (sheet) => [
    h("p", { class: "hint" }, "This changes what each person is called. It doesn't move their numbers."),
    namesForm(people, ["Name in blue", "Name in red"], "Save", (state) => { sheet.close(); done(state); }, sheet.fail),
  ]);
}

// ---------------------------------------------------------------- list

export function homePage(main: HTMLElement, state: State & { people: [string, string] }, changed: (state: State) => void): void {
  const { people, routines } = state;
  const create = (): void => {
    const id = newId();
    askText({ title: "New routine", label: "Name", value: "", max: LIMITS.name, save: "Create routine" }, async (name) => {
      try {
        location.hash = `#/r/${(await client.create(id, name)).routine.id}`;
        return null;
      } catch (error) {
        return errorText(error);
      }
    });
  };
  draw(main,
    h("header", { class: "home-title" },
      h("h1", {}, "Routines"),
      button([h("span", { class: "who who-0" }, people[0]), h("span", { class: "who who-1" }, people[1])], () => editNames(people, changed), { class: "names", key: "names", "aria-label": `Change names: ${people.join(" and ")}` })),
    routines.length === 0
      ? h("p", { class: "lead" }, "Nothing here yet. Have your AI write a routine, or build one by hand.")
      : h("ul", { class: "routines" }, ...routines.map((routine) => h("li", {}, h("a", { href: `#/r/${routine.id}`, "data-key": routine.id },
          h("strong", {}, routine.name),
          h("span", {}, `${routine.weeks > 1 ? `${plural(routine.weeks, "week")}, ` : ""}${plural(routine.days, "workout")}`),
          h("span", {}, ago(routine.updatedAt)))))),
    h("div", { class: "actions" },
      h("a", { class: "button primary", href: "#/import" }, "Upload a .md file"),
      button("New routine", create, { key: "new" })),
    h("section", { class: "ai" },
      h("h2", {}, "Let your AI write it"),
      h("ol", {},
        h("li", {}, "Download the docs and give the folder to your AI."),
        h("li", {}, "Tell it what you both want to train."),
        h("li", {}, "Upload the .md file it writes.")),
      h("div", { class: "actions" }, button("Download docs", () => void downloadDocs(people)), h("a", { class: "button", href: "#/docs" }, "Read them here"))));
}

// ---------------------------------------------------------------- docs

async function downloadDocs(people: People): Promise<void> {
  try {
    download(`${FOLDER}.zip`, docsZip(await loadDocs(people)), "application/zip");
  } catch {
    toast("The docs couldn't be downloaded. Check your connection.");
  }
}

export async function docsPage(main: HTMLElement, people: People, isCurrent: () => boolean): Promise<void> {
  draw(main, bar("Docs for your AI"), h("p", { class: "lead" }, "Loading…"));
  try {
    const files = await loadDocs(people);
    if (!isCurrent()) return;
    draw(main, bar("Docs for your AI"),
      h("p", { class: "lead" }, "The download is a folder with this page and a verifier your AI can run to check its work."),
      h("div", { class: "actions" },
        button("Download docs", () => void downloadDocs(people), { class: "primary" }),
        button("Copy this page", () => void copyText(files.format, "Copied. Paste it to your AI."))),
      renderMarkdown(files.format));
  } catch {
    if (isCurrent()) draw(main, bar("Docs for your AI"), h("p", { class: "lead" }, "The docs couldn't be loaded. Check your connection and try again."));
  }
}

// ---------------------------------------------------------------- upload

/** The file last sent for import. Sending the same one again after a lost reply reuses its id. */
let sent: { markdown: string; id: string } | null = null;

export function importPage(main: HTMLElement, people: People): void {
  const result = h("div", { "aria-live": "polite" });
  const text = h("textarea", { id: "paste", rows: 6, spellcheck: "false", autocomplete: "off", on: { input: () => result.replaceChildren() } });

  const showProblems = (problems: readonly Problem[]): void => {
    const lines = problems.map(describeProblem);
    result.replaceChildren(h("section", { class: "problems" },
      h("h2", {}, `${plural(lines.length, "problem")} to fix`),
      h("p", {}, "Nothing was saved. Send this list to your AI, then upload the new file."),
      button("Copy the list", () => void copyText(`The workout app found these problems in the routine file. Fix them and give me the whole file again.\n\n${lines.map((line) => `- ${line}`).join("\n")}`, "Copied. Paste it to your AI."), { class: "primary" }),
      h("ul", {}, ...lines.map((line) => h("li", {}, line)))));
  };

  const showPreview = (routine: Routine, markdown: string): void => {
    const create = button("Create routine", async () => {
      create.disabled = true;
      if (sent?.markdown !== markdown) sent = { markdown, id: routine.id };
      try {
        const saved = await client.import(sent.id, markdown);
        sent = null;
        location.hash = `#/r/${saved.routine.id}`;
      } catch (error) {
        create.disabled = false;
        toast(errorText(error));
      }
    }, { class: "primary" });
    result.replaceChildren(h("section", { class: "preview" },
      h("h2", {}, routine.name),
      h("p", {}, "This file is good. Check that it's what you wanted."),
      create,
      ...routine.weeks.map((week, index) => {
        const block = h("details", {}, h("summary", {}, `Week ${index + 1}: ${week.days.map((day) => day.name).join(", ")}`),
          ...week.days.map((day) => h("div", {}, h("h3", {}, day.name), h("ul", {}, ...day.exercises.map((exercise) => h("li", {}, `${exercise.name}, ${plural(exercise.sets.length, "set")}`))))));
        block.open = index === 0;
        return block;
      })));
  };

  const check = (markdown: string): void => {
    const read = readMarkdown(markdown, people);
    if (read.ok) showPreview(read.value, markdown);
    else showProblems(read.problems);
    result.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const checkFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    const fail = (message: string): void => showProblems([{ line: null, where: "File", message }]);
    if (file.size > LIMITS.fileBytes) return fail(`The file is larger than ${LIMITS.fileBytes / 1024} KB.`);
    try {
      check(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      fail("This isn't a text file. Upload the .md file your AI wrote.");
    }
  };

  const picker = h("input", { id: "file", type: "file", accept: ".md,.markdown,.txt,text/markdown,text/plain", class: "visually-hidden", on: { change: () => { void checkFile(picker.files?.[0]); picker.value = ""; } } });
  const drop = h("label", { for: "file", class: "drop" }, icon("file"), h("strong", {}, "Choose the .md file"), h("span", {}, "or drop it here"));
  for (const type of ["dragenter", "dragover"] as const) drop.addEventListener(type, (event) => { event.preventDefault(); drop.classList.add("over"); });
  for (const type of ["dragleave", "drop"] as const) drop.addEventListener(type, (event) => { event.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", (event) => void checkFile(event.dataTransfer?.files[0]));

  draw(main, bar("Upload a routine"), h("div", { class: "upload" },
    picker, drop,
    h("details", {}, h("summary", {}, "Paste the text instead"), h("label", { for: "paste" }, "Routine text"), text, button("Check it", () => check(text.value)))), result);
}
