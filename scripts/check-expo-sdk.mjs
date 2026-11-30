#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function fail(message) {
  console.error(`AppForge Expo SDK error: ${message}`);
  process.exit(1);
}

function parseArgs(tokens) {
  const values = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      fail("usage: check-expo-sdk.mjs --root <project-root>");
    }
    values[key.slice(2)] = value;
  }
  return values;
}

function sdkMajor(value) {
  const match = String(value || "").match(/(?:exposdk:)?[^0-9]*(\d+)(?:\.|$)/iu);
  return match ? Number(match[1]) : 0;
}

let policy;
try {
  policy = JSON.parse(readFileSync(new URL("../references/expo-go-policy.json", import.meta.url), "utf8"));
} catch (error) {
  fail(`cannot read Expo Go policy: ${error.message}`);
}
if (policy?.schemaVersion !== 1 || !Number.isInteger(policy.expoSdkMajor)) {
  fail("Expo Go policy is invalid");
}

const args = parseArgs(process.argv.slice(2));
if (!args.root) fail("--root is required");
const root = resolve(args.root);
let packageJson;
try {
  packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
} catch (error) {
  fail(`cannot read project package.json: ${error.message}`);
}
const expoRange = packageJson?.dependencies?.expo || packageJson?.devDependencies?.expo || "";
const projectSdkMajor = sdkMajor(expoRange);
if (!projectSdkMajor) fail("package.json must declare an Expo version");
if (projectSdkMajor !== policy.expoSdkMajor) {
  fail(`${policy.acceptanceClient} requires Expo SDK ${policy.expoSdkMajor}; package.json declares ${expoRange}`);
}

console.log(JSON.stringify({
  compatible: true,
  acceptanceClient: policy.acceptanceClient,
  channel: policy.channel,
  platform: policy.platform,
  requiredSdkMajor: policy.expoSdkMajor,
  projectExpoRange: expoRange,
  projectRoot: root
}, null, 2));
