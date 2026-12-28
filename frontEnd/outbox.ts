// Edits that haven't reached the server yet, kept in the browser's storage. They survive a
// reload, signing in again, or the phone closing the page.
import { checkOp, MAX_OPS, type Batch, type Op } from "../shared/ops.ts";
import { isId, newId } from "../shared/verifier.ts";

const PREFIX = "queue:";
/** Every open tab writes under its own key, so two tabs can't erase each other's edits. */
const TAB = newId();

const keyOf = (routineId: string): string => `${PREFIX}${routineId}:${TAB}`;

function keysOf(routineId = ""): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX + routineId));
  } catch {
    return [];
  }
}

/** Returns false when the browser couldn't store them. */
export function saveQueue(routineId: string, queue: readonly Batch[]): boolean {
  const key = keyOf(routineId);
  try {
    if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes over the edits left by earlier visits or by another tab. If two tabs send the same edit
 * that is harmless: the server knows it by its id.
 */
export function takeQueue(routineId: string): { queue: Batch[]; stored: boolean } {
  const keys = keysOf(routineId);
  const queue: Batch[] = [];
  for (const key of keys) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(saved)) for (const item of saved) queue.push(...readBatch(item));
    } catch {
      // Not something this app wrote. Leave it out.
    }
  }
  // The old copies only go once the edits are safely under this tab's own key.
  const stored = saveQueue(routineId, queue);
  if (stored) for (const key of keys) if (key !== keyOf(routineId)) localStorage.removeItem(key);
  return { queue, stored };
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

/** Only for ids the browser refused to store. Otherwise the storage decides, because all tabs share it. */
const importIds = new Map<string, string>();

/** Every text has its own key, so an import in one tab can't disturb one in another. */
async function importKey(markdown: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markdown)));
  return `import:${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function storedImport(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The id to import this text under. The same text gets the same id until an import succeeds. */
export async function importId(markdown: string): Promise<string> {
  const key = await importKey(markdown);
  const known = storedImport(key) ?? importIds.get(key);
  const id = isId(known) ? known : newId();
  try {
    localStorage.setItem(key, id);
    importIds.delete(key);
  } catch {
    importIds.set(key, id);
  }
  return id;
}

/** Forgets the id, unless another tab has started importing the same text again under a new one. */
export async function importDone(markdown: string, id: string): Promise<void> {
  const key = await importKey(markdown);
  if (importIds.get(key) === id) importIds.delete(key);
  if (storedImport(key) === id) localStorage.removeItem(key);
}
