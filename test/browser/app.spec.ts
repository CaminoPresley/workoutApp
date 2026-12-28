import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const HOSTILE = `<img src=x onerror="document.title='owned'"><script>document.title='owned'</script>`;
const PEOPLE = ["Alex", "Sam"] as const;
const docs = readFileSync("docs/ROUTINE_FORMAT.md", "utf8");
const example = ((/```md\n([\s\S]*?)```/.exec(docs) as RegExpExecArray)[1] as string).replaceAll("Person 1", PEOPLE[0]).replaceAll("Person 2", PEOPLE[1]);

/** Anything the browser blocks or the page throws fails the test. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED|401/.test(message.text())) errors.push(message.text());
  });
  return errors;
}

async function start(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Routines" })).toBeVisible();
}

async function upload(page: Page, text: string): Promise<void> {
  await page.getByRole("link", { name: "Upload a .md file" }).click();
  await page.locator("#file").setInputFiles({ name: "routine.md", mimeType: "text/markdown", buffer: Buffer.from(text) });
}

async function importRoutine(page: Page, name: string, text = example): Promise<void> {
  await start(page);
  await upload(page, text.replace("Push Pull Legs", () => name));
  await page.getByRole("button", { name: "Create routine" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

const saved = (page: Page) => expect(page.getByRole("status").first()).toHaveText("Saved");
const cell = (page: Page, exercise: string, set: number, person: string) =>
  page.getByRole("region", { name: exercise }).getByRole("button", { name: new RegExp(`^Set ${set}, ${person}:`) });
const fits = async (page: Page): Promise<void> =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

test("upload, edit, reload, download", async ({ page }, info) => {
  const errors = watch(page);
  const name = `Upload ${info.project.name}`;
  await importRoutine(page, name);
  await expect(cell(page, "Bench Press", 1, "Sam")).toContainText("8 reps");
  await expect(cell(page, "Bench Press", 1, "Sam")).toContainText("95 lb");
  await expect(cell(page, "Bench Press", 1, "Sam")).toContainText("Use a spotter");

  await cell(page, "Bench Press", 1, "Alex").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("5");
  await page.getByRole("button", { name: "More load" }).click();
  await page.getByRole("radio", { name: "This and later" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Bench Press", 2, "Alex")).toContainText("5 reps");
  await expect(cell(page, "Bench Press", 2, "Alex")).toContainText("140 lb");
  await expect(cell(page, "Bench Press", 2, "Sam")).toContainText("100 lb");
  await saved(page);

  await page.reload();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("140 lb");
  await page.getByRole("button", { name: "Legs", exact: true }).click();
  await expect(cell(page, "Leg Extension", 2, "Sam")).toContainText("Skip");
  await expect(cell(page, "Leg Extension", 1, "Alex")).toContainText("notch 7");
  await fits(page);

  await page.getByRole("button", { name: "Options for this routine" }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download as .md" }).click();
  const file = readFileSync(await (await downloading).path(), "utf8");
  expect(file).toContain("| 2 | Alex | 5 reps | 140 lb |");

  await page.getByRole("link", { name: "Back to your routines" }).click();
  await upload(page, file);
  await expect(page.getByText("This file is good.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a file with mistakes lists them and saves nothing", async ({ page }) => {
  await start(page);
  await upload(page, example.replace("Push Pull Legs", "Broken file").replace("| 8 reps | 135 lb |", "|  | 135 lb |").replace("| 1 | Sam | 12 reps | notch 5 |\n", ""));
  await expect(page.getByRole("heading", { name: "2 problems to fix" })).toBeVisible();
  await expect(page.getByText(/Set 1, Alex: the amount is missing/)).toBeVisible();
  await expect(page.getByText(/there is no row for Sam/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Create routine" })).toHaveCount(0);
  await page.locator("#file").setInputFiles({ name: "photo.md", mimeType: "text/markdown", buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]) });
  await expect(page.getByText(/isn't a text file/)).toBeVisible();
  await page.getByRole("link", { name: "Back to your routines" }).click();
  await expect(page.getByRole("heading", { name: "Routines" })).toBeVisible();
  await expect(page.getByText("Broken file")).toHaveCount(0);
});

test("build a routine by hand", async ({ page }, info) => {
  const errors = watch(page);
  await start(page);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(`By hand ${info.project.name}`);
  await page.getByRole("button", { name: "Create routine" }).click();
  await page.getByRole("button", { name: "Add a day" }).last().click();
  await page.getByRole("textbox", { name: "Name, such as" }).fill("Monday");
  await page.getByRole("button", { name: "Add day" }).click();
  await page.getByRole("button", { name: "Add exercise" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Squat");
  await page.getByRole("textbox", { name: "Sets" }).fill("2");
  await page.getByRole("dialog").getByRole("button", { name: "Add exercise" }).click();
  await expect(cell(page, "Squat", 2, "Sam")).toContainText("10 reps");

  await cell(page, "Squat", 1, "Sam").click();
  await page.getByRole("radio", { name: "Seconds" }).check();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("30");
  await page.getByRole("radio", { name: "Inches" }).check();
  await page.getByRole("textbox", { name: "Load", exact: true }).fill("abc");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Enter the load as a number");
  await page.getByRole("textbox", { name: "Load", exact: true }).fill("4,5");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Squat", 1, "Sam")).toContainText("30 sec");
  await expect(cell(page, "Squat", 1, "Sam")).toContainText("4.5 in");

  await page.getByRole("button", { name: "Add set" }).click();
  await expect(cell(page, "Squat", 3, "Alex")).toBeVisible();
  await page.getByRole("button", { name: "Options for set 3" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(cell(page, "Squat", 3, "Alex")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cell(page, "Squat", 3, "Alex")).toBeVisible();

  await page.getByRole("button", { name: "Options for this routine" }).click();
  await page.getByRole("button", { name: "Add a week" }).click();
  await page.getByRole("button", { name: "Copy week 1" }).click();
  await expect(page.getByRole("button", { name: "Week 2", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(cell(page, "Squat", 1, "Sam")).toContainText("30 sec");
  await saved(page);

  await page.getByRole("button", { name: "Options for this routine" }).click();
  await page.getByRole("button", { name: "Delete routine" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete routine" }).click();
  await expect(page.getByRole("heading", { name: "Routines" })).toBeVisible();
  await expect(page.getByText(`By hand ${info.project.name}`)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("text that looks like code is only ever text", async ({ page }) => {
  const errors = watch(page);
  const hostile = HOSTILE.slice(0, 80);
  await importRoutine(page, hostile, example.replace("Bench Press", () => hostile).replace("Use a spotter", () => HOSTILE).replace("Pause at the bottom.", () => HOSTILE));
  await expect(page.getByRole("heading", { level: 2, name: hostile })).toBeVisible();
  await expect(page.locator("main img, main script")).toHaveCount(0);
  await expect(page).toHaveTitle(hostile);
  await fits(page);
  await page.getByRole("link", { name: "Back to your routines" }).click();
  await expect(page.getByText(hostile).first()).toBeVisible();
  await expect(page.locator("main img, main script")).toHaveCount(0);
  await expect(page).toHaveTitle("Workouts");
  expect(errors).toEqual([]);
});

test("the browser itself blocks injected code", async ({ page }) => {
  await start(page);
  const outcome = await page.evaluate(() => {
    const tryIt = (run: () => void): string => { try { run(); return "ran"; } catch { return "blocked"; } };
    return [tryIt(() => { document.createElement("div").innerHTML = "<b>x</b>"; }), tryIt(() => { document.createElement("script").text = "1"; })];
  });
  expect(outcome).toEqual(["blocked", "blocked"]);
});

test("two people editing at once keep both changes", async ({ page, context }, info) => {
  await importRoutine(page, `Together ${info.project.name}`);
  const other = await context.newPage();
  await other.goto(page.url());
  const change = async (on: Page, person: string, reps: string): Promise<void> => {
    await cell(on, "Bench Press", 1, person).click();
    await on.getByRole("textbox", { name: "Amount", exact: true }).fill(reps);
    await on.getByRole("button", { name: "Save", exact: true }).click();
  };
  await Promise.all([change(page, "Alex", "3"), change(other, "Sam", "4")]);
  for (const view of [page, other]) {
    await expect(cell(view, "Bench Press", 1, "Alex")).toContainText("3 reps", { timeout: 12_000 });
    await expect(cell(view, "Bench Press", 1, "Sam")).toContainText("4 reps", { timeout: 12_000 });
  }
});

test("edits made offline are sent when the connection is back", async ({ page, context }, info) => {
  await importRoutine(page, `Offline ${info.project.name}`);
  await context.setOffline(true);
  await cell(page, "Bench Press", 1, "Alex").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("7");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Your edits are kept on this device");
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("7 reps");
  await context.setOffline(false);
  await saved(page);
  await page.reload();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("7 reps");
});

test("the docs open and download with both names", async ({ page }) => {
  await start(page);
  await page.getByRole("link", { name: "Read them here" }).click();
  await expect(page.getByRole("heading", { name: "Writing a workout routine file" })).toBeVisible();
  await expect(page.getByText("Every set needs one row for Alex and one row for Sam.")).toBeVisible();
  await fits(page);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download docs" }).click();
  expect((await downloading).suggestedFilename()).toBe("workout-docs.zip");
});

test("the same set open on two phones: different parts merge, the same part asks first", async ({ page, context }, info) => {
  await importRoutine(page, `Conflict ${info.project.name}`);
  const other = await context.newPage();
  await other.goto(page.url());
  await cell(page, "Bench Press", 1, "Alex").click();
  await cell(other, "Bench Press", 1, "Alex").click();
  await other.getByRole("textbox", { name: "Load", exact: true }).fill("155");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await saved(other);
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("155 lb", { timeout: 12_000 });

  await page.getByRole("textbox", { name: "Note for Alex" }).fill("felt easy");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("155 lb");
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("felt easy");
  await saved(page);

  await expect(cell(other, "Bench Press", 1, "Alex")).toContainText("felt easy", { timeout: 12_000 });
  await cell(page, "Bench Press", 1, "Alex").click();
  await cell(other, "Bench Press", 1, "Alex").click();
  await other.getByRole("textbox", { name: "Load", exact: true }).fill("160");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("160 lb", { timeout: 12_000 });
  await page.getByRole("textbox", { name: "Load", exact: true }).fill("170");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now 8 reps, 160 lb");
  await expect(page.getByRole("textbox", { name: "Load", exact: true })).toHaveValue("170");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("170 lb");
  await saved(page);
});

test("an expired login keeps the edit through the reload", async ({ page }, info) => {
  await importRoutine(page, `Signed out ${info.project.name}`);
  await page.route("**/ops", (route) => route.fulfill({ status: 401, json: { error: "x", problems: [] } }));
  await cell(page, "Bench Press", 1, "Alex").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("11");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("You're signed out");
  await page.unroute("**/ops");
  // A home page visit sends it too, not only the routine's own page.
  await page.goto("/");
  await page.reload();
  await page.getByRole("link", { name: `Signed out ${info.project.name}` }).click();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("11 reps");
  await saved(page);
});

