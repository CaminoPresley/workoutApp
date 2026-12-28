// Runs the site on this computer with a local database and a fake login.
//   node scripts/dev.ts [--port 8787] [--fresh]     --fresh starts with an empty, separate database
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

const root = join(import.meta.dirname, "..");
const { values } = parseArgs({ options: { port: { type: "string", default: "8787" }, fresh: { type: "boolean", default: false } } });
const state = join(root, ".wrangler", values.fresh ? "test-state" : "state");
const wrangler = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin", "wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };

function step(...args: string[]): void {
  const { status } = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", env });
  if (status !== 0) process.exit(status ?? 1);
}

if (values.fresh) rmSync(state, { recursive: true, force: true });
step(join(root, "scripts", "build.ts"));
step(wrangler, "d1", "migrations", "apply", "DB", "--local", "--persist-to", state);
const server = spawn(process.execPath, [wrangler, "dev", "src/worker/dev.ts", "--ip", "127.0.0.1", "--port", values.port, "--persist-to", state], { cwd: root, stdio: "inherit", env });
server.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill(signal));
