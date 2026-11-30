import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "probe-agent-auth.mjs");

test("accepts an actual semantic auth receipt from the selected agent", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-auth-probe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeOpenClaw = join(root, "openclaw");
  writeFileSync(fakeOpenClaw, "#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ payloads: [{ text: 'APPFORGE_AUTH_OK' }] }));\n", "utf8");
  chmodSync(fakeOpenClaw, 0o755);
  const result = spawnSync(process.execPath, [script, "--agent", "satoru"], {
    encoding: "utf8",
    env: { ...process.env, OPENCLAW_BIN: fakeOpenClaw },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "healthy");
});
