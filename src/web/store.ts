// Keeps one routine in step with the server. Edits show at once, wait in a queue, and are
// sent in order. If the connection drops they stay queued and are tried again.
import type { Saved } from "../shared/api.ts";
import { applyOps, GoneError, MAX_OPS, type Op } from "../shared/ops.ts";
import type { Routine } from "../shared/verifier.ts";
import { ApiError, client, errorText } from "./client.ts";

export type Status = "saved" | "saving" | "offline" | "signed-out" | "deleted";

const POLL_MS = 5_000;

export class RoutineStore {
  status: Status = "saved";
  view: Routine;
  private saved: Saved;
  private queue: Op[][] = [];
  private sending = false;
  /** The edit the server is working on right now. */
  private inFlight: Op[] | null = null;
  private retryTimer = 0;
  private retryMs = 2_000;
  private pollTimer = 0;
  private onChange: (() => void) | null = null;
  private onProblem: ((message: string) => void) | null = null;

  constructor(saved: Saved) {
    this.saved = saved;
    this.view = saved.routine;
  }

  get unsaved(): boolean {
    return this.queue.length > 0;
  }

  open(onChange: () => void, onProblem: (message: string) => void): void {
    this.onChange = onChange;
    this.onProblem = onProblem;
    clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(() => void this.poll(), POLL_MS);
  }

  /** Stops updating the page. Queued edits are still sent. */
  close(): void {
    this.onChange = null;
    this.onProblem = null;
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
    this.queue.push(ops);
    if (this.status === "saved") this.status = "saving";
    this.onChange?.();
    void this.send();
    return null;
  }

  retryNow(): void {
    this.retryMs = 2_000;
    void this.send();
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
  private async recover(error: unknown, batch: Op[]): Promise<boolean> {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401 || status === 403) return this.pause("signed-out");
    if (status === 404) return this.gone();
    if (status === 0 || status === 429 || status >= 500) return this.pause("offline");
    // The server refused this edit, so trying it again can't help.
    this.finish(batch);
    this.onProblem?.(`An edit wasn't saved. ${errorText(error)}`);
    try {
      this.accept(await client.routine(this.saved.routine.id));
      return true;
    } catch (again) {
      if (again instanceof ApiError && again.status === 404) return this.gone();
      this.rebuild();
      return this.pause("offline");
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
    this.queue = [];
    this.status = "deleted";
    this.onChange?.();
    return false;
  }

  /** Removes exactly this edit. The queue may have changed while the server was working. */
  private finish(batch: Op[]): void {
    this.inFlight = null;
    this.queue = this.queue.filter((item) => item !== batch);
  }

  private accept(saved: Saved): void {
    if (saved.version >= this.saved.version) this.saved = saved;
    this.rebuild();
  }

  /** The page shows the saved routine with the waiting edits on top. */
  private rebuild(): void {
    let view = this.saved.routine;
    const before = this.queue.length;
    this.queue = this.queue.filter((ops) => {
      try {
        const result = applyOps(view, ops);
        if (result.ok) {
          view = result.value;
          return true;
        }
      } catch (error) {
        if (!(error instanceof GoneError)) throw error;
      }
      // The server decides about an edit it already has.
      return ops === this.inFlight;
    });
    if (this.queue.length < before) this.onProblem?.("An edit wasn't saved because that part was changed or deleted.");
    this.view = view;
    this.status = this.queue.length ? "saving" : "saved";
    this.onChange?.();
  }

  private async poll(): Promise<void> {
    if (document.hidden || this.sending || this.queue.length || this.status === "deleted") return;
    try {
      const saved = await client.changes(this.saved.routine.id, this.saved.version);
      if (saved) this.accept(saved);
      else if (this.status !== "saved") {
        this.status = "saved";
        this.onChange?.();
      }
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      const next: Status = status === 404 ? "deleted" : status === 401 || status === 403 ? "signed-out" : "offline";
      if (!this.queue.length && next !== this.status) {
        this.status = next;
        this.onChange?.();
      }
    }
  }
}
