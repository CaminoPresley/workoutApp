// The download has to work on its own: unpack it in an empty folder and run it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { docsZip, personalize } from "../src/web/docs-files.ts";
import { VERSION_LINE } from "../src/shared/verifier.ts";

const root = join(import.meta.dirname, "..");
const folder = mkdtempSync(join(tmpdir(), "workout-docs-"));
const inside = join(folder, "workout-docs");
const files = (): { format: string; verifier: string } => ({ format: readFileSync(join(root, "dist/docs/format.txt"), "utf8"), verifier: readFileSync(join(root, "dist/docs/verifier.txt"), "utf8") });
const verify = (...args: string[]) => spawnSync(process.execPath, ["verifier.ts", ...args], { cwd: inside, encoding: "utf8" });

before(() => {
  writeFileSync(join(folder, "docs.zip"), docsZip(personalize(files(), ["Renée", "O'Neil $& Jr"])));
  // bsdtar on Windows and macOS reads zip files. GNU tar on Linux doesn't.
  if (process.platform === "linux") execFileSync("unzip", ["-q", "docs.zip"], { cwd: folder });
  else execFileSync(process.platform === "win32" ? "C:\\Windows\\System32\\tar.exe" : "tar", ["-xf", "docs.zip"], { cwd: folder });
});
after(() => rmSync(folder, { recursive: true, force: true }));

test("the docs use the real names and the example passes the downloaded verifier", () => {
  const format = readFileSync(join(inside, "ROUTINE_FORMAT.md"), "utf8");
  assert.ok(!/Person [12]/.test(format));
  assert.ok(format.includes("| 1 | O'Neil $& Jr |"));
  assert.ok(format.includes(VERSION_LINE));
  writeFileSync(join(inside, "routine.md"), (/```md\n([\s\S]*?)```/.exec(format) as RegExpExecArray)[1] as string);
  const result = verify("routine.md");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK: "Push Pull Legs" has 1 week\(s\), 2 day\(s\), 3 exercise\(s\) and 5 set\(s\)/);
});

test("the downloaded verifier explains failures", () => {
  writeFileSync(join(inside, "bad.md"), `${VERSION_LINE}\n# Routine: X\n### Day: A\n#### Exercise: B\n| Set | Person | Amount | Load |\n|---|---|---|---|\n| 1 | Renée | | none |\n`);
  const bad = verify("bad.md");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Line 7: Day "A", "B": Set 1, Renée: the amount is missing/);
  assert.match(bad.stderr, /there is no row for O'Neil/);
  writeFileSync(join(inside, "binary.md"), Buffer.from([0xff, 0xfe, 0x00]));
  assert.equal(verify("binary.md").status, 1);
  assert.equal(verify("missing.md").status, 1);
  assert.equal(verify().status, 2);
});
