// Runs the app against a real local D1 database that lives only in memory.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import type { Failure, Saved, State } from "../src/shared/api.ts";
import { MAX_OPS, type Op } from "../src/shared/ops.ts";
import { LIMITS, newId, writeMarkdown, type Entry, type Exercise, type Routine, type WorkoutSet } from "../src/shared/verifier.ts";
import { createApp, type AppEnv } from "../src/worker/app.ts";
import { MAX_ROUTINES } from "../src/worker/store.ts";

const SITE = "https://workout.example";
const PEOPLE: [string, string] = ["Ann", "Ben"];
const app = createApp({ authenticate: async () => true });
const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));

let env: AppEnv;
let dispose: () => Promise<void>;
const realError = console.error;
let logged = "";

before(async () => {
  const proxy = await getPlatformProxy<Pick<AppEnv, "DB">>({ configPath: root("wrangler.jsonc"), persist: false, envFiles: [], remoteBindings: false });
  dispose = proxy.dispose;
  env = { DB: proxy.env.DB, ASSETS: { fetch: async () => new Response("page", { headers: { "Cache-Control": "public, max-age=9", ETag: '"1"' } }) } };
  for (const file of (await readdir(root("migrations"))).sort()) {
    const sql = await readFile(root(`migrations/${file}`), "utf8");
    for (const statement of sql.split(";")) if (statement.trim()) await env.DB.prepare(statement).run();
  }
  console.error = (...args: unknown[]) => void (logged += `${args.join(" ")}\n`);
});
after(async () => {
  console.error = realError;
  await dispose();
});
beforeEach(async () => {
  logged = "";
  await env.DB.batch([env.DB.prepare("DELETE FROM routines"), env.DB.prepare("DELETE FROM people")]);
});

const newRoutine = (name = "x"): string => JSON.stringify({ id: newId(), name });

type Send = { body?: BodyInit; type?: string | null; headers?: Record<string, string> };
/** A request like the browser's own. `headers` overrides, and an empty value removes a header. */
function send(method: string, path: string, { body, type = "application/json", headers = {} }: Send = {}, settings = env): Promise<Response> {
  const all = new Headers({ Origin: SITE, "Sec-Fetch-Site": "same-origin" });
  if (body !== undefined && type !== null) all.set("Content-Type", type);
  for (const [name, value] of Object.entries(headers)) value === "" ? all.delete(name) : all.set(name, value);
  return app.fetch(new Request(SITE + path, { method, headers: all, ...(body === undefined ? {} : { body, duplex: "half" }) } as RequestInit), settings);
}
async function ok<T>(response: Promise<Response>): Promise<T> {
  const { status, text } = await response.then(async (r) => ({ status: r.status, text: await r.text() }));
  assert.equal(status, 200, text);
  return JSON.parse(text) as T;
}
async function fails(status: number, response: Promise<Response>): Promise<Failure> {
  const result = await response;
  const failure = (await result.json()) as Failure;
  assert.equal(result.status, status, JSON.stringify(failure));
  assert.deepEqual(Object.keys(failure), ["error", "problems"]);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  return failure;
}

const state = () => ok<State>(send("GET", "/api/state"));
const load = (id: string) => ok<Saved>(send("GET", `/api/routines/${id}`));
const create = (name = "Legs") => ok<Saved>(send("POST", "/api/routines", { body: JSON.stringify({ id: newId(), name }) }));
const setPeople = (names: unknown = PEOPLE, was: unknown = null) => send("PUT", "/api/people", { body: JSON.stringify({ was, names }) });
const ops = (id: string, list: unknown, batch: unknown = newId()) => send("POST", `/api/routines/${id}/ops`, { body: JSON.stringify({ id: batch, ops: list }) });
const upload = (body: BodyInit, type: string | null = "text/markdown", id = newId()) => send("POST", `/api/import?id=${id}`, { body, type });

