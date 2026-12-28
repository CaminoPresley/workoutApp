// The queue of edits in the browser, against a pretend server with replies held back on purpose.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { applyOps, type Batch, type Op } from "../src/shared/ops.ts";
import { newId, type Day, type Entry, type Routine, type Week } from "../src/shared/verifier.ts";
import * as outbox from "../src/web/outbox.ts";
import { RoutineStore } from "../src/web/store.ts";

type Reply = { url: string; method: string; id: string; ops: Op[]; answer: (status: number, body?: unknown) => void; drop: () => void };
let calls: Reply[] = [];
Object.assign(globalThis, { window: globalThis, document: { hidden: false } });
/** Works like the browser's: the stored keys are the object's own properties. */
const storage = Object.create({
  getItem(key: string) { return Object.hasOwn(this, key) ? (this as Record<string, string>)[key] : null; },
  setItem(key: string, value: string) { (this as Record<string, string>)[key] = value; },
  removeItem(key: string) { delete (this as Record<string, string>)[key]; },
}) as Record<string, string>;
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
globalThis.fetch = ((url: string, init: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Batch) : { id: "", ops: [] };
    calls.push({
      url, method: init.method ?? "GET", id: body.id, ops: body.ops,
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
const text = (id: string, value: string, was = ""): Op => ({ type: "text", id, field: "note", was, value });
const entry = (value: number): Entry => ({ amount: { unit: "reps", value, to: null }, load: { unit: "none", value: 0 }, note: "" });

let routine: Routine;
let day: string;
let problems: string[];
let store: RoutineStore;
beforeEach(() => {
  calls = [];
  problems = [];
  day = newId();
  routine = { id: newId(), name: "R", note: "", weeks: [{ id: newId(), note: "", days: [{ id: day, name: "D", note: "", exercises: [] }] }] };
  for (const key of Object.keys(storage)) delete storage[key];
  store = new RoutineStore({ version: 1, routine, recent: [] }, (message) => problems.push(message));
});

test("edits show at once and are sent in order", async () => {
  store.edit(text(day, "one"));
  store.edit(text(routine.id, "two"));
  assert.equal(store.view.note, "two");
  const first = await next();
  assert.equal(calls.length, 0, "one at a time");
  routine = after(routine, first.ops);
  first.answer(200, { version: 2, routine, recent: [] });
  const second = await next();
  routine = after(routine, second.ops);
  second.answer(200, { version: 3, routine, recent: [] });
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
  const deleted = after(routine, [{ type: "remove", id: day, kind: "day", was: (routine.weeks[0] as Week).days[0] as Day }]);
  refresh.answer(200, { version: 2, routine: deleted, recent: [] });
  await polling;
  assert.equal(store.view.weeks[0]?.days.length, 1, "a refresh from before the edit is ignored");
  first.answer(409, { error: "The part you edited was deleted.", problems: [] });
  (await next()).answer(200, { version: 2, routine: deleted, recent: [] });
  const second = await next();
  assert.equal(second.method, "POST");
  assert.deepEqual(second.ops, [text(routine.id, "must survive")]);
  second.answer(200, { version: 3, routine: after(deleted, second.ops), recent: [] });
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
  sent.answer(200, { version: 3, routine: after(routine, sent.ops), recent: [] });
  await settle();
  refresh.answer(200, { version: 2, routine, recent: [] });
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
  again.answer(200, { version: 2, routine: after(routine, again.ops), recent: [] });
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

test("a refresh from before an edit can't claim that everything is saved", async () => {
  const polling = poll(store);
  const refresh = await next();
  store.edit(text(day, "waiting"));
  (await next()).drop();
  await settle();
  refresh.answer(204);
  await polling;
  assert.equal(store.status, "offline");
  store.retryNow();
  (await next()).answer(404, { error: "", problems: [] });
  await settle();
  assert.equal(store.status, "deleted");
  assert.equal(problems.length, 1);
  assert.deepEqual(Object.keys(storage), []);
});

test("waiting edits survive a reload, and a retry keeps its id", async () => {
  store.edit(text(routine.id, "kept"));
  const lost = await next();
  lost.answer(401, { error: "", problems: [] });
  await settle();
  assert.equal(store.atRisk, false);
  const again = new RoutineStore({ version: 1, routine, recent: [] }, (message) => problems.push(message));
  assert.equal(again.view.note, "kept");
  const sent = await next();
  assert.deepEqual([sent.id, sent.ops], [lost.id, lost.ops]);
  sent.answer(200, { version: 2, routine: after(routine, sent.ops), recent: [] });
  await settle();
  assert.equal(again.status, "saved");
  assert.deepEqual(Object.keys(storage), []);
});

test("damaged or hostile stored edits are ignored", async () => {
  const id = newId();
  storage[`queue:${routine.id}:a`] = "{";
  storage[`queue:${routine.id}:b`] = JSON.stringify([null, { id, ops: [{ type: "text", id: routine.id, field: "__proto__", was: "", value: "x" }] }, { id: "x", ops: [text(routine.id, "x")] }]);
  const again = new RoutineStore({ version: 1, routine, recent: [] }, (message) => problems.push(message));
  await settle();
  assert.equal(again.unsaved, false);
  assert.equal(calls.length, 0);
});

test("changing many sets still changes the rest when one was deleted", async () => {
  const sets = [1, 2, 3].map((n) => ({ id: newId(), note: "", entries: [entry(n), entry(n)] as [Entry, Entry] }));
  const [first, second, third] = sets;
  assert.ok(first && second && third);
  routine = after(routine, [{ type: "insert", parentId: day, before: null, kind: "exercise", node: { id: newId(), name: "E", note: "", sets } }]);
  store = new RoutineStore({ version: 2, routine, recent: [] }, (message) => problems.push(message));
  store.edit(...sets.map((set, index): Op => ({ type: "entry", id: set.id, person: 0, was: entry(index + 1), entry: entry(9) })));
  const all = await next();
  const deleted = after(routine, [{ type: "remove", id: second.id, kind: "set", was: second }]);
  all.answer(409, { error: "", problems: [] });
  (await next()).answer(200, { version: 3, routine: deleted, recent: [] });
  let server = deleted;
  for (const [index, set] of sets.entries()) {
    const part = await next();
    assert.deepEqual(part.ops.map((op) => op.type === "entry" && op.id), [set.id]);
    if (set === second) {
      part.answer(409, { error: "", problems: [] });
      (await next()).answer(200, { version: 3 + index, routine: server, recent: [] });
      continue;
    }
    server = after(server, part.ops);
    part.answer(200, { version: 4 + index, routine: server, recent: [] });
  }
  await settle();
  assert.equal(store.status, "saved");
  assert.deepEqual(store.view.weeks[0]?.days[0]?.exercises[0]?.sets.map((set) => set.entries[0].amount.value), [9, 9]);
  assert.equal(problems.length, 1);
});

test("another tab opening the routine never removes the only stored copy", async () => {
  store.edit(text(routine.id, "kept"));
  (await next()).answer(401, { error: "", problems: [] });
  await settle();
  // The same edits, as if another tab had stored them.
  const [key] = Object.keys(storage);
  assert.ok(key);
  storage[`queue:${routine.id}:othertab`] = storage[key] as string;
  delete storage[key];
  const again = new RoutineStore({ version: 1, routine, recent: [] }, (message) => problems.push(message));
  assert.ok(again.unsaved);
  assert.equal(Object.keys(storage).length, 1);
  assert.match(Object.values(storage)[0] ?? "", /kept/);
});

test("when the browser can't store edits, the old copy stays and leaving is flagged as a risk", async () => {
  const other = `queue:${routine.id}:othertab`;
  storage[other] = JSON.stringify([{ id: newId(), ops: [text(routine.id, "kept")] }]);
  const proto = Object.getPrototypeOf(storage) as { setItem: unknown };
  const real = proto.setItem;
  proto.setItem = () => { throw new Error("full"); };
  try {
    const again = new RoutineStore({ version: 1, routine, recent: [] }, (message) => problems.push(message));
    assert.ok(storage[other]);
    assert.ok(again.atRisk);
  } finally {
    proto.setItem = real;
  }
});

test("an edit that may already be saved is retried under its own id, even when it no longer fits", async () => {
  const batch = { id: newId(), ops: [text(routine.id, "mine"), text(day, "mine")] };
  storage[`queue:${routine.id}:a`] = JSON.stringify([batch]);
  const theirs = after(routine, [text(routine.id, "theirs")]);
  const again = new RoutineStore({ version: 3, routine: theirs, recent: [] }, (message) => problems.push(message));
  const sent = await next();
  assert.equal(sent.id, batch.id);
  sent.answer(200, { version: 3, routine: theirs, recent: [] });
  await settle();
  assert.equal(again.status, "saved");
  assert.equal(again.view.note, "theirs");
  assert.deepEqual(problems, []);
});

test("a waiting change that only partly fits still shows, so the next edit starts from the right number", async () => {
  const sets = [1, 2].map((n) => ({ id: newId(), note: "", entries: [entry(8), entry(n)] as [Entry, Entry] }));
  const [first, second] = sets;
  assert.ok(first && second);
  const change = (id: string, was: number, to: number): Op => ({ type: "entry", id, person: 0, was: entry(was), entry: entry(to) });
  routine = after(routine, [{ type: "insert", parentId: day, before: null, kind: "exercise", node: { id: newId(), name: "E", note: "", sets } }]);
  storage[`queue:${routine.id}:a`] = JSON.stringify([{ id: newId(), ops: [change(first.id, 8, 11), change(second.id, 8, 11)] }]);
  let server = after(routine, [change(second.id, 8, 12)]);
  let version = 3;
  const again = new RoutineStore({ version, routine: server, recent: [] }, (message) => problems.push(message));
  const reps = () => again.view.weeks[0]?.days[0]?.exercises[0]?.sets.map((set) => set.entries[0].amount.value);
  const batch = await next();
  assert.deepEqual(reps(), [11, 12]);
  assert.equal(again.edit(change(first.id, 11, 14)), null);
  // From here on, a server that does what the real one does.
  for (let call: Reply | undefined = batch; call; await settle(), call = calls.shift()) {
    if (call.method === "GET") { call.answer(200, { version, routine: server, recent: [] }); continue; }
    try {
      server = after(server, call.ops);
      call.answer(200, { version: ++version, routine: server, recent: [] });
    } catch {
      call.answer(409, { error: "", problems: [] });
    }
  }
  assert.deepEqual(reps(), [14, 12]);
  assert.equal(again.status, "saved");
  assert.equal(problems.length, 1);
});

test("a waiting edit that already arrived isn't shown over what came after it", async () => {
  const batch = { id: newId(), ops: [text(routine.id, "mine"), text(day, "mine")] };
  storage[`queue:${routine.id}:a`] = JSON.stringify([batch]);
  // It arrived, only the reply got lost. Then the other person put the first note back.
  const server = after(after(routine, batch.ops), [text(routine.id, "", "mine")]);
  const again = new RoutineStore({ version: 3, routine: server, recent: [newId(), batch.id] }, (message) => problems.push(message));
  assert.equal(again.view.note, "");
  assert.equal(again.edit(text(routine.id, "newer")), null);
  const sent = await next();
  assert.deepEqual(sent.ops, [text(routine.id, "newer")]);
  sent.answer(200, { version: 4, routine: after(server, sent.ops), recent: [sent.id, batch.id] });
  await settle();
  assert.equal(again.status, "saved");
  assert.equal(again.view.note, "newer");
  assert.deepEqual(problems, []);
  assert.deepEqual(Object.keys(storage), []);
});

test("tabs importing the same text share its id, and a finished import only forgets its own", async () => {
  // Loading the file again under another address gives a second tab with its own memory.
  const address = "../src/web/outbox.ts?other-tab";
  const other = (await import(address)) as typeof outbox;
  const id = await outbox.importId("text");
  assert.equal(await outbox.importId("text"), id);
  assert.equal(await other.importId("text"), id);
  assert.notEqual(await other.importId("something else"), id);
  await other.importDone("text", id);
  const second = await other.importId("text");
  assert.notEqual(second, id, "the first import is finished");
  await outbox.importDone("text", id);
  assert.equal(await outbox.importId("text"), second, "a late reply leaves the newer id alone");
});

test("an import keeps its id when the browser can't store it", async () => {
  const proto = Object.getPrototypeOf(storage) as { setItem: unknown };
  const real = proto.setItem;
  proto.setItem = () => { throw new Error("full"); };
  try {
    const id = await outbox.importId("not stored");
    assert.equal(await outbox.importId("not stored"), id);
    await outbox.importDone("not stored", id);
    assert.notEqual(await outbox.importId("not stored"), id);
  } finally {
    proto.setItem = real;
  }
});
