import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const verifier = join(dirname(fileURLToPath(import.meta.url)), "verify-expo-preview.mjs");

function writeExpoPackage(root, range = "~54.0.37") {
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { expo: range } }));
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

test("verifies a live SDK 54 manifest, bundle, and project declaration", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-preview-"));
  writeExpoPackage(root);
  const server = await listen((request, response) => {
    if (request.url?.startsWith("/index.bundle")) {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("globalThis.__APPFORGE_PREVIEW__ = true;");
      return;
    }
    const address = server.address();
    response.writeHead(200, { "content-type": "application/expo+json" });
    response.end(JSON.stringify({
      runtimeVersion: "exposdk:54.0.0",
      extra: { expoClient: { sdkVersion: "54.0.0" } },
      launchAsset: { url: "http://127.0.0.1:" + address.port + "/index.bundle?platform=android" }
    }));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const address = server.address();
  const preview = "exp://127.0.0.1:" + address.port;
  const output = join(root, "preview.json");
  const { stdout } = await execFileAsync(process.execPath, [verifier, "--preview", preview, "--candidate-revision", "a".repeat(40), "--project-root", root, "--output", output]);
  assert.match(stdout, /"compatible": true/u);
  const report = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(report.result, "live");
  assert.equal(report.compatibility.requiredSdkMajor, 54);
  assert.equal(report.compatibility.manifestSdkVersion, "54.0.0");
  assert.equal(report.manifest.status, 200);
  assert.equal(report.bundle.status, 200);
  assert.ok(report.bundle.firstChunkBytes > 0);
});

test("refuses a project package on an unproven SDK before network verification", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-preview-sdk-"));
  writeExpoPackage(root, "~57.0.15");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(
    execFileAsync(process.execPath, [verifier, "--preview", "exp://127.0.0.1:1", "--candidate-revision", "a".repeat(40), "--project-root", root, "--output", join(root, "preview.json")]),
    /requires Expo SDK 54; package\.json declares ~57\.0\.15/u
  );
});

test("refuses a served manifest whose SDK differs from the handset pin", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-preview-manifest-sdk-"));
  writeExpoPackage(root);
  const server = await listen((request, response) => {
    if (request.url?.startsWith("/index.bundle")) {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("bundle");
      return;
    }
    const address = server.address();
    response.writeHead(200, { "content-type": "application/expo+json" });
    response.end(JSON.stringify({
      runtimeVersion: "exposdk:57.0.0",
      launchAsset: { url: "http://127.0.0.1:" + address.port + "/index.bundle" }
    }));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const address = server.address();
  await assert.rejects(
    execFileAsync(process.execPath, [verifier, "--preview", "exp://127.0.0.1:" + address.port, "--candidate-revision", "a".repeat(40), "--project-root", root, "--output", join(root, "preview.json")]),
    /requires Expo SDK 54; preview manifest exposes exposdk:57\.0\.0/u
  );
});

test("refuses a preview whose manifest is not live", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-preview-dead-"));
  writeExpoPackage(root);
  const server = await listen((_request, response) => {
    response.writeHead(503, { "content-type": "text/plain" });
    response.end("offline");
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const address = server.address();
  await assert.rejects(
    execFileAsync(process.execPath, [verifier, "--preview", "exp://127.0.0.1:" + address.port, "--candidate-revision", "a".repeat(40), "--project-root", root, "--output", join(root, "preview.json")]),
    /manifest returned HTTP 503/u
  );
});