const entry = (value = 8, note = ""): Entry => ({ amount: { unit: "reps", value, to: null }, load: { unit: "lb", value: 100 }, note });
const set = (note = ""): WorkoutSet => ({ id: newId(), note, entries: [entry(), entry()] });
const exercise = (sets = [set()], name = "Squat", note = ""): Exercise => ({ id: newId(), name, note, sets });
const sample = (name = "Push"): Routine => ({ id: newId(), name, note: "", weeks: [{ id: newId(), note: "", days: [{ id: newId(), name: "Day A", note: "", exercises: [exercise()] }] }] });

/** Creates a routine holding one day with one exercise with one set. */
async function createFull(): Promise<{ id: string; day: string; exercise: Exercise }> {
  const { routine } = await create();
  const item = exercise();
  const day = newId();
  const insert: Op = { type: "insert", parentId: routine.weeks[0]!.id, before: null, kind: "day", node: { id: day, name: "Day A", note: "", exercises: [item] } };
  await ok(ops(routine.id, [insert]));
  return { id: routine.id, day, exercise: item };
}
async function count(): Promise<number> {
  return (await env.DB.prepare("SELECT count(*) AS n FROM routines").first<number>("n")) as number;
}
async function store(id: string, doc: string): Promise<void> {
  await env.DB.prepare("INSERT INTO routines (id, doc, version, updated_at) VALUES (?, ?, 1, 1)").bind(id, doc).run();
}

describe("normal use", () => {
  test("names, create, edit, poll and delete", async () => {
    assert.deepEqual(await state(), { people: null, routines: [] });
    assert.deepEqual((await ok<State>(setPeople())).people, PEOPLE);
    assert.deepEqual((await ok<State>(setPeople(["Ann", "Cy"], PEOPLE))).people, ["Ann", "Cy"]);

    const created = await create("  Leg day ");
    const { id } = created.routine;
    assert.equal(created.version, 1);
    assert.equal(created.routine.name, "Leg day");
    assert.deepEqual(created.routine.weeks.map((week) => week.days), [[]]);
    assert.deepEqual(await load(id), created);

    const edited = await ok<Saved>(ops(id, [{ type: "text", id, field: "name", was: "Leg day", value: "Arms" }]));
    assert.equal(edited.version, 2);
    assert.deepEqual(await load(id), edited);
    const same = await send("GET", `/api/routines/${id}?since=2`);
    assert.equal(same.status, 204);
    assert.equal(await same.text(), "");
    assert.deepEqual(await ok<Saved>(send("GET", `/api/routines/${id}?since=1`)), edited);
    await fails(400, send("GET", `/api/routines/${id}?since=1%20OR%201=1`));

    const [summary] = (await state()).routines;
    assert.ok(summary && Math.abs(Date.now() - summary.updatedAt) < 60_000);
    assert.deepEqual({ ...summary, updatedAt: 0 }, { id, name: "Arms", weeks: 1, days: 0, updatedAt: 0 });

    assert.equal((await send("DELETE", `/api/routines/${id}`)).status, 204);
    await fails(404, send("DELETE", `/api/routines/${id}`));
    await fails(404, send("GET", `/api/routines/${id}?since=2`));
    await fails(404, ops(id, [{ type: "move", id: newId(), before: null }]));
  });

  test("import needs names first, then saves the file and counts all its days", async () => {
    const file = writeMarkdown({ ...sample(), weeks: [...sample().weeks, ...sample().weeks] }, PEOPLE);
    assert.match((await fails(400, upload(file))).error, /names/);
    await ok(setPeople());
    const saved = await ok<Saved>(upload(file, "text/markdown; charset=utf-8"));
    assert.equal(writeMarkdown((await load(saved.routine.id)).routine, PEOPLE), file);
    const [summary] = (await state()).routines;
    assert.deepEqual([summary?.weeks, summary?.days], [2, 2]);
  });

  test("a bad file is refused with line numbers and nothing is saved", async () => {
    await ok(setPeople());
    const failure = await fails(400, upload(writeMarkdown(sample(), PEOPLE).replace("8 reps", "lots")));
    assert.ok(failure.problems.some((problem) => problem.line !== null && problem.message.includes("amount")));
    assert.equal(await count(), 0);
  });
});

