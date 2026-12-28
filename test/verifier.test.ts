import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkEntry, checkName, checkNote, checkPeople, checkRoutine, describeProblem, LIMITS, newId, parseAmount, parseLoad, readMarkdown, writeMarkdown, type People, type Routine } from "../src/shared/verifier.ts";

const PEOPLE: People = ["Person 1", "Person 2"];
const docs = readFileSync(new URL("../docs/ROUTINE_FORMAT.md", import.meta.url), "utf8");
const EXAMPLE = (/```md\n([\s\S]*?)```/.exec(docs) as RegExpExecArray)[1] as string;

function good(text: string, people = PEOPLE): Routine {
  const result = readMarkdown(text, people);
  assert.ok(result.ok, result.ok ? "" : result.problems.map(describeProblem).join("\n"));
  return result.value;
}

/** Each problem must be found at the right line, and nothing else may be reported. */
function rejects(text: string, ...expected: [number | null, RegExp][]): void {
  const result = readMarkdown(text, PEOPLE);
  assert.ok(!result.ok, "the file should have been rejected");
  const found = result.problems.map(describeProblem).join("\n");
  assert.equal(result.problems.length, expected.length, found);
  for (const [index, [line, message]] of expected.entries()) {
    assert.equal(result.problems[index]?.line, line, found);
    assert.match(result.problems[index]?.message ?? "", message);
  }
}

const withoutIds = (routine: Routine): unknown => JSON.parse(JSON.stringify(routine, (key, value: unknown) => (key === "id" ? undefined : value)));
const lineOf = (text: string): number => EXAMPLE.split("\n").findIndex((line) => line.includes(text)) + 1;
const edit = (from: string, to: string): string => {
  assert.ok(EXAMPLE.includes(from), from);
  return EXAMPLE.replace(from, () => to);
};

test("the example in the docs is valid and read in full", () => {
  const routine = good(EXAMPLE);
  assert.equal(routine.name, "Push Pull Legs");
  assert.equal(routine.note, "Rest 2 minutes between sets.");
  assert.equal(routine.weeks[0]?.note, "Go light this week.");
  const push = routine.weeks[0]?.days[0];
  assert.equal(push?.note, "Warm up your shoulders first.");
  const bench = push?.exercises[0];
  assert.equal(bench?.note, "Pause at the bottom.");
  assert.equal(bench?.sets[1]?.note, "Stop one rep before failure.");
  assert.deepEqual(bench?.sets[0]?.entries[1], { amount: { unit: "reps", value: 8, to: null }, load: { unit: "lb", value: 95 }, note: "Use a spotter" });
  assert.deepEqual(routine.weeks[0]?.days[1]?.exercises[0]?.sets[1]?.entries[1].amount, { unit: "skip", value: 0, to: null });
});

test("export then import gives the same routine, whatever the text holds", () => {
  const routine = good(EXAMPLE);
  const nasty = ["<script>alert(1)</script>", "a | b \\ c \\| d", "# Routine: x", "> Note: y", "| 1 | 2 |", "🏋️‍♀️ é ñ 日本", "'; DROP TABLE routines; --", "$& $1 `x`", "\\"];
  const exercise = routine.weeks[0]?.days[0]?.exercises[0];
  assert.ok(exercise?.sets[0] && exercise.sets[1]);
  for (const text of nasty) {
    routine.name = exercise.name = text;
    routine.note = exercise.sets[1].note = `${text}\nsecond ${text}`;
    exercise.sets[0].entries[0].note = text;
    const again = good(writeMarkdown(routine, PEOPLE));
    assert.deepEqual(withoutIds(again), withoutIds(routine), text);
  }
});

test("Windows line endings, a byte order mark and a missing week heading are fine", () => {
  good(`\uFEFF${EXAMPLE.replace(/\n/g, "\r\n")}`);
  assert.equal(good(edit("## Week 1\n> Note: Go light this week.\n", "")).weeks.length, 1);
});

