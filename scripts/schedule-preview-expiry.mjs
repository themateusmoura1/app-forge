#!/usr/bin/env node

import { spawnSync as runChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function fail(message) {
  console.error(`AppForge preview schedule error: ${message}`);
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

function on(value) {
  return ["on", "true", "1", "yes"].includes(String(value || "").toLowerCase());
}

function systemdQuote(value) {
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
}

function systemdCalendar(value) {
  return value.toISOString().replace("T", " ").replace(/\.\d{3}Z$/u, " UTC");
}

const args = parseArgs(process.argv.slice(2));
const unit = String(args.unit || "").trim();
const root = resolve(args.root || ".");
if (!/^[A-Za-z0-9_.@:-]+\.service$/u.test(unit)) fail("--unit must be an exact user service name");
if (!isAbsolute(root) || !existsSync(root)) fail("--root must be an existing absolute project path");

const ttlHours = Number(args["ttl-hours"] || 72);
const expiresAt = args["expires-at"] ? new Date(args["expires-at"]) : new Date(Date.now() + ttlHours * 60 * 60 * 1000);
if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) fail("expiry must be a valid future time");
if (!args["expires-at"] && (!Number.isFinite(ttlHours) || ttlHours < 1 || ttlHours > 720)) fail("--ttl-hours must be between 1 and 720");

const shortHash = createHash("sha256").update(`${unit}\0${root}`).digest("hex").slice(0, 10);
const expiryBase = `appforge-preview-expire-${unit.replace(/\.service$/u, "").replace(/[^A-Za-z0-9_.-]/gu, "-")}-${shortHash}`;
const serviceName = `${expiryBase}.service`;
const timerName = `${expiryBase}.timer`;
const expiryScript = resolve(fileURLToPath(new URL("./expire-preview.mjs", import.meta.url)));
const service = [
  "[Unit]",
  `Description=Expire temporary AppForge preview ${unit}`,
  "",
  "[Service]",
  "Type=oneshot",
  `ExecStart=${systemdQuote(process.execPath)} ${systemdQuote(expiryScript)} --unit ${systemdQuote(unit)} --root ${systemdQuote(root)}`,
  "",
].join("\n");
const timer = [
  "[Unit]",
  `Description=Expiry timer for temporary AppForge preview ${unit}`,
  "",
  "[Timer]",
  `OnCalendar=${systemdCalendar(expiresAt)}`,
  "AccuracySec=1min",
  "Persistent=true",
  "RemainAfterElapse=true",
  `Unit=${serviceName}`,
  "",
  "[Install]",
  "WantedBy=timers.target",
  "",
].join("\n");
const result = { schemaVersion: 1, previewUnit: unit, root, expiresAt: expiresAt.toISOString(), serviceName, timerName };

if (on(args["dry-run"])) {
  process.stdout.write(`${JSON.stringify({ ...result, service, timer }, null, 2)}\n`);
  process.exit(0);
}

const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
const unitDir = join(configHome, "systemd", "user");
mkdirSync(unitDir, { recursive: true });
writeFileSync(join(unitDir, serviceName), service, "utf8");
writeFileSync(join(unitDir, timerName), timer, "utf8");
for (const command of [["daemon-reload"], ["enable", "--now", timerName]]) {
  const systemctl = runChildProcess("systemctl", ["--user", ...command], { encoding: "utf8", timeout: 30000 });
  if (systemctl.status !== 0) fail(systemctl.stderr || systemctl.stdout || `systemctl exited ${systemctl.status}`);
}

const previewDir = join(root, "appforge", "preview");
mkdirSync(previewDir, { recursive: true });
writeFileSync(join(previewDir, "expiry-schedule.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
