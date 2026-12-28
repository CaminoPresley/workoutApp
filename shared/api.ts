// What the browser and the server say to each other. Types only.
//
//   GET    /api/state                    -> State
//   PUT    /api/people    {was, names}   -> State      `was` is null the first time
//   POST   /api/routines  {id, name}     -> Saved      a new routine with one empty week
//   POST   /api/import?id=  (.md text)   -> Saved      Content-Type: text/markdown
//   GET    /api/routines/:id[?since=n]   -> Saved, or 204 when version n is still current
//   POST   /api/routines/:id/ops {id, ops}  -> Saved
//   DELETE /api/routines/:id             -> 204
//
// The browser picks the ids of new routines and of edits. Sending the same id again returns what
// is already saved, so a retry after a lost reply does nothing twice.
//
// Errors: 400 bad input, 401 not signed in, 403 not allowed, 404 not found, 409 someone else
// changed or deleted it first, 413 too large, 415 wrong type, 503 busy. The body is always Failure.
import type { Problem, Routine } from "./verifier.ts";

export type RoutineSummary = { id: string; name: string; weeks: number; days: number; updatedAt: number };
/** `people` is null until the names have been set for the first time. */
export type State = { people: [string, string] | null; routines: RoutineSummary[] };
/** `recent` has the ids of the last edits in this copy, so the browser knows which waiting edits already arrived. */
export type Saved = { version: number; routine: Routine; recent: string[] };
export type Failure = { error: string; problems: Problem[] };