describe("routes and headers", () => {
  test("unknown routes are 404 and wrong methods 405", async () => {
    for (const path of ["/api", "/api/", "/api/users", "/api/state/", "/api/routines/short", `/api/routines/${newId()}/x`, "/api/routines/%27OR%201=1--%20"]) {
      await fails(404, send("GET", path));
    }
    const id = newId();
    for (const [method, path] of [["POST", "/api/state"], ["GET", "/api/people"], ["GET", "/api/routines"], ["PUT", `/api/routines/${id}`], ["GET", `/api/routines/${id}/ops`], ["HEAD", "/api/state"], ["POST", "/"], ["DELETE", "/index.html"]] as const) {
      const response = await send(method, path);
      assert.equal(response.status, 405, `${method} ${path}`);
      assert.ok(response.headers.get("Allow"));
    }
  });

  test("every kind of response has the security headers", async () => {
    const page = await send("GET", "/");
    assert.equal(page.headers.get("Cache-Control"), "private, no-cache");
    assert.equal(page.headers.get("ETag"), '"1"');
    const { routine } = await create();
    const notModified = await send("GET", "/", {}, { ...env, ASSETS: { fetch: async () => new Response(null, { status: 304 }) } });
    assert.equal(notModified.status, 304);
    const others = [await send("GET", "/api/state"), await send("GET", "/api/x"), await send("GET", `/api/routines/${routine.id}?since=1`), await send("POST", "/")];
    for (const response of others) assert.equal(response.headers.get("Cache-Control"), "no-store");
    for (const { headers } of [page, notModified, ...others]) {
      assert.equal(
        headers.get("Content-Security-Policy"),
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; manifest-src 'self'; " +
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
      );
      assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(headers.get("Referrer-Policy"), "no-referrer");
      assert.match(headers.get("Strict-Transport-Security") ?? "", /max-age=\d{8}/);
      assert.equal(headers.get("Cross-Origin-Opener-Policy"), "same-origin");
      assert.equal(headers.get("Cross-Origin-Resource-Policy"), "same-origin");
      assert.ok(headers.get("Permissions-Policy"));
    }
  });

  test("an unexpected error says and logs nothing private", async () => {
    const secret = "secret@example.com";
    const broken = { ...env, ASSETS: { fetch: async () => { throw new Error(`failed for ${secret}\n${secret}`); } } };
    const response = await send("GET", "/", {}, broken);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Something went wrong. Try again.", problems: [] });
    assert.match(logged, /Unexpected error/);
    assert.ok(!logged.includes(secret));
  });
});

