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
    if (message.type() === "error" && !/ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(message.text())) errors.push(message.text());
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
  await expect(page.getByRole("alert")).toContainText("Offline");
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
