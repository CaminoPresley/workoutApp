// The rules for a workout routine: one file, no imports, used in three places.
//   1. The website checks an uploaded .md file and everything typed into it.
//   2. The server runs the same checks again before saving anything.
//   3. The docs download includes this file so an AI can check its own work:
//        node verifier.ts routine.md
// Only type syntax that Node can strip is allowed here (no enums, no namespaces).

export const FORMAT_VERSION = 1;

export const LIMITS = {
  fileBytes: 512 * 1024,
  docBytes: 1536 * 1024,
  name: 80,
  person: 30,
  note: 1000,
  weeks: 52,
  days: 14,
  exercises: 40,
  sets: 30,
  totalSets: 4000,
  errors: 100,
} as const;

export type AmountUnit = "reps" | "min" | "sec" | "skip";
export type LoadUnit = "lb" | "notch" | "in" | "none";
/** `to` is the top of a range such as 8-12 reps. `skip` means this person sits the set out. */
export type Amount = { unit: AmountUnit; value: number; to: number | null };
export type Load = { unit: LoadUnit; value: number };
export type Entry = { amount: Amount; load: Load; note: string };
export type WorkoutSet = { id: string; note: string; entries: [Entry, Entry] };
export type Exercise = { id: string; name: string; note: string; sets: WorkoutSet[] };
export type Day = { id: string; name: string; note: string; exercises: Exercise[] };
export type Week = { id: string; note: string; days: Day[] };
export type Routine = { id: string; name: string; note: string; weeks: Week[] };
export type NodeKind = "week" | "day" | "exercise" | "set";
export type People = readonly [string, string];

export type Problem = { line: number | null; where: string; message: string };
export type Result<T> = { ok: true; value: T } | { ok: false; problems: Problem[] };

/** "complete" is for files: nothing may be empty. "draft" allows a day with no exercises yet. */
export type Mode = "complete" | "draft";

export const VERSION_LINE = `<!-- workout-format: ${FORMAT_VERSION} -->`;

// ---------------------------------------------------------------- text

const ID = /^[a-z0-9]{12,24}$/;

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function newId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let id = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(20))) id += alphabet[byte & 31];
  return id;
}

/**
 * Characters that are invisible, reorder text or have no meaning. The joiner used inside emoji
 * (U+200D) is allowed.
 */