describe("hostile requests", () => {
  test("writes from other sites are refused on every route", async () => {
    const { id } = await createFull();
    const writes: [string, string, Send][] = [
      ["PUT", "/api/people", { body: JSON.stringify({ was: null, names: PEOPLE }) }],
      ["POST", "/api/routines", { body: newRoutine() }],
      ["POST", `/api/import?id=${newId()}`, { body: "x", type: "text/markdown" }],
      ["POST", `/api/routines/${id}/ops`, { body: JSON.stringify({ id: newId(), ops: [{ type: "text", id, field: "name", was: "Legs", value: "x" }] }) }],
      ["DELETE", `/api/routines/${id}`, {}],
    ];
    const origins: Record<string, string>[] = [
      { Origin: "" },
      { Origin: "null" },
      { Origin: "https://evil.example" },
      { Origin: "http://workout.example" },
      { Origin: `${SITE}.evil.example` },
      { Origin: `${SITE}:8443` },
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Site": "none" },
    ];
    const before = await state();
    for (const [method, path, options] of writes) {
      for (const headers of origins) await fails(403, send(method, path, { ...options, headers }));
    }
    assert.deepEqual(await state(), before);
    // Older browsers don't send Sec-Fetch-Site. Origin alone is enough then.
    await ok(send("POST", "/api/routines", { body: newRoutine(), headers: { "Sec-Fetch-Site": "" } }));
  });

  test("only the exact content type is accepted", async () => {
    await ok(setPeople());
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "application/jsonx", "text/plain; application/json", "application/json; charset=utf-16", ""]) {
      await fails(415, send("POST", "/api/routines", { body: new TextEncoder().encode(newRoutine()), type: type || null }));
    }
    await fails(415, upload("x", "application/json"));
    assert.equal(await count(), 0);
  });

  test("a body that is too large is cut off, even when Content-Length lies", async () => {
    await ok(setPeople());
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(0x61));
      },
    });
    await fails(413, send("POST", `/api/import?id=${newId()}`, { body: endless, type: "text/markdown", headers: { "Content-Length": "5" } }));
    assert.ok(sent < LIMITS.fileBytes + 5 * 65_536, `read ${sent} bytes`);
    await fails(413, send("POST", "/api/routines", { body: JSON.stringify({ id: newId(), name: "x".repeat(5000) }) }));
    await fails(413, setPeople(["x".repeat(5000), "y"]));
    const { routine } = await create();
    await fails(413, send("POST", `/api/routines/${routine.id}/ops`, { body: "[".repeat(LIMITS.docBytes + 1) }));
  });

  test("invalid UTF-8 is refused, including a character cut off at the end", async () => {
    await ok(setPeople());
    for (const bytes of [[0xff, 0xfe], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0x61, 0xe2, 0x82]]) {
      assert.match((await fails(400, upload(new Uint8Array(bytes)))).error, /UTF-8/);
    }
    // A character split across two chunks is fine.
    const [first, second] = [new Uint8Array([...new TextEncoder().encode(`{"id":"${newId()}","name":"`), 0xc3]), new Uint8Array([0xa9, ...new TextEncoder().encode('"}')])];
    const body = new ReadableStream({ start: (c) => (c.enqueue(first), c.enqueue(second), c.close()) });
    assert.equal((await ok<Saved>(send("POST", "/api/routines", { body }))).routine.name, "\u00e9");
  });

  test("broken JSON, wrong shapes, extra keys and __proto__ are refused", async () => {
    const { id, exercise: item } = await createFull();
    const before = await load(id);
    const withId = (rest: string): string => `{"id":"${newId()}",${rest}}`;
    await ok(send("POST", "/api/routines", { body: withId('"name":"fine"') }));
    for (const body of ["", "{", "null", "[]", '"x"', "{}", "[".repeat(4000), '{"name":"x"}', '{"id":"x","name":"x"}', '{"id":null,"name":"x"}', ...['"name":5', '"name":["x"]', '"name":""', '"name":"\\u200d"', '"name":"x","admin":true', '"name":"x","__proto__":{"admin":true}', '"__proto__":{"name":"x"}', '"name":"a\\u202eb"', '"name":"a\\u0000b"'].map(withId)]) {
      await fails(400, send("POST", "/api/routines", { body }));
    }
    for (const names of [null, "Ann,Ben", ["Ann"], ["Ann", "ann"], ["Ann", "Ben", "Cy"], ["Ann", "<b>"], ["Ann", { toString: "x" }], ["Ann", ""]]) await fails(400, setPeople(names));

    const good = JSON.stringify({ type: "insert", parentId: item.id, before: null, kind: "set", node: set() });
    const badOps = [
      "null", "[]", "{}", '{"type":"constructor","id":"x"}', '{"type":"__proto__"}',
      `{"type":"move","id":"${item.id}","before":null,"__proto__":{"x":1}}`,
      `{"type":"move","id":"${item.id}","before":null,"extra":1}`,
      `{"type":"text","id":"${item.id}","field":"__proto__","was":"","value":"x"}`,
      `{"type":"text","id":"${item.id}","field":"id","was":"","value":"x"}`,
      `{"type":"move","id":"${item.id}","before":"../x"}`,
      `{"type":"move","id":"${item.id}","before":1e999}`,
      `{"type":"entry","id":"${item.sets[0]!.id}","person":"__proto__","was":${JSON.stringify(entry())},"entry":${JSON.stringify(entry())}}`,
      `{"type":"entry","id":"${item.sets[0]!.id}","person":0,"was":${JSON.stringify(entry())},"entry":${JSON.stringify(entry()).replace("100", "100.000000001")}}`,
      good.replace('"note":""', '"note":"","__proto__":{"x":1}'),
      good.replace('"note":""', '"note":"","html":"x"'),
      good.replace('"value":100', '"value":1e999'),
    ];
    for (const op of badOps) {
      // A good edit in front must not be saved either.
      const body = `{"id":"${newId()}","ops":[{"type":"text","id":"${id}","field":"name","was":"Legs","value":"changed"},${op}]}`;
      await fails(400, send("POST", `/api/routines/${id}/ops`, { body }));
    }
    for (const list of [null, {}, [], "x", { length: 1 }]) await fails(400, ops(id, list));
    for (const batch of [null, "", "a,b", "x".repeat(25), 5]) await fails(400, ops(id, [{ type: "move", id: item.id, before: null }], batch));
    await fails(400, upload("x", "text/markdown", "a%27b"));
    assert.deepEqual(await load(id), before);
    assert.equal(({} as Record<string, unknown>)["admin"] ?? ({} as Record<string, unknown>)["x"], undefined);
  });

  test("SQL and HTML are stored as plain text and change nothing else", async () => {
    await ok(setPeople(["O'Brien", "Ben"]));
    const other = await create("Other");
    for (const text of ["'); DROP TABLE routines;--", "x' OR '1'='1", `<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`, "${7*7}{{7*7}}", "?1 ?2 $name"]) {
      const { routine } = await create(text);
      assert.equal(routine.name, text);
      await ok(ops(routine.id, [{ type: "text", id: routine.id, field: "note", was: "", value: text }]));
      const response = await send("GET", `/api/routines/${routine.id}`);
      assert.equal(response.headers.get("Content-Type"), "application/json");
      const saved = (await response.json()) as Saved;
      assert.deepEqual([saved.routine.name, saved.routine.note], [text, text]);
      assert.ok((await state()).routines.some((item) => item.name === text));
    }
    assert.deepEqual(await load(other.routine.id), other);
    assert.deepEqual((await state()).people, ["O'Brien", "Ben"]);
  });
});

