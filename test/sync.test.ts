// Two phones making random edits over a bad connection, sometimes reloading the page, against a server that follows the same
// rules as the real one. Whatever happens, both must end up showing what the server has, every
// edit must either reach the server exactly once or be reported to the person who made it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Saved } from "../src/shared/api.ts";
import { applyOps, cloneNode, GoneError, type Batch, type Op } from "../src/shared/ops.ts";
import { newId, type Entry, type Exercise, type Routine } from "../src/shared/verifier.ts";
import { RoutineStore } from "../src/web/store.ts";

const ROUNDS = 150;
const EDITS = 25;

/** A repeatable source of chance, so a failure can be run again from its seed. */
function chance(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

const entry = (value: number, lb = 0, note = ""): Entry => ({ amount: { unit: "reps", value, to: null }, load: lb ? { unit: "lb", value: lb } : { unit: "none", value: 0 }, note });
const exercise = (): Exercise => ({ id: newId(), name: "E", note: "", sets: [1, 2, 3].map((n) => ({ id: newId(), note: "", entries: [entry(n), entry(n)] })) });
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

class Server {
  version = 1;
  edits = 0;
  routine: Routine;
  readonly applied = new Set<string>();
  constructor(routine: Routine) {
    this.routine = routine;
  }
  get saved(): Saved {
    return { version: this.version, routine: this.routine, recent: [...this.applied] };
  }
  handle(url: string, init: RequestInit): Response {
    const reply = (status: number, body?: unknown): Response => new Response(body === undefined ? null : JSON.stringify(body), { status });
    if (init.method === "GET") return url.endsWith(`since=${this.version}`) ? reply(204) : reply(200, this.saved);
    const batch = JSON.parse(init.body as string) as Batch;
    if (this.applied.has(batch.id)) return reply(200, this.saved);
    try {
      const result = applyOps(this.routine, batch.ops);
      if (!result.ok) return reply(400, { error: "invalid", problems: result.problems });
      this.routine = result.value;
      this.edits += batch.ops.length;
      this.applied.add(batch.id);
      this.version++;
      return reply(200, this.saved);
    } catch (error) {
      assert.ok(error instanceof GoneError);
      return reply(409, { error: "conflict", problems: [] });
    }
  }
}

function randomEdit(view: Routine, pick: (below: number) => number): Op[] {
  const exercises = view.weeks[0]?.days[0]?.exercises ?? [];
  const day = view.weeks[0]?.days[0]?.id ?? "";
  const target = exercises[pick(Math.max(1, exercises.length))];
  if (!target || pick(12) === 0) return [{ type: "insert", parentId: day, before: target?.id ?? null, kind: "exercise", node: exercise() }];
  const set = target.sets[pick(Math.max(1, target.sets.length))];
  const person = pick(2) as 0 | 1;
  const change = (was: Entry): Entry => (pick(6) === 0 ? { ...entry(1), amount: { unit: "skip", value: 0, to: null }, note: was.note } : pick(3) === 0 ? { ...was, note: `n${pick(99)}` } : entry(1 + pick(30), pick(2) * 5 * (1 + pick(40)), was.note));
  switch (pick(9)) {
    case 0: return [{ type: "text", id: target.id, field: "note", was: target.note, value: `note ${pick(99)}` }];
    case 1: return [{ type: "text", id: view.id, field: "name", was: view.name, value: `name ${pick(99)}` }];
    case 2: return [{ type: "remove", id: target.id, kind: "exercise", was: target }];
    case 3: return [{ type: "move", id: target.id, before: exercises[pick(exercises.length)]?.id ?? null }];
    case 4: return [{ type: "insert", parentId: day, before: null, kind: "exercise", node: cloneNode(target) }];
    case 5: return target.sets.map((item) => { const was = item.entries[person]; return { type: "entry", id: item.id, person, was, entry: { ...entry(5, 50), note: was.note } }; });
    default: return set ? [{ type: "entry", id: set.id, person, was: set.entries[person], entry: change(set.entries[person]) }] : [];
  }
}

test("two phones always end up the same as the server", async () => {
  const kept = Object.create({ getItem: (key: string) => kept[key] ?? null, setItem: () => {}, removeItem: () => {} }) as Record<string, string>;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: kept });
  Object.assign(globalThis, { window: globalThis, document: { hidden: false } });
  let conflicts = 0;
  for (let seed = 1; seed <= ROUNDS; seed++) {
    const pick = chance(seed);
    const routine: Routine = { id: newId(), name: "R", note: "", weeks: [{ id: newId(), note: "", days: [{ id: newId(), name: "D", note: "", exercises: [exercise(), exercise()] }] }] };
    const server = new Server(routine);
    let quality = 3;
    let waiting: { post: string; run: () => void; arrive: () => void }[] = [];
    globalThis.fetch = ((url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
      const fate = pick(quality);
      const post = typeof init.body === "string" ? (JSON.parse(init.body) as Batch).id : "";
      waiting.push({ post, arrive: () => void server.handle(url, init), run: () => {
        // The request is lost, or it arrives and only the answer is lost, or all goes well.
        if (quality > 1 && fate === 0) return reject(new TypeError("request lost"));
        const response = server.handle(url, init);
        if (quality > 1 && fate === 1 && pick(2) === 0) return reject(new TypeError("answer lost"));
        resolve(response);
      } });
    })) as typeof fetch;
    const deliver = async (): Promise<void> => {
      waiting.splice(pick(waiting.length), 1)[0]?.run();
      await settle();
    };

    let made = 0;
    const told = [0, 0];
    const open = (n: number, saved: Saved): RoutineStore => new RoutineStore(saved, () => void (told[n] = (told[n] ?? 0) + 1));
    const phones = [0, 1].map((n) => open(n, server.saved));
    const poll = (store: RoutineStore): void => void (store as unknown as { poll: () => Promise<void> }).poll();
    /** The page closes with a request on its way, which may still arrive, and opens again. */
    const reload = (n: number): void => {
      const old = phones[n] as unknown as { queue: Batch[]; retryTimer: number };
      const queue = old.queue;
      const mine = waiting.filter((item) => queue.some((batch) => batch.id === item.post));
      waiting = waiting.filter((item) => !mine.includes(item));
      for (const item of mine) if (pick(2) === 0) item.arrive();
      old.queue = [];
      clearTimeout(old.retryTimer);
      const key = `queue:${routine.id}:before`;
      kept[key] = JSON.stringify(queue);
      phones[n] = open(n, server.saved);
      delete kept[key];
      for (const op of queue.filter((batch) => server.applied.has(batch.id))) assert.ok(!(phones[n] as unknown as { queue: Batch[] }).queue.some((batch) => batch.id === op.id), `seed ${seed}: a saved edit is still waiting`);
    };
    for (let i = 0; i < EDITS; i++) {
      if (pick(8) === 0) reload(pick(2));
      const phone = phones[pick(2)] as RoutineStore;
      const ops = randomEdit(phone.view, pick);
      // What the phone shows is always something it can edit without a complaint.
      if (ops.length) assert.equal(phone.edit(...ops), null, `seed ${seed}: ${JSON.stringify(ops)}`);
      made += ops.length;
      while (waiting.length && pick(3) !== 0) await deliver();
      if (pick(3) === 0) phones.forEach(poll);
      if (pick(3) === 0) phones.forEach((store) => store.retryNow());
    }

    // The connection gets good again.
    quality = 1;
    for (let i = 0; i < 2000 && (waiting.length || phones.some((store) => store.unsaved)); i++) {
      if (waiting.length) await deliver();
      else { phones.forEach((store) => store.retryNow()); await settle(); }
    }
    phones.forEach(poll);
    while (waiting.length) await deliver();
    for (const [n, store] of phones.entries()) {
      assert.equal(store.unsaved, false, `seed ${seed}: phone ${n} still has edits waiting`);
      assert.equal(store.status, "saved", `seed ${seed}`);
      assert.deepEqual(store.view, server.routine, `seed ${seed}: phone ${n} shows something else`);
      clearTimeout((store as unknown as { retryTimer: number }).retryTimer);
    }
    const reported = (told[0] ?? 0) + (told[1] ?? 0);
    assert.equal(server.edits + reported, made, `seed ${seed}: an edit got lost, or was saved twice`);
    conflicts += reported;
  }
  assert.ok(conflicts > 50, `only ${conflicts} conflicts, so this didn't test much`);
});
