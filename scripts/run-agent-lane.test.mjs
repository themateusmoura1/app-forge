import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync } from "node:child_process";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "run-agent-lane.sh");

test("uses an outer deadline and disables OpenClaw's embedded timeout fallback", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-lane-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const argsPath = join(root, "args.txt");
  const fake = join(bin, "openclaw");
  writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argsPath}"\nsleep 10\n`, "utf8");
  chmodSync(fake, 0o755);
  const message = join(root, "task.md");
  writeFileSync(message, "bounded task\n", "utf8");

  const result = spawnSync("bash", [launcher,
    "--agent", "takumi",
    "--session-key", "agent:takumi:test-lane",
    "--message-file", message,
    "--deadline-seconds", "1",
  ], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    timeout: 5000,
  });
  assert.equal(result.status, 124, result.stderr);
  const args = readFileSync(argsPath, "utf8").trim().split("\n");
  assert.deepEqual(args.slice(0, 2), ["agent", "--agent"]);
  assert.equal(args[args.indexOf("--timeout") + 1], "0");
  assert.equal(args.includes("--deliver"), false);
  assert.match(result.stderr, /no fallback lane was started/);
});
