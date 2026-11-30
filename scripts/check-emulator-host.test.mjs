import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-emulator-host.mjs");

test("fails before downloads when the local KVM device is absent", () => {
  const result = spawnSync(process.execPath, [script, "--kvm-path", "/definitely-missing-appforge-kvm"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /do not download Android images/);
});

test("accepts an accessible configured acceleration device", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-kvm-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kvm = join(root, "kvm");
  writeFileSync(kvm, "");
  const result = spawnSync(process.execPath, [script, "--kvm-path", kvm], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "local-emulator-capable");
});
