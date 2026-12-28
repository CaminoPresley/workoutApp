// The only file that talks to the database. Every value is bound, never put into the SQL text.
import type { D1Database } from "@cloudflare/workers-types";
import type { RoutineSummary, Saved, State } from "../shared/api.ts";
import { applyOpsTo, GoneError, type Batch, type Op } from "../shared/ops.ts";
import { checkName, checkPeople, checkRoutine, isId, mixesUpNames, type Result, type Routine } from "../shared/verifier.ts";
import { HttpError } from "./http.ts";

export const MAX_ROUTINES = 100;
const EDIT_ATTEMPTS = 6;
/** An edit whose reply got lost is recognized on a retry for this many later edits. */
const REMEMBERED_EDITS = 200;

const notFound = (): HttpError => new HttpError(404, "This routine doesn't exist. It may have been deleted.");

/** The checked value, or a 400 that lists what is wrong. */
export function valid<T>(result: Result<T>): T {
  if (!result.ok) throw new HttpError(400, "Some of this isn't valid.", result.problems);
  return result.value;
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

/** `was` is what the page showed. Null means the names were never set. */
export async function writePeople(db: D1Database, was: [string, string] | null, names: [string, string]): Promise<void> {
  const [first, second] = names;
  if (was && mixesUpNames(was, names)) {
    throw new HttpError(400, "This gives someone the other person's name. The numbers would stay where they are and belong to the wrong person.");
  }
  const { meta } = was
    ? await db
        .prepare(
          `UPDATE people SET name = CASE slot WHEN 0 THEN ? ELSE ? END
           WHERE (SELECT count(*) FROM people WHERE (slot = 0 AND name = ?) OR (slot = 1 AND name = ?)) = 2`,
        )
        .bind(first, second, was[0], was[1])
        .run()
    : await db.prepare("INSERT INTO people (slot, name) SELECT 0, ? WHERE NOT EXISTS (SELECT 1 FROM people) UNION ALL SELECT 1, ? WHERE NOT EXISTS (SELECT 1 FROM people)").bind(first, second).run();
  if (meta.changes === 2) return;
  const now = await readPeople(db);
  // The same names already being there means this is a retry.
  if (now?.[0] !== first || now[1] !== second) throw new HttpError(409, "The names were just changed by someone else. Reload the page to see them.");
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
    .prepare("INSERT INTO routines (id, doc, version, updated_at) SELECT ?, ?, 1, ? WHERE (SELECT count(*) FROM routines) < ? ON CONFLICT (id) DO NOTHING")
    .bind(routine.id, JSON.stringify(routine), Date.now(), MAX_ROUTINES)
    .run();
  if (meta.changes === 1) return { version: 1, routine, recent: [] };
  // A retry after a lost reply finds the routine it already made.
  const existing = await db.prepare("SELECT 1 FROM routines WHERE id = ?").bind(routine.id).first();
  const saved = existing && (await readRoutine(db, routine.id));
  if (!saved) throw new HttpError(400, `There are already ${MAX_ROUTINES} routines. Delete one first.`);
  return saved;
}

/** Null means the caller already has the current version. */
export async function readRoutine(db: D1Database, id: string, since: number | null = null): Promise<Saved | null> {
  const row = await db
    .prepare("SELECT version, CASE WHEN version = ? THEN NULL ELSE doc END AS doc, recent FROM routines WHERE id = ?")
    .bind(since, id)
    .first<{ version: number; doc: string | null; recent: string }>();
  if (!row) throw notFound();
  return row.doc === null ? null : { version: row.version, routine: fromDoc(id, row.doc), recent: idsIn(row.recent) };
}

const idsIn = (recent: string): string[] => recent.split(",").filter(isId);

/** Applies edits to the newest copy. If someone else saved in between, starts over from theirs. */
export async function editRoutine(db: D1Database, id: string, batch: Batch): Promise<Saved> {
  for (let attempt = 0; attempt < EDIT_ATTEMPTS; attempt++) {
    const row = await db.prepare("SELECT version, doc, recent FROM routines WHERE id = ?").bind(id).first<{ version: number; doc: string; recent: string }>();
    if (!row) throw notFound();
    const recent = idsIn(row.recent);
    if (recent.includes(batch.id)) return { version: row.version, routine: fromDoc(id, row.doc), recent };
    // The whole result is checked after the edit, so it isn't also checked before.
    const routine = valid(applyOrConflict(JSON.parse(row.doc) as Routine, batch.ops));
    const remembered = [batch.id, ...recent].slice(0, REMEMBERED_EDITS);
    const { meta } = await db
      .prepare("UPDATE routines SET doc = ?, version = version + 1, updated_at = ?, recent = ? WHERE id = ? AND version = ?")
      .bind(JSON.stringify(routine), Date.now(), remembered.join(","), id, row.version)
      .run();
    if (meta.changes === 1) return { version: row.version + 1, routine, recent: remembered };
  }
  throw new HttpError(503, "This routine is being changed a lot right now. Try again.");
}

function applyOrConflict(routine: Routine, ops: readonly Op[]): Result<Routine> {
  try {
    return applyOpsTo(routine, ops);
  } catch (error) {
    if (error instanceof GoneError) throw new HttpError(409, error.message);
    throw error;
  }
}

export async function deleteRoutine(db: D1Database, id: string): Promise<void> {
  const { meta } = await db.prepare("DELETE FROM routines WHERE id = ?").bind(id).run();
  if (meta.changes !== 1) throw notFound();
}