test("a preview goes away when the pasted text changes", async ({ page }) => {
  await start(page);
  await page.getByRole("link", { name: "Upload a .md file" }).click();
  await page.getByText("Paste the text instead").click();
  await page.getByLabel("Routine text").fill(example);
  await page.getByRole("button", { name: "Check it" }).click();
  await expect(page.getByRole("button", { name: "Create routine" })).toBeVisible();
  await page.getByLabel("Routine text").press("End");
  await page.getByLabel("Routine text").pressSequentially("x");
  await expect(page.getByRole("button", { name: "Create routine" })).toHaveCount(0);
});

test("small phones, focus and the undo message", async ({ page }, info) => {
  test.skip(info.project.name !== "phone");
  await page.setViewportSize({ width: 320, height: 640 });
  await importRoutine(page, "Small phone");
  await fits(page);
  await cell(page, "Bench Press", 1, "Alex").click();
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  await amount.fill("120");
  expect(await amount.evaluate((input: HTMLInputElement) => input.clientWidth - input.scrollWidth)).toBeGreaterThanOrEqual(0);
  expect((await amount.boundingBox())?.width).toBeGreaterThan(80);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Options for Bench Press" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("region", { name: "Bench Press" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
  await cell(page, "Plank", 1, "Alex").click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("region").first()).toContainText("Bench Press");

  // A one-week routine can still get a note for its week.
  await page.getByRole("button", { name: "Options for this routine" }).click();
  await page.getByRole("button", { name: "Note for the week", exact: true }).click();
  await page.getByRole("textbox", { name: "Note" }).fill("Deload");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Note for the week: Deload" })).toBeVisible();
});

