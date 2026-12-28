import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOps, checkOp, cloneNode, GoneError, type Op } from "../src/shared/ops.ts";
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
  assert.equal(run(before, { type: "text", id: before.id, field: "name", value: "New" }).name, "New");
  assert.equal(parts(run(before, { type: "text", id: day.id, field: "note", value: "n" })).day.note, "n");
  const changed = parts(run(before, { type: "entry", id: second.id, person: 1, entry: entry(9) })).exercise.sets[1];
  assert.deepEqual(changed?.entries.map((item) => item.amount.value), [2, 9]);
  assert.deepEqual(parts(run(before, { type: "move", id: first.id, index: 2 })).reps, [2, 3, 1]);
  assert.deepEqual(parts(run(before, { type: "move", id: third.id, index: 0 })).reps, [3, 1, 2]);
  assert.deepEqual(parts(run(before, { type: "remove", id: second.id })).reps, [1, 3]);
  assert.deepEqual(before, snapshot);
});

test("delete then undo restores the same place, and repeats are harmless", () => {
  const before = routine();
  const { exercise } = parts(before);
  const node = exercise.sets[1];
  assert.ok(node);
  const remove: Op = { type: "remove", id: node.id };
  const undo: Op = { type: "insert", parentId: exercise.id, index: 1, kind: "set", node };
  assert.deepEqual(run(before, remove, remove, undo, undo), before);
});

test("copies get new ids everywhere", () => {
  const before = routine();
  const original = before.weeks[0] as Week;
  const after = run(before, { type: "insert", parentId: before.id, index: 1, kind: "week", node: cloneNode(original) });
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
    { type: "text", id: newId(), field: "note", value: "x" },
    { type: "move", id: newId(), index: 0 },
    { type: "entry", id: day.id, person: 0, entry: entry(1) },
    { type: "text", id: set.id, field: "name", value: "x" },
    { type: "insert", parentId: day.id, index: 0, kind: "set", node: { ...set, id: newId() } },
    { type: "insert", parentId: newId(), index: 0, kind: "set", node: { ...set, id: newId() } },
  ];
  for (const op of gone) assert.throws(() => applyOps(before, [op]), GoneError);
  assert.ok(!applyOps(before, [{ type: "remove", id: (before.weeks[0] as Week).id }]).ok, "the last week must stay");
  const twin = { ...cloneNode(exercise), id: newId(), sets: exercise.sets };
  assert.ok(!applyOps(before, [{ type: "insert", parentId: day.id, index: 0, kind: "exercise", node: twin }]).ok, "ids inside a new part must be new too");
});

test("untrusted edits are checked", () => {
  const id = newId();
  assert.ok(checkOp({ type: "text", id, field: "note", value: "ok" }).ok);
  const bad: unknown[] = [
    null, [], "x", {}, { type: "constructor", id }, { type: "toString" }, { type: "remove" }, { type: "remove", id: "x" }, { type: "remove", id, more: 1 },
    { type: "text", id, field: "id", value: "x" }, { type: "text", id, field: "__proto__", value: "x" }, { type: "text", id, field: "name", value: "" }, { type: "text", id, field: "name", value: { a: 1 } },
    { type: "move", id, index: -1 }, { type: "move", id, index: 1.5 }, { type: "move", id, index: "0" }, { type: "move", id, index: 1e9 },
    { type: "entry", id, person: 2, entry: entry(1) }, { type: "entry", id, person: "0", entry: entry(1) }, { type: "entry", id, person: 0, entry: entry(-1) }, { type: "entry", id, person: 0, entry: null },
    { type: "insert", parentId: id, index: 0, kind: "routine", node: week() }, { type: "insert", parentId: id, index: 0, kind: "day", node: week() },
    JSON.parse(`{"type":"remove","id":"${id}","__proto__":{"x":1}}`),
  ];
  for (const op of bad) assert.ok(!checkOp(op).ok, JSON.stringify(op));
});
