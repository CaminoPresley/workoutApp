import { expect, test } from "@playwright/test";

test("the first visit asks for both names", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Who's working out?" })).toBeVisible();
  await page.getByLabel("You", { exact: true }).fill("Alex");
  await page.getByLabel("Your workout partner").fill("alex");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toContainText("must be different");
  await page.getByLabel("Your workout partner").fill("Sam");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Routines" })).toBeVisible();
});
