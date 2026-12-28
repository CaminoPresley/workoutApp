// Talks to the server.
import type { Failure, Saved, State } from "../shared/api.ts";
import type { Batch } from "../shared/ops.ts";
import type { People, Problem } from "../shared/verifier.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly problems: Problem[];
  constructor(status: number, message: string, problems: Problem[] = []) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

/** Status 0 means the server couldn't be reached, so trying again makes sense. */
async function call(method: string, path: string, body?: { type: string; content: string }): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
      ...(body ? { headers: { "Content-Type": body.type }, body: body.content } : {}),
    });
  } catch {
    throw new ApiError(0, "Can't reach the site. Check your connection.");
  }
  // Cloudflare Access answers an expired login with a redirect to its sign-in page.
  if (response.type === "opaqueredirect" || response.status === 401) throw new ApiError(401, "You're signed out. Reload the page to sign in.");
  if (response.ok) return response;
  let failure: Partial<Failure> = {};
  try {
    failure = (await response.json()) as Failure;
  } catch {
    // Not from the app itself. The status is enough.
  }
  throw new ApiError(response.status, failure.error ?? "Something went wrong. Try again.", failure.problems ?? []);
}

const json = (value: unknown): { type: string; content: string } => ({ type: "application/json", content: JSON.stringify(value) });
const read = async <T>(response: Promise<Response>): Promise<T> => (await (await response).json()) as T;

export const client = {
  state: () => read<State>(call("GET", "/api/state")),
  setPeople: (was: People | null, names: People) => read<State>(call("PUT", "/api/people", json({ was, names }))),
  create: (id: string, name: string) => read<Saved>(call("POST", "/api/routines", json({ id, name }))),
  import: (id: string, markdown: string) => read<Saved>(call("POST", `/api/import?id=${id}`, { type: "text/markdown", content: markdown })),
  routine: (id: string) => read<Saved>(call("GET", `/api/routines/${id}`)),
  async changes(id: string, since: number): Promise<Saved | null> {
    const response = await call("GET", `/api/routines/${id}?since=${since}`);
    return response.status === 204 ? null : ((await response.json()) as Saved);
  },
  edit: (id: string, batch: Batch) => read<Saved>(call("POST", `/api/routines/${id}/ops`, json(batch))),
  async remove(id: string): Promise<void> {
    await call("DELETE", `/api/routines/${id}`);
  },
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  return error.problems.length ? error.problems.map((problem) => problem.message).join(" ") : error.message;
}