const HIDDEN =
  /(?![\n\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\uffa0\ufff0-\ufff8]|[\u{e0000}-\u{e0fff}]/u;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const PLAIN = /^[ -~\n]*$/;

function findHiddenCharacter(text: string): string | null {
  if (PLAIN.test(text)) return null;
  const code = HIDDEN.exec(text)?.[0].codePointAt(0);
  return code === undefined ? null : `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** What is wrong with the characters of a text that isn't empty, or null. */
function characterProblem(text: string): string | null {
  const hidden = findHiddenCharacter(text);
  if (hidden) return `has a hidden character (${hidden}). Remove it`;
  return VISIBLE.test(text) ? null : "has nothing visible in it";
}

type TextCheck = { value: string; problem: string | null };

/** One line of text, such as a name. Always use the returned value, not the input. */
export function checkName(input: unknown, max: number = LIMITS.name): TextCheck {
  if (typeof input !== "string") return { value: "", problem: "must be text" };
  if (input.length > max * 4) return { value: "", problem: `is longer than ${max} characters` };
  const value = input.normalize("NFC").trim();
  if (value === "") return { value, problem: "is empty" };
  if (value.length > max) return { value, problem: `is longer than ${max} characters` };
  if (value.includes("\n")) return { value, problem: "must be a single line" };
  return { value, problem: characterProblem(value) };
}

/** A note. May be empty. Blank lines are dropped so a note survives export and import unchanged. */
export function checkNote(input: unknown, multiline = true): TextCheck {
  if (typeof input !== "string") return { value: "", problem: "must be text" };
  if (input === "") return { value: "", problem: null };
  if (input.length > LIMITS.note * 4) return { value: "", problem: `is longer than ${LIMITS.note} characters` };
  const value = input
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
  if (value.length > LIMITS.note) return { value, problem: `is longer than ${LIMITS.note} characters` };
  if (!multiline && value.includes("\n")) return { value, problem: "must be a single line" };
  return { value, problem: value === "" ? null : characterProblem(value) };
}

export function checkPeople(input: unknown): Result<[string, string]> {
  const problems: Problem[] = [];
  const add = (message: string): void => void problems.push({ line: null, where: "Names", message });
  if (!Array.isArray(input) || input.length !== 2) {
    add("Two names are needed.");
    return { ok: false, problems };
  }
  const names = input.map((raw, index) => {
    const { value, problem } = checkName(raw, LIMITS.person);
    if (problem) add(`Name ${index + 1} ${problem}.`);
    else if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '.\-]*$/u.test(value)) {
      add(`Name ${index + 1} can only use letters, numbers, spaces, apostrophes, dots and hyphens.`);
    }
    return value;
  });
  const [first = "", second = ""] = names;
  if (problems.length === 0 && sameName(first, second)) add("The two names must be different.");
  return problems.length ? { ok: false, problems } : { ok: true, value: [first, second] };
}

/** True when a new name is the other person's old one, which would hand over the wrong numbers. */
export function mixesUpNames(was: People, names: People): boolean {
  return sameName(names[0], was[1]) || sameName(names[1], was[0]);
}

function sameName(a: string, b: string): boolean {
  return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
}

// ---------------------------------------------------------------- numbers

const AMOUNT_MAX = { reps: 999, min: 600, sec: 3600 } as const;
const LOAD_MAX = { lb: 2000, notch: 100, in: 100 } as const;

function hasTwoDecimals(value: number): boolean {
  return Number(value.toFixed(2)) === value;
}

function amountProblem(amount: Amount): string | null {
  if (amount.unit === "skip") return amount.value === 0 && amount.to === null ? null : "skip takes no number";
  const max = AMOUNT_MAX[amount.unit];
  for (const value of amount.to === null ? [amount.value] : [amount.value, amount.to]) {
    if (!Number.isFinite(value) || value <= 0 || value > max) return `${amount.unit} must be above 0 and at most ${max}`;
    if (amount.unit === "reps" && !Number.isInteger(value)) return "reps must be a whole number";
    if (!hasTwoDecimals(value)) return "use at most two decimals";
  }
  if (amount.to !== null && amount.to <= amount.value) return "a range must go from low to high, like 8-12 reps";
  return null;
}

function loadProblem(load: Load): string | null {
  if (load.unit === "none") return load.value === 0 ? null : "none takes no number";
  const max = LOAD_MAX[load.unit];
  if (!Number.isFinite(load.value) || load.value < 0 || load.value > max) return `${load.unit} must be from 0 to ${max}`;
  if (load.unit === "lb" && load.value === 0) return 'write "none" instead of 0 lb';
  if (!hasTwoDecimals(load.value)) return "use at most two decimals";
  return null;
}

const AMOUNT_HELP = 'write it like "8 reps", "8-12 reps", "1.5 min", "45 sec" or "skip"';
const LOAD_HELP = 'write it like "135 lb", "notch 7", "4 in" or "none"';

export function parseAmount(text: string): { value: Amount } | { problem: string } {
  const input = text.trim().toLowerCase();
  if (input === "skip") return { value: { unit: "skip", value: 0, to: null } };
  const match =
    /^(\d{1,4}(?:\.\d{1,2})?)(?: ?(?:-|\u2013|to) ?(\d{1,4}(?:\.\d{1,2})?))? ?(reps?|min|mins|minutes?|sec|secs|seconds?)$/.exec(input);
  if (!match) return { problem: AMOUNT_HELP };
  const word = match[3] as string;
  const unit: AmountUnit = word.startsWith("rep") ? "reps" : word.startsWith("min") ? "min" : "sec";
  const value: Amount = { unit, value: Number(match[1]), to: match[2] === undefined ? null : Number(match[2]) };
  const problem = amountProblem(value);
  return problem ? { problem } : { value };
}

export function parseLoad(text: string): { value: Load } | { problem: string } {
  const input = text.trim().toLowerCase();
  if (input === "none") return { value: { unit: "none", value: 0 } };
  const notch = /^notch ?(\d{1,4}(?:\.\d{1,2})?)$/.exec(input);
  const other = /^(\d{1,4}(?:\.\d{1,2})?) ?(lbs?|in|inch|inches)$/.exec(input);
  let value: Load;
  if (notch) value = { unit: "notch", value: Number(notch[1]) };
  else if (other) value = { unit: (other[2] as string).startsWith("lb") ? "lb" : "in", value: Number(other[1]) };
  else return { problem: LOAD_HELP };
  const problem = loadProblem(value);
  return problem ? { problem } : { value };
}

export function formatAmount(amount: Amount): string {
  if (amount.unit === "skip") return "skip";
  const number = amount.to === null ? `${amount.value}` : `${amount.value}-${amount.to}`;
  return `${number} ${amount.unit === "reps" && number === "1" ? "rep" : amount.unit}`;
}

export function formatLoad(load: Load): string {
  if (load.unit === "none") return "none";
  return load.unit === "notch" ? `notch ${load.value}` : `${load.value} ${load.unit}`;
}

// ---------------------------------------------------------------- checking data (typed in, or sent to the server)

class Report {
  readonly problems: Problem[] = [];
  add(where: string, message: string, line: number | null = null): void {
    if (this.problems.length < LIMITS.errors) this.problems.push({ line, where, message });
  }
}

type Bag = Record<string, unknown>;

/** Accepts only a plain object with exactly these keys. */
function bag(input: unknown, keys: readonly string[], where: string, report: Report): Bag | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    report.add(where, "This part is not in the expected shape.");
    return null;
  }
  const found = Object.keys(input);
  if (found.length !== keys.length || !keys.every((key) => Object.hasOwn(input, key))) {
    report.add(where, "This part has missing or unknown fields.");
    return null;
  }
  return input as Bag;
}

function list(input: unknown, max: number, what: string, where: string, mode: Mode, report: Report): unknown[] {
  if (!Array.isArray(input)) {
    report.add(where, `The ${what} must be a list.`);
    return [];
  }
  if (input.length > max) {
    report.add(where, `Too many ${what}: ${input.length}. The most allowed is ${max}.`);
    return [];
  }
  if (input.length === 0 && mode === "complete") report.add(where, `There are no ${what} here.`);
  return input;
}

class Checker {
  readonly report = new Report();
  private readonly ids = new Set<string>();
  private totalSets = 0;
  private readonly mode: Mode;
  constructor(mode: Mode) {
    this.mode = mode;
  }

  private id(input: unknown, where: string): string {
    if (!isId(input)) this.report.add(where, "This part has an invalid id.");
    else if (this.ids.has(input)) this.report.add(where, "Two parts share the same id.");
    else this.ids.add(input);
    return typeof input === "string" ? input : "";
  }

  private name(input: unknown, where: string): string {
    const { value, problem } = checkName(input);
    if (problem) this.report.add(where, `The name ${problem}.`);
    return value;
  }

  private note(input: unknown, where: string, multiline = true): string {
    const { value, problem } = checkNote(input, multiline);
    if (problem) this.report.add(where, `The note ${problem}.`);
    return value;
  }

  entry(input: unknown, where: string): Entry {
    const blank: Entry = { amount: { unit: "skip", value: 0, to: null }, load: { unit: "none", value: 0 }, note: "" };
    const raw = bag(input, ["amount", "load", "note"], where, this.report);
    if (!raw) return blank;
    const amount = bag(raw["amount"], ["unit", "value", "to"], where, this.report);
    const load = bag(raw["load"], ["unit", "value"], where, this.report);
    if (!amount || !load) return blank;
    const { unit, value, to } = amount;
    if ((unit !== "reps" && unit !== "min" && unit !== "sec" && unit !== "skip") || typeof value !== "number" || (to !== null && typeof to !== "number")) {
      this.report.add(where, "The amount is not valid.");
      return blank;
    }
    const loadUnit = load["unit"];
    const loadValue = load["value"];
    if ((loadUnit !== "lb" && loadUnit !== "notch" && loadUnit !== "in" && loadUnit !== "none") || typeof loadValue !== "number") {
      this.report.add(where, "The load is not valid.");
      return blank;
    }
    const entry: Entry = {
      amount: { unit, value, to },
      load: { unit: loadUnit, value: loadValue },
      note: this.note(raw["note"], where, false),
    };
    const badAmount = amountProblem(entry.amount);
    if (badAmount) this.report.add(where, `Amount: ${badAmount}.`);
    const badLoad = loadProblem(entry.load);
    if (badLoad) this.report.add(where, `Load: ${badLoad}.`);
    if (entry.amount.unit === "skip" && entry.load.unit !== "none") this.report.add(where, 'A skipped set must have the load "none".');
    return entry;
  }

  set(input: unknown, where: string): WorkoutSet | null {
    const raw = bag(input, ["id", "note", "entries"], where, this.report);
    if (!raw) return null;
    if (++this.totalSets === LIMITS.totalSets + 1) this.report.add("Routine", `There are more than ${LIMITS.totalSets} sets in total.`);
    const entries = raw["entries"];
    if (!Array.isArray(entries) || entries.length !== 2) {
      this.report.add(where, "A set needs one entry for each of the two people.");
      return null;
    }
    return {
      id: this.id(raw["id"], where),
      note: this.note(raw["note"], where),
      entries: [this.entry(entries[0], where), this.entry(entries[1], where)],
    };
  }

  exercise(input: unknown, where: string): Exercise | null {
    const raw = bag(input, ["id", "name", "note", "sets"], where, this.report);
    if (!raw) return null;
    return {
      id: this.id(raw["id"], where),
      name: this.name(raw["name"], where),
      note: this.note(raw["note"], where),
      sets: this.children(raw["sets"], LIMITS.sets, "sets", where, (set, n) => this.set(set, `${where}, set ${n}`)),
    };
  }

  day(input: unknown, where: string): Day | null {
    const raw = bag(input, ["id", "name", "note", "exercises"], where, this.report);
    if (!raw) return null;
    return {
      id: this.id(raw["id"], where),
      name: this.name(raw["name"], where),
      note: this.note(raw["note"], where),
      exercises: this.children(raw["exercises"], LIMITS.exercises, "exercises", where, (item, n) => this.exercise(item, `${where}, exercise ${n}`)),
    };
  }

  week(input: unknown, where: string): Week | null {
    const raw = bag(input, ["id", "note", "days"], where, this.report);
    if (!raw) return null;
    return {
      id: this.id(raw["id"], where),
      note: this.note(raw["note"], where),
      days: this.children(raw["days"], LIMITS.days, "days", where, (day, n) => this.day(day, `${where}, day ${n}`)),
    };
  }

  routine(input: unknown): Routine | null {
    const raw = bag(input, ["id", "name", "note", "weeks"], "Routine", this.report);
    if (!raw) return null;
    const weeks = this.children(raw["weeks"], LIMITS.weeks, "weeks", "Routine", (week, n) => this.week(week, `Week ${n}`));
    if (weeks.length === 0 && this.mode === "draft") this.report.add("Routine", "A routine needs at least one week.");
    return { id: this.id(raw["id"], "Routine"), name: this.name(raw["name"], "Routine"), note: this.note(raw["note"], "Routine"), weeks };
  }

  private children<T>(input: unknown, max: number, what: string, where: string, check: (item: unknown, n: number) => T | null): T[] {
    const result: T[] = [];
    for (const [index, item] of list(input, max, what, where, this.mode, this.report).entries()) {
      if (this.report.problems.length >= LIMITS.errors) break;
      const checked = check(item, index + 1);
      if (checked !== null) result.push(checked);
    }
    return result;
  }
}

function finish<T>(value: T | null, report: Report): Result<T> {
  return value === null || report.problems.length > 0 ? { ok: false, problems: report.problems } : { ok: true, value };
}

/** Checks a whole routine and returns a rebuilt copy holding only known fields. */
export function checkRoutine(input: unknown, mode: Mode): Result<Routine> {
  const checker = new Checker(mode);
  const result = finish(checker.routine(input), checker.report);
  // Checked here so the browser can say so before the server refuses it.
  const doc = result.ok ? JSON.stringify(result.value) : "";
  // No character takes more than three bytes per unit of length, so most routines need no counting.
  if (doc.length * 3 > LIMITS.docBytes && new TextEncoder().encode(doc).length > LIMITS.docBytes) {
    checker.report.add("Routine", "This routine is too large to save. Shorten the notes or split it into two routines.");
    return { ok: false, problems: checker.report.problems };
  }
  return result;
}

export function checkEntry(input: unknown): Result<Entry> {
  const checker = new Checker("draft");
  return finish(checker.entry(input, "Set"), checker.report);
}

export function checkNode(kind: NodeKind, input: unknown): Result<Week | Day | Exercise | WorkoutSet> {
  const checker = new Checker("draft");
  const node =
    kind === "week" ? checker.week(input, "Week")
    : kind === "day" ? checker.day(input, "Day")
    : kind === "exercise" ? checker.exercise(input, "Exercise")
    : checker.set(input, "Set");
  return finish<Week | Day | Exercise | WorkoutSet>(node, checker.report);
}

// ---------------------------------------------------------------- reading a .md file

/** Splits "| a | b |" into cells. "\|" is a literal bar and "\\" a literal backslash. */
function splitRow(line: string): string[] | null {
  if (!line.startsWith("|")) return null;
  const cells: string[] = [];
  let cell = "";
  let closed = false;
  for (let i = 1; i < line.length; i++) {
    const char = line[i] as string;
    const next = line[i + 1];
    closed = false;
    if (char === "\\" && (next === "|" || next === "\\")) {
      cell += next;
      i++;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
      closed = true;
    } else cell += char;
  }
  return closed ? cells : null;
}

type OpenSet = { line: number; entries: [Entry | null, Entry | null]; seen: [boolean, boolean] };
type OpenExercise = {
  target: Exercise;
  line: number;
  table: "none" | "header" | "rows" | "broken";
  hasNoteColumn: boolean;
  sets: Map<number, OpenSet>;
  setNotes: Map<number, { line: number; lines: string[] }>;
};

const HEADINGS = [
  { level: 1, word: "routine", example: "# Routine: Push Pull Legs" },
  { level: 2, word: "week", example: "## Week 1" },
  { level: 3, word: "day", example: "### Day: Push" },
  { level: 4, word: "exercise", example: "#### Exercise: Bench Press" },
] as const;

const TABLE_HEADER = "| Set | Person | Amount | Load |";

class FileReader {
  private readonly report = new Report();
  private readonly people: People;
  private routine: Routine | null = null;
  private week: Week | null = null;
  private weekIsImplied = false;
  private day: Day | null = null;
  private exercise: OpenExercise | null = null;
  private routineLine = 1;
  private weekLine = 1;
  private dayLine = 1;
  private totalSets = 0;
  private lineNumber = 0;

  constructor(people: People) {
    this.people = people;
  }

  read(text: string): Result<Routine> {
    const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\t/g, " ").split("\n");
    const start = lines.findIndex((line) => line.trim() !== "");
    if (start === -1) {
      this.report.add("File", "The file is empty.");
      return { ok: false, problems: this.report.problems };
    }
    const version = /^<!-- ?workout-format: ?(\d{1,4}) ?-->$/.exec((lines[start] as string).trim());
    if (!version) this.report.add("File", `The first line must be ${VERSION_LINE}`, start + 1);
    else if (Number(version[1]) !== FORMAT_VERSION) {
      this.report.add("File", `This file uses format ${version[1]}, but the current format is ${FORMAT_VERSION}. Download the docs again.`, start + 1);
      return { ok: false, problems: this.report.problems };
    }
    for (let i = version ? start + 1 : start; i < lines.length; i++) {
      if (this.report.problems.length >= LIMITS.errors) break;
      this.lineNumber = i + 1;
      this.line((lines[i] as string).trim());
    }
    this.closeWeek();
    if (!this.routine) this.report.add("File", 'There is no routine heading. Start with "# Routine: Name".');
    else if (this.routine.weeks.length === 0) this.report.add("Routine", "There are no days here.", this.routineLine);
    if (this.report.problems.length > 0 || !this.routine) return { ok: false, problems: this.report.problems };
    // The final word belongs to the same check the server and the editor use.
    return checkRoutine(this.routine, "complete");
  }

  private where(): string {
    const parts: string[] = [];
    if (this.week && this.routine && !this.weekIsImplied) parts.push(`Week ${this.routine.weeks.length}`);
    if (this.day) parts.push(`Day "${this.day.name}"`);
    if (this.exercise) parts.push(`"${this.exercise.target.name}"`);
    return parts.length ? parts.join(", ") : this.routine ? "Routine" : "File";
  }

  private fail(message: string, line: number = this.lineNumber, where: string = this.where()): void {
    this.report.add(where, message, line);
  }

  private line(line: string): void {
    if (line === "") return;
    const hidden = findHiddenCharacter(line);
    if (hidden) this.fail(`This line has a hidden character (${hidden}). Remove it.`);
    else if (line.startsWith("#")) this.heading(line);
    else if (line.startsWith(">")) this.note(line);
    else if (line.startsWith("|")) this.row(line);
    else if (line.startsWith("```") || line.startsWith("~~~")) this.fail("Remove the code fence. The file must hold only the routine.");
    else this.fail('This line is not part of the format. Extra text must go in a "> Note: ..." line.');
  }

  private heading(line: string): void {
    let level = 0;
    while (line[level] === "#") level++;
    const text = line.slice(level).trim();
    const word = (/^[a-z]+/i.exec(text)?.[0] ?? "").toLowerCase();
    const kind = HEADINGS.find((heading) => heading.word === word);
    if (!kind) return this.fail(`This heading is not part of the format. Use ${HEADINGS.map((heading) => `"${heading.example}"`).join(", ")}.`);
    if (kind.level !== level) this.fail(`This heading needs ${kind.level} # sign${kind.level === 1 ? "" : "s"}, like "${kind.example}".`);

    if (kind.word === "week") return this.startWeek(text, kind.example);
    const rest = text.slice(word.length).trim();
    let name = "";
    if (!rest.startsWith(":")) this.fail(`Write a colon and a name, like "${kind.example}".`);
    else {
      const checked = checkName(rest.slice(1));
      if (checked.problem) this.fail(`The ${kind.word} name ${checked.problem}.`);
      name = checked.value;
    }
    if (kind.word === "routine") this.startRoutine(name);
    else if (kind.word === "day") this.startDay(name);
    else this.startExercise(name);
  }

  private startRoutine(name: string): void {
    if (this.routine) return this.fail("There can be only one routine in a file.");
    this.routine = { id: newId(), name, note: "", weeks: [] };
    this.routineLine = this.lineNumber;
  }

  private startWeek(text: string, example: string): void {
    if (!this.routine) return this.fail('The "# Routine: Name" heading must come first.');
    this.closeWeek();
    if (this.weekIsImplied) this.fail("Some days come before the first week heading. Put every day under a week.");
    this.weekIsImplied = false;
    this.weekLine = this.lineNumber;
    this.week = { id: newId(), note: "", days: [] };
    this.routine.weeks.push(this.week);
    this.limit(this.routine.weeks.length, LIMITS.weeks, "weeks in a routine");
    const number = /^week ?(\d{1,3})$/i.exec(text);
    if (!number) this.fail(`Write a week heading as just its number, like "${example}". Put anything else in a note.`);
    else if (Number(number[1]) !== this.routine.weeks.length) this.fail(`This should be Week ${this.routine.weeks.length}. Weeks must count up from 1 with none missing.`);
  }

  private startDay(name: string): void {
    if (!this.routine) return this.fail('The "# Routine: Name" heading must come first.');
    this.closeDay();
    this.dayLine = this.lineNumber;
    if (!this.week) {
      // One-week routines may leave the week heading out.
      this.week = { id: newId(), note: "", days: [] };
      this.weekIsImplied = true;
      this.routine.weeks.push(this.week);
    }
    this.day = { id: newId(), name, note: "", exercises: [] };
    this.week.days.push(this.day);
    this.limit(this.week.days.length, LIMITS.days, "days in a week");
  }

  private startExercise(name: string): void {
    if (!this.day) return this.fail('An exercise must be under a "### Day: Name" heading.');
    this.closeExercise();
    const target: Exercise = { id: newId(), name, note: "", sets: [] };
    this.day.exercises.push(target);
    this.limit(this.day.exercises.length, LIMITS.exercises, "exercises in a day");
    this.exercise = { target, line: this.lineNumber, table: "none", hasNoteColumn: false, sets: new Map(), setNotes: new Map() };
  }

  /** Reported once, at the first heading that goes over. */
  private limit(count: number, max: number, what: string): void {
    if (count === max + 1) this.fail(`Too many: the most allowed is ${max} ${what}.`);
  }

  private note(line: string): void {
    const text = line.slice(1).trim();
    const setNote = /^set (\d{1,3}) note ?:(.*)$/i.exec(text);
    const plain = /^note ?:(.*)$/i.exec(text);
    if (!setNote && !plain) return this.fail('Write a note as "> Note: ..." or, for one set, "> Set 2 note: ...".');
    const body = ((setNote ? setNote[2] : plain?.[1]) ?? "").trim();
    if (body === "") return this.fail("This note is empty. Write something or remove the line.");
    if (setNote) {
      if (!this.exercise) return this.fail("A set note must be under an exercise.");
      const number = Number(setNote[1]);
      const existing = this.exercise.setNotes.get(number);
      if (existing) existing.lines.push(body);
      else this.exercise.setNotes.set(number, { line: this.lineNumber, lines: [body] });
      return;
    }
    const target = this.exercise?.target ?? this.day ?? this.week ?? this.routine;
    if (!target) return this.fail("A note must come after the routine heading.");
    const { value, problem } = checkNote(target.note === "" ? body : `${target.note}\n${body}`);
    if (problem) return this.fail(`The note ${problem}.`);
    target.note = value;
  }

  private row(line: string): void {
    const open = this.exercise;
    if (!open) return this.fail('A table must be under an "#### Exercise: Name" heading.');
    if (open.table === "broken") return;
    const cells = splitRow(line);
    if (!cells) return this.fail("This table row must end with a |.");

    if (open.table === "none") {
      const columns = ["set", "person", "amount", "load", "note"];
      if (cells.length < 4 || cells.length > 5 || !cells.every((cell, index) => cell.toLowerCase() === columns[index])) {
        open.table = "broken";
        return this.fail(`The table must start with ${TABLE_HEADER} (a Note column may be added at the end).`);
      }
      open.hasNoteColumn = cells.length === 5;
      open.table = "header";
      return;
    }
    if (open.table === "header") {
      open.table = "rows";
      if (cells.length === (open.hasNoteColumn ? 5 : 4) && cells.every((cell) => /^:?-+:?$/.test(cell))) return;
      this.fail("The line under the table header must be a divider, like |---|---|---|---|.");
      if (cells.every((cell) => /^[:\- ]*$/.test(cell))) return;
    }
    this.setRow(open, cells);
  }

  private setRow(open: OpenExercise, cells: string[]): void {
    const columns = open.hasNoteColumn ? 5 : 4;
    if (cells.length !== columns) return this.fail(`This row has ${cells.length} cells, but the table has ${columns} columns.`);
    const [setText = "", personText = "", amountText = "", loadText = "", noteText = ""] = cells;
    if (!/^\d{1,3}$/.test(setText)) return this.fail("The Set cell must be a number.");
    const number = Number(setText);
    if (number < 1 || number > LIMITS.sets) return this.fail(`Set numbers go from 1 to ${LIMITS.sets}.`);
    if (personText === "") return this.fail(`Set ${number}: the person is missing. Use ${this.people.join(" or ")}.`);
    const person = sameName(personText, this.people[0]) ? 0 : sameName(personText, this.people[1]) ? 1 : null;
    if (person === null) return this.fail(`Set ${number}: "${personText.slice(0, LIMITS.person)}" is not one of the people. Use ${this.people.join(" or ")}.`);
    const who = this.people[person];

    let set = open.sets.get(number);
    if (!set) {
      set = { line: this.lineNumber, entries: [null, null], seen: [false, false] };
      open.sets.set(number, set);
      this.limit(++this.totalSets, LIMITS.totalSets, "sets in the whole file");
    }
    if (set.seen[person]) return this.fail(`Set ${number}: ${who} is listed twice.`);
    set.seen[person] = true;

    const amount = amountText === "" ? { problem: AMOUNT_HELP } : parseAmount(amountText);
    const load = loadText === "" ? { problem: LOAD_HELP } : parseLoad(loadText);
    const note = checkNote(noteText, false);
    if ("problem" in amount) this.fail(`Set ${number}, ${who}: the amount is ${amountText === "" ? "missing" : "not valid"}: ${amount.problem}.`);
    if ("problem" in load) this.fail(`Set ${number}, ${who}: the load is ${loadText === "" ? "missing" : "not valid"}: ${load.problem}.`);
    if (note.problem) this.fail(`Set ${number}, ${who}: the note ${note.problem}.`);
    if ("problem" in amount || "problem" in load || note.problem) return;
    if (amount.value.unit === "skip" && load.value.unit !== "none") return this.fail(`Set ${number}, ${who}: a skipped set must have the load "none".`);
    set.entries[person] = { amount: amount.value, load: load.value, note: note.value };
  }

  private closeExercise(): void {
    const open = this.exercise;
    if (!open) return;
    if (open.table === "none") this.fail(`This exercise has no table of sets. Add one that starts with ${TABLE_HEADER}`, open.line);
    else if (open.table !== "broken" && open.sets.size === 0) this.fail("The table has no valid sets.", open.line);
    const numbers = [...open.sets.keys()].sort((a, b) => a - b);
    const last = numbers.at(-1) ?? 0;
    for (let number = 1; number <= last; number++) {
      const set = open.sets.get(number);
      if (!set) {
        this.fail(`Set ${number} is missing. Sets must count up from 1.`, open.line);
        continue;
      }
      for (const person of [0, 1] as const) {
        if (!set.seen[person]) this.fail(`Set ${number}: there is no row for ${this.people[person]}.`, set.line);
      }
      const [first, second] = set.entries;
      const note = open.setNotes.get(number);
      const checked = checkNote(note ? note.lines.join("\n") : "");
      if (note && checked.problem) this.fail(`The note for set ${number} ${checked.problem}.`, note.line);
      if (first && second) open.target.sets.push({ id: newId(), note: checked.value, entries: [first, second] });
    }
    if (open.table !== "broken") {
      for (const [number, note] of open.setNotes) {
        if (!open.sets.has(number)) this.fail(`There is a note for set ${number}, but no set ${number}.`, note.line);
      }
    }
    this.exercise = null;
  }

  private closeDay(): void {
    this.closeExercise();
    if (this.day && this.day.exercises.length === 0) this.fail("There are no exercises in this day.", this.dayLine);
    this.day = null;
  }

  private closeWeek(): void {
    this.closeDay();
    if (this.week && this.week.days.length === 0) this.fail("There are no days in this week.", this.weekLine);
    this.week = null;
  }
}

