import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "schedule-preview-expiry.mjs");

test("renders a bounded persistent systemd expiry timer without writing in dry-run mode", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-preview-expiry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [
    script,
    "--root", root,
    "--unit", "example-preview.service",
    "--ttl-hours", "72",
    "--dry-run", "on",
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.previewUnit, "example-preview.service");
  assert.match(payload.timer, /Persistent=true/);
  assert.match(payload.timer, /RemainAfterElapse=true/);
  assert.match(payload.service, /expire-preview\.mjs/);
});
