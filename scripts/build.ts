// Builds everything the site serves into dist/.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const at = (...parts: string[]): string => join(root, ...parts);
const MARKER = "// ---- everything below is copied into the download ----";

rmSync(at("dist"), { recursive: true, force: true });
cpSync(at("public"), at("dist"), { recursive: true });

const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
execFileSync(process.execPath, [tsc, "-p", at("tsconfig.web.json")], { stdio: "inherit" });

mkdirSync(at("dist", "fonts"), { recursive: true });
const font = at("node_modules", "@fontsource", "barlow-condensed");
for (const weight of [500, 600]) {
  for (const set of ["latin", "latin-ext"]) {
    const name = `barlow-condensed-${set}-${weight}-normal.woff2`;
    cpSync(join(font, "files", name), at("dist", "fonts", name));
  }
}
cpSync(join(font, "LICENSE"), at("dist", "fonts", "LICENSE.txt"));

// The download is verifier.ts itself with the command line part added to the end.
const verifier = readFileSync(at("src", "shared", "verifier.ts"), "utf8");
const cli = readFileSync(at("src", "shared", "verifier-cli.ts"), "utf8").split(MARKER)[1];
if (!cli) throw new Error("verifier-cli.ts has lost its marker line");
mkdirSync(at("dist", "docs"), { recursive: true });
writeFileSync(at("dist", "docs", "verifier.txt"), `${verifier}\n// ---------------------------------------------------------------- command line\n${cli}`);
cpSync(at("docs", "ROUTINE_FORMAT.md"), at("dist", "docs", "format.txt"));
console.log("Built dist/");