test("forgotten parts are reported where they are", () => {
  rejects(edit("| 1 | Person 1 | 8 reps | 135 lb | |", "| 1 | Person 1 |  | 135 lb | |"), [lineOf("135 lb"), /Set 1, Person 1: the amount is missing/]);
  rejects(edit("| 1 | Person 1 | 8 reps | 135 lb | |", "| 1 | Person 1 | 8 reps | | |"), [lineOf("135 lb"), /Set 1, Person 1: the load is missing/]);
  rejects(edit("| 1 | Person 2 | 12 reps | notch 5 |\n", ""), [lineOf("12 reps | notch 7"), /Set 1: there is no row for Person 2/]);
  rejects(edit("| 2 | Person 1 | 12 reps | notch 7 |\n| 2 | Person 2 | skip | none |", "| 3 | Person 1 | 12 reps | notch 7 |\n| 3 | Person 2 | skip | none |"), [lineOf("Leg Extension"), /Set 2 is missing/]);
  rejects(edit("| 1 | Person 1 | 1.5 min | none |", "| 1 | Bob | 1.5 min | none |"), [lineOf("1.5 min"), /"Bob" is not one of the people/], [lineOf("45 sec"), /no row for Person 1/]);
});

test("wrong structure is reported", () => {
  rejects("", [null, /empty/]);
  rejects(edit("<!-- workout-format: 1 -->\n", ""), [1, /first line must be/]);
  rejects(edit("workout-format: 1", "workout-format: 2"), [1, /format 2.*current format is 1/]);
  rejects(edit("## Week 1", "## Week 2"), [lineOf("## Week 1"), /should be Week 1/]);
  rejects(edit("## Week 1", "## Week 1: Easy"), [lineOf("## Week 1"), /just its number/]);
  rejects(edit("### Day: Push", "## Day: Push"), [lineOf("### Day: Push"), /needs 3 # signs/]);
  rejects(edit("> Note: Pause", "Pause"), [lineOf("> Note: Pause"), /not part of the format/]);
  rejects(edit("> Set 2 note", "> Set 9 note"), [lineOf("> Set 2 note"), /no set 9/]);
  rejects(edit("| Set | Person | Amount | Load | Note |", "| Set | Who | Amount | Load | Note |"), [lineOf("| Load | Note |"), /table must start with/]);
  rejects(`${EXAMPLE}\n## Week 2\n`, [EXAMPLE.split("\n").length + 1, /no days in this week/]);
  rejects(`${EXAMPLE}\n### Day: Rest\n\n\n`, [EXAMPLE.split("\n").length + 1, /no exercises in this day/]);
  rejects(`${EXAMPLE}\n#### Exercise: Squat\n`, [EXAMPLE.split("\n").length + 1, /no table of sets/]);
  rejects(`${EXAMPLE}\n# Routine: Second\n`, [EXAMPLE.split("\n").length + 1, /only one routine/]);
});

test("going over a limit is reported once, at the heading that does it", () => {
  const day = EXAMPLE.slice(EXAMPLE.indexOf("### Day: Legs")).trimEnd();
  const text = `${EXAMPLE.trimEnd()}\n${Array.from({ length: 14 }, () => day).join("\n")}`;
  const headings = text.split("\n").flatMap((line, index) => (line.startsWith("### ") ? [index + 1] : []));
  rejects(text, [headings[LIMITS.days] ?? 0, /at most|most allowed is 14/]);
});

test("a column header that hides a bar is refused", () => {
  rejects(edit("| Set | Person | Amount | Load | Note |\n|---|---|---|---|---|", "|Set\\|Person|Amount|Load|Note|\n|---|---|---|---|"), [lineOf("| Load | Note |"), /table must start with/]);
});

test("a routine that only just fits as a file can still be exported and read again", () => {
  const sets = Array.from({ length: 30 }, (_, i) => i + 1);
  const exercise = `#### Exercise: E\n|Set|Person|Amount|Load|Note|\n|---|---|---|---|---|\n${sets.flatMap((n) => ["Person 1", "Person 2"].map((who) => `|${n}|${who}|8 reps|none|${"n".repeat(28)}|\n`)).join("")}`;
  const text = `<!-- workout-format: 1 -->\n# Routine: R\n## Week 1\n${Array.from({ length: 132 }, (_, i) => `${i % 40 === 0 ? "### Day: D\n" : ""}${exercise}`).join("")}`;
  assert.ok(text.length > 440_000 && text.length < LIMITS.fileBytes, String(text.length));
  good(writeMarkdown(good(text), PEOPLE));
});

test("the shortest file that can be uploaded can also be downloaded and uploaded again", () => {
  const sets = Array.from({ length: 30 }, (_, i) => i + 1);
  const exercise = `####Exercise:E\n>Set 1 note:x\n|Set|Person|Amount|Load|Note|\n|-|-|-|-|-|\n${sets.flatMap((n) => [`|${n}|A|8rep|5lb|${"\\a".repeat(23)}|\n`, `|${n}|B|1.5min|notch7|${"\\a".repeat(22)}|\n`]).join("")}`;
  const file = (count: number): string => `<!-- workout-format: 1 -->\n#Routine:R\n${Array.from({ length: count }, (_, i) => `${i % 40 === 0 ? "###Day:D\n" : ""}${exercise}`).join("")}`;
  const count = Math.min(133, Math.floor(LIMITS.fileBytes / (file(2).length - file(1).length)) - 1);
  assert.ok(file(count).length > LIMITS.fileBytes * 0.95 && file(count).length < LIMITS.fileBytes, String(file(count).length));
  const routine = good(file(count), ["A", "B"]);
  const out = writeMarkdown(routine, ["A", "B"]);
  assert.ok(out.length < file(count).length, "never longer than what was uploaded");
  assert.deepEqual(withoutIds(good(out, ["A", "B"])), withoutIds(routine));
});

test("a flood of problems is cut off", () => {
  const result = readMarkdown(`${EXAMPLE}\n${"junk\n".repeat(5000)}`, PEOPLE);
  assert.ok(!result.ok && result.problems.length === LIMITS.errors);
});

test("amounts and loads", () => {
  for (const [text, value] of [["8 reps", [8, null]], ["8-12 reps", [8, 12]], ["8 – 12 REPS", [8, 12]], ["1 rep", [1, null]], ["1.25 min", [1.25, null]], ["45 sec", [45, null]]] as const) {
    const read = parseAmount(text);
    assert.ok("value" in read, text);
    assert.deepEqual([read.value.value, read.value.to], value, text);
  }
  for (const text of ["", "8", "reps", "0 reps", "-5 reps", "1.5 reps", "12-8 reps", "8-8 reps", "1000 reps", "1e3 reps", "NaN reps", "Infinity min", "0x10 reps", "٨ reps", "8 reps 8 reps", "1.234 min", "8,5 min"]) {
    assert.ok("problem" in parseAmount(text), text);
  }
  for (const text of ["135 lb", "2.5 lbs", "notch 7", "Notch 0", "4 in", "none"]) assert.ok("value" in parseLoad(text), text);
  for (const text of ["", "135", "0 lb", "-5 lb", "60 kg", "7 notch", "notch", "bodyweight", "2001 lb", "1.125 lb"]) assert.ok("problem" in parseLoad(text), text);
});

test("hidden and direction-changing characters are refused everywhere", () => {
  for (const code of [0x00, 0x07, 0x1b, 0x7f, 0x85, 0xad, 0x200b, 0x200e, 0x2028, 0x202e, 0x2066, 0x2069, 0xfeff, 0xd800, 0xffff, 0xe0041, 0x2800, 0x17b4, 0x180e, 0x3164, 0x1d173]) {
    const text = `a${String.fromCodePoint(code)}b`;
    assert.ok(checkName(text).problem, code.toString(16));
    assert.ok(checkNote(text).problem, code.toString(16));
    assert.ok(!readMarkdown(edit("Bench Press", `Bench${text}`), PEOPLE).ok, code.toString(16));
  }
});

test("text with nothing visible is refused, emoji are fine", () => {
  for (const text of ["\u200d", "\ufe0f", "\u0301"]) assert.ok(checkName(text).problem && checkNote(text).problem, JSON.stringify(text));
  for (const text of ["🏋️‍♀️", "💪🏽", "日本", "ñ", "-"]) assert.equal(checkName(text).problem, null, text);
});

test("names of people", () => {
  assert.ok(checkPeople(["José", "Anne-Marie O'Neil Jr."]).ok);
  for (const names of [["A", "a"], ["A"], ["A", ""], ["A", "B|C"], ["A", "<b>"], ["A", '"'], ["A", "x".repeat(31)], ["A", 5], "AB", null, ["A", "B", "C"]]) assert.ok(!checkPeople(names).ok, JSON.stringify(names));
});

test("data with the wrong shape is refused", () => {
  const routine = good(EXAMPLE);
  assert.ok(checkRoutine(routine, "complete").ok);
  const hostile: ((copy: Record<string, any>) => void)[] = [
    (copy) => (copy["extra"] = 1),
    (copy) => delete copy["note"],
    (copy) => (copy["id"] = "../../etc"),
    (copy) => (copy["name"] = ["x"]),
    (copy) => (copy["name"] = "x".repeat(LIMITS.name + 1)),
    (copy) => (copy["note"] = "x".repeat(LIMITS.note + 1)),
    (copy) => (copy["weeks"] = {}),
    (copy) => (copy["weeks"] = []),
    (copy) => (copy["weeks"] = Array(LIMITS.weeks + 1).fill(copy["weeks"][0])),
    (copy) => copy["weeks"].push(copy["weeks"][0]),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries.length = 1),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries[0].amount.value = "8"),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries[0].amount.value = null),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries[0].amount = { unit: "min", value: 1e-9, to: null }),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries[0].load.value = 100.000000001),
    (copy) => (copy["weeks"][0].days[0].exercises[0].sets[0].entries[0].load.unit = "constructor"),
    (copy) => (copy["weeks"][0] = JSON.parse('{"__proto__":{"admin":true},"note":"","days":[]}')),
  ];
  for (const change of hostile) {
    const copy = structuredClone(routine) as unknown as Record<string, unknown>;
    change(copy);
    assert.ok(!checkRoutine(copy, "draft").ok, change.toString());
  }
  for (const value of [null, [], "x", 1, undefined, {}]) assert.ok(!checkRoutine(value, "draft").ok);
  assert.ok(!checkEntry({ amount: { unit: "skip", value: 0, to: null }, load: { unit: "lb", value: 5 }, note: "" }).ok);
  assert.equal(({} as Record<string, unknown>)["admin"], undefined);
});

