// The command line part of the downloaded verifier.ts. The build puts everything below the
// marker at the end of verifier.ts, and the site fills in the real names.
import { describeProblem, LIMITS, readMarkdown, type People } from "./verifier.ts";
// ---- everything below is copied into the download ----
import { readFileSync, statSync } from "node:fs";

const PEOPLE: People = ["Person 1", "Person 2"];

function run(path: string | undefined): number {
  if (!path) {
    console.error("Usage: node verifier.ts routine.md");
    return 2;
  }
  let text: string;
  try {
    if (statSync(path).size > LIMITS.fileBytes) {
      console.error(`FAILED: the file is larger than ${LIMITS.fileBytes / 1024} KB.`);
      return 1;
    }
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch (error) {
    console.error(`FAILED: could not read ${path} as UTF-8 text. ${error instanceof Error ? error.message : ""}`);
    return 1;
  }
  const result = readMarkdown(text, PEOPLE);
  if (!result.ok) {
    console.error(`FAILED: ${result.problems.length} problem(s) to fix.`);
    for (const problem of result.problems) console.error(`- ${describeProblem(problem)}`);
    return 1;
  }
  const { name, weeks } = result.value;
  const days = weeks.flatMap((week) => week.days);
  const exercises = days.flatMap((day) => day.exercises);
  const sets = exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0);
  console.log(`OK: "${name}" has ${weeks.length} week(s), ${days.length} day(s), ${exercises.length} exercise(s) and ${sets} set(s).`);
  return 0;
}

process.exitCode = run(process.argv[2]);
