import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareProjectRoot } from "./prepare-project-root.mjs";

test("creates a logical project symlink backed by the configured volume", (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "appforge-storage-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const logicalRoot = join(fixture, "logical");
  const volumeRoot = join(fixture, "volume");
  const root = join(logicalRoot, "new-app");

  const result = prepareProjectRoot(root, {
    logicalRoot,
    volumeMount: fixture,
    volumeRoot,
    minimumFreeBytes: 0,
    skipMountCheck: true,
  });

  assert.equal(result.created, true);
  assert.equal(lstatSync(root).isSymbolicLink(), true);
  assert.equal(readlinkSync(root), join(volumeRoot, "new-app"));
  assert.equal(existsSync(join(volumeRoot, "new-app")), true);
});

test("rejects nested and root-disk project paths", (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "appforge-storage-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const logicalRoot = join(fixture, "logical");
  const volumeRoot = join(fixture, "volume");

  assert.throws(
    () => prepareProjectRoot(join(logicalRoot, "nested", "app"), {
      logicalRoot,
      volumeMount: fixture,
      volumeRoot,
      minimumFreeBytes: 0,
      skipMountCheck: true,
    }),
    /direct children/,
  );
});
