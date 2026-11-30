#!/usr/bin/env node

import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statfsSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_LOGICAL_ROOT = process.env.APPFORGE_LOGICAL_ROOT || join(homedir(), ".openclaw/workspace/projects");
const DEFAULT_VOLUME_MOUNT = process.env.APPFORGE_VOLUME_MOUNT || "/mnt/appforge-volume";
const DEFAULT_VOLUME_ROOT = process.env.APPFORGE_VOLUME_ROOT || join(DEFAULT_VOLUME_MOUNT, "projects");
const DEFAULT_MINIMUM_FREE_BYTES = 10 * 1024 * 1024 * 1024;

function fail(message) {
  throw new Error(`AppForge storage error: ${message}`);
}

function clean(value) {
  return String(value ?? "").trim();
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) fail(`unexpected argument ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${token}`);
    values[token.slice(2)] = value;
    index += 1;
  }
  return values;
}

function inside(parent, child) {
  const path = relative(parent, child);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !path.includes(sep);
}

function mountedVolumeRoot(volumeMount, skipMountCheck = false) {
  if (!existsSync(volumeMount) || !statSync(volumeMount).isDirectory()) {
    fail(`purchased-volume mount is unavailable: ${volumeMount}`);
  }
  if (skipMountCheck || process.env.APPFORGE_SKIP_MOUNT_CHECK === "1") return;
  const parent = dirname(volumeMount);
  if (!existsSync(parent) || statSync(volumeMount).dev === statSync(parent).dev) {
    fail(`the purchased volume is not mounted at ${volumeMount}`);
  }
}

function freeBytes(path) {
  const stats = statfsSync(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

export function prepareProjectRoot(projectRoot, options = {}) {
  const logicalRoot = resolve(options.logicalRoot || process.env.OPENCLAW_PROJECTS_ROOT || DEFAULT_LOGICAL_ROOT);
  const volumeMount = resolve(options.volumeMount || process.env.OPENCLAW_PROJECTS_VOLUME_MOUNT || DEFAULT_VOLUME_MOUNT);
  const volumeRoot = resolve(options.volumeRoot || process.env.OPENCLAW_PROJECTS_VOLUME_ROOT || DEFAULT_VOLUME_ROOT);
  const minimumFreeBytes = Number(
    options.minimumFreeBytes
      ?? process.env.OPENCLAW_PROJECTS_MIN_FREE_BYTES
      ?? DEFAULT_MINIMUM_FREE_BYTES,
  );
  const root = resolve(projectRoot);

  if (!inside(logicalRoot, root)) {
    fail(`new projects must be direct children of ${logicalRoot}; got ${root}`);
  }
  if (!Number.isFinite(minimumFreeBytes) || minimumFreeBytes < 0) {
    fail("minimum free-space requirement must be a non-negative byte count");
  }

  mountedVolumeRoot(volumeMount, options.skipMountCheck === true);
  mkdirSync(volumeRoot, { recursive: true });
  const available = freeBytes(volumeRoot);
  if (available < minimumFreeBytes) {
    fail(`volume has ${available} free bytes; ${minimumFreeBytes} are required before creating a project`);
  }

  mkdirSync(logicalRoot, { recursive: true });
  const backingRoot = resolve(volumeRoot, relative(logicalRoot, root));
  if (existsSync(root)) {
    if (!lstatSync(root).isSymbolicLink()) {
      fail(`project path already exists on the root disk: ${root}; migrate it before continuing`);
    }
    const actual = realpathSync(root);
    if (actual !== backingRoot) {
      fail(`project symlink points to ${actual}, expected ${backingRoot}`);
    }
    return { root, backingRoot, availableBytes: available, created: false };
  }

  mkdirSync(backingRoot, { recursive: true });
  symlinkSync(backingRoot, root, "dir");
  return { root, backingRoot, availableBytes: available, created: true };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.root) fail("--root is required");
  const result = prepareProjectRoot(args.root);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
