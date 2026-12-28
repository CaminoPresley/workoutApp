// The only file that talks to the database. Every value is bound, never put into the SQL text.
import type { D1Database } from "@cloudflare/workers-types";
import type { RoutineSummary, Saved, State } from "../shared/api.ts";
import { applyOps, GoneError, type Op } from "../shared/ops.ts";
import { checkName, checkPeople, checkRoutine, isId, LIMITS, type Result, type Routine } from "../shared/verifier.ts";
import { HttpError } from "./http.ts";

export const MAX_ROUTINES = 100;
const EDIT_ATTEMPTS = 6;

const notFound = (): HttpError => new HttpError(404, "This routine doesn't exist. It may have been deleted.");

/** The checked value, or a 400 that lists what is wrong. */
export function valid<T>(result: Result<T>): T {
  if (!result.ok) throw new HttpError(400, "Some of this isn't valid.", result.problems);
  return result.value;
}

function toDoc(routine: Routine): string {
  const doc = JSON.stringify(routine);
  if (new TextEncoder().encode(doc).length > LIMITS.docBytes) throw new HttpError(413, "This routine is too large to save.");
  return doc;
}

/** Saved data is checked again on the way out, so a damaged row can't reach the browser. */
function fromDoc(id: string, doc: string): Routine {
  const result = checkRoutine(JSON.parse(doc), "draft");
  if (!result.ok || result.value.id !== id) throw new Error("A saved routine failed its check");
  return result.value;
}

export async function readPeople(db: D1Database): Promise<[string, string] | null> {
  const { results } = await db.prepare("SELECT name FROM people ORDER BY slot").all<{ name: string }>();
  const people = checkPeople(results.map((row) => row.name));
  return people.ok ? people.value : null;
}

export async function writePeople(db: D1Database, [first, second]: [string, string]): Promise<void> {
  await db
    .prepare("INSERT INTO people (slot, name) VALUES (0, ?), (1, ?) ON CONFLICT (slot) DO UPDATE SET name = excluded.name")
    .bind(first, second)
    .run();
}

export async function readState(db: D1Database): Promise<State> {
  // The database does the counting, so 100 large routines never have to fit in the Worker's memory.
  const { results } = await db
    .prepare(
      `SELECT id, updated_at AS updatedAt,
         json_extract(doc, '$.name') AS name,
         json_array_length(doc, '$.weeks') AS weeks,
         (SELECT sum(json_array_length(week.value, '$.days')) FROM json_each(routines.doc, '$.weeks') AS week WHERE week.type = 'object') AS days
       FROM routines ORDER BY updated_at DESC, id`,
    )
    .all<Record<keyof RoutineSummary, unknown>>();
  const routines: RoutineSummary[] = [];
  for (const { id, name, weeks, days, updatedAt } of results) {
    if (!isId(id)) continue;
    const checked = checkName(name);
    // A damaged routine stays in the list so it can still be deleted.
    routines.push({ id, name: checked.problem ? "Unreadable routine" : checked.value, weeks: Number(weeks), days: Number(days), updatedAt: Number(updatedAt) });
  }
  return { people: await readPeople(db), routines };
}

export async function addRoutine(db: D1Database, routine: Routine): Promise<Saved> {
  // Counting inside the insert means two requests at once can't both take the last place.
  const { meta } = await db
    .prepare("INSERT INTO routines (id, doc, version, updated_at) SELECT ?, ?, 1, ? WHERE (SELECT count(*) FROM routines) < ?")
    .bind(routine.id, toDoc(routine), Date.now(), MAX_ROUTINES)
    .run();
  if (meta.changes !== 1) throw new HttpError(400, `There are already ${MAX_ROUTINES} routines. Delete one first.`);
  return { version: 1, routine };
}

/** Null means the caller already has the current version. */
export async function readRoutine(db: D1Database, id: string, since: number | null = null): Promise<Saved | null> {
  const row = await db
    .prepare("SELECT version, CASE WHEN version = ? THEN NULL ELSE doc END AS doc FROM routines WHERE id = ?")
    .bind(since, id)
    .first<{ version: number; doc: string | null }>();
  if (!row) throw notFound();
  return row.doc === null ? null : { version: row.version, routine: fromDoc(id, row.doc) };
}

/** Applies edits to the newest copy. If someone else saved in between, starts over from theirs. */
export async function editRoutine(db: D1Database, id: string, ops: readonly Op[]): Promise<Saved> {
  for (let attempt = 0; attempt < EDIT_ATTEMPTS; attempt++) {
    const saved = await readRoutine(db, id);
    if (!saved) throw notFound();
    const routine = valid(applyOrConflict(saved.routine, ops));
    const { meta } = await db
      .prepare("UPDATE routines SET doc = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?")
      .bind(toDoc(routine), Date.now(), id, saved.version)
      .run();
    if (meta.changes === 1) return { version: saved.version + 1, routine };
  }
  throw new HttpError(503, "This routine is being changed a lot right now. Try again.");
}

function applyOrConflict(routine: Routine, ops: readonly Op[]): Result<Routine> {
  try {
    return applyOps(routine, ops);
  } catch (error) {
    if (error instanceof GoneError) throw new HttpError(409, error.message);
    throw error;
  }
}

export async function deleteRoutine(db: D1Database, id: string): Promise<void> {
  const { meta } = await db.prepare("DELETE FROM routines WHERE id = ?").bind(id).run();
  if (meta.changes !== 1) throw notFound();
}
