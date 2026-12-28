// Keeps one routine in step with the server. Edits show at once, wait in a queue, and are
// sent in order. If the connection drops they stay queued and are tried again.
import type { Saved } from "../shared/api.ts";
import { applyOps, GoneError, MAX_OPS, type Batch, type Op } from "../shared/ops.ts";
import { newId, type Routine } from "../shared/verifier.ts";
import { ApiError, client, errorText } from "./client.ts";
import { forgetQueue, saveQueue, takeQueue } from "./outbox.ts";

export type Status = "saved" | "saving" | "offline" | "signed-out" | "deleted";

const POLL_MS = 5_000;
const NOT_SAVED = "An edit wasn't saved, because someone else changed or deleted the same thing.";

export class RoutineStore {
  status: Status = "saved";
  view: Routine;
  private saved: Saved;
  private queue: Batch[] = [];
  /** False when the browser refused to store the queue, so closing the page would lose it. */
  private stored = true;
  private sending = false;
  /** The edits the server is working on right now. */
  private inFlight: Batch | null = null;
  /** Goes up with every change, so the answer to an older refresh can be recognized and ignored. */
  private generation = 0;
  private retryTimer = 0;
  private retryMs = 2_000;
  private pollTimer = 0;
  private onChange: (() => void) | null = null;
  private readonly onProblem: (message: string) => void;

  constructor(saved: Saved, onProblem: (message: string) => void) {
    this.saved = saved;
    this.view = saved.routine;
    this.onProblem = onProblem;
    this.queue = takeQueue(saved.routine.id);
    if (this.queue.length) {
      this.rebuild();
      void this.send();
    }
  }

  get unsaved(): boolean {
    return this.queue.length > 0;
  }

  /** True when closing the page now would lose an edit. */
  get atRisk(): boolean {
    return this.unsaved && !this.stored;
  }

  open(onChange: () => void): void {
    this.onChange = onChange;
    clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(() => void this.poll(), POLL_MS);
  }

  /** Stops updating the page. Waiting edits are still sent. */
  close(): void {
    this.onChange = null;
    clearInterval(this.pollTimer);
  }

  /** Returns a problem to show, or null when the edit was accepted. */
  edit(...ops: Op[]): string | null {
    if (this.status === "deleted") return "This routine was deleted.";
    if (ops.length > MAX_OPS) return "That is too much in one go.";
    try {
      const result = applyOps(this.view, ops);
      if (!result.ok) return result.problems[0]?.message ?? "That edit isn't valid.";
      this.view = result.value;
    } catch (error) {
      if (error instanceof GoneError) return error.message;
      throw error;
    }
    this.setQueue([...this.queue, { id: newId(), ops }]);
    if (this.status === "saved") this.status = "saving";
    this.onChange?.();
    void this.send();
    return null;
  }

  retryNow(): void {
    this.retryMs = 2_000;
    void this.send();
  }

  /** Fetches the newest copy, but doesn't hold things up when the connection is bad. */
  async refresh(): Promise<void> {
    await Promise.race([this.poll(), new Promise((resolve) => setTimeout(resolve, 2_500))]);
  }

  private setQueue(queue: Batch[]): void {
    this.generation++;
    this.queue = queue;
    this.stored = saveQueue(this.saved.routine.id, queue);
  }

  private async send(): Promise<void> {
    if (this.sending) return;
    clearTimeout(this.retryTimer);
    this.sending = true;
    try {
      while (this.queue[0]) {
        const batch = (this.inFlight = this.queue[0]);
        try {
          const saved = await client.edit(this.saved.routine.id, batch);
          this.finish(batch);
          this.accept(saved);
          this.retryMs = 2_000;
        } catch (error) {
          if (!(await this.recover(error, batch))) return;
        }
      }
    } finally {
      this.inFlight = null;
      this.sending = false;
    }
  }

  /** Returns true when sending can go on with the next edit. */
  private async recover(error: unknown, batch: Batch): Promise<boolean> {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401 || status === 403) return this.pause("signed-out");
    if (status === 404) return this.gone();
    if (status === 0 || status === 429 || status >= 500) return this.pause("offline");
    // The server refused this, so sending it again can't help. A change to many sets is split up,
    // so that only the sets with a conflict are left out.
    const parts = status === 409 ? split(batch) : [];
    this.finish(batch, parts);
    if (parts.length === 0) this.onProblem(status === 409 ? NOT_SAVED : `An edit wasn't saved. ${errorText(error)}`);
    try {
      this.accept(await client.routine(this.saved.routine.id));
      return true;
    } catch (again) {
      const reason = again instanceof ApiError ? again.status : 0;
      if (reason === 404) return this.gone();
      this.rebuild();
      return this.pause(reason === 401 || reason === 403 ? "signed-out" : "offline");
    }
  }

  private pause(status: Status): false {
    this.status = status;
    if (status === "offline") {
      this.retryTimer = window.setTimeout(() => void this.send(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    }
    this.onChange?.();
    return false;
  }

  private gone(): false {
    if (this.queue.length) this.onProblem("An edit wasn't saved, because the routine was deleted.");
    this.setQueue([]);
    forgetQueue(this.saved.routine.id);
    this.status = "deleted";
    this.onChange?.();
    return false;
  }

  /** Takes exactly this batch out of the queue, and puts `parts` in its place. */
  private finish(batch: Batch, parts: Batch[] = []): void {
    this.inFlight = null;
    this.setQueue(this.queue.flatMap((item) => (item === batch ? parts : [item])));
  }

  private accept(saved: Saved): void {
    if (saved.version >= this.saved.version) this.saved = saved;
    this.rebuild();
  }

  /** The page shows the saved routine with the waiting edits on top. */
  private rebuild(): void {
    let view = this.saved.routine;
    const fits = (batch: Batch): boolean => {
      try {
        const result = applyOps(view, batch.ops);
        if (result.ok) view = result.value;
        return result.ok;
      } catch (error) {
        if (error instanceof GoneError) return false;
        throw error;
      }
    };
    let lost = false;
    const queue = this.queue.flatMap((batch) => {
      // The server decides about a batch it already has.
      if (fits(batch) || batch === this.inFlight) return [batch];
      const kept = split(batch).filter(fits);
      if (kept.length < batch.ops.length) lost = true;
      return kept;
    });
    if (queue.length !== this.queue.length || queue.some((batch, index) => batch !== this.queue[index])) this.setQueue(queue);
    if (lost) this.onProblem(NOT_SAVED);
    this.view = view;
    this.status = this.queue.length ? "saving" : "saved";
    this.onChange?.();
  }

  private async poll(): Promise<void> {
    if (document.hidden || this.sending || this.queue.length || this.status === "deleted") return;
    const generation = this.generation;
    let status: Status = "saved";
    let saved: Saved | null = null;
    try {
      saved = await client.changes(this.saved.routine.id, this.saved.version);
    } catch (error) {
      const code = error instanceof ApiError ? error.status : 0;
      status = code === 404 ? "deleted" : code === 401 || code === 403 ? "signed-out" : "offline";
    }
    // Something was edited while this was on its way, so the answer is out of date.
    if (generation !== this.generation) return;
    if (saved) this.accept(saved);
    else if (status !== this.status) {
      this.status = status;
      this.onChange?.();
    }
  }
}

/** A change to several sets as one batch per set. Empty when the batch can't be split. */
function split(batch: Batch): Batch[] {
  if (batch.ops.length < 2 || !batch.ops.every((op) => op.type === "entry")) return [];
  return batch.ops.map((op) => ({ id: newId(), ops: [op] }));
}
