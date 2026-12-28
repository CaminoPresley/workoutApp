import type { Saved, State } from "../shared/api.ts";
import { isId } from "../shared/verifier.ts";
import { ApiError, client, errorText } from "./client.ts";
import { button, draw, h, toast } from "./dom.ts";
import { forgetQueue, routinesWithEdits } from "./outbox.ts";
import { docsPage, homePage, importPage, welcomePage } from "./pages.ts";
import { routinePage } from "./routine-page.ts";
import { RoutineStore } from "./store.ts";

const main = document.getElementById("main") as HTMLElement;
/** Routines opened in this visit. Kept so edits that are still waiting aren't lost. */
const stores = new Map<string, RoutineStore>();
let people: State["people"] = null;
let open: RoutineStore | null = null;
let visit = 0;

/** The store for a routine that was just loaded, unless one with waiting edits appeared meanwhile. */
function keep(saved: Saved): RoutineStore {
  const existing = stores.get(saved.routine.id);
  if (existing?.unsaved) return existing;
  const store = new RoutineStore(saved, toast);
  stores.set(saved.routine.id, store);
  return store;
}

/** Sends edits left over from an earlier visit, whichever page is open. */
async function sendLeftovers(): Promise<void> {
  for (const id of routinesWithEdits()) {
    if (stores.get(id)?.unsaved) continue;
    try {
      const saved = await client.routine(id);
      if (routinesWithEdits().includes(id)) keep(saved);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) return;
      forgetQueue(id);
      toast("An edit wasn't saved, because the routine was deleted.");
    }
  }
}

async function route(): Promise<void> {
  const current = ++visit;
  const isCurrent = (): boolean => current === visit;
  open?.close();
  open = null;
  for (const dialog of document.querySelectorAll("dialog")) dialog.close();
  const [, page = "", id = ""] = location.hash.split("/");
  try {
    // The names can change on the other person's phone, and the file check depends on them.
    if (!people || page !== "r") {
      const state = await client.state();
      if (!isCurrent()) return;
      people = state.people;
      if (!state.people) return welcomePage(main, () => void route());
      if (page === "") {
        document.title = "Workouts";
        homePage(main, { ...state, people: state.people }, () => void route());
        return window.scrollTo(0, 0);
      }
    }
    if (!people) return;
    if (page === "import") importPage(main, people);
    else if (page === "docs") await docsPage(main, people, isCurrent);
    else if (page === "r" && isId(id)) {
      let store = stores.get(id);
      if (!store?.unsaved) {
        const saved = await client.routine(id);
        if (!isCurrent()) return;
        store = keep(saved);
      }
      open = store;
      document.title = store.view.name;
      routinePage(main, store, people);
    } else {
      location.replace("#/");
      return;
    }
    if (isCurrent()) window.scrollTo(0, 0);
  } catch (error) {
    if (!isCurrent()) return;
    const missing = error instanceof ApiError && error.status === 404;
    draw(main, h("section", { class: "empty" },
      h("h1", {}, missing ? "This routine doesn't exist" : "The page didn't load"),
      h("p", {}, missing ? "It may have been deleted." : errorText(error)),
      h("div", { class: "actions" }, button("Try again", () => (error instanceof ApiError && error.status === 401 ? location.reload() : void route()), { class: "primary" }), h("a", { class: "button", href: "#/" }, "Your routines"))));
  }
}

window.addEventListener("hashchange", () => void route());
window.addEventListener("online", () => { void sendLeftovers(); for (const store of stores.values()) if (store.unsaved) store.retryNow(); });
window.addEventListener("beforeunload", (event) => {
  if ([...stores.values()].some((store) => store.atRisk)) event.preventDefault();
});
void route().then(sendLeftovers);
