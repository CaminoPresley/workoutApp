// Builds the production Worker without deploying it, and makes sure the fake login used for
// development isn't in it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = mkdtempSync(join(tmpdir(), "workout-bundle-"));
try {
  const wrangler = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin", "wrangler.js");
  execFileSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", out], { cwd: root, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  const code = readdirSync(out).filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(out, name), "utf8")).join("\n");
  if (!code.includes("Cf-Access-Jwt-Assertion")) throw new Error("The login check is missing from the production Worker");
  if (code.includes("development server only works")) throw new Error("The development login is in the production Worker");
  console.log("The production Worker is clean.");
} finally {
  rmSync(out, { recursive: true, force: true });
}