test("a redraw under the finger doesn't swallow the tap", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await importRoutine(page, "Tap");
  await page.route("**/ops", async (route) => { await new Promise((resolve) => setTimeout(resolve, 400)); await route.continue(); });
  const add = page.getByRole("region", { name: "Plank" }).getByRole("button", { name: "Add set" });
  await add.click();
  await add.hover();
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await expect(cell(page, "Plank", 3, "Alex")).toBeVisible();
});

test("changing all sets shows what the other person changed first, and keeps the choices", async ({ page, context }, info) => {
  await importRoutine(page, `Bulk ${info.project.name}`);
  const other = await context.newPage();
  await other.goto(page.url());
  await cell(page, "Bench Press", 1, "Alex").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("11");
  await page.getByRole("radio", { name: "All sets" }).check();
  await page.getByLabel("Also set Sam").check();

  await cell(other, "Bench Press", 2, "Alex").click();
  await other.getByRole("textbox", { name: "Amount", exact: true }).fill("15");
  await other.getByRole("textbox", { name: "Top of the range" }).fill("");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cell(page, "Bench Press", 2, "Alex")).toContainText("15 reps", { timeout: 12_000 });

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Set 2 for Alex is now 15 reps, 145 lb.");
  await expect(cell(page, "Bench Press", 2, "Alex")).toContainText("15 reps");
  await expect(page.getByRole("radio", { name: "All sets" })).toBeChecked();
  await expect(page.getByLabel("Also set Sam")).toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  for (const [set, person] of [[1, "Alex"], [2, "Alex"], [1, "Sam"], [2, "Sam"]] as const) await expect(cell(page, "Bench Press", set, person)).toContainText("11 reps");
  await expect(cell(page, "Bench Press", 1, "Sam")).toContainText("Use a spotter");
  await saved(page);
});

