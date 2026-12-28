// Every edit to a routine is one of these small operations. The browser applies an operation
// right away and the server applies the same one to the saved copy, so two people editing at
// once don't overwrite each other's changes. An edit also says what it started from (`was`), so
// a change someone else made in the meantime is noticed instead of replaced.
import {
  checkEntry,
  checkName,
  checkNode,
  checkNote,
  checkRoutine,
  isId,
  newId,
  type Day,
  type Entry,
  type Exercise,
  type NodeKind,
  type Problem,
  type Result,
  type Routine,
  type Week,
  type WorkoutSet,
} from "./verifier.ts";

export type AnyNode = Week | Day | Exercise | WorkoutSet;

export type Op =
  | { type: "text"; id: string; field: "name" | "note"; was: string; value: string }
  | { type: "entry"; id: string; person: 0 | 1; was: Entry; entry: Entry }
  /** `before` is the neighbor to go in front of. Null, or a neighbor that is gone, means the end. */
  | { type: "insert"; parentId: string; before: string | null; kind: NodeKind; node: AnyNode }
  /** `was` is what the person saw. If it has changed since, nothing is deleted, so nothing is lost. */
  | { type: "remove"; id: string; kind: NodeKind; was: AnyNode }
  | { type: "move"; id: string; before: string | null };

/** Edits sent together. The id lets the server recognize a retry of something it already saved. */
export type Batch = { id: string; ops: Op[] };

export const MAX_OPS = 60;

function bad(message: string): { ok: false; problems: Problem[] } {
  return { ok: false, problems: [{ line: null, where: "Edit", message }] };
}

const KEYS: Record<Op["type"], readonly string[]> = {
  text: ["type", "id", "field", "was", "value"],
  entry: ["type", "id", "person", "was", "entry"],
  insert: ["type", "parentId", "before", "kind", "node"],
  remove: ["type", "id", "kind", "was"],
  move: ["type", "id", "before"],
};

function isKind(value: unknown): value is NodeKind {
  return value === "week" || value === "day" || value === "exercise" || value === "set";
}

function isPlace(value: unknown): value is string | null {
  return value === null || isId(value);
}

/** Turns untrusted JSON into an operation holding only checked values. */
export function checkOp(input: unknown): Result<Op> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return bad("This edit is not valid.");
  const raw = input as Record<string, unknown>;
  const type = raw["type"];
  if (typeof type !== "string" || !Object.hasOwn(KEYS, type)) return bad("This kind of edit does not exist.");
  const keys = KEYS[type as Op["type"]];
  if (Object.keys(raw).length !== keys.length || !keys.every((key) => Object.hasOwn(raw, key))) return bad("This edit has missing or unknown fields.");

  if (type === "insert") {
    const { parentId, before, kind } = raw;
    if (!isId(parentId) || !isPlace(before)) return bad("This edit points to an invalid place.");
    if (!isKind(kind)) return bad("This edit adds an unknown part.");
    const node = checkNode(kind, raw["node"]);
    return node.ok ? { ok: true, value: { type, parentId, before, kind, node: node.value } } : node;
  }
  const id = raw["id"];
  if (!isId(id)) return bad("This edit points to an invalid place.");
  if (type === "remove") {
    const kind = raw["kind"];
    if (!isKind(kind)) return bad("This edit deletes an unknown part.");
    const was = checkNode(kind, raw["was"]);
    return was.ok ? { ok: true, value: { type, id, kind, was: was.value } } : was;
  }
  if (type === "move") {
    const before = raw["before"];
    return isPlace(before) ? { ok: true, value: { type, id, before } } : bad("This edit points to an invalid place.");
  }
  if (type === "entry") {
    const person = raw["person"];
    if (person !== 0 && person !== 1) return bad("This edit is for an unknown person.");
    const entry = checkEntry(raw["entry"]);
    const was = checkEntry(raw["was"]);
    if (!was.ok) return was;
    return entry.ok ? { ok: true, value: { type, id, person, was: was.value, entry: entry.value } } : entry;
  }
  const field = raw["field"];
  if (field !== "name" && field !== "note") return bad("This edit changes an unknown field.");
  const check = field === "name" ? checkName : checkNote;
  const was = check(raw["was"]);
  const { value, problem } = check(raw["value"]);
  if (problem ?? was.problem) return bad(`The ${field} ${problem ?? was.problem}.`);
  return { ok: true, value: { type: "text", id, field, was: was.value, value } };
}

type Found = { kind: NodeKind; node: AnyNode; siblings: AnyNode[]; index: number; parentId: string };

