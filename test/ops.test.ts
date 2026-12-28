import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOps, ChangedError, checkOp, cloneNode, GoneError, type Op } from "../src/shared/ops.ts";
import { newId, type Entry, type Routine, type Week } from "../src/shared/verifier.ts";

const entry = (value: number): Entry => ({ amount: { unit: "reps", value, to: null }, load: { unit: "none", value: 0 }, note: "" });
const week = (): Week => ({
  id: newId(), note: "", days: [{ id: newId(), name: "Push", note: "", exercises: [{ id: newId(), name: "Bench", note: "", sets: [1, 2, 3].map((n) => ({ id: newId(), note: "", entries: [entry(n), entry(n)] })) }] }],
});
const routine = (): Routine => ({ id: newId(), name: "R", note: "", weeks: [week()] });
const run = (from: Routine, ...ops: Op[]): Routine => {
  const result = applyOps(from, ops);
  assert.ok(result.ok);
  return result.value;
};
const parts = (from: Routine) => {
  const day = from.weeks[0]?.days[0];
  const exercise = day?.exercises[0];
  assert.ok(day && exercise);
  return { day, exercise, reps: exercise.sets.map((set) => set.entries[0].amount.value) };
};

test("each edit changes only its target and leaves the original alone", () => {
  const before = routine();
  const snapshot = structuredClone(before);
  const { day, exercise } = parts(before);
  const [first, second, third] = exercise.sets;
  assert.ok(first && second && third);
  assert.equal(run(before, { type: "text", id: before.id, field: "name", was: "R", value: "New" }).name, "New");
  assert.equal(parts(run(before, { type: "text", id: day.id, field: "note", was: "", value: "n" })).day.note, "n");
  const changed = parts(run(before, { type: "entry", id: second.id, person: 1, was: entry(2), entry: entry(9) })).exercise.sets[1];
  assert.deepEqual(changed?.entries.map((item) => item.amount.value), [2, 9]);
  assert.deepEqual(parts(run(before, { type: "move", id: first.id, before: null })).reps, [2, 3, 1]);
  assert.deepEqual(parts(run(before, { type: "move", id: third.id, before: first.id })).reps, [3, 1, 2]);
  assert.deepEqual(parts(run(before, { type: "remove", id: second.id, kind: "set", was: second })).reps, [1, 3]);
  assert.deepEqual(before, snapshot);
});

test("delete then undo restores the same place, and repeats are harmless", () => {
  const before = routine();
  const { exercise } = parts(before);
  const node = exercise.sets[1];
  assert.ok(node);
  const remove: Op = { type: "remove", id: node.id, kind: "set", was: node };
  const undo: Op = { type: "insert", parentId: exercise.id, before: exercise.sets[2]?.id ?? null, kind: "set", node };
  assert.deepEqual(run(before, remove, remove, undo, undo), before);
});

test("copies get new ids everywhere", () => {
  const before = routine();
  const original = before.weeks[0] as Week;
  const after = run(before, { type: "insert", parentId: before.id, before: null, kind: "week", node: cloneNode(original) });
  const ids = JSON.stringify(after).match(/"id":"[a-z0-9]+"/g) ?? [];
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(after.weeks.length, 2);
});

test("edits to deleted or unsuitable parts are refused", () => {
  const before = routine();
  const { day, exercise } = parts(before);
  const set = exercise.sets[0];
  assert.ok(set);
  const gone: Op[] = [
    { type: "text", id: newId(), field: "note", was: "", value: "x" },
    { type: "move", id: newId(), before: null },
    { type: "move", id: set.id, before: newId() },
    { type: "entry", id: day.id, person: 0, was: entry(1), entry: entry(1) },
    { type: "text", id: set.id, field: "name", was: "a", value: "x" },
    { type: "insert", parentId: day.id, before: null, kind: "set", node: { ...set, id: newId() } },
    { type: "insert", parentId: newId(), before: null, kind: "set", node: { ...set, id: newId() } },
  ];
  for (const op of gone) assert.throws(() => applyOps(before, [op]), GoneError);
  assert.ok(!applyOps(before, [{ type: "remove", id: (before.weeks[0] as Week).id, kind: "week", was: before.weeks[0] as Week }]).ok, "the last week must stay");
  const twin = { ...cloneNode(exercise), id: newId(), sets: exercise.sets };
  assert.ok(!applyOps(before, [{ type: "insert", parentId: day.id, before: null, kind: "exercise", node: twin }]).ok, "ids inside a new part must be new too");
});

test("deleting something that changed, or skipping a set that just got a load, is a conflict", () => {
  const before = routine();
  const { exercise } = parts(before);
  const set = exercise.sets[0];
  assert.ok(set);
  const newer = run(before, { type: "entry", id: set.id, person: 1, was: entry(1), entry: entry(13) });
  assert.throws(() => applyOps(newer, [{ type: "remove", id: exercise.id, kind: "exercise", was: exercise }]), ChangedError);
  const loaded = run(before, { type: "entry", id: set.id, person: 0, was: entry(1), entry: { ...entry(1), load: { unit: "lb", value: 25 } } });
  assert.throws(() => applyOps(loaded, [{ type: "entry", id: set.id, person: 0, was: entry(1), entry: { ...entry(1), amount: { unit: "skip", value: 0, to: null } } }]), ChangedError);
});

test("moving up goes one place even when something was just added above", () => {
  const before = routine();
  const { exercise } = parts(before);
  const [first, second] = exercise.sets;
  assert.ok(first && second);
  const added = { id: newId(), note: "", entries: [entry(9), entry(9)] as [Entry, Entry] };
  const after = run(before, { type: "insert", parentId: exercise.id, before: first.id, kind: "set", node: added }, { type: "move", id: second.id, before: first.id });
  assert.deepEqual(parts(after).reps, [9, 2, 1, 3]);
});

test("untrusted edits are checked", () => {
  const id = newId();
  assert.ok(checkOp({ type: "text", id, field: "note", was: "", value: "ok" }).ok);
  const bad: unknown[] = [
    null, [], "x", {}, { type: "constructor", id }, { type: "toString" }, { type: "remove" }, { type: "remove", id: "x" }, { type: "remove", id, kind: "week", was: week(), more: 1 }, { type: "remove", id }, { type: "remove", id, kind: "week", was: null }, { type: "remove", id, kind: "x", was: week() },
    { type: "text", id, field: "id", was: "a", value: "x" }, { type: "text", id, field: "__proto__", was: "a", value: "x" }, { type: "text", id, field: "name", was: "a", value: "" }, { type: "text", id, field: "name", was: "a", value: { a: 1 } }, { type: "text", id, field: "name", was: 5, value: "x" },
    { type: "move", id, before: 0 }, { type: "move", id, before: "x" }, { type: "move", id, before: undefined }, { type: "move", id },
    { type: "entry", id, person: 2, was: entry(1), entry: entry(1) }, { type: "entry", id, person: "0", was: entry(1), entry: entry(1) }, { type: "entry", id, person: 0, was: entry(1), entry: entry(-1) }, { type: "entry", id, person: 0, was: null, entry: entry(1) }, { type: "entry", id, person: 0, was: entry(1), entry: null },
    { type: "insert", parentId: id, before: null, kind: "routine", node: week() }, { type: "insert", parentId: id, before: null, kind: "day", node: week() },
    JSON.parse(`{"type":"move","id":"${id}","before":null,"__proto__":{"x":1}}`),
  ];
  for (const op of bad) assert.ok(!checkOp(op).ok, JSON.stringify(op));
});
