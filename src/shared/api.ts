// What the browser and the server say to each other. Types only.
//
//   GET    /api/state                    -> State
//   PUT    /api/people    {names}        -> State
//   POST   /api/routines  {name}         -> Saved      a new routine with one empty week
//   POST   /api/import    (.md text)     -> Saved      Content-Type: text/markdown
//   GET    /api/routines/:id[?since=n]   -> Saved, or 204 when version n is still current
//   POST   /api/routines/:id/ops {ops}   -> Saved
//   DELETE /api/routines/:id             -> 204
//
// Errors: 400 bad input, 401 not signed in, 403 not allowed, 404 not found, 409 the part was
// deleted by someone else, 413 too large, 415 wrong type. The body is always Failure.
import type { Op } from "./ops.ts";
import type { Problem, Routine } from "./verifier.ts";

export type RoutineSummary = { id: string; name: string; weeks: number; days: number; updatedAt: number };
/** `people` is null until the names have been set for the first time. */
export type State = { people: [string, string] | null; routines: RoutineSummary[] };
export type Saved = { version: number; routine: Routine };
export type Failure = { error: string; problems: Problem[] };
export type OpsBody = { ops: Op[] };
export type PeopleBody = { names: [string, string] };
export type CreateBody = { name: string };