describe("limits", () => {
  test("edits per request", async () => {
    const { routine } = await create();
    const list = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "text", id: routine.id, field: "name", was: i === 0 ? "Legs" : `Name ${i - 1}`, value: `Name ${i}` }));
    assert.equal((await ok<Saved>(ops(routine.id, list(MAX_OPS)))).routine.name, `Name ${MAX_OPS - 1}`);
    await fails(400, ops(routine.id, list(MAX_OPS + 1)));
    assert.equal((await load(routine.id)).version, 2);
  });

  test("the size of a saved routine", async () => {
    const { id, day } = await createFull();
    const note = "\u20ac".repeat(LIMITS.note);
    const big = () => exercise(Array.from({ length: LIMITS.sets }, () => set(note)), "Big", note);
    let version = 2;
    let refused: Response | null = null;
    while (!refused && version < 40) {
      const response = await ops(id, [{ type: "insert", parentId: day, before: null, kind: "exercise", node: big() }]);
      if (response.status === 200) version++;
      else refused = response;
    }
    assert.equal(refused?.status, 400);
    assert.match(await refused.text(), /too large to save/);
    assert.ok(version > 5);
    assert.equal((await load(id)).version, version);
  });

  test("the number of routines, even when the last place is raced for", async () => {
    const id = () => newId();
    await env.DB.batch(Array.from({ length: MAX_ROUTINES - 1 }, () => {
      const routine = { ...sample(), id: id() };
      return env.DB.prepare("INSERT INTO routines (id, doc, version, updated_at) VALUES (?, ?, 1, 1)").bind(routine.id, JSON.stringify(routine));
    }));
    await ok(setPeople());
    const file = writeMarkdown(sample(), PEOPLE);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => (n % 2 ? send("POST", "/api/routines", { body: newRoutine() }) : upload(file))));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400, 400, 400, 400]);
    assert.equal(await count(), MAX_ROUTINES);
    assert.equal((await state()).routines.length, MAX_ROUTINES);
  });
});

