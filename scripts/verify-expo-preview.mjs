#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function fail(message) {
  console.error(`AppForge Expo preview error: ${message}`);
  process.exit(1);
}

function parseArgs(tokens) {
  const values = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      fail("usage: verify-expo-preview.mjs --preview <exp://...> --candidate-revision <sha> --project-root <root> --output <report.json>");
    }
    values[key.slice(2)] = value;
  }
  return values;
}

function sdkMajor(value) {
  const match = String(value || "").match(/(?:exposdk:)?[^0-9]*(\d+)(?:\.|$)/iu);
  return match ? Number(match[1]) : 0;
}

function manifestSdk(manifest) {
  const values = [
    manifest?.extra?.expoClient?.sdkVersion,
    manifest?.sdkVersion,
    manifest?.runtimeVersion,
    manifest?.manifest?.extra?.expoClient?.sdkVersion,
    manifest?.manifest?.sdkVersion,
    manifest?.manifest?.runtimeVersion
  ];
  return values.find((value) => sdkMajor(value)) || "";
}

function manifestUrl(preview) {
  const url = new URL(preview);
  if (url.protocol === "exp:") return `http://${preview.slice("exp://".length)}`;
  if (url.protocol === "exps:") return `https://${preview.slice("exps://".length)}`;
  fail("preview must use exp:// or exps://");
}

function findBundleUrl(manifest) {
  const direct = [manifest?.launchAsset?.url, manifest?.bundleUrl, manifest?.manifest?.launchAsset?.url, manifest?.manifest?.bundleUrl]
    .find((value) => typeof value === "string" && /^https?:\/\//iu.test(value));
  if (direct) return direct;
  const queue = [manifest];
  const visited = new Set();
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (["url", "bundleUrl"].includes(key) && typeof child === "string" && /^https?:\/\//iu.test(child)
        && /(?:bundle|\.bundle(?:\?|$)|index\.(?:js|bundle))/iu.test(child)) return child;
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return "";
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { ...options, signal: controller.signal, redirect: "follow" }); }
  finally { clearTimeout(timeout); }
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
const preview = String(args.preview || "").trim();
const candidateRevision = String(args["candidate-revision"] || "").trim().toLowerCase();
const output = resolve(args.output || "");
const timeoutMs = Number(args["timeout-ms"] || 30000);
if (!/^exps?:\/\//iu.test(preview)) fail("--preview must be an exp:// or exps:// address");
if (!/^[a-f0-9]{40}$/u.test(candidateRevision)) fail("--candidate-revision must be a full lowercase Git SHA");
if (!args["project-root"]) fail("--project-root is required");
if (!args.output) fail("--output is required");
if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) fail("--timeout-ms must be between 1000 and 120000");

const projectRoot = resolve(args["project-root"]);
let packageJson;
try {
  packageJson = JSON.parse(readFileSync(resolve(projectRoot, "package.json"), "utf8"));
} catch (error) {
  fail(`cannot read project package.json: ${error.message}`);
}
const expoRange = packageJson?.dependencies?.expo || packageJson?.devDependencies?.expo || "";
const projectSdkMajor = sdkMajor(expoRange);
if (!projectSdkMajor) fail("package.json must declare an Expo version");
if (projectSdkMajor !== policy.expoSdkMajor) {
  fail(`${policy.acceptanceClient} requires Expo SDK ${policy.expoSdkMajor}; package.json declares ${expoRange}`);
}

const checkedAt = new Date().toISOString();
const requestedManifestUrl = manifestUrl(preview);
const headers = { Accept: "application/expo+json,application/json;q=0.9,*/*;q=0.1", "Expo-Platform": "android", "Expo-Protocol-Version": "1" };
let manifestResponse;
try { manifestResponse = await fetchWithTimeout(requestedManifestUrl, { headers }, timeoutMs); }
catch (error) { fail(`manifest request failed: ${error.message}`); }
if (manifestResponse.status !== 200) fail(`manifest returned HTTP ${manifestResponse.status}`);
const manifestText = await manifestResponse.text();
let manifest;
try { manifest = JSON.parse(manifestText); }
catch (error) { fail(`manifest was not JSON: ${error.message}`); }
const manifestSdkVersion = manifestSdk(manifest);
const servedSdkMajor = sdkMajor(manifestSdkVersion);
if (!servedSdkMajor) fail("manifest did not expose an Expo SDK version");
if (servedSdkMajor !== policy.expoSdkMajor) {
  fail(`${policy.acceptanceClient} requires Expo SDK ${policy.expoSdkMajor}; preview manifest exposes ${manifestSdkVersion}`);
}
const bundleUrl = findBundleUrl(manifest);
if (!bundleUrl) fail("manifest did not expose a launch bundle URL");
let bundleResponse;
try { bundleResponse = await fetchWithTimeout(bundleUrl, { headers: { "Expo-Platform": "android" } }, timeoutMs); }
catch (error) { fail(`bundle request failed: ${error.message}`); }
if (bundleResponse.status !== 200) fail(`bundle returned HTTP ${bundleResponse.status}`);
const reader = bundleResponse.body?.getReader();
const firstChunk = reader ? await reader.read() : { value: new Uint8Array(), done: true };
if (!firstChunk.value?.byteLength) fail("bundle returned an empty body");
await reader?.cancel();

const report = {
  schemaVersion: 1, verifier: "appforge-expo-preview", result: "live", preview, candidateRevision, checkedAt,
  compatibility: {
    result: "compatible",
    acceptanceClient: policy.acceptanceClient,
    channel: policy.channel,
    platform: policy.platform,
    requiredSdkMajor: policy.expoSdkMajor,
    projectExpoRange: expoRange,
    manifestSdkVersion
  },
  manifest: { url: manifestResponse.url || requestedManifestUrl, status: 200, contentType: manifestResponse.headers.get("content-type") || "", sha256: createHash("sha256").update(manifestText).digest("hex") },
  bundle: { url: bundleResponse.url || bundleUrl, status: 200, contentType: bundleResponse.headers.get("content-type") || "", firstChunkBytes: firstChunk.value.byteLength }
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ live: true, compatible: true, preview, candidateRevision, checkedAt, sdk: policy.expoSdkMajor, manifestStatus: 200, bundleStatus: 200, report: output }, null, 2));