export function find(routine: Routine, id: string): Found | null {
  const search = (kind: NodeKind, siblings: AnyNode[], parentId: string): Found | null => {
    for (const [index, node] of siblings.entries()) {
      if (node.id === id) return { kind, node, siblings, index, parentId };
      const below = childrenOf(node);
      const found = below && search(below.kind, below.list, node.id);
      if (found) return found;
    }
    return null;
  };
  return search("week", routine.weeks, routine.id);
}

function childrenOf(node: AnyNode): { kind: NodeKind; list: AnyNode[] } | null {
  if ("days" in node) return { kind: "day", list: node.days };
  if ("exercises" in node) return { kind: "exercise", list: node.exercises };
  if ("sets" in node) return { kind: "set", list: node.sets };
  return null;
}

/** Someone else removed the part this edit was for. */
export class GoneError extends Error {}
/** Someone else changed the same thing first. */
export class ChangedError extends GoneError {
  static readonly text = "This was changed at the same time by someone else.";
  constructor() {
    super(ChangedError.text);
  }
}

function same(a: string | object, b: string | object): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return Object.entries(a).every(([key, value]) => (b as Record<string, unknown>)[key] === value);
}

/** The new value, unless someone else has changed it to something else since the edit began. */
function replace<T extends string | object>(now: T, was: T, value: T): T {
  if (same(value, was)) return now;
  if (!same(now, was) && !same(now, value)) throw new ChangedError();
  return value;
}

/** Changes `routine` in place. */
function apply(routine: Routine, op: Op): void {
  if (op.type === "insert") {
    if (find(routine, op.node.id)) return;
    let target: { kind: NodeKind; list: AnyNode[] } | null;
    if (op.parentId === routine.id) target = { kind: "week", list: routine.weeks };
    else {
      const parent = find(routine, op.parentId);
      if (!parent) throw new GoneError("The place this belongs was deleted.");
      target = childrenOf(parent.node);
    }
    if (!target || target.kind !== op.kind) throw new GoneError("That can't be added there.");
    const index = target.list.findIndex((item) => item.id === op.before);
    target.list.splice(index === -1 ? target.list.length : index, 0, structuredClone(op.node));
    return;
  }
  if (op.type === "text" && op.id === routine.id) {
    routine[op.field] = replace(routine[op.field], op.was, op.value);
    return;
  }
  const found = find(routine, op.id);
  if (!found) {
    if (op.type === "remove") return;
    throw new GoneError("The part you edited was deleted.");
  }
  const { node, siblings, index } = found;
  if (op.type === "remove") {
    // Both sides were rebuilt by the same check, so their fields are in the same order.
    if (JSON.stringify(node) !== JSON.stringify(op.was)) throw new ChangedError();
    siblings.splice(index, 1);
  }
  else if (op.type === "move") {
    if (op.before === op.id) return;
    siblings.splice(index, 1);
    const target = op.before === null ? siblings.length : siblings.findIndex((item) => item.id === op.before);
    if (target === -1) throw new GoneError("The order was changed at the same time by someone else.");
    siblings.splice(target, 0, node);
  } else if (op.type === "entry") {
    if (!("entries" in node)) throw new GoneError("That edit does not fit there.");
    const now = node.entries[op.person];
    // Each part on its own, so a new note and new numbers from two people are both kept.
    const next: Entry = {
      amount: { ...replace(now.amount, op.was.amount, op.entry.amount) },
      load: { ...replace(now.load, op.was.load, op.entry.load) },
      note: replace(now.note, op.was.note, op.entry.note),
    };
    // One person skipped the set while the other gave it a load.
    if (next.amount.unit === "skip" && next.load.unit !== "none") throw new ChangedError();
    node.entries[op.person] = next;
  } else if (op.field === "note") node.note = replace(node.note, op.was, op.value);
  else if ("name" in node) node.name = replace(node.name, op.was, op.value);
  else throw new GoneError("That part has no name to change.");
}

/** Applies all operations to a copy, then checks the whole result. All or nothing. */
export function applyOps(routine: Routine, ops: readonly Op[]): Result<Routine> {
  return applyOpsTo(structuredClone(routine), ops);
}

/** The same, but free to change `routine` itself. For a copy nobody else holds. */
export function applyOpsTo(routine: Routine, ops: readonly Op[]): Result<Routine> {
  for (const op of ops) apply(routine, op);
  return checkRoutine(routine, "draft");
}

/** A copy with fresh ids, for "duplicate". */
export function cloneNode<T extends AnyNode>(node: T): T {
  const copy = structuredClone(node);
  const renew = (item: AnyNode): void => {
    item.id = newId();
    for (const child of childrenOf(item)?.list ?? []) renew(child);
  };
  renew(copy);
  return copy;
}
