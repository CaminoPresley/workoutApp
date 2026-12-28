// Every edit to a routine is one of these small operations. The browser applies an operation
// right away and the server applies the same one to the saved copy, so two people editing at
// once don't overwrite each other's changes.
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
  | { type: "text"; id: string; field: "name" | "note"; value: string }
  | { type: "entry"; id: string; person: 0 | 1; entry: Entry }
  | { type: "insert"; parentId: string; index: number; kind: NodeKind; node: AnyNode }
  | { type: "remove"; id: string }
  | { type: "move"; id: string; index: number };

export const MAX_OPS = 60;

function bad(message: string): { ok: false; problems: Problem[] } {
  return { ok: false, problems: [{ line: null, where: "Edit", message }] };
}

const KEYS: Record<Op["type"], readonly string[]> = {
  text: ["type", "id", "field", "value"],
  entry: ["type", "id", "person", "entry"],
  insert: ["type", "parentId", "index", "kind", "node"],
  remove: ["type", "id"],
  move: ["type", "id", "index"],
};

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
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
    const { parentId, index, kind } = raw;
    if (!isId(parentId) || !isIndex(index)) return bad("This edit points to an invalid place.");
    if (kind !== "week" && kind !== "day" && kind !== "exercise" && kind !== "set") return bad("This edit adds an unknown part.");
    const node = checkNode(kind, raw["node"]);
    return node.ok ? { ok: true, value: { type, parentId, index, kind, node: node.value } } : node;
  }
  const id = raw["id"];
  if (!isId(id)) return bad("This edit points to an invalid place.");
  if (type === "remove") return { ok: true, value: { type, id } };
  if (type === "move") {
    const index = raw["index"];
    return isIndex(index) ? { ok: true, value: { type, id, index } } : bad("This edit points to an invalid place.");
  }
  if (type === "entry") {
    const person = raw["person"];
    if (person !== 0 && person !== 1) return bad("This edit is for an unknown person.");
    const entry = checkEntry(raw["entry"]);
    return entry.ok ? { ok: true, value: { type, id, person, entry: entry.value } } : entry;
  }
  const field = raw["field"];
  if (field !== "name" && field !== "note") return bad("This edit changes an unknown field.");
  const { value, problem } = field === "name" ? checkName(raw["value"]) : checkNote(raw["value"]);
  return problem ? bad(`The ${field} ${problem}.`) : { ok: true, value: { type: "text", id, field, value } };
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

/** Changes `routine` in place. Repeating an insert, remove or move is harmless, so retries are safe. */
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
    target.list.splice(Math.min(op.index, target.list.length), 0, structuredClone(op.node));
    return;
  }
  if (op.type === "text" && op.id === routine.id) {
    routine[op.field] = op.value;
    return;
  }
  const found = find(routine, op.id);
  if (!found) {
    if (op.type === "remove") return;
    throw new GoneError("The part you edited was deleted.");
  }
  const { node, siblings, index } = found;
  if (op.type === "remove") siblings.splice(index, 1);
  else if (op.type === "move") {
    siblings.splice(index, 1);
    siblings.splice(Math.min(op.index, siblings.length), 0, node);
  } else if (op.type === "entry") {
    if (!("entries" in node)) throw new GoneError("That edit does not fit there.");
    node.entries[op.person] = structuredClone(op.entry);
  } else if (op.field === "note") node.note = op.value;
  else if ("name" in node) node.name = op.value;
  else throw new GoneError("That part has no name to change.");
}

/** Applies all operations to a copy, then checks the whole result. All or nothing. */
export function applyOps(routine: Routine, ops: readonly Op[]): Result<Routine> {
  const copy = structuredClone(routine);
  for (const op of ops) apply(copy, op);
  return checkRoutine(copy, "draft");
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
