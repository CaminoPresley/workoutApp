// The app itself. It never decides who is signed in: the entry file passes that check in.
import type { D1Database } from "@cloudflare/workers-types";
import { checkOp, MAX_OPS } from "../shared/ops.ts";
import { checkName, checkPeople, isId, LIMITS, newId, readMarkdown } from "../shared/verifier.ts";
import { errorResponse, HttpError, json, readFields, readText, requireSameOrigin, secure } from "./http.ts";
import { addRoutine, deleteRoutine, editRoutine, readPeople, readRoutine, readState, valid, writePeople } from "./store.ts";

export type AppEnv = { DB: D1Database; ASSETS: { fetch(request: Request): Promise<Response> } };

/** Must return true to let a request in. Anything else, or an error, keeps it out. */
export type Authenticate<Env> = (request: Request, env: Env) => Promise<true>;

/** Enough for any name, even with every character escaped. */
const SMALL_BODY = 4096;

export function createApp<Env extends AppEnv>({ authenticate }: { authenticate: Authenticate<Env> }) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        if ((await authenticate(request, env)) !== true) throw new HttpError(401, "You're not signed in.");
        const url = new URL(request.url);
        if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return secure(await api(request, url, env.DB), "no-store");
        allow(request, ["GET", "HEAD"]);
        return secure(await env.ASSETS.fetch(request), "private, no-cache");
      } catch (error) {
        return secure(errorResponse(error), "no-store");
      }
    },
  };
}

function allow(request: Request, methods: string[]): void {
  if (!methods.includes(request.method)) throw new HttpError(405, "This can't be done here.", [], { Allow: methods.join(", ") });
}

async function api(request: Request, url: URL, db: D1Database): Promise<Response> {
  const handlers = route(request, url, db);
  if (!handlers) throw new HttpError(404, "This doesn't exist.");
  allow(request, Object.keys(handlers));
  if (request.method !== "GET") requireSameOrigin(request);
  return (handlers[request.method] as Handler)();
}

type Handler = () => Promise<Response>;

function route(request: Request, url: URL, db: D1Database): Record<string, Handler> | null {
  switch (url.pathname) {
    case "/api/state":
      return { GET: async () => json(await readState(db)) };
    case "/api/people":
      return { PUT: () => setPeople(request, db) };
    case "/api/routines":
      return { POST: () => createRoutine(request, db) };
    case "/api/import":
      return { POST: () => importRoutine(request, url, db) };
  }
  const [, id, ops] = /^\/api\/routines\/([^/]+)(\/ops)?$/.exec(url.pathname) ?? [];
  if (!isId(id)) return null;
  if (ops) return { POST: () => edit(request, db, id) };
  return {
    GET: () => getRoutine(url, db, id),
    DELETE: async () => {
      await deleteRoutine(db, id);
      return new Response(null, { status: 204 });
    },
  };
}

async function setPeople(request: Request, db: D1Database): Promise<Response> {
  const { was, names } = await readFields(request, ["was", "names"], SMALL_BODY);
  await writePeople(db, was === null ? null : valid(checkPeople(was)), valid(checkPeople(names)));
  return json(await readState(db));
}

async function createRoutine(request: Request, db: D1Database): Promise<Response> {
  const { id, name: input } = await readFields(request, ["id", "name"], SMALL_BODY);
  const { value: name, problem } = checkName(input);
  if (problem) throw new HttpError(400, `The name ${problem}.`);
  return json(await addRoutine(db, { id: needId(id), name, note: "", weeks: [{ id: newId(), note: "", days: [] }] }));
}

function needId(id: unknown): string {
  if (!isId(id)) throw new HttpError(400, "This needs a valid id.");
  return id;
}

async function importRoutine(request: Request, url: URL, db: D1Database): Promise<Response> {
  const id = needId(url.searchParams.get("id"));
  const text = await readText(request, "text/markdown", LIMITS.fileBytes);
  const people = await readPeople(db);
  if (!people) throw new HttpError(400, "Set the two names before importing a file.");
  return json(await addRoutine(db, { ...valid(readMarkdown(text, people)), id }));
}

async function getRoutine(url: URL, db: D1Database, id: string): Promise<Response> {
  const since = url.searchParams.get("since");
  if (since !== null && !/^\d{1,15}$/.test(since)) throw new HttpError(400, "The version must be a number.");
  const saved = await readRoutine(db, id, since === null ? null : Number(since));
  return saved ? json(saved) : new Response(null, { status: 204 });
}

async function edit(request: Request, db: D1Database, id: string): Promise<Response> {
  const { id: batchId, ops: input } = await readFields(request, ["id", "ops"], LIMITS.docBytes);
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_OPS) throw new HttpError(400, `Send from 1 to ${MAX_OPS} edits at a time.`);
  return json(await editRoutine(db, id, { id: needId(batchId), ops: input.map((op) => valid(checkOp(op))) }));
}
