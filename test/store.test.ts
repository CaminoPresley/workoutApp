// The queue of edits in the browser, against a pretend server with replies held back on purpose.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { applyOps, type Op } from "../src/shared/ops.ts";
import { newId, type Routine } from "../src/shared/verifier.ts";
import { RoutineStore } from "../src/web/store.ts";

type Reply = { url: string; method: string; ops: Op[]; answer: (status: number, body?: unknown) => void; drop: () => void };
let calls: Reply[] = [];
Object.assign(globalThis, { window: globalThis, document: { hidden: false } });
globalThis.fetch = ((url: string, init: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as { ops: Op[] }) : { ops: [] };
    calls.push({
      url, method: init.method ?? "GET", ops: body.ops,
      answer: (status, value) => resolve(new Response(value === undefined ? null : JSON.stringify(value), { status })),
      drop: () => reject(new TypeError("network")),
    });
  })) as typeof fetch;

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const next = async (): Promise<Reply> => {
  await settle();
  const call = calls.shift();
  assert.ok(call, "a request was expected");
  return call;
};
const poll = (store: RoutineStore): Promise<void> => (store as unknown as { poll: () => Promise<void> }).poll();
const after = (routine: Routine, ops: Op[]): Routine => {
  const result = applyOps(routine, ops);
  assert.ok(result.ok);
  return result.value;
};
const text = (id: string, value: string): Op => ({ type: "text", id, field: "note", value });

let routine: Routine;
let day: string;
let problems: string[];
let store: RoutineStore;
beforeEach(() => {
  calls = [];
  problems = [];
  day = newId();
  routine = { id: newId(), name: "R", note: "", weeks: [{ id: newId(), note: "", days: [{ id: day, name: "D", note: "", exercises: [] }] }] };
  store = new RoutineStore({ version: 1, routine });
  store.open(() => {}, (message) => problems.push(message));
  store.close(); // stops the timer
  (store as unknown as { onProblem: (message: string) => void }).onProblem = (message) => problems.push(message);
});

test("edits show at once and are sent in order", async () => {
  store.edit(text(day, "one"));
  store.edit(text(routine.id, "two"));
  assert.equal(store.view.note, "two");
  const first = await next();
  assert.equal(calls.length, 0, "one at a time");
  routine = after(routine, first.ops);
  first.answer(200, { version: 2, routine });
  const second = await next();
  routine = after(routine, second.ops);
  second.answer(200, { version: 3, routine });
  await settle();
  assert.equal(store.status, "saved");
  assert.equal(store.view.weeks[0]?.days[0]?.note, "one");
});

test("a late refresh that removes the edited part doesn't lose the next edit", async () => {
  const polling = poll(store);
  const refresh = await next();
  store.edit(text(day, "to a day that is being deleted"));
  store.edit(text(routine.id, "must survive"));
  const first = await next();
  const deleted = after(routine, [{ type: "remove", id: day }]);
  refresh.answer(200, { version: 2, routine: deleted });
  await polling;
  first.answer(409, { error: "The part you edited was deleted.", problems: [] });
  (await next()).answer(200, { version: 2, routine: deleted });
  const second = await next();
  assert.equal(second.method, "POST");
  assert.deepEqual(second.ops, [text(routine.id, "must survive")]);
  second.answer(200, { version: 3, routine: after(deleted, second.ops) });
  await settle();
  assert.equal(store.status, "saved");
  assert.equal(store.view.note, "must survive");
  assert.equal(problems.length, 1);
});

test("an old refresh never replaces something newer", async () => {
  const polling = poll(store);
  const refresh = await next();
  store.edit(text(routine.id, "new"));
  const sent = await next();
  sent.answer(200, { version: 3, routine: after(routine, sent.ops) });
  await settle();
  refresh.answer(200, { version: 2, routine });
  await polling;
  assert.equal(store.view.note, "new");
});

test("a dropped connection keeps the edit and sends it again", async () => {
  store.edit(text(routine.id, "kept"));
  (await next()).drop();
  await settle();
  assert.equal(store.status, "offline");
  assert.equal(store.view.note, "kept");
  assert.ok(store.unsaved);
  store.retryNow();
  const again = await next();
  again.answer(200, { version: 2, routine: after(routine, again.ops) });
  await settle();
  assert.equal(store.status, "saved");
});

test("being signed out keeps the edit", async () => {
  store.edit(text(routine.id, "kept"));
  (await next()).answer(401, { error: "", problems: [] });
  await settle();
  assert.equal(store.status, "signed-out");
  assert.ok(store.unsaved);
});