describe("two people at once", () => {
  test("edits sent together all survive", async () => {
    const { id, exercise: item } = await createFull();
    const setId = item.sets[0]!.id;
    const results = await Promise.all([
      ops(id, [{ type: "entry", id: setId, person: 0, was: entry(), entry: entry(5) }]),
      ops(id, [{ type: "entry", id: setId, person: 1, was: entry(), entry: entry(12) }]),
      ops(id, [{ type: "text", id, field: "name", was: "Legs", value: "Both" }]),
      ops(id, [{ type: "text", id: item.id, field: "note", was: "", value: "Slow" }]),
    ]);
    assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200]);
    const { version, routine } = await load(id);
    const saved = routine.weeks[0]!.days[0]!.exercises[0]!;
    assert.equal(version, 6);
    assert.deepEqual(saved.sets[0]!.entries.map((e) => e.amount.value), [5, 12]);
    assert.deepEqual([routine.name, saved.note], ["Both", "Slow"]);
  });

  test("the same number changed by both is refused the second time, but different parts are merged", async () => {
    const { id, exercise: item } = await createFull();
    const change = (to: Entry) => ops(id, [{ type: "entry", id: item.sets[0]!.id, person: 0, was: entry(), entry: to }]);
    await ok(change(entry(5)));
    await ok(change(entry(8, "slow")));
    await fails(409, change(entry(12)));
    assert.deepEqual((await load(id)).routine.weeks[0]!.days[0]!.exercises[0]!.sets[0]!.entries[0], entry(5, "slow"));
  });

  test("a retry after a lost reply does nothing twice", async () => {
    const { id, exercise: item, day } = await createFull();
    const batch = newId();
    const added = exercise();
    const mine = [{ type: "text", id, field: "note", was: "", value: "mine" }, { type: "insert", parentId: day, before: null, kind: "exercise", node: added }] as Op[];
    await ok(ops(id, mine, batch));
    await ok(ops(id, [{ type: "text", id, field: "note", was: "mine", value: "theirs" }, { type: "remove", id: added.id, kind: "exercise", was: added }]));
    const now = await load(id);
    assert.deepEqual(await ok<Saved>(ops(id, mine, batch)), now);
    assert.deepEqual([now.routine.note, now.routine.weeks[0]!.days[0]!.exercises.map((e) => e.id)], ["theirs", [item.id]]);

    await ok(setPeople());
    const [file, routineId] = [writeMarkdown(sample(), PEOPLE), newId()];
    const first = await ok<Saved>(upload(file, "text/markdown", routineId));
    assert.deepEqual(await ok<Saved>(upload(file, "text/markdown", routineId)), first);
    assert.equal(await count(), 2);
  });

  test("names can't be swapped or overwritten by accident", async () => {
    await ok(setPeople());
    await ok(setPeople()); // a retry
    await fails(409, setPeople(["Someone", "Else"]));
    for (const names of [["Ben", "Ann"], ["ben", "ANN"], ["Ben", "Cy"], ["Cy", "ann"]]) await fails(400, setPeople(names, PEOPLE));
    await ok(setPeople(["Anna", "Ben"], PEOPLE));
    await fails(409, setPeople(["Ann", "Benny"], PEOPLE));
    assert.deepEqual((await state()).people, ["Anna", "Ben"]);
  });

  /** Runs `during` once, right after the app has read the routine and before it saves. */
  function interrupted(during: () => Promise<unknown>, times = 1): AppEnv {
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key !== "prepare") return Reflect.get(db, key);
        return (sql: string) => {
          const statement = db.prepare(sql);
          if (!sql.startsWith("UPDATE") || times-- <= 0) return statement;
          return { bind: (...values: unknown[]) => ({ run: async () => (await during(), statement.bind(...values).run()) }) };
        };
      },
    });
    return { ...env, DB };
  }
  const rename = (id: string, settings: AppEnv) =>
    send("POST", `/api/routines/${id}/ops`, { body: JSON.stringify({ id: newId(), ops: [{ type: "text", id, field: "name", was: "Legs", value: "Mine" }] }) }, settings);

  test("a save that lands between reading and writing is kept", async () => {
    const { id } = await createFull();
    const saved = await ok<Saved>(rename(id, interrupted(() => ok(ops(id, [{ type: "text", id, field: "note", was: "", value: "Theirs" }])))));
    assert.deepEqual([saved.version, saved.routine.name, saved.routine.note], [4, "Mine", "Theirs"]);
    assert.deepEqual(await load(id), saved);
  });

  test("a routine deleted in between is 404 and does not come back", async () => {
    const { id } = await createFull();
    await fails(404, rename(id, interrupted(() => send("DELETE", `/api/routines/${id}`))));
    assert.equal(await count(), 0);
  });

  test("gives up after a few tries without saving", async () => {
    const { id } = await createFull();
    await fails(503, rename(id, interrupted(() => ok(ops(id, [{ type: "text", id, field: "note", was: "", value: "Busy" }])), Infinity)));
    assert.equal((await load(id)).routine.name, "Legs");
  });

  test("editing a part someone deleted is 409 and saves none of the request", async () => {
    const { id, exercise: item } = await createFull();
    await ok(ops(id, [{ type: "remove", id: item.id, kind: "exercise", was: item }]));
    await fails(409, ops(id, [{ type: "text", id, field: "name", was: "Legs", value: "New" }, { type: "text", id: item.id, field: "name", was: "Squat", value: "Gone" }]));
    assert.equal((await load(id)).routine.name, "Legs");
  });
});

test("damaged saved data never reaches the browser, and can still be deleted", async () => {
  const good = await create("Good");
  const damaged = [
    { ...sample(), extra: "<script>" },
    { ...sample(), name: { a: 1 } },
    { ...sample(), weeks: ["x", 5] },
    sample("Wrong id inside"),
    [],
  ];
  const ids = damaged.map(() => newId());
  for (const [i, id] of ids.entries()) await store(id, JSON.stringify(i === 3 ? damaged[i] : { ...damaged[i], id }));
  assert.equal((await state()).routines.length, 1 + ids.length);
  for (const id of ids) {
    assert.equal((await send("GET", `/api/routines/${id}`)).status, 500);
    const edit = await ops(id, [{ type: "text", id, field: "name", was: "Push", value: "x" }]);
    assert.ok(edit.status >= 400, `${edit.status}`);
    assert.equal((await send("DELETE", `/api/routines/${id}`)).status, 204);
  }
  assert.deepEqual((await state()).routines.map((r) => r.id), [good.routine.id]);
  await env.DB.prepare("INSERT INTO people VALUES (0, '<b>'), (1, 'Ben')").run();
  assert.equal((await state()).people, null);
});