test("a delete and undo that arrive late don't bring back old numbers", async ({ page, context }, info) => {
  await importRoutine(page, `Late undo ${info.project.name}`);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(cell(other, "Bench Press", 1, "Alex")).toBeVisible();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/ops", async (route) => { await held; await route.continue(); });
  await page.getByRole("button", { name: "Options for Bench Press" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await cell(other, "Bench Press", 1, "Alex").click();
  await other.getByRole("textbox", { name: "Amount", exact: true }).fill("13");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await saved(other);
  release();
  await expect(cell(page, "Bench Press", 1, "Alex")).toContainText("13 reps", { timeout: 12_000 });
  await saved(page);
  await other.reload();
  await expect(cell(other, "Bench Press", 1, "Alex")).toContainText("13 reps");
});

test("an open menu can't move something past the end", async ({ page, context }, info) => {
  await importRoutine(page, `Menu ${info.project.name}`);
  const other = await context.newPage();
  await other.goto(page.url());
  const first = (on: Page) => on.getByRole("region").first();
  await page.getByRole("button", { name: "Options for Plank" }).click();
  await other.getByRole("button", { name: "Options for Plank" }).click();
  await other.getByRole("button", { name: "Move up" }).click();
  await expect(first(page)).toContainText("Plank", { timeout: 12_000 });
  await page.getByRole("button", { name: "Move up" }).click();
  await page.keyboard.press("Escape");
  await saved(page);
  await expect(first(page)).toContainText("Plank");
});

test("importing the same text again after a lost reply makes one routine", async ({ page }, info) => {
  const name = `Lost reply ${info.project.name}`;
  await start(page);
  await page.getByRole("link", { name: "Upload a .md file" }).click();
  await page.route("**/api/import*", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  for (let i = 0; i < 2; i++) {
    if (i === 1) await page.reload();
    await page.getByText("Paste the text instead").click();
    await page.getByLabel("Routine text").fill(example.replace("Push Pull Legs", name));
    await page.getByRole("button", { name: "Check it" }).click();
    await page.getByRole("button", { name: "Create routine" }).click();
    if (i === 0) await expect(page.getByText("Can't reach the site")).toBeVisible();
  }
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await page.getByRole("link", { name: "Back to your routines" }).click();
  await expect(page.getByRole("link", { name })).toHaveCount(1);
});

test("deleting the last of many days shows the day that is open now", async ({ page }, info) => {
  test.skip(info.project.name !== "phone");
  const legs = example.slice(example.indexOf("### Day: Legs"));
  await importRoutine(page, "Many days", example + Array.from({ length: 8 }, (_, i) => `\n${legs.replace("Legs", `Extra day ${i + 1}`)}`).join(""));
  await page.getByRole("button", { name: "Extra day 8", exact: true }).click();
  await page.getByRole("button", { name: "Options for Extra day 8" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name: "Push", exact: true })).toBeInViewport({ ratio: 1 });
});

/** A routine with one exercise, open on two phones. Every set is 8 reps with the given load. */
async function twoPhones(page: Page, name: string, sets: number, load: string): Promise<Page> {
  const rows = Array.from({ length: sets }, (_, i) => PEOPLE.map((who) => `| ${i + 1} | ${who} | 8 reps | ${load} |\n`).join("")).join("");
  await importRoutine(page, name, `<!-- workout-format: 1 -->\n# Routine: Push Pull Legs\n### Day: A\n#### Exercise: Row\n| Set | Person | Amount | Load |\n|---|---|---|---|\n${rows}`);
  const other = await page.context().newPage();
  await other.goto(page.url());
  return other;
}
const field = (on: Page, name: string) => on.getByRole("textbox", { name, exact: true });
const save = (on: Page) => on.getByRole("button", { name: "Save", exact: true }).click();
const shows = (on: Page, set: number, ...texts: string[]) =>
  Promise.all(texts.map((text) => expect(cell(on, "Row", set, "Alex")).toContainText(text, { timeout: 12_000 })));

test("replacing one conflicting number keeps the other person's other changes", async ({ page }, info) => {
  const other = await twoPhones(page, `Unseen ${info.project.name}`, 2, "135 lb");
  await cell(page, "Row", 1, "Alex").click();
  await field(page, "Amount").fill("11");
  await page.getByRole("radio", { name: "All sets" }).check();
  await cell(other, "Row", 1, "Alex").click();
  await field(other, "Amount").fill("12");
  await save(other);
  await cell(other, "Row", 2, "Alex").click();
  await field(other, "Load").fill("155");
  await save(other);
  await shows(page, 2, "155 lb");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now 12 reps, 135 lb.");
  await save(page);
  await shows(page, 1, "11 reps", "135 lb");
  await shows(page, 2, "11 reps", "155 lb");
  await saved(page);
});

test("a skip by the other person doesn't replace typed numbers", async ({ page }, info) => {
  const other = await twoPhones(page, `Skip ${info.project.name}`, 2, "none");
  await cell(page, "Row", 1, "Alex").click();
  await page.getByRole("radio", { name: "Pounds" }).check();
  await field(page, "Load").fill("25");
  await page.getByRole("radio", { name: "All sets" }).check();
  await cell(other, "Row", 1, "Alex").click();
  await other.getByRole("radio", { name: "Skip" }).check();
  await save(other);
  await shows(page, 1, "Skip");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now skip");
  await expect(field(page, "Load")).toHaveValue("25");
  await save(page);
  for (const set of [1, 2]) await shows(page, set, "8 reps", "25 lb");
  await saved(page);
});

test("deleting the open set doesn't block the change to the others", async ({ page }, info) => {
  const other = await twoPhones(page, `Gone ${info.project.name}`, 3, "none");
  await cell(page, "Row", 1, "Alex").click();
  await field(page, "Amount").fill("11");
  await page.getByRole("radio", { name: "All sets" }).check();
  await cell(other, "Row", 2, "Alex").click();
  await field(other, "Amount").fill("12");
  await save(other);
  await other.getByRole("button", { name: "Options for set 1" }).click();
  await other.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(cell(page, "Row", 3, "Alex")).toHaveCount(0, { timeout: 12_000 });
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now 12 reps");
  await save(page);
  for (const set of [1, 2]) await shows(page, set, "11 reps");
  await expect(page.getByText("The set you opened was deleted.")).toBeVisible();
  await saved(page);
});

test("a skip against typed reps can be replaced for all sets", async ({ page }, info) => {
  const other = await twoPhones(page, `Skip reps ${info.project.name}`, 2, "135 lb");
  await cell(page, "Row", 1, "Alex").click();
  await field(page, "Amount").fill("11");
  await page.getByRole("radio", { name: "All sets" }).check();
  await cell(other, "Row", 1, "Alex").click();
  await other.getByRole("radio", { name: "Skip" }).check();
  await save(other);
  await shows(page, 1, "Skip");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now skip");
  await save(page);
  for (const set of [1, 2]) await shows(page, set, "11 reps", "135 lb");
  await saved(page);
});

test("after a conflict, a number can be put back to what it was at first", async ({ page }, info) => {
  const other = await twoPhones(page, `Put back ${info.project.name}`, 1, "135 lb");
  await cell(page, "Row", 1, "Alex").click();
  await field(page, "Amount").fill("11");
  await cell(other, "Row", 1, "Alex").click();
  await field(other, "Amount").fill("12");
  await field(other, "Load").fill("155");
  await save(other);
  await shows(page, 1, "12 reps", "155 lb");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now 12 reps, 155 lb.");
  await expect(field(page, "Amount")).toHaveValue("11");
  await expect(field(page, "Load")).toHaveValue("155");
  await field(page, "Load").fill("135");
  await save(page);
  await shows(page, 1, "11 reps", "135 lb");
  await saved(page);
});

test("a note conflict on a set that is now skipped keeps the skip", async ({ page }, info) => {
  const other = await twoPhones(page, `Skip note ${info.project.name}`, 1, "135 lb");
  await cell(page, "Row", 1, "Alex").click();
  await page.getByRole("textbox", { name: "Note for Alex" }).fill("mine");
  await cell(other, "Row", 1, "Alex").click();
  await other.getByRole("radio", { name: "Skip" }).check();
  await other.getByRole("textbox", { name: "Note for Alex" }).fill("theirs");
  await save(other);
  await shows(page, 1, "Skip", "theirs");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Set 1 for Alex is now skip");
  await save(page);
  await shows(page, 1, "Skip", "mine");
  await saved(page);
});

test("an import finishing in another tab doesn't disturb a retry", async ({ page, context }, info) => {
  const lost = `Retry ${info.project.name}`;
  const attempt = async (on: Page, name: string): Promise<void> => {
    await on.goto("/#/import");
    await on.reload();
    await on.getByText("Paste the text instead").click();
    await on.getByLabel("Routine text").fill(example.replace("Push Pull Legs", name));
    await on.getByRole("button", { name: "Check it" }).click();
    await on.getByRole("button", { name: "Create routine" }).click();
  };
  await page.route("**/api/import*", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await attempt(page, lost);
  await expect(page.getByText("Can't reach the site")).toBeVisible();
  const other = await context.newPage();
  await attempt(other, `Elsewhere ${info.project.name}`);
  await expect(other.getByRole("heading", { level: 1, name: "Elsewhere" })).toBeVisible();
  await attempt(page, lost);
  await expect(page.getByRole("heading", { level: 1, name: lost })).toBeVisible();
  await page.getByRole("link", { name: "Back to your routines" }).click();
  await expect(page.getByRole("link", { name: lost })).toHaveCount(1);
});
