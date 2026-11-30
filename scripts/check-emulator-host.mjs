#!/usr/bin/env node

import { constants, accessSync, existsSync } from "node:fs";

function fail(message) {
  console.error(`AppForge runner preflight failed: ${message}`);
  process.exit(1);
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

const args = parseArgs(process.argv.slice(2));
const kvmPath = args["kvm-path"] || "/dev/kvm";
if (!existsSync(kvmPath)) {
  fail(`${kvmPath} is absent; do not download Android images or attempt a local emulator. Use the maintained GitHub-hosted runner or a truthful physical-phone fallback`);
}
try {
  accessSync(kvmPath, constants.R_OK | constants.W_OK);
} catch {
  fail(`${kvmPath} is not readable and writable; do not start a local emulator`);
}
process.stdout.write(`${JSON.stringify({ status: "local-emulator-capable", kvmPath })}\n`);