/** Reads a routine file. Every problem is reported with its line number. */
export function readMarkdown(text: string, people: People): Result<Routine> {
  if (text.length > LIMITS.fileBytes || new TextEncoder().encode(text).length > LIMITS.fileBytes) {
    return { ok: false, problems: [{ line: null, where: "File", message: `The file is larger than ${LIMITS.fileBytes / 1024} KB.` }] };
  }
  return new FileReader(people).read(text);
}

// ---------------------------------------------------------------- writing a .md file

export function writeMarkdown(routine: Routine, people: People): string {
  const text = write(routine, people, false);
  // A very large file is written as short as the reader allows, so that whatever could be
  // uploaded can also be downloaded and uploaded again.
  return new TextEncoder().encode(text).length > LIMITS.fileBytes ? write(routine, people, true) : text;
}

function write(routine: Routine, people: People, short: boolean): string {
  const gap = short ? "" : " ";
  const blank = short ? [] : [""];
  const out: string[] = [VERSION_LINE, `#${gap}Routine:${gap}${routine.name}`];
  const notes = (note: string, label = "Note"): void => {
    if (note) for (const line of note.split("\n")) out.push(`>${gap}${label}:${gap}${line}`);
  };
  // A backslash only needs escaping in front of a bar, another backslash or the end of the cell.
  const cell = (text: string): string => text.replace(/\\(?=[\\|]|$)|\|/g, "\\$&");
  const amount = (value: Amount): string => (short ? formatAmount(value).replace("reps", "rep").replace(" ", "") : formatAmount(value));
  const load = (value: Load): string => (short ? formatLoad(value).replace(" ", "") : formatLoad(value));
  notes(routine.note);
  for (const [weekIndex, week] of routine.weeks.entries()) {
    if (!short || routine.weeks.length > 1 || week.note) out.push(...blank, `##${gap}Week${gap}${weekIndex + 1}`);
    notes(week.note);
    for (const day of week.days) {
      out.push(...blank, `###${gap}Day:${gap}${day.name}`);
      notes(day.note);
      for (const exercise of day.exercises) {
        out.push(...blank, `####${gap}Exercise:${gap}${exercise.name}`);
        notes(exercise.note);
        for (const [index, set] of exercise.sets.entries()) notes(set.note, `Set ${index + 1} note`);
        const withNotes = exercise.sets.some((set) => set.entries.some((entry) => entry.note !== ""));
        const row = (...cells: string[]): string => `|${cells.map((text) => `${gap}${text}${gap}`).join("|")}|`;
        const header = ["Set", "Person", "Amount", "Load", ...(withNotes ? ["Note"] : [])];
        out.push(...blank, row(...header), `|${(short ? "-|" : "---|").repeat(header.length)}`);
        for (const [index, set] of exercise.sets.entries()) {
          for (const person of [0, 1] as const) {
            const entry = set.entries[person];
            out.push(row(`${index + 1}`, people[person], amount(entry.amount), load(entry.load), ...(withNotes ? [cell(entry.note)] : [])));
          }
        }
      }
    }
  }
  return out.join("\n") + (short ? "" : "\n");
}

export function describeProblem(problem: Problem): string {
  return `${problem.line === null ? "" : `Line ${problem.line}: `}${problem.where}: ${problem.message}`;
}
