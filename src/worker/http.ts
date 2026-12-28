// Everything about reading requests and writing responses safely.
import type { Failure } from "../shared/api.ts";
import type { Problem } from "../shared/verifier.ts";

/** An error whose message is written for the user. Any other error becomes a plain 500. */
export class HttpError extends Error {
  readonly status: number;
  readonly problems: Problem[];
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, problems: Problem[] = [], headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.problems = problems;
    this.headers = headers;
  }
}

const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

/** The last step for every response. */
export function secure(response: Response, cacheControl: string): Response {
  const result = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) result.headers.set(name, value);
  result.headers.set("Cache-Control", cacheControl);
  return result;
}

export function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return json({ error: error.message, problems: error.problems } satisfies Failure, error.status, error.headers);
  }
  logUnexpected(error);
  return json({ error: "Something went wrong. Try again.", problems: [] } satisfies Failure, 500);
}

/** Logs what broke and where. The message is left out because it can quote what someone typed. */
function logUnexpected(error: unknown): void {
  if (!(error instanceof Error)) return console.error("Unexpected error");
  const frames = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
  console.error(["Unexpected error", error.name, ...frames.slice(0, 8)].join("\n"));
}

/** Stops other websites from making changes with the user's login. */
export function requireSameOrigin(request: Request): void {
  const site = request.headers.get("Sec-Fetch-Site");
  const sameOrigin = request.headers.get("Origin") === new URL(request.url).origin;
  if (!sameOrigin || (site !== null && site !== "same-origin")) throw new HttpError(403, "This change did not come from the app.");
}

/** Reads a text body, stopping as soon as it passes `maxBytes`, whatever Content-Length says. */
export async function readText(request: Request, type: string, maxBytes: number): Promise<string> {
  const sent = (request.headers.get("Content-Type") ?? "").toLowerCase().replace(/; ?charset=utf-8$/, "");
  if (sent !== type) throw new HttpError(415, `This must be sent as ${type}.`);

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = (bytes?: Uint8Array): string => {
    try {
      return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode();
    } catch {
      throw new HttpError(400, "The text is not valid UTF-8.");
    }
  };
  let text = "";
  let size = 0;
  const reader = request.body?.getReader();
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new HttpError(413, `This is larger than ${Math.floor(maxBytes / 1024)} KB.`);
      text += decode(value);
    }
    return text + decode();
  } catch (error) {
    reader?.cancel().catch(() => {});
    throw error;
  }
}

/** Reads a JSON object that must have exactly these fields, and returns them unchecked. */
export async function readFields<K extends string>(request: Request, fields: readonly K[], maxBytes: number): Promise<Record<K, unknown>> {
  const text = await readText(request, "application/json", maxBytes);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "This is not valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== fields.length || !fields.every((field) => Object.hasOwn(body, field))) {
    throw new HttpError(400, `This must be an object with only: ${fields.join(", ")}.`);
  }
  return body as Record<K, unknown>;
}
