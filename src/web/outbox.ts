// Edits that haven't reached the server yet, kept in the browser's storage. They survive a
// reload, signing in again, or the phone closing the page.
import { checkOp, MAX_OPS, type Batch, type Op } from "../shared/ops.ts";
import { isId, newId } from "../shared/verifier.ts";

const PREFIX = "queue:";
/** Every open tab writes under its own key, so two tabs can't erase each other's edits. */
const TAB = newId();

function keysOf(routineId = ""): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX + routineId));
  } catch {
    return [];
  }
}

/** Returns false when the browser couldn't store them. */
export function saveQueue(routineId: string, queue: readonly Batch[]): boolean {
  const key = `${PREFIX}${routineId}:${TAB}`;
  try {
    if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Takes over the edits left by earlier visits. Sending one twice is harmless: each has an id. */
export function takeQueue(routineId: string): Batch[] {
  const queue: Batch[] = [];
  for (const key of keysOf(routineId)) {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(stored)) for (const item of stored) queue.push(...readBatch(item));
      localStorage.removeItem(key);
    } catch {
      // Not something this app wrote. Leave it out.
    }
  }
  return queue;
}

function readBatch(input: unknown): Batch[] {
  const { id, ops } = (input ?? {}) as { id?: unknown; ops?: unknown };
  if (!isId(id) || !Array.isArray(ops) || ops.length === 0 || ops.length > MAX_OPS) return [];
  const checked: Op[] = [];
  for (const op of ops) {
    const result = checkOp(op);
    if (!result.ok) return [];
    checked.push(result.value);
  }
  return [{ id, ops: checked }];
}

export function routinesWithEdits(): string[] {
  return [...new Set(keysOf().map((key) => key.slice(PREFIX.length).split(":")[0] ?? "").filter(isId))];
}

export function forgetQueue(routineId: string): void {
  for (const key of keysOf(routineId)) localStorage.removeItem(key);
}
