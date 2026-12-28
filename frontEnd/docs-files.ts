// Puts the two real names into the docs and the verifier, and packs them for download.
import type { People } from "../shared/verifier.ts";
import { zip } from "./zip.ts";

export const FOLDER = "workout-docs";
const PEOPLE_LINE = 'const PEOPLE: People = ["Person 1", "Person 2"];';

export type DocsFiles = { format: string; verifier: string };

/** Replacements are functions so that nothing in a name is treated as a pattern. */
export function personalize(files: DocsFiles, people: People): DocsFiles {
  if (!files.verifier.includes(PEOPLE_LINE)) throw new Error("The verifier has no line for the names");
  return {
    format: files.format.replace(/Person ([12])/g, (_, n: string) => (n === "1" ? people[0] : people[1])),
    verifier: files.verifier.replace(PEOPLE_LINE, () => `const PEOPLE: People = ${JSON.stringify(people)};`),
  };
}

export async function loadDocs(people: People): Promise<DocsFiles> {
  const load = async (path: string): Promise<string> => {
    const response = await fetch(path, { redirect: "manual" });
    if (!response.ok) throw new Error(`Could not load ${path}`);
    return response.text();
  };
  const [format, verifier] = await Promise.all([load("/docs/format.txt"), load("/docs/verifier.txt")]);
  return personalize({ format, verifier }, people);
}

export function docsZip(files: DocsFiles): Uint8Array<ArrayBuffer> {
  return zip([
    { path: `${FOLDER}/ROUTINE_FORMAT.md`, text: files.format },
    { path: `${FOLDER}/verifier.ts`, text: files.verifier },
  ]);
}