test("the cap on sets in total holds", () => {
  const routine = good(EXAMPLE);
  const set = routine.weeks[0]?.days[0]?.exercises[0]?.sets[0];
  const sets = (): unknown[] => Array.from({ length: 30 }, () => ({ ...set, id: newId() }));
  const exercises = (): unknown[] => Array.from({ length: 40 }, () => ({ id: newId(), name: "x", note: "", sets: sets() }));
  const days = Array.from({ length: 4 }, () => ({ id: newId(), name: "x", note: "", exercises: exercises() }));
  const result = checkRoutine({ id: newId(), name: "x", note: "", weeks: [{ id: newId(), note: "", days }] }, "draft");
  assert.ok(!result.ok && /more than 4000 sets/.test(result.problems[0]?.message ?? ""));
});

test("a routine too large for the database is refused", () => {
  const exercise = (): unknown => ({ id: newId(), name: "E", note: "\u00e9".repeat(LIMITS.note), sets: [] });
  const day = (): unknown => ({ id: newId(), name: "D", note: "", exercises: Array.from({ length: 40 }, exercise) });
  const routine = (days: number): unknown => ({ id: newId(), name: "R", note: "", weeks: [0, 1].map(() => ({ id: newId(), note: "", days: Array.from({ length: days }, day) })) });
  assert.ok(checkRoutine(routine(9), "draft").ok);
  const result = checkRoutine(routine(10), "draft");
  assert.ok(!result.ok && /too large to save/.test(result.problems[0]?.message ?? ""));
});

test("long hostile lines are read quickly", () => {
  const started = performance.now();
  for (const text of ["| ".repeat(200_000), "#".repeat(400_000), `> ${" ".repeat(400_000)}x`, `| 1 | Person 1 | ${"1".repeat(400_000)} | none |`, `<!-- workout-format:${" ".repeat(400_000)}`]) readMarkdown(`${EXAMPLE}\n${text}`, PEOPLE);
  assert.ok(performance.now() - started < 3000);
});
