import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const checker = join(dirname(fileURLToPath(import.meta.url)), "check-expo-sdk.mjs");

function project(expoRange) {
  const root = mkdtempSync(join(tmpdir(), "appforge-sdk-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { expo: expoRange } }));
  return root;
}

test("accepts the handset-pinned Expo SDK", async (t) => {
  const root = project("~54.0.37");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { stdout } = await execFileAsync(process.execPath, [checker, "--root", root]);
  const report = JSON.parse(stdout);
  assert.equal(report.compatible, true);
  assert.equal(report.requiredSdkMajor, 54);
});

test("rejects a newer unproven Expo SDK", async (t) => {
  const root = project("~57.0.15");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(
    execFileAsync(process.execPath, [checker, "--root", root]),
    /requires Expo SDK 54; package\.json declares ~57\.0\.15/u
  );
});
