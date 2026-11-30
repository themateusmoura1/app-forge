#!/usr/bin/env node

import { spawnSync as runChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareProjectRoot } from "./prepare-project-root.mjs";
import { validateReviewerProvenance } from "./reviewer-provenance.mjs";

const [command, ...rawArgs] = process.argv.slice(2);

function fail(message) {
  console.error(`AppForge state error: ${message}`);
  process.exit(1);
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (!token.startsWith("--")) fail(`unexpected argument ${token}`);
    const key = token.slice(2);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for --${key}`);
    result[key] = value;
    index += 1;
  }
  return result;
}

function toggle(value, fallback) {
  if (value === undefined) return fallback;
  if (["on", "true", "1", "yes"].includes(String(value).toLowerCase())) return true;
  if (["off", "false", "0", "no"].includes(String(value).toLowerCase())) return false;
  fail(`expected on/off toggle, got ${value}`);
}

const args = parseArgs(rawArgs);
if (!command || !["route", "route-close", "init", "new", "archive", "configure", "human-test-handoff", "preview-expired", "reviewer-limit-handoff", "runner-cap-handoff", "runner-result", "review-value", "update", "verify", "verify-archive"].includes(command)) {
  fail("usage: state.mjs <route|route-close|init|new|archive|configure|human-test-handoff|preview-expired|reviewer-limit-handoff|runner-cap-handoff|runner-result|review-value|update|verify|verify-archive> --root <project> [flags]");
}
if (!args.root) fail("--root is required");

const root = resolve(args.root);
if (!isAbsolute(root)) fail(`project root must be absolute: ${root}`);
if (!existsSync(root)) {
  if (command === "route" && toggle(args["create-root"], false)) {
    try {
      prepareProjectRoot(root);
    } catch (error) {
      fail(error.message.replace(/^AppForge storage error:\s*/u, ""));
    }
  }
  else fail(`project root does not exist: ${root}`);
}

const stateDir = join(root, "appforge");
const routePath = join(stateDir, "route.json");
const contractPath = join(stateDir, "contract.md");
const progressPath = join(stateDir, "progress.json");
const logPath = join(stateDir, "log.md");
const dashboardPath = join(stateDir, "status-dashboard.html");
const runsDir = join(stateDir, "runs");
const scriptDir = dirname(fileURLToPath(import.meta.url));
const forgeTemplatePath = resolve(scriptDir, "..", "templates", "forge.yaml");
const projectForgePath = join(stateDir, "forge.yaml");
const bundledNotifyScript = resolve(scriptDir, "send-loop-update.sh");
const workspaceNotifyScript = resolve(scriptDir, "../../../scripts/send-loop-update.sh");
const defaultNotifyScript = existsSync(workspaceNotifyScript) ? workspaceNotifyScript : bundledNotifyScript;
const notifyScript = process.env.APPFORGE_NOTIFY_SCRIPT
  ? resolve(process.env.APPFORGE_NOTIFY_SCRIPT)
  : defaultNotifyScript;

const now = () => new Date().toISOString();
const cleanLine = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();
const sameAgent = (left, right) => cleanLine(left).toLowerCase() === cleanLine(right).toLowerCase();

function stripYamlComment(line) {
  let quote = "";
  let bracketDepth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote) {
      if (character === quote && line[index - 1] !== "\\") quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth -= 1;
    if (character === "#" && bracketDepth === 0 && (index === 0 || /\s/u.test(line[index - 1]))) {
      return line.slice(0, index).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitYamlFlowItems(value, label) {
  const items = [];
  let quote = "";
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (character === quote && value[index - 1] !== "\\") quote = "";
      continue;
    }
    if (character === "'" || character === '"') quote = character;
    else if (character === ",") {
      items.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (quote) fail(`${label} contains an unterminated quoted value`);
  items.push(value.slice(start).trim());
  return items.filter(Boolean);
}

function parseYamlScalar(value, label) {
  const source = value.trim();
  if (source === "") return "";
  if (source.startsWith("[") || source.endsWith("]")) {
    if (!source.startsWith("[") || !source.endsWith("]")) fail(`${label} contains an invalid flow array`);
    const body = source.slice(1, -1).trim();
    return body ? splitYamlFlowItems(body, label).map((item) => parseYamlScalar(item, label)) : [];
  }
  if (source.startsWith('"') || source.endsWith('"')) {
    if (!source.startsWith('"') || !source.endsWith('"')) fail(`${label} contains an unterminated double-quoted value`);
    try {
      return JSON.parse(source);
    } catch (error) {
      fail(`${label} contains an invalid double-quoted value: ${error.message}`);
    }
  }
  if (source.startsWith("'") || source.endsWith("'")) {
    if (!source.startsWith("'") || !source.endsWith("'")) fail(`${label} contains an unterminated single-quoted value`);
    return source.slice(1, -1).replace(/''/gu, "'");
  }
  if (/^(?:null|~)$/iu.test(source)) return null;
  if (/^(?:true|false)$/iu.test(source)) return source.toLowerCase() === "true";
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(source)) return Number(source);
  if (/^[|>!&*{}\]]/u.test(source) || source.startsWith("- ")) {
    fail(`${label} uses unsupported YAML syntax; use mappings and flow arrays only`);
  }
  return source;
}

function parseForgeYaml(source, label) {
  const rootValue = {};
  const stack = [{ indent: -2, value: rootValue }];
  const lines = String(source).split(/\r?\n/u);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const original = lines[lineNumber];
    if (original.includes("\t")) fail(`${label}:${lineNumber + 1} uses tabs; use two-space indentation`);
    const withoutComment = stripYamlComment(original);
    if (!withoutComment.trim()) continue;
    const indent = withoutComment.length - withoutComment.trimStart().length;
    if (indent % 2 !== 0) fail(`${label}:${lineNumber + 1} must use two-space indentation`);
    const content = withoutComment.trim();
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/u.exec(content);
    if (!match) fail(`${label}:${lineNumber + 1} must be a key: value mapping`);
    while (stack.length > 1 && stack.at(-1).indent >= indent) stack.pop();
    const parent = stack.at(-1);
    if (indent !== parent.indent + 2) fail(`${label}:${lineNumber + 1} has invalid indentation`);
    const key = match[1];
    if (Object.hasOwn(parent.value, key)) fail(`${label}:${lineNumber + 1} repeats key ${key}`);
    const rawValue = match[2].trim();
    if (!rawValue) {
      const child = {};
      parent.value[key] = child;
      stack.push({ indent, value: child });
    } else {
      parent.value[key] = parseYamlScalar(rawValue, `${label}:${lineNumber + 1}`);
    }
  }
  return rootValue;
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be a mapping`);
  return value;
}

function allowedKeys(value, allowed, label, dynamic = () => false) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key) && !dynamic(key)) fail(`${label} contains unsupported key ${key}`);
  }
}

function requiredString(value, label) {
  const result = cleanLine(value);
  if (!result) fail(`${label} is required`);
  return result;
}

function forgeNumber(value, label, { integer = false, minimum = 0 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || (integer && !Number.isInteger(number))) {
    fail(`${label} must be ${integer ? "an integer" : "a number"} >= ${minimum}`);
  }
  return number;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function forgeRole(value, label) {
  const role = requireObject(value, label);
  allowedKeys(role, ["agent", "model", "enabled"], label);
  return {
    agent: requiredString(role.agent, `${label}.agent`),
    model: requiredString(role.model, `${label}.model`),
    ...(role.enabled !== undefined ? { enabled: toggle(role.enabled, true) } : {}),
  };
}

function applyForgeCliOverrides(config, values, requestedRoute) {
  const route = cleanLine(requestedRoute || values.route || config.run.route).toUpperCase();
  config.run.route = route;
  if (values.summary !== undefined) config.run.objective = cleanLine(values.summary);
  if (values.preset !== undefined) config.run.preset = cleanLine(values.preset);

  if (values.planner !== undefined) config.roles.planner.agent = cleanLine(values.planner);
  if (values["planner-model"] !== undefined) config.roles.planner.model = cleanLine(values["planner-model"]);
  if (values.builder !== undefined) {
    const builder = cleanLine(values.builder);
    config.roles.frontend.agent = builder;
    config.roles.backend.agent = builder;
    if (values["frontend-model"] === undefined && values["backend-model"] === undefined) {
      config.roles.backend.model = config.roles.frontend.model;
    }
  }
  if (values.frontend !== undefined) config.roles.frontend.agent = cleanLine(values.frontend);
  if (values.backend !== undefined) config.roles.backend.agent = cleanLine(values.backend);
  if (values.reviewer !== undefined) config.roles.reviewer.agent = cleanLine(values.reviewer);
  if (values["assets-agent"] !== undefined) config.roles.assets.agent = cleanLine(values["assets-agent"]);
  for (const role of ["frontend", "backend", "reviewer", "assets"]) {
    if (values[`${role}-model`] !== undefined) config.roles[role].model = cleanLine(values[`${role}-model`]);
  }
  if (values["assets-enabled"] !== undefined) config.roles.assets.enabled = toggle(values["assets-enabled"], config.roles.assets.enabled);

  if (values["inspiration-screenshots"] !== undefined) {
    config.intake.inspiration_screenshots = cleanLine(values["inspiration-screenshots"]).toLowerCase();
  }
  if (route === "FAST") {
    config.run.preset = "fast";
    config.review.policy = "direct";
    config.review.depth = "none";
  } else {
    if (values["review-policy"] !== undefined) config.review.policy = cleanLine(values["review-policy"]).toLowerCase();
    if (values["review-depth"] !== undefined) {
      config.review.depth = cleanLine(values["review-depth"]).toLowerCase();
    } else if (values.preset !== undefined && cleanLine(values.preset).toLowerCase() !== "one-shot-app") {
      config.review.depth = "targeted";
    }
  }
  if (values["criteria-ids"] !== undefined) {
    config.review.rubric.axes = acceptanceCriteria(values["criteria-ids"]);
    for (const key of Object.keys(config.review.rubric)) {
      if (!key.endsWith("_floor") || key === "axis_floor") continue;
      const axis = key.slice(0, -"_floor".length).replace(/_/gu, "-");
      if (!config.review.rubric.axes.includes(axis)) delete config.review.rubric[key];
    }
  }
  if (values["rubric-scale"] !== undefined) config.review.rubric.scale = Number(values["rubric-scale"]);
  if (values["green-mean"] !== undefined) config.review.rubric.green_mean = Number(values["green-mean"]);
  if (values["axis-floor"] !== undefined) config.review.rubric.axis_floor = Number(values["axis-floor"]);
  for (const axis of config.review.rubric.axes || []) {
    const flag = `${axis}-floor`;
    if (values[flag] !== undefined) config.review.rubric[flag.replace(/-/gu, "_")] = Number(values[flag]);
  }

  if (values["max-attempts"] !== undefined || values["max-cycles"] !== undefined) {
    config.caps.max_attempts = Number(values["max-attempts"] ?? values["max-cycles"]);
  }
  if (values["max-reds"] !== undefined) config.caps.max_reds = Number(values["max-reds"]);
  if (values["max-runner-failures"] !== undefined) config.caps.max_runner_failures = Number(values["max-runner-failures"]);
  if (values["budget-mode"] !== undefined) {
    const mode = cleanLine(values["budget-mode"]).toLowerCase();
    config.budget.mode = mode === "user_fixed" ? "fixed" : mode;
  }
  if (values["token-limit"] !== undefined && cleanLine(values["token-limit"]).toLowerCase() !== "auto") {
    config.budget.tokens = Number(values["token-limit"]);
  }
  if (values["weekly-token-limit"] !== undefined) {
    const weekly = cleanLine(values["weekly-token-limit"]).toLowerCase();
    config.budget.weekly_cap = ["unknown", "none", "unset"].includes(weekly) ? null : Number(values["weekly-token-limit"]);
  }
  if (values.artifact !== undefined) config.delivery.artifact = cleanLine(values.artifact).toLowerCase();
  if (values.platform !== undefined) config.delivery.platform = cleanLine(values.platform).toLowerCase();
  if (values["log-mode"] !== undefined) config.notifications.mode = cleanLine(values["log-mode"]).toLowerCase();
  return config;
}

function validateForgeConfig(config, { enforceModelDiversity = false } = {}) {
  const top = requireObject(config, "forge config");
  allowedKeys(top, ["run", "roles", "intake", "review", "caps", "budget", "delivery", "notifications"], "forge config");
  for (const section of ["run", "roles", "intake", "review", "caps", "budget", "delivery", "notifications"]) {
    requireObject(top[section], `forge.${section}`);
  }

  allowedKeys(top.run, ["objective", "route", "preset"], "forge.run");
  top.run.objective = cleanLine(top.run.objective);
  top.run.route = requiredString(top.run.route, "forge.run.route").toUpperCase();
  if (!["FAST", "LOOP"].includes(top.run.route)) fail("forge.run.route must be FAST or LOOP");
  top.run.preset = requiredString(top.run.preset, "forge.run.preset").toLowerCase();
  if (!["fast", "one-shot-app", "bug-fix", "vanilla", "custom"].includes(top.run.preset)) {
    fail("forge.run.preset must be fast, one-shot-app, bug-fix, vanilla, or custom");
  }

  allowedKeys(top.roles, ["planner", "frontend", "backend", "reviewer", "assets"], "forge.roles");
  for (const roleName of ["planner", "frontend", "backend", "reviewer", "assets"]) {
    top.roles[roleName] = forgeRole(top.roles[roleName], `forge.roles.${roleName}`);
  }
  top.roles.assets.enabled = top.roles.assets.enabled ?? true;
  const plannerAgent = top.roles.planner.agent.toLowerCase();
  const frontendAgent = top.roles.frontend.agent.toLowerCase();
  const backendAgent = top.roles.backend.agent.toLowerCase();
  const reviewerAgent = top.roles.reviewer.agent.toLowerCase();
  const assetsAgent = top.roles.assets.agent.toLowerCase();
  if (reviewerAgent === frontendAgent || reviewerAgent === backendAgent || reviewerAgent === plannerAgent) {
    fail("forge reviewer agent must differ from planner and every builder agent");
  }
  if (plannerAgent === frontendAgent || plannerAgent === backendAgent || (top.roles.assets.enabled && plannerAgent === assetsAgent)) {
    fail("forge planner agent must differ from builder and assets agents");
  }
  if (frontendAgent === backendAgent && top.roles.frontend.model.toLowerCase() !== top.roles.backend.model.toLowerCase()) {
    fail("a shared frontend/backend agent requires the same model for a single-builder run");
  }
  if (top.roles.assets.enabled && assetsAgent !== frontendAgent && assetsAgent !== backendAgent && assetsAgent === reviewerAgent) {
    fail("forge assets agent cannot reuse the reviewer agent");
  }
  if (enforceModelDiversity) {
    const reviewerModel = top.roles.reviewer.model.toLowerCase();
    const conflictingRoles = ["frontend", "backend"].filter((role) => top.roles[role].model.toLowerCase() === reviewerModel);
    if (conflictingRoles.length) {
      fail(`reviewer model must differ from every builder model; conflicts with ${conflictingRoles.join(" and ")}`);
    }
  }

  allowedKeys(top.intake, ["inspiration_screenshots"], "forge.intake");
  top.intake.inspiration_screenshots = requiredString(top.intake.inspiration_screenshots, "forge.intake.inspiration_screenshots").toLowerCase();
  if (!["ask", "optional", "skip"].includes(top.intake.inspiration_screenshots)) {
    fail("forge.intake.inspiration_screenshots must be ask, optional, or skip");
  }

  allowedKeys(top.review, ["policy", "depth", "rubric"], "forge.review");
  top.review.policy = requiredString(top.review.policy, "forge.review.policy").toLowerCase();
  top.review.depth = requiredString(top.review.depth, "forge.review.depth").toLowerCase();
  if (top.run.route === "FAST") {
    if (top.review.policy !== "direct" || top.review.depth !== "none") fail("FAST forge config requires direct/none review");
  } else {
    if (!["reviewer-owned-black-box", "user-device-acceptance"].includes(top.review.policy)) {
      fail("LOOP forge.review.policy must be reviewer-owned-black-box or user-device-acceptance");
    }
    if (!["human", "targeted", "full"].includes(top.review.depth)) fail("LOOP forge.review.depth must be human, targeted, or full");
    if (top.review.policy === "user-device-acceptance" && top.review.depth !== "human") {
      fail("user-device-acceptance forge config requires review depth human");
    }
    if (top.review.policy === "reviewer-owned-black-box" && !["targeted", "full"].includes(top.review.depth)) {
      fail("reviewer-owned-black-box forge config requires targeted or full depth");
    }
  }
  const rubric = requireObject(top.review.rubric, "forge.review.rubric");
  allowedKeys(rubric, ["axes", "scale", "green_mean", "axis_floor"], "forge.review.rubric", (key) => /^[a-z0-9][a-z0-9_]*_floor$/u.test(key));
  rubric.axes = acceptanceCriteria(Array.isArray(rubric.axes) ? rubric.axes.join(",") : rubric.axes);
  rubric.scale = forgeNumber(rubric.scale, "forge.review.rubric.scale", { integer: true, minimum: 1 });
  rubric.green_mean = forgeNumber(rubric.green_mean, "forge.review.rubric.green_mean", { minimum: 1 });
  rubric.axis_floor = forgeNumber(rubric.axis_floor, "forge.review.rubric.axis_floor", { minimum: 1 });
  if (rubric.green_mean > rubric.scale) fail("forge review green_mean cannot exceed scale");
  if (rubric.axis_floor > rubric.scale) fail("forge review axis_floor cannot exceed scale");
  for (const [key, value] of Object.entries(rubric)) {
    if (!key.endsWith("_floor") || key === "axis_floor") continue;
    const axis = key.slice(0, -"_floor".length).replace(/_/gu, "-");
    if (!rubric.axes.includes(axis)) fail(`forge review floor ${key} has no matching configured axis`);
    const floor = forgeNumber(value, `forge.review.rubric.${key}`, { minimum: rubric.axis_floor });
    if (floor > rubric.scale) fail(`forge.review.rubric.${key} cannot exceed scale`);
    rubric[key] = floor;
  }

  allowedKeys(top.caps, ["max_attempts", "max_reds", "max_runner_failures"], "forge.caps");
  for (const key of ["max_attempts", "max_reds", "max_runner_failures"]) {
    top.caps[key] = forgeNumber(top.caps[key], `forge.caps.${key}`, { integer: true, minimum: 1 });
  }
  if (top.caps.max_reds > top.caps.max_attempts) fail("forge max_reds cannot exceed max_attempts");

  allowedKeys(top.budget, ["mode", "tokens", "weekly_cap"], "forge.budget");
  top.budget.mode = requiredString(top.budget.mode, "forge.budget.mode").toLowerCase();
  if (!["ai_selected", "fixed"].includes(top.budget.mode)) fail("forge.budget.mode must be ai_selected or fixed");
  top.budget.tokens = forgeNumber(top.budget.tokens, "forge.budget.tokens", { integer: true, minimum: 1 });
  if (top.budget.weekly_cap !== null) {
    top.budget.weekly_cap = forgeNumber(top.budget.weekly_cap, "forge.budget.weekly_cap", { integer: true, minimum: 1 });
  }

  allowedKeys(top.delivery, ["artifact", "platform"], "forge.delivery");
  top.delivery.artifact = requiredString(top.delivery.artifact, "forge.delivery.artifact").toLowerCase();
  if (!["expo-go-store", "eas-go", "dev-build", "apk"].includes(top.delivery.artifact)) {
    fail("forge.delivery.artifact must name an exact supported channel");
  }
  top.delivery.platform = requiredString(top.delivery.platform, "forge.delivery.platform").toLowerCase();
  if (!["android", "ios", "web"].includes(top.delivery.platform)) fail("forge.delivery.platform must be android, ios, or web");

  allowedKeys(top.notifications, ["channel", "mode"], "forge.notifications");
  top.notifications.channel = requiredString(top.notifications.channel, "forge.notifications.channel").toLowerCase();
  top.notifications.mode = validateLogMode(top.notifications.mode);
  return top;
}

function resolveForgeConfig(values, route, { enforceModelDiversity = false } = {}) {
  const sourcePath = existsSync(projectForgePath) ? projectForgePath : forgeTemplatePath;
  if (!existsSync(sourcePath)) fail(`missing forge config: expected ${projectForgePath} or ${forgeTemplatePath}`);
  const source = readFileSync(sourcePath, "utf8");
  let parsed;
  try {
    parsed = parseForgeYaml(source, sourcePath);
  } catch (error) {
    if (error?.message?.startsWith("AppForge state error:")) throw error;
    fail(`cannot parse forge config ${sourcePath}: ${error.message}`);
  }
  const resolved = validateForgeConfig(
    applyForgeCliOverrides(cloneJson(parsed), values, route),
    { enforceModelDiversity: enforceModelDiversity && cleanLine(route || values.route || parsed.run?.route).toUpperCase() === "LOOP" },
  );
  return {
    schemaVersion: 1,
    source: sourcePath === projectForgePath ? "project" : "skill-template",
    sourcePath: sourcePath === projectForgePath ? "appforge/forge.yaml" : "templates/forge.yaml",
    sourceSha256: createHash("sha256").update(source).digest("hex"),
    resolved,
  };
}

function forgeRunValues(forge, values) {
  const config = forge.resolved;
  return {
    ...values,
    route: config.run.route,
    preset: config.run.preset,
    planner: config.roles.planner.agent,
    builder: config.roles.frontend.agent === config.roles.backend.agent
      && config.roles.frontend.model.toLowerCase() === config.roles.backend.model.toLowerCase()
      ? config.roles.frontend.agent
      : config.roles.frontend.agent,
    reviewer: config.roles.reviewer.agent,
    "review-policy": config.review.policy,
    "review-depth": config.review.depth,
    "criteria-ids": config.review.rubric.axes.join(","),
    "max-attempts": String(config.caps.max_attempts),
    "max-reds": String(config.caps.max_reds),
    "max-runner-failures": String(config.caps.max_runner_failures),
    "budget-mode": config.budget.mode === "fixed" ? "user_fixed" : config.budget.mode,
    "token-limit": String(config.budget.tokens),
    "weekly-token-limit": config.budget.weekly_cap === null ? "unknown" : String(config.budget.weekly_cap),
    "log-mode": config.notifications.mode,
  };
}

function positiveInteger(value, label, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) fail(`${label} must be a positive integer`);
  return parsed;
}

function tokenLimit(value, fallback) {
  if (value === undefined) return fallback;
  if (String(value).toLowerCase() === "auto") return null;
  return positiveInteger(value, "--token-limit", fallback);
}

function weeklyTokenLimit(value, fallback = null) {
  if (value === undefined) return fallback;
  if (["unknown", "none", "unset"].includes(String(value).toLowerCase())) return null;
  return positiveInteger(value, "--weekly-token-limit", fallback);
}

function plannedWeeklyPercent(tokenBudget, weeklyLimit) {
  if (!Number.isInteger(tokenBudget) || !Number.isInteger(weeklyLimit)) return null;
  return Number(((tokenBudget / weeklyLimit) * 100).toFixed(1));
}

function formatPercent(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function emptyChatgptUsage(status = "unavailable", reason = "") {
  return {
    status,
    source: "openclaw-provider-usage",
    windowLabel: "",
    usedPercent: null,
    remainingPercent: null,
    resetAt: "",
    observedAt: "",
    checkedAt: now(),
    reason: cleanLine(reason),
  };
}

function normaliseChatgptUsage(value) {
  if (!value || typeof value !== "object") return emptyChatgptUsage("not_checked");
  const usedPercent = Number(value.usedPercent);
  const remainingPercent = Number(value.remainingPercent);
  const validPercentages = Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100
    && Number.isFinite(remainingPercent) && remainingPercent >= 0 && remainingPercent <= 100;
  const status = ["available", "stale"].includes(cleanLine(value.status).toLowerCase()) && validPercentages
    ? cleanLine(value.status).toLowerCase()
    : cleanLine(value.status).toLowerCase() === "disabled" ? "disabled" : "unavailable";
  return {
    status,
    source: cleanLine(value.source || "openclaw-provider-usage"),
    windowLabel: cleanLine(value.windowLabel),
    usedPercent: validPercentages ? usedPercent : null,
    remainingPercent: validPercentages ? remainingPercent : null,
    resetAt: cleanLine(value.resetAt),
    observedAt: cleanLine(value.observedAt),
    checkedAt: cleanLine(value.checkedAt || now()),
    reason: cleanLine(value.reason),
  };
}

function weeklyUsageWindow(windows, observedAtMs) {
  if (!Array.isArray(windows)) return null;
  const named = windows.find((window) => /^(?:week|weekly|168h)$/i.test(cleanLine(window?.label)));
  if (named) return named;
  return windows.find((window) => {
    const resetAt = Number(window?.resetAt);
    return Number.isFinite(resetAt) && Number.isFinite(observedAtMs)
      && resetAt - observedAtMs >= 6 * 24 * 60 * 60 * 1000
      && resetAt - observedAtMs <= 8 * 24 * 60 * 60 * 1000;
  }) || null;
}

function refreshChatgptUsage(previousValue) {
  const previous = normaliseChatgptUsage(previousValue);
  if (["off", "false", "0", "no"].includes(String(process.env.APPFORGE_CHATGPT_USAGE || "").toLowerCase())) {
    return emptyChatgptUsage("disabled", "disabled by APPFORGE_CHATGPT_USAGE");
  }

  const cacheMs = Number(process.env.APPFORGE_CHATGPT_USAGE_CACHE_MS || 300000);
  const checkedAtMs = Date.parse(previous.checkedAt);
  if (["available", "stale"].includes(previous.status) && Number.isFinite(cacheMs) && cacheMs >= 0
    && Number.isFinite(checkedAtMs) && Date.now() - checkedAtMs < cacheMs) {
    return previous;
  }

  const openclawBin = process.env.OPENCLAW_BIN || "openclaw";
  const result = runChildProcess(openclawBin, ["status", "--json", "--usage"], {
    encoding: "utf8",
    env: process.env,
    timeout: 20000,
  });
  const failure = (reason) => {
    const cleaned = cleanLine(reason || "weekly OpenAI usage snapshot unavailable").slice(0, 240);
    if (["available", "stale"].includes(previous.status)) {
      return { ...previous, status: "stale", checkedAt: now(), reason: cleaned };
    }
    return emptyChatgptUsage("unavailable", cleaned);
  };

  if (result.status !== 0) {
    return failure(result.stderr || result.stdout || result.error?.message);
  }

  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch (error) {
    return failure(`invalid OpenClaw usage JSON: ${error.message}`);
  }

  const usage = payload?.usage;
  const provider = usage?.providers?.find((candidate) => cleanLine(candidate?.provider).toLowerCase() === "openai")
    || usage?.providers?.find((candidate) => cleanLine(candidate?.displayName).toLowerCase() === "openai");
  const observedAtMs = Number(usage?.updatedAt);
  const window = weeklyUsageWindow(provider?.windows, observedAtMs);
  const usedPercent = Number(window?.usedPercent);
  if (!provider || !window || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    return failure("OpenClaw returned no valid weekly OpenAI usage window");
  }

  const resetAtMs = Number(window.resetAt);
  return {
    status: "available",
    source: "openclaw-provider-usage",
    windowLabel: cleanLine(window.label),
    usedPercent,
    remainingPercent: Number((100 - usedPercent).toFixed(1)),
    resetAt: Number.isFinite(resetAtMs) ? new Date(resetAtMs).toISOString() : "",
    observedAt: Number.isFinite(observedAtMs) ? new Date(observedAtMs).toISOString() : "",
    checkedAt: now(),
    reason: "",
  };
}

function chatgptUsageSummary(usage) {
  const snapshot = normaliseChatgptUsage(usage);
  if (["available", "stale"].includes(snapshot.status)) {
    const stale = snapshot.status === "stale" ? "; last known snapshot" : "";
    return `${formatPercent(snapshot.usedPercent)}% used (${formatPercent(snapshot.remainingPercent)}% remaining${stale})`;
  }
  if (snapshot.status === "disabled") return "not shown because account-usage checks are disabled";
  return "unavailable — AppForge could not read the authenticated weekly usage snapshot";
}

function chatgptUsageNotificationSummary(usage) {
  const snapshot = normaliseChatgptUsage(usage);
  const source = ["available", "stale"].includes(snapshot.status) ? ", as reported by OpenClaw" : "";
  return `${chatgptUsageSummary(snapshot)}${source}`;
}

function budgetSummary(budget) {
  const amount = Number.isInteger(budget.tokenLimit)
    ? `${budget.tokenLimit.toLocaleString("en-US")} active-token lane ceiling`
    : "Auto active-token budget";
  if (Number.isFinite(budget.plannedWeeklyPercent)) {
    return `${amount}; this run is ${formatPercent(budget.plannedWeeklyPercent)}% of the configured ${budget.weeklyTokenLimit.toLocaleString("en-US")}-token AppForge weekly planning cap`;
  }
  if (Number.isInteger(budget.weeklyTokenLimit)) {
    return `${amount}; AppForge planning-cap share unavailable`;
  }
  return `${amount}; AppForge weekly planning cap not configured`;
}

function acceptanceCriteria(value, fallback = ["configured-success"]) {
  const source = value === undefined ? fallback : String(value).split(",");
  const ids = source.map((item) => cleanLine(item).toLowerCase()).filter(Boolean);
  if (ids.length === 0) fail("at least one acceptance criterion ID is required");
  if (ids.some((id) => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))) {
    fail("acceptance criterion IDs must use lowercase letters, numbers, and hyphens");
  }
  if (new Set(ids).size !== ids.length) fail("acceptance criterion IDs must be unique");
  return ids;
}

const blackBoxSanityIds = [
  "launch-navigation",
  "primary-journey",
  "input-keyboard",
  "persistence-relaunch",
  "permissions-denial",
  "offline-errors",
  "loading-empty",
  "crash-runtime",
];
const nonWaivableBlackBoxSanityIds = new Set(["launch-navigation", "primary-journey", "crash-runtime"]);

function validateReviewPolicy(value, route, fallback, allowLegacy = false) {
  const policy = cleanLine(value || fallback || (route === "FAST" ? "direct" : "reviewer-owned-black-box")).toLowerCase();
  if (route === "FAST") {
    if (policy !== "direct") fail("FAST review policy must be direct");
    return policy;
  }
  if (policy === "legacy-evidence" && allowLegacy) return policy;
  if (!["reviewer-owned-black-box", "user-device-acceptance"].includes(policy)) {
    fail("LOOP review policy must be reviewer-owned-black-box or user-device-acceptance");
  }
  return policy;
}

function validateReviewDepth(value, route, fallback) {
  if (route === "FAST") return "none";
  const depth = cleanLine(value || fallback || "targeted").toLowerCase();
  if (!["human", "targeted", "full"].includes(depth)) fail("LOOP review depth must be human, targeted, or full");
  return depth;
}

function reviewLimits(depth) {
  return depth === "full"
    ? { maxCharterJourneys: 12, maxCopyStates: 80, timeoutMinutes: 25 }
    : depth === "human"
      ? { maxCharterJourneys: 5, maxCopyStates: 24, timeoutMinutes: 0 }
    : { maxCharterJourneys: 5, maxCopyStates: 24, timeoutMinutes: 15 };
}

function emptyRunner() {
  return {
    status: "idle",
    attempt: 0,
    classification: "",
    reportPath: "",
    reportSha256: "",
    candidateRevision: "",
    result: "",
    elapsedSeconds: null,
    completedAt: "",
    evidence: "",
  };
}

function normaliseRunner(value) {
  if (!value || typeof value !== "object") return emptyRunner();
  return {
    status: cleanLine(value.status || "idle").toLowerCase(),
    attempt: Number(value.attempt || 0),
    classification: cleanLine(value.classification).toLowerCase(),
    reportPath: cleanLine(value.reportPath),
    reportSha256: cleanLine(value.reportSha256).toLowerCase(),
    candidateRevision: cleanLine(value.candidateRevision).toLowerCase(),
    result: cleanLine(value.result).toLowerCase(),
    elapsedSeconds: value.elapsedSeconds === null || value.elapsedSeconds === undefined || value.elapsedSeconds === ""
      ? null
      : Number.isFinite(Number(value.elapsedSeconds)) ? Number(value.elapsedSeconds) : null,
    completedAt: cleanLine(value.completedAt),
    evidence: cleanLine(value.evidence),
  };
}

function normaliseValueLedger(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === "object").map((item) => ({
    attempt: Number(item.attempt || 0),
    verdict: cleanLine(item.verdict).toUpperCase(),
    findingsTotal: Number(item.findingsTotal || 0),
    uniqueMaterial: item.uniqueMaterial === null || item.uniqueMaterial === undefined ? null : Number(item.uniqueMaterial),
    alreadyKnown: item.alreadyKnown === null || item.alreadyKnown === undefined ? null : Number(item.alreadyKnown),
    infrastructure: item.infrastructure === null || item.infrastructure === undefined ? null : Number(item.infrastructure),
    falsePositive: item.falsePositive === null || item.falsePositive === undefined ? null : Number(item.falsePositive),
    fixesVerified: item.fixesVerified === null || item.fixesVerified === undefined ? null : Number(item.fixesVerified),
    reviewerRuntimeMs: Number.isFinite(Number(item.reviewerRuntimeMs)) ? Number(item.reviewerRuntimeMs) : null,
    usage: item.usage && typeof item.usage === "object" ? item.usage : null,
    telemetryReliable: item.telemetryReliable === true,
    notes: cleanLine(item.notes),
    recordedAt: cleanLine(item.recordedAt),
  }));
}

function presetDefaults(preset, route) {
  if (route === "FAST" || preset === "fast") {
    return {
      preset: "fast",
      success: "The requested change passes its scoped functional checks",
      evidence: "Smallest relevant runtime, type, lint, test, and visible-UI checks",
      stopRule: "Stop after direct verification and report the result",
      maxAttempts: 1,
      maxReds: 1,
      maxRunnerFailures: 1,
      budgetMode: "ai_selected",
      tokenLimit: 12000,
      budgetNote: "Compact budget for a small, reversible change",
      criteriaIds: ["scoped-functionality"],
      reviewPolicy: "direct",
      reviewDepth: "none",
    };
  }
  if (preset === "one-shot-app") {
    return {
      preset: "one-shot-app",
      success: "The new app satisfies its configured observable acceptance checks",
      evidence: "Deterministic checks, verified Expo Go preview, rendered-screen evidence, device-run evidence, and an independent review packet",
      stopRule: "Stop on computed GREEN or at the configured attempt, RED, runner, or provider cap",
      maxAttempts: 2,
      maxReds: 2,
      maxRunnerFailures: 2,
      budgetMode: "ai_selected",
      tokenLimit: 2500000,
      budgetNote: "One-shot app active-token ceiling; checkpoint at 1,500,000 and preserve room for independent review",
      criteriaIds: ["functionality", "design", "originality", "security", "craft", "ux-copy"],
      reviewPolicy: "reviewer-owned-black-box",
      reviewDepth: "full",
    };
  }
  if (preset === "vanilla") {
    return {
      preset: "vanilla",
      success: "The independent reviewer accepts functionality, UX/UI, originality, and craft with zero critical defects",
      evidence: "Runtime checks plus screenshots for every visible surface under review",
      stopRule: "Stop after one independent verdict; report findings if not accepted",
      maxAttempts: 1,
      maxReds: 1,
      maxRunnerFailures: 2,
      budgetMode: "ai_selected",
      tokenLimit: 30000,
      budgetNote: "Standard one-shot implementation and independent review budget",
      criteriaIds: ["functionality", "design", "originality", "craft"],
      reviewPolicy: "reviewer-owned-black-box",
      reviewDepth: "targeted",
    };
  }
  return {
    preset: "custom",
    success: "The configured contract acceptance checks pass with the required evidence",
    evidence: "Evidence named in the contract and confirmed run policy",
    stopRule: "Stop on configured success or the configured attempt cap",
    maxAttempts: 2,
    maxReds: 2,
    maxRunnerFailures: 2,
    budgetMode: "ai_selected",
    tokenLimit: 2500000,
    budgetNote: "One-shot app active-token ceiling; checkpoint at 1,500,000 and preserve room for independent review",
    criteriaIds: ["configured-success"],
    reviewPolicy: "reviewer-owned-black-box",
    reviewDepth: "targeted",
  };
}

function validateSuccessStatus(value) {
  const status = cleanLine(value || "pending").toLowerCase();
  if (!["pending", "met", "unmet", "waived"].includes(status)) {
    fail(`invalid success status ${status}`);
  }
  return status;
}

function validateBudgetMode(value) {
  const mode = cleanLine(value || "ai_selected").toLowerCase();
  if (!["ai_selected", "user_fixed", "unbounded"].includes(mode)) {
    fail(`invalid budget mode ${mode}`);
  }
  return mode;
}

function validateLogMode(value, fallback = "simple") {
  const mode = cleanLine(value || fallback).toLowerCase();
  if (!["simple", "detailed"].includes(mode)) fail(`invalid log mode ${mode}; use simple or detailed`);
  return mode;
}

const eventTypes = new Set([
  "run-initialized",
  "run-configured",
  "run-resumed",
  "intake-started",
  "intake-completed",
  "assets-generated",
  "build-started",
  "build-completed",
  "review-started",
  "review-charter-started",
  "review-analysis-started",
  "review-completed",
  "runner-started",
  "runner-completed",
  "runner-failed",
  "review-value-recorded",
  "human-test-handoff",
  "preview-expired",
  "preview-ready",
  "evidence-recorded",
  "handoff-delivered",
  "handoff-acknowledged",
  "blocked",
  "completed",
  "state-updated",
]);

function validateEventType(value, fallback = "state-updated") {
  const type = cleanLine(value || fallback).toLowerCase();
  if (!eventTypes.has(type)) fail(`invalid event type ${type}`);
  return type;
}

function inferLegacyEventType(event) {
  const message = cleanLine(event?.message).toLowerCase();
  const phase = cleanLine(event?.phase).toLowerCase();
  const status = cleanLine(event?.status).toLowerCase();
  const handoffStatus = cleanLine(event?.handoffStatus).toLowerCase();
  const verdict = cleanLine(event?.verdict).toUpperCase();
  if (status === "complete") return "completed";
  if (status === "blocked" || phase === "blocker") return "blocked";
  if (verdict && verdict !== "PENDING") return "review-completed";
  if (handoffStatus === "delivered") return "handoff-delivered";
  if (phase === "build" && /\b(?:completed|finished|ready for review)\b/u.test(message)) return "build-completed";
  if (phase === "build" && /\b(?:started|received|began|underway)\b/u.test(message)) return "build-started";
  if (message.includes("preview") || message.includes("expo go")) return "preview-ready";
  if (phase === "review" && /\b(?:started|began|checking|reviewing)\b/u.test(message)) return "review-started";
  if (phase === "contract") return "run-initialized";
  return "state-updated";
}

function normaliseEvents(events) {
  if (!Array.isArray(events)) return [];
  return events.map((event) => ({
    ...event,
    type: validateEventType(event?.type, inferLegacyEventType(event)),
  }));
}

function emptyHandoff() {
  return {
    status: "idle",
    from: "",
    to: "",
    attempt: 0,
    packetPath: "",
    packetSha256: "",
    findingsCount: 0,
    createdAt: "",
    deliveredAt: "",
    deliveredBy: "",
    acknowledgedAt: "",
    acknowledgedBy: "",
    requiredBuilders: [],
    acknowledgments: [],
  };
}

function emptyIntake(mode = "skip", required = false) {
  const skipped = mode === "skip" || !required;
  return {
    mode,
    required,
    status: skipped ? "skipped" : "pending",
    files: [],
    startedAt: "",
    completedAt: skipped ? now() : "",
  };
}

function normaliseIntake(value, forgeConfig) {
  const mode = cleanLine(value?.mode || forgeConfig?.resolved?.intake?.inspiration_screenshots || "skip").toLowerCase();
  const required = value?.required === true;
  const status = cleanLine(value?.status || (mode === "skip" || !required ? "skipped" : "pending")).toLowerCase();
  if (!["pending", "in_progress", "completed", "skipped"].includes(status)) fail(`invalid intake status ${status}`);
  const files = Array.isArray(value?.files) ? value.files.map((item) => cleanLine(item)).filter(Boolean) : [];
  if (files.length > 5 || new Set(files).size !== files.length) fail("intake accepts at most five unique inspiration screenshots");
  return {
    mode,
    required,
    status,
    files,
    startedAt: cleanLine(value?.startedAt),
    completedAt: cleanLine(value?.completedAt || (status === "skipped" ? now() : "")),
  };
}

function emptyAssets(enabled = false) {
  return {
    enabled,
    status: enabled ? "pending" : "disabled",
    manifestPath: "",
    manifestSha256: "",
    files: [],
    generatedAt: "",
  };
}

function normaliseAssets(value, forgeConfig) {
  const enabled = value?.enabled ?? forgeConfig?.resolved?.roles?.assets?.enabled === true;
  const status = cleanLine(value?.status || (enabled ? "pending" : "disabled")).toLowerCase();
  if (!["disabled", "pending", "generated"].includes(status)) fail(`invalid assets status ${status}`);
  return {
    enabled,
    status,
    manifestPath: cleanLine(value?.manifestPath),
    manifestSha256: cleanLine(value?.manifestSha256).toLowerCase(),
    files: Array.isArray(value?.files) ? value.files.map((item) => cleanLine(item)).filter(Boolean) : [],
    generatedAt: cleanLine(value?.generatedAt),
  };
}

function configuredBuilderLanes(forgeConfig) {
  const roles = forgeConfig?.resolved?.roles;
  if (!roles?.frontend || !roles?.backend) return [];
  const frontend = { id: "frontend", roles: ["frontend"], agent: cleanLine(roles.frontend.agent), model: cleanLine(roles.frontend.model) };
  const backend = { id: "backend", roles: ["backend"], agent: cleanLine(roles.backend.agent), model: cleanLine(roles.backend.model) };
  if (sameAgent(frontend.agent, backend.agent) && frontend.model.toLowerCase() === backend.model.toLowerCase()) {
    return [{ id: "combined", roles: ["frontend", "backend"], agent: frontend.agent, model: frontend.model }];
  }
  return [frontend, backend];
}

function builderAgents(state) {
  const agents = configuredBuilderLanes(state.forgeConfig).map((lane) => lane.agent);
  return agents.length ? [...new Set(agents)] : [cleanLine(state.roles?.builder || "Takumi")];
}

function emptyBuild(forgeConfig, attempt = 0, completed = false) {
  const lanes = Object.fromEntries(configuredBuilderLanes(forgeConfig).map((lane) => [lane.id, {
    ...lane,
    status: completed ? "complete" : "pending",
    startedAt: "",
    completedAt: completed ? now() : "",
  }]));
  return {
    attempt,
    status: completed ? "complete" : attempt > 0 ? "pending" : "idle",
    lanes,
  };
}

function normaliseBuild(value, state) {
  const inferredComplete = state.attempt.current > 0;
  const base = emptyBuild(state.forgeConfig, state.attempt.current, inferredComplete);
  if (!value || typeof value !== "object" || Number(value.attempt) !== state.attempt.current) return base;
  for (const [id, lane] of Object.entries(base.lanes)) {
    const source = value.lanes?.[id];
    if (!source) continue;
    const status = cleanLine(source.status || lane.status).toLowerCase();
    if (!["pending", "in_progress", "complete"].includes(status)) fail(`invalid ${id} builder lane status ${status}`);
    Object.assign(lane, {
      status,
      startedAt: cleanLine(source.startedAt),
      completedAt: cleanLine(source.completedAt),
    });
  }
  const statuses = Object.values(base.lanes).map((lane) => lane.status);
  base.status = statuses.length > 0 && statuses.every((status) => status === "complete")
    ? "complete"
    : statuses.some((status) => status === "in_progress" || status === "complete")
      ? "in_progress"
      : state.attempt.current > 0 ? "pending" : "idle";
  return base;
}

function builderLanesForOwner(state, owner) {
  const name = cleanLine(owner);
  const matches = Object.values(state.build.lanes).filter((lane) => sameAgent(lane.agent, name));
  if (!matches.length) fail(`--owner must match a configured builder agent: ${builderAgents(state).join(" or ")}`);
  return matches;
}

function emptyHumanTestHandoff() {
  return {
    status: "idle",
    reason: "",
    provider: "",
    reviewer: "",
    builder: "",
    candidateRevision: "",
    preview: "",
    evidence: "",
    testInstructions: "",
    testChecklist: [],
    createdAt: "",
  };
}

function emptyPreviewVerification() {
  return { status: "idle", preview: "", candidateRevision: "", checkedAt: "", manifestUrl: "", manifestStatus: 0, bundleUrl: "", bundleStatus: 0, reportPath: "", reportSha256: "", expiredAt: "", supervisorUnit: "" };
}

function normalisePreviewVerification(value) {
  if (!value || typeof value !== "object" || cleanLine(value.status).toLowerCase() === "idle") return emptyPreviewVerification();
  return {
    status: cleanLine(value.status).toLowerCase(), preview: cleanLine(value.preview), candidateRevision: cleanLine(value.candidateRevision).toLowerCase(),
    checkedAt: cleanLine(value.checkedAt), manifestUrl: cleanLine(value.manifestUrl), manifestStatus: Number(value.manifestStatus || 0),
    bundleUrl: cleanLine(value.bundleUrl), bundleStatus: Number(value.bundleStatus || 0), reportPath: cleanLine(value.reportPath), reportSha256: cleanLine(value.reportSha256).toLowerCase(),
    expiredAt: cleanLine(value.expiredAt), supervisorUnit: cleanLine(value.supervisorUnit),
  };
}

function parseTestChecklist(value, fallback = "") {
  let items = [];
  if (value !== undefined) {
    try {
      const parsed = JSON.parse(String(value));
      if (!Array.isArray(parsed)) fail("--test-checklist-json must be a JSON array of plain-language checks");
      items = parsed;
    } catch (error) {
      if (error?.message?.startsWith("AppForge state error:")) throw error;
      fail(`invalid --test-checklist-json: ${error.message}`);
    }
  } else if (fallback) {
    items = [fallback];
  }
  const checklist = items.map((item) => cleanLine(item)).filter(Boolean);
  if (checklist.length < 1 || checklist.length > 8) fail("human test handoff requires 1-8 checklist items");
  if (checklist.some((item) => item.length > 500)) fail("each human test checklist item must be 500 characters or fewer");
  return checklist;
}

function normaliseHumanTestHandoff(value) {
  if (!value || typeof value !== "object" || cleanLine(value.status).toLowerCase() === "idle") {
    return emptyHumanTestHandoff();
  }
  return {
    status: cleanLine(value.status).toLowerCase(),
    reason: cleanLine(value.reason),
    provider: cleanLine(value.provider),
    reviewer: cleanLine(value.reviewer),
    builder: cleanLine(value.builder),
    candidateRevision: cleanLine(value.candidateRevision).toLowerCase(),
    preview: cleanLine(value.preview),
    evidence: cleanLine(value.evidence),
    testInstructions: cleanLine(value.testInstructions),
    testChecklist: Array.isArray(value.testChecklist)
      ? value.testChecklist.map((item) => cleanLine(item)).filter(Boolean)
      : cleanLine(value.testInstructions) ? [cleanLine(value.testInstructions)] : [],
    createdAt: cleanLine(value.createdAt),
  };
}

function handoffForPacket(state, status = "pending") {
  const packet = state.review.lastPacket;
  if (!packet) fail("review handoff requires a validated review packet");
  const requiredBuilders = builderAgents(state);
  return {
    status,
    from: state.roles.reviewer,
    to: status === "escalated" ? "User" : requiredBuilders.join(","),
    attempt: packet.attempt,
    packetPath: packet.path,
    packetSha256: packet.sha256,
    findingsCount: packet.findingsCount,
    createdAt: state.updatedAt,
    deliveredAt: "",
    deliveredBy: "",
    acknowledgedAt: "",
    acknowledgedBy: "",
    requiredBuilders,
    acknowledgments: [],
  };
}

function normaliseHandoff(state) {
  const source = state.handoff;
  if (!source || typeof source !== "object") {
    if (state.verdict?.result === "RED" && state.review.lastPacket) {
      return handoffForPacket(state, state.status === "stopped" ? "escalated" : "pending");
    }
    return emptyHandoff();
  }
  const status = cleanLine(source.status || "idle").toLowerCase();
  if (!["idle", "pending", "delivered", "acknowledged", "escalated"].includes(status)) {
    fail(`invalid handoff status ${status}`);
  }
  if (status === "idle") return emptyHandoff();
  return {
    status,
    from: cleanLine(source.from || state.roles.reviewer),
    to: cleanLine(source.to || (status === "escalated" ? "User" : state.roles.builder)),
    attempt: Number(source.attempt || state.review.lastPacket?.attempt || 0),
    packetPath: cleanLine(source.packetPath || state.review.lastPacket?.path),
    packetSha256: cleanLine(source.packetSha256 || state.review.lastPacket?.sha256),
    findingsCount: Number(source.findingsCount ?? state.review.lastPacket?.findingsCount ?? 0),
    createdAt: cleanLine(source.createdAt || state.updatedAt),
    deliveredAt: cleanLine(source.deliveredAt),
    deliveredBy: cleanLine(source.deliveredBy),
    acknowledgedAt: cleanLine(source.acknowledgedAt),
    acknowledgedBy: cleanLine(source.acknowledgedBy),
    requiredBuilders: Array.isArray(source.requiredBuilders)
      ? source.requiredBuilders.map((item) => cleanLine(item)).filter(Boolean)
      : builderAgents(state),
    acknowledgments: Array.isArray(source.acknowledgments)
      ? source.acknowledgments.map((item) => ({
        builder: cleanLine(item?.builder),
        at: cleanLine(item?.at),
      })).filter((item) => item.builder && item.at)
      : source.acknowledgedBy ? [{ builder: cleanLine(source.acknowledgedBy), at: cleanLine(source.acknowledgedAt) }] : [],
  };
}

function normaliseState(state) {
  if (!state || typeof state !== "object") fail("progress.json must contain an object");
  const previousSchemaVersion = Number(state.schemaVersion || 0);
  state.events = normaliseEvents(state.events);
  const route = cleanLine(state.route || "LOOP").toUpperCase();
  const preset = cleanLine(state.run?.preset || (route === "FAST" ? "fast" : "custom"));
  const defaults = presetDefaults(preset, route);
  const previousAttempt = state.attempt || state.cycle || {};
  const previousMax = previousAttempt.max || defaults.maxAttempts;
  const inferredRedAttempts = state.events
    ?.filter((event) => event.verdict === "RED" && Number.isInteger(event.attempt))
    .map((event) => event.attempt) || [];
  const redAttempts = [...new Set(state.review?.redAttempts || inferredRedAttempts)];
  const inferredRedCount = state.review?.redCount ?? redAttempts.length;
  const previousTokenLimit = state.run?.budget && Object.hasOwn(state.run.budget, "tokenLimit")
    ? state.run.budget.tokenLimit
    : defaults.tokenLimit;
  const previousWeeklyTokenLimit = state.run?.budget && Object.hasOwn(state.run.budget, "weeklyTokenLimit")
    ? state.run.budget.weeklyTokenLimit
    : weeklyTokenLimit(process.env.APPFORGE_WEEKLY_TOKEN_LIMIT, null);
  const previousReviewPolicy = state.run?.reviewPolicy
    || (route === "FAST" ? "direct" : previousSchemaVersion >= 9 ? defaults.reviewPolicy : "legacy-evidence");
  const legacyRunnerFailureCount = Array.isArray(state.risks)
    ? state.risks.filter((risk) => /^Device runner (?:runner-infrastructure|emulator-boot|network-bootstrap):/u.test(cleanLine(risk))).length
    : 0;
  state.schemaVersion = 15;
  state.roles = {
    planner: cleanLine(state.roles?.planner || "Aiko"),
    builder: cleanLine(state.roles?.builder || "Takumi"),
    reviewer: cleanLine(state.roles?.reviewer || "Satoru"),
  };
  state.attempt = { current: Number(previousAttempt.current || 0) };
  state.runnerFailureCount = state.runnerFailureCount !== null && state.runnerFailureCount !== undefined
    && Number.isInteger(Number(state.runnerFailureCount)) && Number(state.runnerFailureCount) >= 0
    ? Number(state.runnerFailureCount)
    : legacyRunnerFailureCount;
  state.review = {
    redCount: Number(inferredRedCount || 0),
    redAttempts,
    lastRejectionSummary: cleanLine(state.review?.lastRejectionSummary),
    lastPacket: state.review?.lastPacket || null,
    stoppedAt: cleanLine(state.review?.stoppedAt),
    valueLedger: normaliseValueLedger(state.review?.valueLedger),
  };
  state.verdict = {
    result: cleanLine(state.verdict?.result || "PENDING").toUpperCase(),
    reviewer: cleanLine(state.verdict?.reviewer),
    reviewerOpinion: cleanLine(state.verdict?.reviewerOpinion).toUpperCase(),
  };
  const previousReviewDepth = state.run?.reviewDepth || defaults.reviewDepth;
  const configuredReviewDepth = validateReviewDepth(undefined, route, previousReviewDepth);
  state.run = {
    preset: cleanLine(state.run?.preset || defaults.preset),
    reviewPolicy: validateReviewPolicy(undefined, route, previousReviewPolicy, true),
    reviewDepth: configuredReviewDepth,
    reviewLimits: reviewLimits(configuredReviewDepth),
    acceptanceCriteria: acceptanceCriteria(undefined, state.run?.acceptanceCriteria || defaults.criteriaIds),
    success: {
      criteria: cleanLine(state.run?.success?.criteria || defaults.success),
      status: validateSuccessStatus(state.run?.success?.status),
    },
    requiredEvidence: cleanLine(state.run?.requiredEvidence || defaults.evidence),
    stop: {
      rule: cleanLine(state.run?.stop?.rule || defaults.stopRule),
      maxAttempts: positiveInteger(state.run?.stop?.maxAttempts, "max attempts", Number(previousMax)),
      maxReds: positiveInteger(state.run?.stop?.maxReds, "max REDs", defaults.maxReds),
      maxRunnerFailures: positiveInteger(state.run?.stop?.maxRunnerFailures, "max runner failures", defaults.maxRunnerFailures),
    },
    budget: {
      mode: validateBudgetMode(state.run?.budget?.mode || defaults.budgetMode),
      tokenLimit: previousTokenLimit,
      weeklyTokenLimit: previousWeeklyTokenLimit,
      plannedWeeklyPercent: plannedWeeklyPercent(previousTokenLimit, previousWeeklyTokenLimit),
      note: cleanLine(state.run?.budget?.note || defaults.budgetNote),
    },
  };
  const previousNotificationLast = state.notification?.last || { status: "not_attempted", at: "", error: "", text: "", semanticKey: "" };
  const inferredLastDelivered = ["delivered", "dry_run"].includes(previousNotificationLast.status)
    ? {
      at: cleanLine(previousNotificationLast.at),
      semanticKey: cleanLine(previousNotificationLast.semanticKey),
      text: String(previousNotificationLast.text || ""),
    }
    : { at: "", semanticKey: "", text: "" };
  state.notification = {
    enabled: toggle(undefined, state.notification?.enabled ?? route === "LOOP"),
    channel: cleanLine(state.notification?.channel || "${APPFORGE_UPDATE_CHANNEL:-telegram}"),
    target: cleanLine(state.notification?.target || "${APPFORGE_UPDATE_TARGET:-${LOOP_GROUP_ID:-required}}"),
    thread: cleanLine(state.notification?.thread || "${APPFORGE_UPDATE_THREAD:-${LOOP_TOPIC_ID:-optional}}"),
    mode: cleanLine(state.notification?.mode || "best_effort"),
    logMode: validateLogMode(state.notification?.logMode, "simple"),
    last: previousNotificationLast,
    lastDelivered: state.notification?.lastDelivered || inferredLastDelivered,
  };
  state.chatgptUsage = normaliseChatgptUsage(state.chatgptUsage);
  state.runner = normaliseRunner(state.runner);
  state.handoff = normaliseHandoff(state);
  state.humanTestHandoff = normaliseHumanTestHandoff(state.humanTestHandoff);
  state.previewVerification = normalisePreviewVerification(state.previewVerification);
  if (state.forgeConfig?.schemaVersion === 1 && state.forgeConfig.resolved) {
    state.forgeConfig = {
      schemaVersion: 1,
      source: cleanLine(state.forgeConfig.source || "project"),
      sourcePath: cleanLine(state.forgeConfig.sourcePath || "appforge/forge.yaml"),
      sourceSha256: cleanLine(state.forgeConfig.sourceSha256).toLowerCase(),
      legacy: state.forgeConfig.legacy === true,
      resolved: validateForgeConfig(cloneJson(state.forgeConfig.resolved), { enforceModelDiversity: false }),
    };
  } else {
    const legacyBuilder = cleanLine(state.roles.builder || "Takumi");
    const legacyReviewer = cleanLine(state.roles.reviewer || "Satoru");
    state.forgeConfig = {
      schemaVersion: 1,
      source: "legacy-state",
      sourcePath: "",
      sourceSha256: "",
      legacy: true,
      resolved: validateForgeConfig({
        run: { objective: cleanLine(state.summary), route, preset: route === "FAST" ? "fast" : "custom" },
        roles: {
          planner: { agent: cleanLine(state.roles.planner || "Aiko"), model: "legacy-planner-unknown" },
          frontend: { agent: legacyBuilder, model: "legacy-builder-unknown" },
          backend: { agent: legacyBuilder, model: "legacy-builder-unknown" },
          reviewer: { agent: legacyReviewer, model: "legacy-reviewer-unknown" },
          assets: { agent: legacyBuilder, model: "legacy-assets-unknown", enabled: false },
        },
        intake: { inspiration_screenshots: "skip" },
        review: {
          policy: route === "FAST" ? "direct" : state.run.reviewPolicy,
          depth: route === "FAST" ? "none" : state.run.reviewDepth,
          rubric: { axes: state.run.acceptanceCriteria, scale: 5, green_mean: 4, axis_floor: 3 },
        },
        caps: {
          max_attempts: state.run.stop.maxAttempts,
          max_reds: state.run.stop.maxReds,
          max_runner_failures: state.run.stop.maxRunnerFailures,
        },
        budget: {
          mode: state.run.budget.mode === "user_fixed" ? "fixed" : "ai_selected",
          tokens: state.run.budget.tokenLimit || 2500000,
          weekly_cap: state.run.budget.weeklyTokenLimit,
        },
        delivery: { artifact: "expo-go-store", platform: "android" },
        notifications: { channel: "telegram", mode: state.notification.logMode },
      }, { enforceModelDiversity: false }),
    };
  }
  state.intake = normaliseIntake(state.intake, state.forgeConfig);
  state.assets = normaliseAssets(state.assets, state.forgeConfig);
  state.roles = {
    ...state.roles,
    frontend: cleanLine(state.forgeConfig.resolved.roles.frontend.agent),
    backend: cleanLine(state.forgeConfig.resolved.roles.backend.agent),
    assets: cleanLine(state.forgeConfig.resolved.roles.assets.agent),
  };
  state.build = normaliseBuild(state.build, state);
  delete state.cycle;
  return state;
}

function applyRunConfig(state, values) {
  const previousRoute = cleanLine(state.route || "LOOP").toUpperCase();
  const previousPreset = cleanLine(state.run?.preset || "");
  const route = cleanLine(values.route || state.route || "LOOP").toUpperCase();
  const routePreset = route === "FAST" ? "fast" : "vanilla";
  const requestedPreset = cleanLine(values.preset || (values.route !== undefined ? routePreset : state.run?.preset || routePreset));
  const defaults = presetDefaults(requestedPreset, route);
  const resetToPreset =
    (values.preset !== undefined && defaults.preset !== previousPreset) ||
    (values.route !== undefined && route !== previousRoute);
  const previousRun = resetToPreset ? undefined : state.run;
  state.route = route;
  state.roles = {
    planner: cleanLine(values.planner || state.roles?.planner || "Aiko"),
    builder: cleanLine(values.builder || state.roles?.builder || "Takumi"),
    reviewer: cleanLine(values.reviewer || state.roles?.reviewer || "Satoru"),
    frontend: cleanLine(values.frontend || state.roles?.frontend || state.forgeConfig?.resolved?.roles?.frontend?.agent || values.builder || "Takumi"),
    backend: cleanLine(values.backend || state.roles?.backend || state.forgeConfig?.resolved?.roles?.backend?.agent || values.builder || "Takumi"),
    assets: cleanLine(values.assets || state.roles?.assets || state.forgeConfig?.resolved?.roles?.assets?.agent || values.builder || "Takumi"),
  };
  const maxAttempts = positiveInteger(
    values["max-attempts"] ?? values["max-cycles"],
    "max attempts",
    previousRun?.stop?.maxAttempts || defaults.maxAttempts,
  );
  const maxReds = positiveInteger(
    values["max-reds"],
    "max REDs",
    previousRun?.stop?.maxReds || defaults.maxReds,
  );
  const maxRunnerFailures = positiveInteger(
    values["max-runner-failures"],
    "max runner failures",
    previousRun?.stop?.maxRunnerFailures || defaults.maxRunnerFailures,
  );
  const budgetMode = validateBudgetMode(values["budget-mode"] || previousRun?.budget?.mode || defaults.budgetMode);
  const inheritedTokenLimit = previousRun?.budget && Object.hasOwn(previousRun.budget, "tokenLimit")
    ? previousRun.budget.tokenLimit
    : defaults.tokenLimit;
  const configuredTokenLimit = tokenLimit(values["token-limit"], inheritedTokenLimit);
  const inheritedWeeklyTokenLimit = previousRun?.budget && Object.hasOwn(previousRun.budget, "weeklyTokenLimit")
    ? previousRun.budget.weeklyTokenLimit
    : weeklyTokenLimit(process.env.APPFORGE_WEEKLY_TOKEN_LIMIT, null);
  const configuredWeeklyTokenLimit = weeklyTokenLimit(values["weekly-token-limit"], inheritedWeeklyTokenLimit);
  const effectiveTokenLimit = budgetMode === "unbounded" ? null : configuredTokenLimit;
  const configuredReviewDepth = validateReviewDepth(values["review-depth"], route, previousRun?.reviewDepth || defaults.reviewDepth);
  state.run = {
    preset: defaults.preset,
    reviewPolicy: values["review-policy"] !== undefined
      ? validateReviewPolicy(values["review-policy"], route, defaults.reviewPolicy)
      : validateReviewPolicy(undefined, route, previousRun?.reviewPolicy || defaults.reviewPolicy, true),
    reviewDepth: configuredReviewDepth,
    reviewLimits: reviewLimits(configuredReviewDepth),
    acceptanceCriteria: acceptanceCriteria(values["criteria-ids"], previousRun?.acceptanceCriteria || defaults.criteriaIds),
    success: {
      criteria: cleanLine(values.success || previousRun?.success?.criteria || defaults.success),
      status: validateSuccessStatus(values["success-status"] || previousRun?.success?.status),
    },
    requiredEvidence: cleanLine(values["required-evidence"] || previousRun?.requiredEvidence || defaults.evidence),
    stop: {
      rule: cleanLine(values["stop-rule"] || previousRun?.stop?.rule || defaults.stopRule),
      maxAttempts,
      maxReds,
      maxRunnerFailures,
    },
    budget: {
      mode: budgetMode,
      tokenLimit: effectiveTokenLimit,
      weeklyTokenLimit: configuredWeeklyTokenLimit,
      plannedWeeklyPercent: plannedWeeklyPercent(effectiveTokenLimit, configuredWeeklyTokenLimit),
      note: cleanLine(values["budget-note"] || previousRun?.budget?.note || defaults.budgetNote),
    },
  };
}

function validateRunState(state) {
  if (!state.roles.planner || !state.roles.builder || !state.roles.reviewer) fail("planner, builder, and reviewer are required");
  if (!state.forgeConfig || state.forgeConfig.schemaVersion !== 1 || !state.forgeConfig.resolved) {
    fail("resolved forge config is required");
  }
  validateForgeConfig(cloneJson(state.forgeConfig.resolved), {
    enforceModelDiversity: state.route === "LOOP" && state.forgeConfig.legacy !== true,
  });
  if (!state.intake || !["pending", "in_progress", "completed", "skipped"].includes(state.intake.status)) {
    fail("valid intake state is required");
  }
  if (state.intake.required && ["contract", "build", "review", "preview"].includes(state.phase)
    && !["completed", "skipped"].includes(state.intake.status)) {
    fail("intake blocks contract and build work until completed or skipped");
  }
  if (state.intake.status === "completed" && (state.intake.files.length < 1 || state.intake.files.length > 5 || !state.intake.completedAt)) {
    fail("completed intake requires 1-5 inspiration files and completedAt");
  }
  if (state.intake.status === "skipped" && !state.intake.completedAt) fail("skipped intake requires completedAt");
  if (!state.assets || !["disabled", "pending", "generated"].includes(state.assets.status)) fail("valid assets state is required");
  if (state.assets.status === "generated") {
    if (!state.assets.manifestPath || !/^[a-f0-9]{64}$/u.test(state.assets.manifestSha256)
      || !Array.isArray(state.assets.files) || !state.assets.generatedAt) {
      fail("generated assets require a manifest, SHA-256, file list, and generatedAt");
    }
  }
  const expectedBuilderLanes = configuredBuilderLanes(state.forgeConfig);
  if (!state.build || state.build.attempt !== state.attempt.current
    || JSON.stringify(Object.keys(state.build.lanes).sort()) !== JSON.stringify(expectedBuilderLanes.map((lane) => lane.id).sort())) {
    fail("builder lane state does not match the resolved forge config and current attempt");
  }
  const buildStatuses = Object.values(state.build.lanes).map((lane) => lane.status);
  const expectedBuildStatus = buildStatuses.every((status) => status === "complete")
    ? "complete"
    : buildStatuses.some((status) => status === "in_progress" || status === "complete") ? "in_progress" : state.attempt.current > 0 ? "pending" : "idle";
  if (state.build.status !== expectedBuildStatus) fail("aggregate build status does not match builder lanes");
  if (["review", "preview"].includes(state.phase) && state.attempt.current > 0 && state.build.status !== "complete") {
    fail("review and preview are blocked until every configured builder lane completes");
  }
  validateReviewPolicy(undefined, state.route, state.run.reviewPolicy, true);
  const reviewDepth = validateReviewDepth(undefined, state.route, state.run.reviewDepth);
  const expectedReviewLimits = reviewLimits(reviewDepth);
  if (JSON.stringify(state.run.reviewLimits) !== JSON.stringify(expectedReviewLimits)) fail("review limits do not match review depth");
  if (state.run.reviewPolicy === "user-device-acceptance" && reviewDepth !== "human") {
    fail("user-device-acceptance requires review depth human");
  }
  if (state.run.reviewPolicy === "reviewer-owned-black-box" && !["targeted", "full"].includes(reviewDepth)) {
    fail("reviewer-owned-black-box requires review depth targeted or full");
  }
  if (!state.run.success.criteria) fail("success criteria are required");
  if (!Array.isArray(state.run.acceptanceCriteria) || state.run.acceptanceCriteria.length === 0) fail("acceptance criterion IDs are required");
  if (!state.run.requiredEvidence) fail("required evidence is required");
  if (!state.run.stop.rule) fail("stop rule is required");
  if (state.run.stop.maxReds > state.run.stop.maxAttempts) fail("max REDs cannot exceed max attempts");
  if (!Number.isInteger(state.attempt.current) || state.attempt.current < 0) fail("invalid attempt number");
  if (state.attempt.current > state.run.stop.maxAttempts) fail("attempt exceeds configured cap");
  if (!Number.isInteger(state.review.redCount) || state.review.redCount < 0) fail("invalid RED count");
  if (!Number.isInteger(state.runnerFailureCount) || state.runnerFailureCount < 0) fail("invalid runner failure count");
  if (!Array.isArray(state.review.redAttempts) || state.review.redAttempts.some((attempt) => !Number.isInteger(attempt) || attempt < 0)) {
    fail("invalid RED attempt history");
  }
  if (!Array.isArray(state.review.valueLedger)) fail("review value ledger must be an array");
  for (const metric of state.review.valueLedger) {
    if (!Number.isInteger(metric.attempt) || metric.attempt < 1 || !Number.isInteger(metric.findingsTotal) || metric.findingsTotal < 0) {
      fail("invalid review value ledger entry");
    }
    const classified = [metric.uniqueMaterial, metric.alreadyKnown, metric.infrastructure, metric.falsePositive];
    if (classified.every((value) => value !== null)) {
      if (classified.some((value) => !Number.isInteger(value) || value < 0) || classified.reduce((sum, value) => sum + value, 0) !== metric.findingsTotal) {
        fail("review value classifications must be non-negative and sum to findingsTotal");
      }
    }
  }
  const runnerStatuses = ["idle", "passed", "product_failed", "infrastructure_failed"];
  if (!state.runner || !runnerStatuses.includes(state.runner.status)) fail("invalid device runner status");
  if (state.runner.status !== "idle") {
    if (!Number.isInteger(state.runner.attempt) || state.runner.attempt < 1 || !/^[a-f0-9]{64}$/.test(state.runner.reportSha256)
      || !/^[a-f0-9]{40}$/.test(state.runner.candidateRevision) || !state.runner.reportPath || !state.runner.completedAt) {
      fail("completed device runner state is incomplete");
    }
  }
  if (state.status === "stopped" && state.review.redCount < state.run.stop.maxReds) {
    fail("stopped state requires the configured RED threshold");
  }
  if (state.run.budget.tokenLimit !== null && (!Number.isInteger(state.run.budget.tokenLimit) || state.run.budget.tokenLimit < 1)) {
    fail("token limit must be a positive integer or auto");
  }
  if (state.run.budget.mode === "user_fixed" && !Number.isInteger(state.run.budget.tokenLimit)) {
    fail("user_fixed budget requires --token-limit");
  }
  if (state.run.budget.weeklyTokenLimit !== null && (!Number.isInteger(state.run.budget.weeklyTokenLimit) || state.run.budget.weeklyTokenLimit < 1)) {
    fail("AppForge weekly planning cap must be a positive integer or unknown");
  }
  const expectedWeeklyPercent = plannedWeeklyPercent(state.run.budget.tokenLimit, state.run.budget.weeklyTokenLimit);
  if (state.run.budget.plannedWeeklyPercent !== expectedWeeklyPercent) {
    fail("planned percentage does not match the run budget and AppForge weekly planning cap");
  }
  if (state.status === "complete" && !["met", "waived"].includes(state.run.success.status)) {
    fail("complete state requires success-status met or waived");
  }
  if (state.status === "awaiting_user_test") {
    const human = state.humanTestHandoff;
    if (state.route !== "LOOP" || state.phase !== "preview" || state.verdict.result !== "UNREVIEWED") {
      fail("awaiting_user_test requires LOOP preview state with an UNREVIEWED verdict");
    }
    if (human.status !== "pending" || !["existing-app-user-acceptance", "reviewer-provider-limit", "runner-infrastructure-cap"].includes(human.reason)) {
      fail("awaiting_user_test requires a pending human-test handoff");
    }
    if (!human.reviewer || !human.builder || !/^[a-f0-9]{40}$/.test(human.candidateRevision)) {
      fail("human test handoff requires reviewer, builder, and full candidate revision");
    }
    if (!/^exps?:\/\//i.test(human.preview) || human.preview !== state.preview) {
      fail("human test handoff requires the active Expo Go preview");
    }
    if (!human.evidence || !human.testInstructions || !Array.isArray(human.testChecklist)
      || human.testChecklist.length < 1 || human.testChecklist.length > 8 || !human.createdAt) {
      fail("human test handoff requires evidence, a 1-8 item test checklist, and createdAt");
    }
    const verification = state.previewVerification;
    const hasBoundEvidence = verification.preview === human.preview
      && verification.candidateRevision === human.candidateRevision
      && verification.manifestStatus === 200
      && verification.bundleStatus === 200
      && verification.checkedAt
      && verification.reportPath
      && /^[a-f0-9]{64}$/u.test(verification.reportSha256);
    if (!["live", "expired"].includes(verification.status) || !hasBoundEvidence) {
      fail("human test handoff requires a recorded Expo manifest and bundle verification");
    }
    if (verification.status === "expired" && (!verification.expiredAt || !verification.supervisorUnit)) {
      fail("expired preview state requires expiry time and supervisor unit");
    }
  }
  validateLogMode(state.notification.logMode);
  if (!Array.isArray(state.events) || state.events.some((event) => !eventTypes.has(event.type))) {
    fail("every AppForge event requires a valid event type");
  }
  if (!state.notification.lastDelivered || typeof state.notification.lastDelivered !== "object") {
    fail("notification delivery history is missing");
  }
  if (state.notification.lastDelivered.semanticKey && !/^[a-f0-9]{64}$/.test(state.notification.lastDelivered.semanticKey)) {
    fail("notification delivery semantic key is invalid");
  }
  const handoff = state.handoff;
  if (!handoff || !["idle", "pending", "delivered", "acknowledged", "escalated"].includes(handoff.status)) {
    fail("invalid review handoff state");
  }
  if (handoff.status !== "idle") {
    if (!handoff.from || !handoff.to || !handoff.packetPath || !/^[a-f0-9]{64}$/.test(handoff.packetSha256)) {
      fail("active review handoff requires agents, packet path, and SHA-256");
    }
    if (!Number.isInteger(handoff.attempt) || handoff.attempt < 1) fail("active review handoff requires a valid attempt");
    if (!Number.isInteger(handoff.findingsCount) || handoff.findingsCount < 1) fail("active review handoff requires findings");
    if (!handoff.createdAt) fail("active review handoff requires createdAt");
    const expectedBuilders = builderAgents(state);
    if (!Array.isArray(handoff.requiredBuilders)
      || expectedBuilders.some((builder) => !handoff.requiredBuilders.some((item) => sameAgent(item, builder)))
      || handoff.requiredBuilders.some((builder) => !expectedBuilders.some((item) => sameAgent(item, builder)))) {
      fail("review handoff builder recipients must match the configured builder lanes");
    }
  }
  if (["delivered", "acknowledged"].includes(handoff.status) && (!handoff.deliveredAt || !handoff.deliveredBy)) {
    fail("delivered review handoff requires delivery evidence");
  }
  if (handoff.status === "acknowledged" && (!handoff.acknowledgedAt
    || !handoff.requiredBuilders.every((builder) =>
      handoff.acknowledgments.some((item) => sameAgent(item.builder, builder))))) {
    fail("acknowledged review handoff requires every configured builder acknowledgment");
  }
}

function applyReviewConfig(state, values) {
  if (values["red-count"] !== undefined) {
    const redCount = Number(values["red-count"]);
    if (!Number.isInteger(redCount) || redCount < 0) fail("--red-count must be a non-negative integer");
    state.review.redCount = redCount;
  }
  if (values["rejection-summary"] !== undefined) {
    state.review.lastRejectionSummary = cleanLine(values["rejection-summary"]);
  }
}

function applyHandoffUpdate(state, values) {
  if (values["handoff-status"] === undefined) return;
  const requested = cleanLine(values["handoff-status"]).toLowerCase();
  if (!["delivered", "acknowledged"].includes(requested)) {
    fail("--handoff-status must be delivered or acknowledged");
  }
  const suppliedSha = cleanLine(values["packet-sha256"]).toLowerCase();
  if (!suppliedSha) fail("handoff update requires --packet-sha256");
  if (suppliedSha !== state.handoff.packetSha256) fail("handoff packet SHA-256 does not match the pending review packet");

  if (requested === "delivered") {
    if (state.handoff.status !== "pending") fail("only a pending review packet can be marked delivered");
    const deliveredBy = cleanLine(values["delivered-by"] || state.roles.planner);
    if (!sameAgent(deliveredBy, state.roles.planner)) fail("review packet delivery must be recorded by the configured planner");
    state.handoff.status = "delivered";
    state.handoff.deliveredAt = state.updatedAt;
    state.handoff.deliveredBy = deliveredBy;
    state.baton.owner = state.roles.reviewer;
    state.baton.next = state.handoff.requiredBuilders.join(",");
    return;
  }

  if (state.handoff.status !== "delivered") fail("builder acknowledgment requires a delivered review packet");
  const acknowledgedBy = cleanLine(values["acknowledged-by"]);
  const matchedBuilder = state.handoff.requiredBuilders.find((builder) => sameAgent(builder, acknowledgedBy));
  if (!matchedBuilder) fail("--acknowledged-by must match a configured builder");
  if (!state.handoff.acknowledgments.some((item) => sameAgent(item.builder, matchedBuilder))) {
    state.handoff.acknowledgments.push({ builder: matchedBuilder, at: state.updatedAt });
  }
  const allAcknowledged = state.handoff.requiredBuilders.every((builder) =>
    state.handoff.acknowledgments.some((item) => sameAgent(item.builder, builder)));
  state.handoff.status = allAcknowledged ? "acknowledged" : "delivered";
  state.handoff.acknowledgedAt = allAcknowledged ? state.updatedAt : "";
  state.handoff.acknowledgedBy = allAcknowledged
    ? state.handoff.acknowledgments.map((item) => item.builder).join(",")
    : "";
  state.baton.owner = matchedBuilder;
  state.baton.next = allAcknowledged
    ? state.roles.reviewer
    : state.handoff.requiredBuilders.find((builder) =>
      !state.handoff.acknowledgments.some((item) => sameAgent(item.builder, builder)));
}

function reviewOwnedPath(value, label) {
  const reviewsDir = resolve(stateDir, "reviews");
  const absolutePath = resolve(root, cleanLine(value));
  if (absolutePath === reviewsDir || !absolutePath.startsWith(`${reviewsDir}${sep}`)) {
    fail(`${label} must be inside appforge/reviews`);
  }
  if (!existsSync(absolutePath)) fail(`missing ${label} ${absolutePath}`);
  return absolutePath;
}

function loadPreviewVerification(value, expectedPreview, expectedCandidateRevision) {
  if (!value) fail("--preview-verification-file is required");
  const absolutePath = reviewOwnedPath(value, "Expo preview verification report");
  const source = readFileSync(absolutePath, "utf8");
  let report;
  try { report = JSON.parse(source); } catch (error) { fail(`invalid Expo preview verification JSON: ${error.message}`); }
  const preview = cleanLine(expectedPreview);
  const candidateRevision = cleanLine(expectedCandidateRevision).toLowerCase();
  const checkedAt = cleanLine(report.checkedAt);
  const checkedAtMs = Date.parse(checkedAt);
  const ageMs = Date.now() - checkedAtMs;
  if (report.schemaVersion !== 1 || cleanLine(report.verifier) !== "appforge-expo-preview" || cleanLine(report.result).toLowerCase() !== "live") fail("Expo preview verification report must be a schema-version-1 live AppForge report");
  if (cleanLine(report.preview) !== preview || cleanLine(report.candidateRevision).toLowerCase() !== candidateRevision) fail("Expo preview verification report does not match the preview and candidate revision");
  if (!Number.isFinite(checkedAtMs) || ageMs < -60000 || ageMs > 10 * 60 * 1000) fail("Expo preview verification must be fresh within ten minutes of handoff");
  if (Number(report.manifest?.status) !== 200 || !/^https?:\/\//iu.test(cleanLine(report.manifest?.url)) || !/^[a-f0-9]{64}$/u.test(cleanLine(report.manifest?.sha256).toLowerCase())) fail("Expo preview verification requires a live HTTP 200 manifest and its SHA-256");
  if (Number(report.bundle?.status) !== 200 || !/^https?:\/\//iu.test(cleanLine(report.bundle?.url)) || Number(report.bundle?.firstChunkBytes) < 1) fail("Expo preview verification requires a non-empty HTTP 200 launch bundle");
  return { status: "live", preview, candidateRevision, checkedAt, manifestUrl: cleanLine(report.manifest.url), manifestStatus: 200, bundleUrl: cleanLine(report.bundle.url), bundleStatus: 200, reportPath: relative(root, absolutePath).split(sep).join("/"), reportSha256: createHash("sha256").update(source).digest("hex") };
}

function requireFreshPreviewVerification(state) {
  const verification = state.previewVerification;
  const checkedAtMs = Date.parse(verification.checkedAt);
  if (verification.status !== "live" || verification.preview !== state.preview || verification.manifestStatus !== 200 || verification.bundleStatus !== 200 || !Number.isFinite(checkedAtMs) || Date.now() - checkedAtMs > 10 * 60 * 1000) fail("final LOOP delivery requires an Expo Go preview whose manifest and bundle were confirmed live within ten minutes");
}

function loadReviewerProvenanceRecord(value, label, expected) {
  if (!value) fail(`${label} is required`);
  const absolutePath = reviewOwnedPath(value, label);
  const source = readFileSync(absolutePath, "utf8");
  let record;
  try {
    record = JSON.parse(source);
  } catch (error) {
    fail(`invalid ${label} JSON: ${error.message}`);
  }
  let verified;
  try {
    verified = validateReviewerProvenance(record, { ...expected, root });
  } catch (error) {
    fail(`${label} failed: ${error.message}`);
  }
  return {
    path: relative(root, absolutePath).split(sep).join("/"),
    sha256: createHash("sha256").update(source).digest("hex"),
    ...verified,
  };
}

function loadValidatedDeviceRun(value, expectedAttempt) {
  const absolutePath = reviewOwnedPath(value, "device-run report");
  const source = readFileSync(absolutePath, "utf8");
  const validation = runChildProcess(process.execPath, [
    resolve(scriptDir, "validate-device-run.mjs"),
    "--file", absolutePath,
    "--attempt", String(expectedAttempt),
  ], { encoding: "utf8", timeout: 10000 });
  if (validation.status !== 0) {
    fail(cleanLine(validation.stderr || validation.stdout || validation.error?.message || "invalid deterministic device-run report"));
  }
  let summary;
  try {
    summary = JSON.parse(validation.stdout);
  } catch (error) {
    fail(`invalid device-run validation output: ${error.message}`);
  }
  return {
    path: relative(root, absolutePath).split(sep).join("/"),
    sha256: createHash("sha256").update(source).digest("hex"),
    summary,
  };
}

function computeRubricVerdict(packet, state) {
  const rubric = state.forgeConfig?.resolved?.review?.rubric;
  if (!rubric || !Array.isArray(rubric.axes) || rubric.axes.length === 0) {
    fail("resolved forge config is missing the scored review rubric");
  }
  if (!packet.scores || typeof packet.scores !== "object" || Array.isArray(packet.scores)) {
    fail("schemaVersion 2 review packet requires a scores object");
  }
  const expectedAxes = rubric.axes;
  const actualAxes = Object.keys(packet.scores);
  const missingAxes = expectedAxes.filter((axis) => !Object.hasOwn(packet.scores, axis));
  const unexpectedAxes = actualAxes.filter((axis) => !expectedAxes.includes(axis));
  if (missingAxes.length || unexpectedAxes.length) {
    fail(`review scores must exactly match configured axes; missing=${missingAxes.join(",") || "none"}; unexpected=${unexpectedAxes.join(",") || "none"}`);
  }
  const values = {};
  const floors = {};
  for (const axis of expectedAxes) {
    const score = Number(packet.scores[axis]);
    if (!Number.isInteger(score) || score < 1 || score > rubric.scale) {
      fail(`review score ${axis} must be an integer from 1 to ${rubric.scale}`);
    }
    const overrideKey = `${axis.replace(/-/gu, "_")}_floor`;
    values[axis] = score;
    floors[axis] = Number(rubric[overrideKey] ?? rubric.axis_floor);
  }
  const mean = Number((Object.values(values).reduce((sum, score) => sum + score, 0) / expectedAxes.length).toFixed(2));
  const floorFailures = expectedAxes.filter((axis) => values[axis] < floors[axis]);
  const computedVerdict = mean >= rubric.green_mean && floorFailures.length === 0 ? "GREEN" : "RED";
  return {
    axes: expectedAxes,
    values,
    scale: rubric.scale,
    greenMean: rubric.green_mean,
    axisFloor: rubric.axis_floor,
    floors,
    mean,
    floorFailures,
    computedVerdict,
  };
}

function validateReviewerOwnedBlackBox(packet, state, verdict) {
  if (packet.schemaVersion !== 2) fail("reviewer-owned black-box packets require schemaVersion 2");
  const blackBox = packet.blackBox;
  if (!blackBox || typeof blackBox !== "object" || Array.isArray(blackBox)) {
    fail("review packet requires blackBox evidence");
  }
  if (!sameAgent(blackBox.owner, state.roles.reviewer)) fail("blackBox owner must match the configured reviewer");
  if (blackBox.independentExecution !== true) fail("blackBox independentExecution must be true");
  if (blackBox.sourceReviewStartedAfterBlackBox !== true) {
    fail("source review must start after the reviewer-owned black-box pass");
  }
  if (cleanLine(blackBox.testData).toLowerCase() !== "synthetic") {
    fail("blackBox testing must use synthetic data");
  }
  if (!cleanLine(blackBox.environment)) fail("blackBox environment is required");
  if (!Array.isArray(blackBox.limitations)) fail("blackBox limitations must be an array");
  if (blackBox.limitations.some((item) => !cleanLine(item))) fail("blackBox limitations cannot contain empty entries");

  const charter = blackBox.charter;
  if (!charter || typeof charter !== "object" || Array.isArray(charter)) fail("blackBox charter is required");
  const charterPath = reviewOwnedPath(charter.path, "review charter");
  const charterSource = readFileSync(charterPath, "utf8");
  const charterSha256 = createHash("sha256").update(charterSource).digest("hex");
  if (cleanLine(charter.sha256).toLowerCase() !== charterSha256) fail("review charter SHA-256 does not match its contents");
  let charterPacket;
  try {
    charterPacket = JSON.parse(charterSource);
  } catch (error) {
    fail(`invalid review charter JSON: ${error.message}`);
  }
  if (charterPacket.schemaVersion !== 1) fail("review charter schemaVersion must be 1");
  if (charterPacket.attempt !== state.attempt.current) fail("review charter attempt must match current attempt");
  if (!sameAgent(charterPacket.reviewer, state.roles.reviewer)) fail("review charter reviewer must match configured reviewer");
  if (charterPacket.createdBeforeSourceReview !== true) fail("review charter must be created before source review");
  if (cleanLine(charterPacket.testData).toLowerCase() !== "synthetic") fail("review charter must require synthetic data");
  const limits = state.run.reviewLimits || reviewLimits(state.run.reviewDepth);
  if (Array.isArray(charterPacket.journeys) && charterPacket.journeys.length > limits.maxCharterJourneys) {
    fail(`${state.run.reviewDepth} review permits at most ${limits.maxCharterJourneys} charter journeys; use --review-depth full only for a genuinely high-risk run`);
  }
  if (Array.isArray(charterPacket.copyScope) && charterPacket.copyScope.length > limits.maxCopyStates) {
    fail(`${state.run.reviewDepth} review permits at most ${limits.maxCopyStates} rendered copy states; keep the charter to changed and directly connected surfaces`);
  }

  const deviceRun = blackBox.deviceRun;
  if (!deviceRun || typeof deviceRun !== "object" || Array.isArray(deviceRun)) {
    fail("blackBox requires a deterministic deviceRun report");
  }
  if (cleanLine(deviceRun.runner) !== "appforge-device-runner") {
    fail("blackBox deviceRun runner must be appforge-device-runner");
  }
  const deviceRunPath = reviewOwnedPath(deviceRun.path, "device-run report");
  const deviceRunSource = readFileSync(deviceRunPath, "utf8");
  const deviceRunSha256 = createHash("sha256").update(deviceRunSource).digest("hex");
  if (cleanLine(deviceRun.sha256).toLowerCase() !== deviceRunSha256) {
    fail("device-run report SHA-256 does not match its contents");
  }
  const deviceRunValidation = runChildProcess(process.execPath, [
    resolve(scriptDir, "validate-device-run.mjs"),
    "--file", deviceRunPath,
    "--attempt", String(state.attempt.current),
  ], { encoding: "utf8", timeout: 10000 });
  if (deviceRunValidation.status !== 0) {
    fail(cleanLine(deviceRunValidation.stderr || deviceRunValidation.stdout || deviceRunValidation.error?.message || "invalid deterministic device-run report"));
  }
  let deviceRunSummary;
  let deviceRunPacket;
  try {
    deviceRunSummary = JSON.parse(deviceRunValidation.stdout);
    deviceRunPacket = JSON.parse(deviceRunSource);
  } catch (error) {
    fail(`invalid validated device-run output: ${error.message}`);
  }
  if (cleanLine(deviceRunPacket.charter?.path) !== cleanLine(charter.path)
    || cleanLine(deviceRunPacket.charter?.sha256).toLowerCase() !== charterSha256) {
    fail("device-run report must be bound to the exact review charter");
  }

  if (!Array.isArray(blackBox.journeys) || blackBox.journeys.length === 0) {
    fail("blackBox requires at least one reviewer-owned journey");
  }
  const journeyIds = new Set();
  let failedBlackBoxChecks = 0;
  for (const journey of blackBox.journeys) {
    const id = cleanLine(journey?.id).toLowerCase();
    const status = cleanLine(journey?.status).toLowerCase();
    if (!id || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || journeyIds.has(id)) {
      fail("blackBox journey IDs must be unique lowercase IDs");
    }
    if (!["pass", "fail", "blocked"].includes(status)) fail(`invalid blackBox journey status ${status || "missing"}`);
    if (!cleanLine(journey?.evidence)) fail(`blackBox journey ${id} requires evidence`);
    if (status !== "pass") failedBlackBoxChecks += 1;
    journeyIds.add(id);
  }
  const charterJourneyIds = Array.isArray(charterPacket.journeys)
    ? charterPacket.journeys.map((journey) => cleanLine(journey?.id).toLowerCase()).filter(Boolean)
    : [];
  if (charterJourneyIds.length !== journeyIds.size || new Set(charterJourneyIds).size !== charterJourneyIds.length
    || charterJourneyIds.some((id) => !journeyIds.has(id))) {
    fail("blackBox journeys must exactly match the pre-source review charter");
  }
  if (charterPacket.journeys.some((journey) => !cleanLine(journey?.goal))) {
    fail("every review charter journey requires a goal");
  }

  if (!Array.isArray(blackBox.sanity)) fail("blackBox sanity must be an array");
  const sanityIds = new Set();
  for (const item of blackBox.sanity) {
    const id = cleanLine(item?.id).toLowerCase();
    const status = cleanLine(item?.status).toLowerCase();
    if (!id || sanityIds.has(id)) fail("blackBox sanity IDs must be present and unique");
    if (!["pass", "fail", "blocked", "waived"].includes(status)) fail(`invalid blackBox sanity status ${status || "missing"}`);
    if (!cleanLine(item?.evidence)) fail(`blackBox sanity ${id} requires evidence`);
    if (status === "waived" && nonWaivableBlackBoxSanityIds.has(id)) fail(`blackBox sanity ${id} cannot be waived`);
    if (["fail", "blocked"].includes(status)) failedBlackBoxChecks += 1;
    sanityIds.add(id);
  }
  const missingSanity = blackBoxSanityIds.filter((id) => !sanityIds.has(id));
  const unexpectedSanity = [...sanityIds].filter((id) => !blackBoxSanityIds.includes(id));
  if (missingSanity.length || unexpectedSanity.length) {
    fail(`blackBox sanity must exactly match required IDs; missing=${missingSanity.join(",") || "none"}; unexpected=${unexpectedSanity.join(",") || "none"}`);
  }
  const charterSanityIds = Array.isArray(charterPacket.sanityAxes)
    ? charterPacket.sanityAxes.map((item) => cleanLine(typeof item === "string" ? item : item?.id).toLowerCase()).filter(Boolean)
    : [];
  if (charterSanityIds.length !== blackBoxSanityIds.length || new Set(charterSanityIds).size !== charterSanityIds.length
    || blackBoxSanityIds.some((id) => !charterSanityIds.includes(id))) {
    fail("review charter must include every required blackBox sanity axis exactly once");
  }

  if (!Array.isArray(blackBox.artifacts) || blackBox.artifacts.length === 0) {
    fail("blackBox requires reviewer-owned evidence artifacts");
  }
  const artifactPaths = new Set();
  const allowedArtifactTypes = new Set(["screenshot", "video", "ui-hierarchy", "logcat", "test-output", "device-manifest"]);
  let visualArtifacts = 0;
  let runtimeArtifacts = 0;
  for (const artifact of blackBox.artifacts) {
    const type = cleanLine(artifact?.type).toLowerCase();
    const path = cleanLine(artifact?.path);
    if (!allowedArtifactTypes.has(type)) fail(`invalid blackBox artifact type ${type || "missing"}`);
    if (!path || artifactPaths.has(path)) fail("blackBox artifact paths must be present and unique");
    if (!cleanLine(artifact?.evidence)) fail(`blackBox artifact ${path} requires evidence`);
    if (["screenshot", "video"].includes(type)) visualArtifacts += 1;
    if (["logcat", "test-output", "device-manifest"].includes(type)) runtimeArtifacts += 1;
    artifactPaths.add(path);
  }

  if (verdict === "GREEN") {
    if (failedBlackBoxChecks > 0) fail("GREEN requires every non-waived blackBox check to pass");
    if (visualArtifacts === 0 || runtimeArtifacts === 0) {
      fail("GREEN requires reviewer-owned visual and runtime artifacts");
    }
  }
  return {
    journeyCount: journeyIds.size,
    sanityCount: sanityIds.size,
    artifactCount: artifactPaths.size,
    failedChecks: failedBlackBoxChecks,
    charterPath: relative(root, charterPath).split(sep).join("/"),
    charterSha256,
    deviceRun: {
      path: relative(root, deviceRunPath).split(sep).join("/"),
      sha256: deviceRunSha256,
      result: cleanLine(deviceRunSummary.result),
      elapsedSeconds: Number(deviceRunSummary.elapsedSeconds),
      executionAttempts: Number(deviceRunSummary.executionAttempts),
      candidateRevision: cleanLine(deviceRunSummary.candidateRevision),
    },
    environment: cleanLine(blackBox.environment),
  };
}

function loadReviewPacket(value, state, verdict, provenanceValues = {}) {
  if (!value) fail(`${verdict} verdict requires --review-file`);
  const reviewsDir = resolve(stateDir, "reviews");
  const absolutePath = resolve(root, value);
  if (absolutePath !== reviewsDir && !absolutePath.startsWith(`${reviewsDir}${sep}`)) {
    fail("--review-file must be inside appforge/reviews");
  }
  if (!existsSync(absolutePath)) fail(`missing review packet ${absolutePath}`);

  const source = readFileSync(absolutePath, "utf8");
  let packet;
  try {
    packet = JSON.parse(source);
  } catch (error) {
    fail(`invalid review packet JSON: ${error.message}`);
  }
  const requiresBlackBox = state.run.reviewPolicy === "reviewer-owned-black-box";
  if (requiresBlackBox && packet.schemaVersion !== 2) fail("this LOOP requires a schemaVersion 2 reviewer-owned black-box packet");
  if (!requiresBlackBox && packet.schemaVersion !== 1) fail("legacy review packet schemaVersion must be 1");
  if (packet.attempt !== state.attempt.current) fail("review packet attempt must match current attempt");
  if (!sameAgent(packet.reviewer, state.roles.reviewer)) fail("review packet reviewer must match configured reviewer");
  if (packet.coverage !== "complete") fail("review packet coverage must be complete; reviewers may not stop at the first defect");
  if (!Array.isArray(packet.criteria) || packet.criteria.length === 0) fail("review packet requires every acceptance criterion");
  const rubric = requiresBlackBox ? computeRubricVerdict(packet, state) : null;
  const computedVerdict = rubric?.computedVerdict || verdict;

  const criterionIds = new Set();
  for (const criterion of packet.criteria) {
    const id = cleanLine(criterion?.id);
    const status = cleanLine(criterion?.status).toLowerCase();
    const evidence = cleanLine(criterion?.evidence);
    if (!id || criterionIds.has(id)) fail("review criterion IDs must be present and unique");
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail(`invalid review criterion ID ${id}`);
    if (!["pass", "fail", "waived"].includes(status)) fail(`invalid review criterion status ${status || "missing"}`);
    if (!evidence) fail(`review criterion ${id} requires evidence`);
    criterionIds.add(id);
  }
  const expectedCriterionIds = new Set(state.run.acceptanceCriteria);
  const missingCriteria = [...expectedCriterionIds].filter((id) => !criterionIds.has(id));
  const unexpectedCriteria = [...criterionIds].filter((id) => !expectedCriterionIds.has(id));
  if (missingCriteria.length || unexpectedCriteria.length) {
    fail(`review criteria must exactly match configured IDs; missing=${missingCriteria.join(",") || "none"}; unexpected=${unexpectedCriteria.join(",") || "none"}`);
  }

  if (!Array.isArray(packet.findings)) fail("review packet findings must be an array");
  const findingIds = new Set();
  for (const finding of packet.findings) {
    const id = cleanLine(finding?.id);
    const severity = cleanLine(finding?.severity).toLowerCase();
    const criterionId = cleanLine(finding?.criterionId);
    if (!id || findingIds.has(id)) fail("review finding IDs must be present and unique");
    if (!["critical", "major", "minor"].includes(severity)) fail(`invalid finding severity ${severity || "missing"}`);
    if (!criterionIds.has(criterionId)) fail(`finding ${id} references unknown criterion ${criterionId}`);
    if (!cleanLine(finding?.summary) || !cleanLine(finding?.evidence) || !cleanLine(finding?.requiredFix)) {
      fail(`finding ${id} requires summary, evidence, and requiredFix`);
    }
    findingIds.add(id);
  }

  const failedCriteria = packet.criteria.filter((criterion) => cleanLine(criterion.status).toLowerCase() === "fail").length;
  const criticalCount = packet.findings.filter((finding) => cleanLine(finding.severity).toLowerCase() === "critical").length;
  if (computedVerdict === "GREEN" && (failedCriteria > 0 || criticalCount > 0)) {
    fail("GREEN review packet cannot contain failed criteria or critical findings");
  }
  if (computedVerdict === "RED" && (failedCriteria === 0 || packet.findings.length === 0)) {
    fail("computed RED review packet requires at least one failed criterion and finding");
  }

  const blackBox = requiresBlackBox ? validateReviewerOwnedBlackBox(packet, state, computedVerdict) : null;
  if (blackBox && computedVerdict === "GREEN" && blackBox.failedChecks > 0) {
    fail("GREEN review packet cannot contain failed or blocked blackBox checks");
  }

  const packetSha256 = createHash("sha256").update(source).digest("hex");
  const provenance = requiresBlackBox ? {
    charter: loadReviewerProvenanceRecord(provenanceValues.charter, "charter reviewer provenance", {
      reviewer: state.roles.reviewer,
      requestedModel: state.forgeConfig.legacy ? "" : state.forgeConfig.resolved.roles.reviewer.model,
      attempt: state.attempt.current,
      phase: "charter",
      artifactPath: resolve(root, blackBox.charterPath),
      artifactSha256: blackBox.charterSha256,
      candidateRevision: blackBox.deviceRun.candidateRevision,
    }),
    verdict: loadReviewerProvenanceRecord(provenanceValues.verdict, "verdict reviewer provenance", {
      reviewer: state.roles.reviewer,
      requestedModel: state.forgeConfig.legacy ? "" : state.forgeConfig.resolved.roles.reviewer.model,
      attempt: state.attempt.current,
      phase: "verdict",
      artifactPath: absolutePath,
      artifactSha256: packetSha256,
      candidateRevision: blackBox.deviceRun.candidateRevision,
    }),
  } : null;

  const severities = { critical: 0, major: 0, minor: 0 };
  for (const finding of packet.findings) severities[cleanLine(finding.severity).toLowerCase()] += 1;

  return {
    path: relative(root, absolutePath).split(sep).join("/"),
    sha256: packetSha256,
    attempt: packet.attempt,
    reviewer: cleanLine(packet.reviewer),
    coverage: packet.coverage,
    criteriaCount: packet.criteria.length,
    failedCriteria,
    findingsCount: packet.findings.length,
    criticalCount,
    severities,
    blackBox,
    rubric,
    reviewerOpinion: verdict,
    computedVerdict,
    provenance,
  };
}

function upsertPendingReviewValue(state) {
  const packet = state.review.lastPacket;
  if (!packet) return;
  const provenance = packet.provenance?.verdict;
  const existingIndex = state.review.valueLedger.findIndex((item) => item.attempt === packet.attempt);
  const value = {
    attempt: packet.attempt,
    verdict: state.verdict.result,
    findingsTotal: packet.findingsCount,
    uniqueMaterial: null,
    alreadyKnown: null,
    infrastructure: null,
    falsePositive: null,
    fixesVerified: null,
    reviewerRuntimeMs: provenance?.runtimeMs ?? null,
    usage: provenance?.usage || null,
    telemetryReliable: provenance?.usage?.telemetryReliable === true,
    notes: "Awaiting planner classification against builder-known issues and runner failures",
    recordedAt: state.updatedAt,
  };
  if (existingIndex >= 0) state.review.valueLedger[existingIndex] = value;
  else state.review.valueLedger.push(value);
}

function enforceRedStop(state) {
  if (state.review.redCount < state.run.stop.maxReds) return false;
  if (["met", "waived"].includes(state.run.success.status)) return false;
  state.status = "stopped";
  state.phase = "review";
  state.baton.owner = state.roles.planner;
  state.baton.next = "User";
  state.run.success.status = "unmet";
  state.review.stoppedAt ||= state.updatedAt;
  if (state.review.lastPacket) state.handoff = handoffForPacket(state, "escalated");
  return true;
}

function atomicWrite(path, content) {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, content, "utf8");
  renameSync(temporary, path);
}

const routeSignals = [
  ["new-app", /\b(?:build|create|make|start|one[- ]?shot)\b.{0,48}\b(?:mobile\s+)?app(?:lication)?\b/iu],
  ["native-capability", /\b(?:microphone|\bmic\b|speech|voice capture|audio record(?:ing)?|recording (?:privacy )?(?:limit|timer|cap)|camera|photo library|location|gps|bluetooth|biometric|face id|touch id|push notification|deep link|background task|native module|device permission)\b/iu],
  ["identity-or-money", /\b(?:auth(?:entication)?|sign[ -]?in|log[ -]?in|payment|subscription|purchase|billing)\b/iu],
  ["privacy-or-security", /\b(?:privacy|security|encryption|secret|credential|permission model)\b/iu],
  ["data-or-storage", /\b(?:database|storage|schema|data model|migration|sync|offline|backup|restore)\b/iu],
  ["ai-behaviour", /\b(?:ai layer|model behavio(?:u)?r|prompt pipeline|agent behavio(?:u)?r|llm|inference)\b/iu],
  ["core-or-cross-flow", /\b(?:core functionality|cross[- ]flow|cross[- ]screen|end[- ]to[- ]end|multiple screens?|multiple flows?)\b/iu],
  ["subjective-product-work", /\b(?:redesign|ui\/ux|ux\/ui|user experience|visual identity|look and feel|design direction)\b/iu],
];

const hardLoopSignals = [
  ["new-app", /\b(?:build|create|make|start|one[- ]?shot)\b.{0,48}\b(?:mobile\s+)?app(?:lication)?\b/iu],
  ["major-scope", /\b(?:major|large|big|complete|full|entire|whole)\b.{0,40}\b(?:change|feature|rewrite|redesign|overhaul|app|flow|navigation)\b|\b(?:rewrite|overhaul)\b.{0,40}\b(?:app|architecture|navigation|flow)\b/iu],
  ["security-boundary", /\b(?:authentication system|permission model|security architecture|encryption scheme|credential storage|privacy model|data retention)\b/iu],
  ["money-system", /\b(?:payment|subscription|purchase|billing)\b.{0,36}\b(?:system|flow|integration|provider|entitlement)\b/iu],
  ["destructive-data", /\b(?:destructive|data loss|delete all|wipe|irreversible|schema migration|database migration)\b/iu],
  ["ai-system", /\b(?:ai layer|model behavio(?:u)?r|prompt pipeline|agent behavio(?:u)?r)\b/iu],
  ["broad-product-direction", /\b(?:redesign|visual identity|design direction)\b.{0,40}\b(?:app|multiple screens?|multiple flows?|navigation|experience)\b/iu],
];

function signalsFor(request, patterns) {
  return patterns.filter(([, pattern]) => pattern.test(request)).map(([id]) => id);
}

function explicitFastIntentFor(request) {
  return /\b(?:do\s+not|don['’]?t|dont|no\s+need\s+to|without)\b.{0,64}\b(?:loop|review)\b|\b(?:fast|direct|single[- ]lane|no[- ]review)\b/iu.test(request);
}

function explicitLoopIntentFor(request) {
  if (explicitFastIntentFor(request)) return false;
  return /\b(?:trigger|run|start|use|send|put|take)\b.{0,48}\b(?:appforge\s+)?loop\b|\b(?:fresh review|independent review|dual[- ]model|satoru review)\b|\breview\b.{0,48}\b(?:mobile\s+)?app\b/iu.test(request);
}

function requiredFastChecklist(values) {
  const fields = ["small", "reversible", "objective", "non-sensitive", "single-flow", "no-subjective"];
  const missing = fields.filter((field) => !toggle(values[field], false));
  if (missing.length) fail(`FAST route requires explicit on values for: ${missing.map((field) => `--${field}`).join(", ")}`);
  return Object.fromEntries(fields.map((field) => [field, true]));
}

function buildRouteReceipt(values) {
  const route = cleanLine(values.route).toUpperCase();
  if (!['FAST', 'LOOP'].includes(route)) fail("route requires --route FAST or --route LOOP");
  const request = cleanLine(values.request);
  const summary = cleanLine(values.summary);
  const reason = cleanLine(values.reason);
  if (!request) fail("route requires --request with the current user's request");
  if (!summary) fail("route requires --summary");
  if (!reason) fail("route requires --reason");
  const loopSignals = signalsFor(request, routeSignals);
  const requiredLoopSignals = signalsFor(request, hardLoopSignals);
  const explicitRouteIntent = explicitFastIntentFor(request) ? "fast" : explicitLoopIntentFor(request) ? "loop" : "";
  let fastChecklist = null;
  if (route === "FAST") {
    if (explicitRouteIntent === "loop") fail("request explicitly selects LOOP and cannot be routed FAST");
    if (requiredLoopSignals.length && explicitRouteIntent !== "fast") {
      fail(`request requires LOOP because its scope is major: ${requiredLoopSignals.join(", ")}`);
    }
    fastChecklist = requiredFastChecklist(values);
  }
  if (route === "LOOP") {
    if (explicitRouteIntent === "fast") fail("request explicitly selects FAST/no review; LOOP cannot silently override it");
    if (explicitRouteIntent !== "loop" && requiredLoopSignals.length === 0) {
      fail("LOOP requires an explicit user request for the loop/review or a major-scope signal; use FAST for small existing-app work");
    }
  }
  const forgeConfig = resolveForgeConfig(values, route, { enforceModelDiversity: false });
  const createdAt = now();
  return {
    schemaVersion: 1,
    createdAt,
    updatedAt: createdAt,
    status: "routed",
    route,
    summary,
    reason,
    requestSha256: createHash("sha256").update(request).digest("hex"),
    loopSignals,
    requiredLoopSignals,
    explicitRouteIntent,
    fastChecklist,
    forgeConfig: {
      source: forgeConfig.source,
      sourcePath: forgeConfig.sourcePath,
      sourceSha256: forgeConfig.sourceSha256,
    },
    activatedAt: "",
    closedAt: "",
    closeResult: "",
    closeMessage: "",
  };
}

function readRouteReceipt() {
  if (!existsSync(routePath)) fail(`missing ${routePath}; run route before app work`);
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(routePath, "utf8"));
  } catch (error) {
    fail(`invalid route.json: ${error.message}`);
  }
  if (receipt.schemaVersion !== 1 || !["FAST", "LOOP"].includes(receipt.route)) fail("route.json schema or route is invalid");
  return receipt;
}

function writeRouteReceipt(receipt) {
  mkdirSync(stateDir, { recursive: true });
  atomicWrite(routePath, `${JSON.stringify(receipt, null, 2)}\n`);
}

function establishRoute(values) {
  if (existsSync(progressPath)) fail("an active progress.json exists; archive it or use new for an unrelated objective");
  const receipt = buildRouteReceipt(values);
  writeRouteReceipt(receipt);
  return receipt;
}

function validateRouteForState(state) {
  const receipt = readRouteReceipt();
  if (!["routed", "active"].includes(receipt.status)) fail(`route receipt is ${receipt.status}; create a fresh route for this request`);
  if (receipt.route !== state.route) fail(`route receipt is ${receipt.route}, but state requested ${state.route}`);
  if (cleanLine(receipt.summary) !== cleanLine(state.summary)) fail("route receipt summary must exactly match --summary");
  return receipt;
}

function syncRouteReceipt(state) {
  if (!existsSync(routePath)) return;
  const receipt = readRouteReceipt();
  if (receipt.route !== state.route || cleanLine(receipt.summary) !== cleanLine(state.summary)) {
    fail("active state no longer matches its route receipt");
  }
  receipt.updatedAt = state.updatedAt;
  receipt.activatedAt ||= state.updatedAt;
  if (["complete", "stopped"].includes(state.status)) {
    receipt.status = "closed";
    receipt.closedAt ||= state.updatedAt;
    receipt.closeResult = state.status;
    receipt.closeMessage = cleanLine(state.events?.at(-1)?.message || state.summary);
  } else {
    receipt.status = "active";
  }
  writeRouteReceipt(receipt);
}

function closeRoute(values) {
  const receipt = readRouteReceipt();
  if (receipt.status === "closed") fail("route receipt is already closed");
  if (existsSync(progressPath)) {
    const state = readState();
    if (!["complete", "stopped"].includes(state.status)) fail("cannot close a route while its AppForge run is active");
  }
  const result = cleanLine(values.result).toLowerCase();
  if (!["complete", "abandoned"].includes(result)) fail("route-close requires --result complete or abandoned");
  const message = cleanLine(values.message);
  if (!message) fail("route-close requires --message");
  receipt.status = "closed";
  receipt.updatedAt = now();
  receipt.closedAt = receipt.updatedAt;
  receipt.closeResult = result;
  receipt.closeMessage = message;
  writeRouteReceipt(receipt);
  return receipt;
}

function archiveRunId(value) {
  const runId = cleanLine(value).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(runId)) {
    fail("--run-id must be 3-80 lowercase letters, numbers, or hyphens");
  }
  return runId;
}

function archiveFileInventory(directory, prefix = "") {
  const inventory = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolutePath = join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`archive refuses symbolic link ${relativePath}`);
    if (entry.isDirectory()) {
      inventory.push(...archiveFileInventory(absolutePath, relativePath));
      continue;
    }
    if (!entry.isFile()) fail(`archive refuses unsupported entry ${relativePath}`);
    const source = readFileSync(absolutePath);
    inventory.push({
      path: relativePath,
      bytes: statSync(absolutePath).size,
      sha256: createHash("sha256").update(source).digest("hex"),
    });
  }
  return inventory;
}

function verifyArchive(directory, expectedFiles) {
  const actualFiles = archiveFileInventory(directory).filter((file) => file.path !== "manifest.json");
  if (actualFiles.length !== expectedFiles.length) fail("archive verification found an unexpected file count");
  for (let index = 0; index < expectedFiles.length; index += 1) {
    const expected = expectedFiles[index];
    const actual = actualFiles[index];
    if (actual.path !== expected.path || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      fail(`archive verification failed for ${expected.path}`);
    }
  }
}

function verifyArchivedRun(values) {
  const runId = archiveRunId(values["run-id"]);
  const directory = join(runsDir, runId);
  const manifestPath = join(directory, "manifest.json");
  if (!existsSync(manifestPath)) fail(`missing archive manifest for ${runId}`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(`invalid archive manifest: ${error.message}`);
  }
  if (manifest.schemaVersion !== 1 || manifest.runId !== runId || !Array.isArray(manifest.files)) {
    fail("archive manifest identity or schema is invalid");
  }
  verifyArchive(directory, manifest.files);
  return { runId, directory, fileCount: manifest.files.length };
}

function archiveActiveRun(values) {
  if (!existsSync(progressPath)) fail("no active AppForge run exists to archive");
  const runId = archiveRunId(values["run-id"]);
  const reason = cleanLine(values["archive-reason"]);
  if (!reason) fail("archive requires --archive-reason");

  let sourceState;
  try {
    sourceState = JSON.parse(readFileSync(progressPath, "utf8"));
  } catch (error) {
    fail(`cannot archive invalid progress.json: ${error.message}`);
  }
  const sourceStatus = cleanLine(sourceState.status).toLowerCase();
  if (!["complete", "stopped"].includes(sourceStatus) && !toggle(values["archive-active"], false)) {
    fail(`run status ${sourceStatus || "unknown"} is not terminal; use --archive-active on only with explicit user approval`);
  }

  mkdirSync(runsDir, { recursive: true });
  const finalDirectory = join(runsDir, runId);
  const temporaryDirectory = join(runsDir, `.${runId}.tmp`);
  if (existsSync(finalDirectory)) fail(`archive run ID already exists: ${runId}`);
  if (existsSync(temporaryDirectory)) fail(`stale archive transaction exists: ${temporaryDirectory}`);

  const activeEntries = readdirSync(stateDir, { withFileTypes: true })
    .filter((entry) => entry.name !== "runs")
    .sort((left, right) => left.name.localeCompare(right.name));
  if (activeEntries.length === 0) fail("no active AppForge artifacts exist to archive");

  mkdirSync(temporaryDirectory, { recursive: false });
  try {
    for (const entry of activeEntries) {
      if (entry.isSymbolicLink()) fail(`archive refuses symbolic link ${entry.name}`);
      cpSync(join(stateDir, entry.name), join(temporaryDirectory, entry.name), {
        recursive: entry.isDirectory(),
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
      });
    }
    const files = archiveFileInventory(temporaryDirectory);
    const manifest = {
      schemaVersion: 1,
      runId,
      archivedAt: now(),
      reason,
      source: {
        schemaVersion: sourceState.schemaVersion ?? null,
        updatedAt: cleanLine(sourceState.updatedAt),
        status: cleanLine(sourceState.status),
        phase: cleanLine(sourceState.phase),
        summary: cleanLine(sourceState.summary),
        attempt: sourceState.attempt || sourceState.cycle || null,
        redCount: sourceState.review?.redCount ?? null,
        verdict: sourceState.verdict?.result || null,
      },
      files,
    };
    atomicWrite(join(temporaryDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    verifyArchive(temporaryDirectory, files);
    renameSync(temporaryDirectory, finalDirectory);
    verifyArchive(finalDirectory, files);
  } catch (error) {
    if (existsSync(temporaryDirectory)) rmSync(temporaryDirectory, { recursive: true, force: true });
    if (error?.message?.startsWith("AppForge state error:")) throw error;
    fail(`archive transaction failed before activation: ${error.message}`);
  }

  try {
    for (const entry of activeEntries) rmSync(join(stateDir, entry.name), { recursive: true, force: false });
  } catch (error) {
    fail(`archive is safe at ${finalDirectory}, but active cleanup failed: ${error.message}`);
  }
  return { runId, directory: finalDirectory };
}

function readState() {
  if (!existsSync(progressPath)) fail(`missing ${progressPath}; run init first`);
  try {
    return normaliseState(JSON.parse(readFileSync(progressPath, "utf8")));
  } catch (error) {
    fail(`invalid progress.json: ${error.message}`);
  }
}

function appendLog(line) {
  const existing = existsSync(logPath) ? readFileSync(logPath, "utf8") : "# AppForge Loop Log\n\n";
  atomicWrite(logPath, `${existing.replace(/\s*$/, "")}\n${line}\n`);
}

function inferUpdateEventType(values, state, previous) {
  if (values["event-type"] !== undefined) return validateEventType(values["event-type"]);
  if (state.status === "complete") return "completed";
  if (state.status === "blocked" || state.phase === "blocker") return "blocked";
  if (values.verdict && cleanLine(values.verdict).toUpperCase() !== "PENDING") return "review-completed";
  if (values["handoff-status"] === "delivered") return "handoff-delivered";
  if (values["handoff-status"] === "acknowledged") {
    return state.phase === "build" ? "build-started" : "handoff-acknowledged";
  }
  if (state.phase !== previous.phase) {
    if (state.phase === "build") return "build-started";
    if (state.phase === "review") return "review-started";
  }
  if (state.attempt.current > previous.attempt && state.phase === "build") return "build-started";
  if (values.preview && cleanLine(values.preview) !== previous.preview) return "preview-ready";
  if (values.evidence) return "evidence-recorded";
  return "state-updated";
}

function addEvent(state, message, type = "state-updated") {
  const event = {
    at: state.updatedAt,
    type: validateEventType(type),
    phase: state.phase,
    status: state.status,
    owner: state.baton.owner,
    next: state.baton.next,
    attempt: state.attempt.current,
    verdict: state.verdict.result,
    reviewerOpinion: state.verdict.reviewerOpinion || "",
    rubricMean: state.review.lastPacket?.rubric?.mean ?? null,
    rejectionSummary: state.verdict.result === "RED" ? state.review.lastRejectionSummary : "",
    reviewPacket: ["PENDING", "UNREVIEWED"].includes(state.verdict.result) ? null : state.review.lastPacket,
    runnerStatus: state.runner.status,
    runnerFailureCount: state.runnerFailureCount,
    handoffStatus: state.handoff.status,
    message: cleanLine(message || state.summary),
  };
  state.events.push(event);
  if (state.events.length > 100) state.events = state.events.slice(-100);
  appendLog(`- ${event.at} — ${event.owner} — ${event.type} — ${event.phase}/${event.status} — ${event.message}`);
}

function clipped(value, limit = 320) {
  const text = cleanLine(value);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function telegramText(value, limit) {
  return clipped(value, limit).replace(/([\\`*_\[\]])/g, "\\$1");
}

function friendlyStage(state) {
  if (state.status === "awaiting_user_test" && state.previewVerification.status === "expired") return "Preview expired — refresh needed";
  if (state.status === "awaiting_user_test") return "Waiting for your test";
  if (state.status === "stopped") return "Waiting for your decision";
  if (state.status === "blocked" || state.phase === "blocker") return "Blocked";
  if (state.status === "complete") return "Finished";
  if (state.handoff.status === "pending") return "Review finished";
  if (state.handoff.status === "delivered") return "Findings sent";
  if (state.phase === "review") return "Quality review";
  if (state.phase === "build") return "Building and fixing";
  if (state.phase === "contract") return "Getting ready";
  return clipped(state.phase || state.status, 80);
}

function simpleBudgetLines(state) {
  const budget = state.run.budget;
  const amount = Number.isInteger(budget.tokenLimit)
    ? `${budget.tokenLimit.toLocaleString("en-US")} active-token lane ceiling`
    : "AI-selected planning estimate";
  const cap = Number.isFinite(budget.plannedWeeklyPercent)
    ? `${formatPercent(budget.plannedWeeklyPercent)}% of your configured ${budget.weeklyTokenLimit.toLocaleString("en-US")}-token AppForge weekly planning cap`
    : Number.isInteger(budget.weeklyTokenLimit)
      ? "share of the AppForge planning cap unavailable"
      : "AppForge weekly planning cap not configured";
  return [
    "",
    `**Run budget:** ${amount} — ${cap}. Checked between lanes; it cannot interrupt an in-flight provider turn.`,
    `**ChatGPT weekly usage:** ${chatgptUsageNotificationSummary(state.chatgptUsage)}.`,
  ];
}

function simpleNotification(state) {
  const attempt = Math.max(1, state.attempt.current);
  const progress = `${attempt} of ${state.run.stop.maxAttempts}`;
  const reviewer = telegramText(state.roles.reviewer, 80);
  const builder = telegramText(state.roles.builder, 80);
  const builders = builderAgents(state).map((agent) => telegramText(agent, 80));
  const userAcceptance = state.run.reviewPolicy === "user-device-acceptance";
  const findings = state.handoff.findingsCount || state.review.lastPacket?.findingsCount || 0;
  const latestEvent = state.events.at(-1);
  const eventType = latestEvent?.type || "state-updated";
  const eventMessage = telegramText(latestEvent?.message || state.summary, 500);

  if (eventType === "intake-started") {
    return [
      "🖼️ **AppForge inspiration intake**",
      "",
      `**What happened:** ${eventMessage}`,
      "**Next:** Send 1–5 screenshots of apps whose look you want, or reply **skip**.",
      ...simpleBudgetLines(state),
      "**You need to do:** Send the screenshots or reply **skip**.",
    ].join("\n");
  }

  if (eventType === "intake-completed") {
    return [
      "✅ **Inspiration intake complete**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Recorded:** ${state.intake.files.length} inspiration ${state.intake.files.length === 1 ? "file" : "files"}${state.intake.status === "skipped" ? " (skipped by request)" : ""}.`,
      "**Next:** AppForge can now freeze the contract and begin the assets/build lanes.",
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "assets-generated") {
    return [
      "🎨 **App assets generated**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Evidence:** ${state.assets.files.length} generated ${state.assets.files.length === 1 ? "file" : "files"} recorded in a hash-bound manifest.`,
      "**Next:** The builder lanes wire the assets into the candidate; review treats any asset defect as a normal finding.",
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (state.status === "awaiting_user_test") {
    const human = state.humanTestHandoff;
    if (state.previewVerification.status === "expired") {
      return [
        "⏱️ **Temporary AppForge preview expired**",
        "",
        "**What happened:** The 72-hour preview retention window ended, so its persistent Expo service was stopped to free VPS resources.",
        `**Candidate:** ${telegramText(human.candidateRevision, 80)} remains unchanged and can be served again.`,
        "**Next:** Ask Aiko to refresh the preview when you are ready to run the same phone checklist. No builder, reviewer, or emulator restarted.",
        ...simpleBudgetLines(state),
        "**You need to do:** Nothing until you want a fresh address.",
      ].join("\n");
    }
    const providerLimit = human.reason === "reviewer-provider-limit";
    const runnerCap = human.reason === "runner-infrastructure-cap";
    const checklist = human.testChecklist.map((item, index) => `${index + 1}\. ${telegramText(item, 500)}`);
    return [
      "📲 **Your update is ready to test**",
      "",
      providerLimit
        ? `**What happened:** ${reviewer} reached the ${telegramText(human.provider || "reviewer", 80)} usage limit, so AppForge stopped instead of waiting or retrying.`
        : runnerCap
          ? "**What happened:** The Android device test could not complete because its test infrastructure failed. AppForge stopped the emulator path and prepared the unchanged build for your phone; this does not count as an app rejection."
        : "**What happened:** The update passed its automated checks. Because this is an existing app, AppForge skipped the VPS emulator and handed the build to you for the final phone check.",
      `**Build status:** ${builder} completed the candidate and recorded the available automated evidence. This version is **${runnerCap ? "NOT DEVICE-REVIEWED" : "UNREVIEWED"}** until you test it on your phone.`,
      `**Expo Go address:** ${telegramText(human.preview, 500)}`,
      `**Live check:** Manifest and launch bundle returned HTTP 200 at ${telegramText(state.previewVerification.checkedAt, 80)}.`,
      "**If tapping does not open it:** Copy the full address, open Expo Go, choose the manual URL option, and paste it there.",
      "**Test these things:**",
      ...checklist,
      "**Next:** Reply **passed** or tell me which numbered check failed. No reviewer will restart automatically. No agent or emulator is running while AppForge waits.",
      ...simpleBudgetLines(state),
      "**You need to do:** Open the fresh Expo Go address and follow the checklist.",
    ].join("\n");
  }

  if (state.status === "stopped") {
    return [
      "🛑 **AppForge needs your input**",
      "",
      `**What happened:** The app was not approved after ${state.review.redCount} review ${state.review.redCount === 1 ? "round" : "rounds"}.`,
      `**Why:** ${telegramText(state.review.lastRejectionSummary || "The agreed finish line has not been met yet.", 500)}`,
      `**Open the reviewed candidate in Expo Go:** ${telegramText(state.preview, 500)}`,
      `**Live check:** Manifest and launch bundle returned HTTP 200 at ${telegramText(state.previewVerification.checkedAt, 80)}.`,
      "**Next:** The loop is paused so it cannot keep spending tokens.",
      ...simpleBudgetLines(state),
      "**You need to do:** Decide whether to change the finish line, allow another attempt, or stop.",
    ].join("\n");
  }

  if (state.status === "blocked" || state.phase === "blocker") {
    const userActionRequired = /^(?:user|mateus)$/iu.test(cleanLine(state.baton.next));
    return [
      "⚠️ **AppForge is blocked**",
      "",
      `**What happened:** ${telegramText(state.events.at(-1)?.message || "The agents reached a decision they cannot safely make alone.", 500)}`,
      userActionRequired
        ? "**Next:** Automatic work is paused and will not spend more model tokens. Follow any specific request stated above; if none is stated, no action is required."
        : `**Next:** ${telegramText(state.baton.next || state.roles.planner, 80)} owns the technical blocker; the loop will not spend model tokens while paused.`,
      ...simpleBudgetLines(state),
      userActionRequired
        ? "**You need to do:** Only respond if the message above asks for a specific decision."
        : "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (state.status === "complete" && state.verdict.result === "GREEN") {
    return [
      "✅ **AppForge finished**",
      "",
      `**Result:** ${reviewer} approved the app against the agreed finish line.`,
      `**Review:** Attempt ${progress}.`,
      `**Open the approved candidate in Expo Go:** ${telegramText(state.preview, 500)}`,
      `**Live check:** Manifest and launch bundle returned HTTP 200 at ${telegramText(state.previewVerification.checkedAt, 80)}.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing—the loop is complete.",
    ].join("\n");
  }

  if (state.handoff.status === "pending") {
    return [
      "🔍 **Review finished**",
      "",
      `**What happened:** ${reviewer} completed the full review and found ${findings} ${findings === 1 ? "issue" : "issues"}.`,
      `**Next:** The complete list is ready to be sent to ${builder}.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing—the loop should continue automatically.",
    ].join("\n");
  }

  if (state.handoff.status === "delivered") {
    const acknowledged = state.handoff.acknowledgments.map((item) => item.builder);
    const waiting = state.handoff.requiredBuilders.filter((agent) =>
      !acknowledged.some((item) => sameAgent(item, agent)));
    return [
      "📨 **Findings sent to the builder**",
      "",
      `**What happened:** ${builders.join(" and ")} received all ${findings} ${findings === 1 ? "issue" : "issues"} in one hash-bound batch.`,
      `**Next:** Waiting for ${waiting.map((agent) => telegramText(agent, 80)).join(" and ")} to confirm receipt before fixes begin.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "review-completed") {
    const passed = state.verdict.result === "GREEN";
    return [
      passed ? "✅ **Review passed**" : "🔍 **Review complete**",
      "",
      `**Result:** ${eventMessage}`,
      `**Verdict:** ${state.verdict.result}.`,
      state.review.lastPacket?.rubric
        ? `**Rubric:** ${state.review.lastPacket.rubric.mean}/${state.review.lastPacket.rubric.scale} mean; reviewer opinion ${state.verdict.reviewerOpinion || "not recorded"}.`
        : "**Rubric:** Not configured for this review mode.",
      passed
        ? `**Next:** ${telegramText(state.baton.owner, 80)} will prepare the user handoff or final preview for ${telegramText(state.baton.next, 80)}.`
        : `**Next:** The configured handoff or stop rule now applies.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing unless AppForge asks for a decision.",
    ].join("\n");
  }

  if (eventType === "preview-ready") {
    return [
      "📱 **Preview ready**",
      "",
      `**What happened:** ${eventMessage}`,
      state.preview ? `**Open in Expo Go:** ${telegramText(state.preview, 500)}` : "**Preview:** Recorded in the AppForge dashboard.",
      userAcceptance
        ? "**Next:** AppForge will attach the change-specific phone checklist and wait for your result."
        : `**Next:** ${reviewer} will continue the independent review.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing unless you want to test the preview now.",
    ].join("\n");
  }

  if (eventType === "runner-failed") {
    const infrastructure = state.runner.status === "infrastructure_failed";
    return [
      infrastructure ? "🧰 **AppForge test runner needs repair**" : "🧪 **Device checks found a product failure**",
      "",
      `**What happened:** ${eventMessage}`,
      infrastructure
        ? "**Review status:** This is not a product RED. Satoru will not spend tokens on invalid runner evidence."
        : "**Review status:** The evidence is ready for Satoru to inspect and batch with any other material findings.",
      `**Next:** ${telegramText(state.baton.next, 80)} owns the next step.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "runner-started") {
    return [
      "📱 **Device checks started**",
      "",
      `**What happened:** ${eventMessage}`,
      "**Review status:** No reviewer model runs while the emulator collects screenshots, UI structure, and runtime logs.",
      `**Next:** ${reviewer} starts a bounded evidence review only if the runner report is valid.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "runner-completed") {
    return [
      "📱 **Device checks complete**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Next:** ${reviewer} receives the validated screenshots, runtime logs, and journey report for one bounded verdict pass.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "build-completed") {
    const allComplete = state.build.status === "complete";
    return [
      allComplete ? "🏗️ **Build complete**" : "🏗️ **Builder lane complete**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Progress:** Build attempt ${progress}${allComplete ? " is finished" : " is waiting for the remaining configured builder lane"}.`,
      allComplete
        ? userAcceptance
          ? "**Next:** AppForge verifies the fresh Expo preview and sends your numbered phone checklist."
          : `**Next:** ${reviewer} will review the completed work independently.`
        : `**Next:** ${telegramText(state.baton.next, 80)} completes its lane before review can start.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (["review-started", "review-charter-started", "review-analysis-started"].includes(eventType)) {
    const analysis = eventType === "review-analysis-started";
    return [
      analysis ? "🔍 **Bounded evidence review started**" : "🧪 **Quality review started**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Progress:** Review attempt ${progress}.`,
      analysis
        ? `**Next:** ${reviewer} has at most ${state.run.reviewLimits.timeoutMinutes} minutes to return one complete result, not one issue at a time.`
        : "**Next:** The non-model device runner executes the frozen charter; Satoru exits while it runs.",
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "build-started") {
    const remediation = state.handoff.status === "acknowledged";
    return [
      remediation ? "🛠️ **Fixes started**" : "🛠️ **Build started**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Progress:** Build attempt ${progress}.`,
      userAcceptance
        ? "**Next:** Automated checks, a fresh Expo preview, and your phone checklist."
        : `**Next:** ${reviewer} will review the completed work.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (eventType === "run-resumed") {
    return [
      "▶️ **AppForge resumed**",
      "",
      `**What happened:** ${eventMessage}`,
      `**Next:** ${telegramText(state.baton.next, 80)} owns the next step.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing unless AppForge asks a product question.",
    ].join("\n");
  }

  if (eventType === "run-configured") {
    return [
      "⚙️ **AppForge settings updated**",
      "",
      `**What changed:** ${eventMessage}`,
      `**Next:** ${telegramText(state.baton.next, 80)} continues from the current stage.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (state.phase === "review") {
    return [
      "🧪 **Quality review in progress**",
      "",
      `**Latest update:** ${eventMessage}`,
      `**What’s happening:** ${reviewer} is checking the whole app against ${state.run.acceptanceCriteria.length} agreed ${state.run.acceptanceCriteria.length === 1 ? "requirement" : "requirements"}.`,
      `**Progress:** Review attempt ${progress}.`,
      `**Next:** ${reviewer} will return one complete result, not one issue at a time.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (state.phase === "build") {
    const acknowledged = state.handoff.status === "acknowledged";
    return [
      acknowledged ? "🛠️ **Fixes are underway**" : "🛠️ **Build in progress**",
      "",
      `**Latest update:** ${eventMessage}`,
      acknowledged
        ? `**What’s happening:** ${builder} confirmed the full review list and is fixing all ${findings} ${findings === 1 ? "issue" : "issues"}.`
        : `**What’s happening:** ${builder} is building the app against the agreed finish line.`,
      `**Progress:** Build attempt ${progress}.`,
      `**Next:** ${reviewer} will review the completed work.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing.",
    ].join("\n");
  }

  if (state.phase === "preview") {
    return [
      "📲 **Preparing your app preview**",
      "",
      `**Latest update:** ${eventMessage}`,
      state.preview ? `**Expo Go:** ${telegramText(state.preview, 500)}` : "**Preview:** The final link is still being prepared.",
      `**Next:** ${telegramText(state.baton.next, 80)} receives the working handoff.`,
      ...simpleBudgetLines(state),
      "**You need to do:** Nothing yet.",
    ].join("\n");
  }

  return [
    "🚀 **AppForge is getting ready**",
    "",
    `**Goal:** ${telegramText(state.summary, 500)}`,
    userAcceptance
      ? `**Next:** ${builder} will build it, run focused checks, and prepare your phone-test checklist.`
      : `**Next:** ${builder} will build it, then ${reviewer} will review it independently.`,
    ...simpleBudgetLines(state),
    "**You need to do:** Nothing unless AppForge asks a product question.",
  ].join("\n");
}

function detailedNotification(state) {
  const packet = state.review.lastPacket;
  const latestEvent = state.events.at(-1);
  const movement = latestEvent?.message || state.summary;
  const packetLine = packet
    ? `${packet.findingsCount} findings / ${packet.criteriaCount} criteria / ${telegramText(packet.path, 220)} / SHA ${packet.sha256.slice(0, 12)}`
    : "Not recorded";
  const blockedUserActionRequired = /^(?:user|mateus)$/iu.test(cleanLine(state.baton.next));
  const humanChecklist = state.humanTestHandoff.testChecklist
    .map((item, index) => `${index + 1}\. ${telegramText(item, 500)}`);
  const actionLines = state.status === "awaiting_user_test"
    ? [
      `**Expo Go:** ${telegramText(state.humanTestHandoff.preview, 500)}`,
      `**Acceptance path:** ${state.humanTestHandoff.reason === "reviewer-provider-limit" ? "Reviewer provider limit handoff" : state.humanTestHandoff.reason === "runner-infrastructure-cap" ? "Runner-cap physical-device fallback" : "Existing-app physical-device check"}`,
      state.previewVerification.status === "expired"
        ? `**Preview verification:** Expired ${telegramText(state.previewVerification.expiredAt, 80)}; refresh required before testing.`
        : `**Preview verification:** Manifest HTTP ${state.previewVerification.manifestStatus}; bundle HTTP ${state.previewVerification.bundleStatus}; checked ${telegramText(state.previewVerification.checkedAt, 80)}`,
      "**Test checklist:**",
      ...humanChecklist,
      "**Review status:** UNREVIEWED — waiting for Mateus' physical-device result.",
      "**Action required:** Reply passed or name the numbered failed checks; no automatic reviewer restart is scheduled.",
    ]
    : state.status === "stopped"
    ? [
      `**Stop reason:** ${telegramText(state.review.lastRejectionSummary || "The configured review threshold was reached.", 500)}`,
      "**Action required:** Decide whether to change the finish line, allow another attempt, or stop.",
    ]
    : state.status === "blocked" || state.phase === "blocker"
      ? blockedUserActionRequired
        ? ["**Action required:** Resolve the latest blocker before the loop can continue."]
        : [`**Action required:** None. ${telegramText(state.baton.next || state.roles.planner, 80)} owns the technical blocker.`]
      : [];
  return [
    "🧰 **AppForge — detailed update**",
    "",
    `**Goal:** ${telegramText(state.summary, 500)}`,
    `**Stage:** ${telegramText(friendlyStage(state), 100)} (${telegramText(state.phase, 60)} / ${telegramText(state.status, 60)})`,
    `**Event:** ${telegramText(latestEvent?.type || "state-updated", 80)}`,
    `**Attempt:** ${state.attempt.current}/${state.run.stop.maxAttempts}`,
    `**Verdict:** ${state.verdict.result}`,
    `**Review threshold:** ${state.review.redCount}/${state.run.stop.maxReds} changes-requested results`,
    `**Handoff:** ${state.handoff.status} — ${telegramText(state.handoff.from || state.baton.owner, 80)} → ${telegramText(state.handoff.to || state.baton.next, 80)}`,
    `**Packet:** ${packetLine}`,
    `**Success:** ${state.run.success.status}`,
    `**Run budget:** ${budgetSummary(state.run.budget)} — ${state.run.budget.mode}; checked between lanes, not an in-flight kill switch`,
    `**ChatGPT weekly usage:** ${chatgptUsageSummary(state.chatgptUsage)}`,
    `**Latest event:** ${telegramText(movement, 500)}`,
    `**Next owner:** ${telegramText(state.baton.next, 80)}`,
    ...actionLines,
  ].join("\n");
}

function notificationText(state) {
  const text = state.notification.logMode === "detailed" ? detailedNotification(state) : simpleNotification(state);
  return text.slice(0, 3500);
}

function notificationSemanticKey(state) {
  const event = state.events.at(-1) || {};
  const payload = {
    eventType: event.type || "state-updated",
    message: cleanLine(event.message),
    phase: state.phase,
    status: state.status,
    attempt: state.attempt.current,
    verdict: state.verdict.result,
    handoffStatus: state.handoff.status,
    packetSha256: state.review.lastPacket?.sha256 || "",
    preview: ["preview-ready", "human-test-handoff"].includes(event.type) ? state.preview : "",
    successStatus: state.run.success.status,
    next: state.baton.next,
    logMode: state.notification.logMode,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function deliverNotification(state, values = {}) {
  const outboundText = notificationText(state);
  const semanticKey = notificationSemanticKey(state);
  const eventType = state.events.at(-1)?.type || "state-updated";
  const forceNotify = toggle(values["force-notify"], false);
  const notifyStage = toggle(values["notify-stage"], true);
  if (!forceNotify && !notifyStage) {
    state.notification.last = { status: "suppressed_non_stage", at: now(), error: "", text: outboundText, semanticKey };
    appendLog(`- ${state.notification.last.at} — notification/suppressed_non_stage — ${eventType}`);
    return;
  }
  if (!forceNotify && eventType === "evidence-recorded") {
    state.notification.last = { status: "suppressed_non_stage", at: now(), error: "", text: outboundText, semanticKey };
    appendLog(`- ${state.notification.last.at} — notification/suppressed_non_stage — ${eventType}`);
    return;
  }
  if (!forceNotify && state.notification.lastDelivered?.semanticKey === semanticKey) {
    state.notification.last = { status: "suppressed_duplicate", at: now(), error: "", text: outboundText, semanticKey };
    appendLog(`- ${state.notification.last.at} — notification/suppressed_duplicate — ${eventType}`);
    return;
  }
  if (!state.notification.enabled) {
    state.notification.last = { status: "disabled", at: state.updatedAt, error: "", text: outboundText, semanticKey };
    return;
  }
  if (!existsSync(notifyScript)) {
    state.notification.last = { status: "failed", at: now(), error: `missing helper ${notifyScript}`, text: outboundText, semanticKey };
    appendLog(`- ${state.notification.last.at} — notification/failed — ${state.notification.last.error}`);
    return;
  }

  const result = runChildProcess(notifyScript, [outboundText], {
    encoding: "utf8",
    env: process.env,
    timeout: 20000,
  });
  const dryRun = process.env.APPFORGE_NOTIFY_DRY_RUN === "1";
  const status = result.status === 0 ? (dryRun ? "dry_run" : "delivered") : "failed";
  const error = status === "failed" ? cleanLine(result.stderr || result.stdout || result.error?.message || "unknown delivery error") : "";
  state.notification.last = { status, at: now(), error, text: outboundText, semanticKey };
  if (["delivered", "dry_run"].includes(status)) {
    state.notification.lastDelivered = { at: state.notification.last.at, semanticKey, text: outboundText };
  }
  appendLog(`- ${state.notification.last.at} — notification/${status}${error ? ` — ${error}` : ""}`);
}

function render(state) {
  const embedded = JSON.stringify(state).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>AppForge Status</title>
  <style>
    :root{color-scheme:light;--bg:#f4f5f2;--panel:#fff;--ink:#19211c;--muted:#647068;--line:#d8ded9;--accent:#315f48}
    *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}.shell{width:min(960px,calc(100% - 28px));margin:28px auto}.top,.grid{display:grid;gap:12px}.top{grid-template-columns:1fr auto;align-items:end}.grid{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:14px}.card{border:1px solid var(--line);border-radius:12px;background:var(--panel);padding:16px}.wide{grid-column:1/-1}h1,h2,p{margin:0}h1{font-size:1.7rem}h2{font-size:.78rem;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:8px}.value{font-size:1.05rem;font-weight:700}.muted{color:var(--muted)}.pill{display:inline-block;border-radius:999px;background:#e6f0e9;color:var(--accent);padding:5px 10px;font-weight:700}.events{display:grid;gap:8px}.event{border-left:3px solid var(--line);padding-left:10px}.event strong{display:block}.lists{white-space:pre-wrap;overflow-wrap:anywhere}@media(max-width:680px){.top,.grid{grid-template-columns:1fr}.wide{grid-column:auto}}
  </style>
</head>
<body>
  <main class="shell">
    <div class="top"><div><h1>AppForge Status</h1><p class="muted">Project state; polls progress.json every five seconds while served.</p></div><span id="route" class="pill"></span></div>
    <section class="grid">
      <div class="card"><h2>Status</h2><div id="status" class="value"></div><p id="phase" class="muted"></p></div>
      <div class="card"><h2>Baton</h2><div id="owner" class="value"></div><p id="next" class="muted"></p></div>
      <div class="card"><h2>Roles</h2><div id="roles" class="value"></div></div>
      <div class="card"><h2>Attempt</h2><div id="attempt" class="value"></div></div>
      <div class="card"><h2>RED stop threshold</h2><div id="redThreshold" class="value"></div><p id="rejectionSummary" class="muted"></p></div>
      <div class="card"><h2>Review packet</h2><div id="reviewPacket" class="value"></div><p id="reviewPacketPath" class="muted"></p></div>
      <div class="card"><h2>Review handoff</h2><div id="handoff" class="value"></div><p id="handoffDetail" class="muted"></p></div>
      <div class="card"><h2>Verdict</h2><div id="verdict" class="value"></div><p id="reviewer" class="muted"></p></div>
      <div class="card"><h2>Review depth</h2><div id="reviewDepth" class="value"></div><p id="reviewLimits" class="muted"></p></div>
      <div class="card"><h2>Acceptance path</h2><div id="acceptancePath" class="value"></div><p id="acceptancePathDetail" class="muted"></p></div>
      <div class="card"><h2>Device runner</h2><div id="runnerStatus" class="value"></div><p id="runnerDetail" class="muted"></p></div>
      <div class="card"><h2>Review value</h2><div id="reviewValue" class="value"></div><p id="reviewValueDetail" class="muted"></p></div>
      <div class="card"><h2>Stage updates</h2><div id="notification" class="value"></div><p id="notificationAt" class="muted"></p></div>
      <div class="card"><h2>Telegram style</h2><div id="logMode" class="value"></div><p class="muted">Simple or detailed</p></div>
      <div class="card"><h2>ChatGPT weekly usage</h2><div id="chatgptUsage" class="value"></div><p id="chatgptUsageDetail" class="muted"></p></div>
      <div class="card wide"><h2>Summary</h2><p id="summary"></p></div>
      <div class="card wide"><h2>Success criteria</h2><p id="success" class="lists"></p></div>
      <div class="card wide"><h2>Acceptance criterion IDs</h2><p id="acceptanceCriteria" class="lists"></p></div>
      <div class="card"><h2>Stop rule</h2><p id="stop" class="lists"></p></div>
      <div class="card"><h2>Budget</h2><p id="budget" class="lists"></p></div>
      <div class="card wide"><h2>Required evidence</h2><p id="requiredEvidence" class="lists"></p></div>
      <div class="card wide"><h2>Preview</h2><p id="preview" class="lists"></p></div>
      <div class="card wide"><h2>Your test checklist</h2><p id="humanChecklist" class="lists"></p></div>
      <div class="card wide"><h2>Recent events</h2><div id="events" class="events"></div></div>
      <div class="card"><h2>Evidence</h2><div id="evidence" class="lists"></div></div>
      <div class="card"><h2>Risks</h2><div id="risks" class="lists"></div></div>
      <div class="card wide"><h2>Updated</h2><p id="updated" class="muted"></p></div>
    </section>
  </main>
  <script>
    const embedded = ${embedded};
    const text = (id, value) => { document.getElementById(id).textContent = value ?? ""; };
    function draw(state) {
      text("route", state.route + " / " + state.run.preset); text("status", state.status); text("phase", state.phase);
      text("owner", state.baton.owner); text("next", "Next: " + state.baton.next);
      text("roles", state.roles.builder + " → " + (state.run.reviewPolicy === "user-device-acceptance" ? "Mateus" : state.roles.reviewer)); text("attempt", state.attempt.current + " / " + state.run.stop.maxAttempts);
      text("redThreshold", state.review.redCount + " / " + state.run.stop.maxReds); text("rejectionSummary", state.review.lastRejectionSummary || "No RED summary recorded");
      text("reviewPacket", state.review.lastPacket ? state.review.lastPacket.findingsCount + " findings / " + state.review.lastPacket.criteriaCount + " criteria" : "Not recorded"); text("reviewPacketPath", state.review.lastPacket?.path || "");
      text("handoff", state.handoff.status); text("handoffDetail", state.handoff.status === "idle" ? "No review packet awaiting delivery" : state.handoff.from + " → " + state.handoff.to + " / SHA " + state.handoff.packetSha256.slice(0, 12));
      text("verdict", state.verdict.result); text("reviewer", state.verdict.reviewer ? "Reviewer: " + state.verdict.reviewer : "Not reviewed");
      text("reviewDepth", state.run.reviewDepth); text("reviewLimits", state.run.reviewLimits.maxCharterJourneys + " journeys / " + state.run.reviewLimits.maxCopyStates + " copy states / " + state.run.reviewLimits.timeoutMinutes + " minutes");
      const userAcceptance = state.run.reviewPolicy === "user-device-acceptance";
      text("acceptancePath", userAcceptance ? "Mateus on a physical phone" : state.route === "LOOP" ? "VPS emulator + Satoru" : "Direct scoped checks");
      text("acceptancePathDetail", userAcceptance ? "No emulator or reviewer runs unless explicitly requested" : state.run.reviewPolicy);
      text("runnerStatus", state.runner.status); text("runnerDetail", (state.runner.status === "idle" ? "No validated device report" : state.runner.classification + " / " + state.runner.candidateRevision.slice(0, 8)) + " — infrastructure failures " + state.runnerFailureCount + "/" + state.run.stop.maxRunnerFailures);
      const reviewValue = state.review.valueLedger.at(-1);
      text("reviewValue", reviewValue ? (reviewValue.uniqueMaterial === null ? "Awaiting classification" : reviewValue.uniqueMaterial + " unique / " + reviewValue.findingsTotal + " findings") : "Not recorded");
      text("reviewValueDetail", reviewValue ? (reviewValue.telemetryReliable ? "Usage telemetry passed consistency checks" : "Usage telemetry is incomplete or inconsistent") : "No completed review");
      text("notification", state.notification.last.status); text("notificationAt", state.notification.last.at || "No attempt yet");
      text("logMode", state.notification.logMode);
      text("summary", state.summary); text("preview", state.preview || "None recorded");
      const checklist = state.humanTestHandoff?.testChecklist || [];
      text("humanChecklist", checklist.length ? checklist.map((item, index) => (index + 1) + ". " + item).join("\n") : "Not waiting for a phone test");
      text("success", state.run.success.status.toUpperCase() + " — " + state.run.success.criteria);
      text("acceptanceCriteria", state.run.acceptanceCriteria.join(", "));
      text("stop", state.run.stop.rule);
      const tokenAmount = Number.isInteger(state.run.budget.tokenLimit) ? state.run.budget.tokenLimit.toLocaleString("en-US") + " active-token lane ceiling" : "Auto active-token budget";
      const weeklyShare = Number.isFinite(state.run.budget.plannedWeeklyPercent)
        ? "; this run is " + state.run.budget.plannedWeeklyPercent.toLocaleString("en-US", { maximumFractionDigits: 1 }) + "% of the configured " + state.run.budget.weeklyTokenLimit.toLocaleString("en-US") + "-token AppForge weekly planning cap"
        : Number.isInteger(state.run.budget.weeklyTokenLimit) ? "; AppForge planning-cap share unavailable" : "; AppForge weekly planning cap not configured";
      text("budget", tokenAmount + weeklyShare + "\\nChecked between lanes; not an in-flight provider kill switch\\n" + state.run.budget.mode + " — " + state.run.budget.note);
      const accountUsage = state.chatgptUsage || {};
      const accountUsageAvailable = ["available", "stale"].includes(accountUsage.status) && Number.isFinite(accountUsage.usedPercent);
      text("chatgptUsage", accountUsageAvailable ? accountUsage.usedPercent.toLocaleString("en-US", { maximumFractionDigits: 1 }) + "% used" : "Unavailable");
      text("chatgptUsageDetail", accountUsageAvailable
        ? accountUsage.remainingPercent.toLocaleString("en-US", { maximumFractionDigits: 1 }) + "% remaining" + (accountUsage.status === "stale" ? " — last known snapshot" : "") + (accountUsage.resetAt ? " — resets " + accountUsage.resetAt : "")
        : "AppForge could not read the authenticated weekly usage snapshot");
      text("requiredEvidence", state.run.requiredEvidence);
      text("evidence", state.evidence.length ? state.evidence.map(x => "• " + x).join("\\n") : "None recorded");
      text("risks", state.risks.length ? state.risks.map(x => "• " + x).join("\\n") : "None recorded"); text("updated", state.updatedAt);
      const events = document.getElementById("events"); events.replaceChildren();
      state.events.slice(-8).reverse().forEach(item => { const row=document.createElement("div"); row.className="event"; const strong=document.createElement("strong"); strong.textContent=item.owner + ": " + (item.type || "state-updated") + " — " + item.phase + "/" + item.status; const detail=document.createElement("span"); detail.textContent=item.at + " — " + item.message; row.append(strong,detail); events.append(row); });
    }
    async function refresh() { try { const response=await fetch("progress.json?t=" + Date.now(),{cache:"no-store"}); if(response.ok) draw(await response.json()); } catch {} }
    draw(embedded); refresh(); setInterval(refresh,5000);
  </script>
</body>
</html>`;
  atomicWrite(dashboardPath, html);
}

function persist(state) {
  atomicWrite(progressPath, `${JSON.stringify(state, null, 2)}\n`);
  render(state);
  syncRouteReceipt(state);
}

function ensureContract() {
  if (existsSync(contractPath)) return;
  atomicWrite(contractPath, `# AppForge Contract\n\nRoute: LOOP\nCreated: ${now()}\n\n## Goal\n\nDefine the user-visible outcome.\n\n## Acceptance\n\n- [ ] Behaviour and scope verified\n- [ ] Relevant screenshots or functional evidence inspected\n- [ ] Risks and remaining limitations recorded\n\n## Boundaries\n\nRecord excluded work, protected files, and approval requirements.\n`);
}

function ownedRelativeFiles(value, directory, label, { minimum = 0, maximum = Number.POSITIVE_INFINITY } = {}) {
  let raw;
  try {
    raw = JSON.parse(String(value ?? "[]"));
  } catch (error) {
    fail(`invalid ${label} JSON: ${error.message}`);
  }
  if (!Array.isArray(raw)) fail(`${label} must be a JSON array`);
  const files = raw.map((item) => cleanLine(item)).filter(Boolean);
  if (files.length < minimum || files.length > maximum || new Set(files).size !== files.length) {
    fail(`${label} requires ${minimum}-${maximum} unique files`);
  }
  const ownedDirectory = resolve(stateDir, directory);
  for (const file of files) {
    const absolutePath = resolve(root, file);
    if (!absolutePath.startsWith(`${ownedDirectory}${sep}`) || !existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
      fail(`${label} file must exist inside appforge/${directory}: ${file}`);
    }
  }
  return files.map((file) => relative(root, resolve(root, file)).split(sep).join("/"));
}

function loadAssetManifest(value) {
  if (!value) fail("assets-generated requires --asset-manifest");
  const assetsDir = resolve(stateDir, "assets");
  const absolutePath = resolve(root, value);
  if (!absolutePath.startsWith(`${assetsDir}${sep}`) || !existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
    fail("--asset-manifest must be a file inside appforge/assets");
  }
  const source = readFileSync(absolutePath, "utf8");
  let manifest;
  try {
    manifest = JSON.parse(source);
  } catch (error) {
    fail(`invalid asset manifest JSON: ${error.message}`);
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("asset manifest must be a JSON object");
  const declaredFiles = Array.isArray(manifest.files) ? manifest.files : [];
  const files = ownedRelativeFiles(JSON.stringify(declaredFiles), "assets", "asset manifest files");
  return {
    manifestPath: relative(root, absolutePath).split(sep).join("/"),
    manifestSha256: createHash("sha256").update(source).digest("hex"),
    files,
  };
}

function createInitialState(values) {
  const route = cleanLine(values.route || "LOOP").toUpperCase();
  const forgeConfig = resolveForgeConfig(values, route, { enforceModelDiversity: true });
  const configuredValues = forgeRunValues(forgeConfig, values);
  const initialAttempt = Number(configuredValues.attempt ?? configuredValues.cycle ?? 0);
  const intakeRequired = route === "LOOP"
    && forgeConfig.resolved.run.preset === "one-shot-app"
    && forgeConfig.resolved.intake.inspiration_screenshots === "ask";
  const intake = emptyIntake(forgeConfig.resolved.intake.inspiration_screenshots, intakeRequired);
  const state = {
    schemaVersion: 15,
    updatedAt: now(),
    route,
    status: configuredValues.status || "planned",
    phase: intake.status === "pending" ? "intake" : configuredValues.phase || "contract",
    summary: cleanLine(configuredValues.summary || forgeConfig.resolved.run.objective || "AppForge work initialised"),
    roles: { planner: "Aiko", builder: "Takumi", reviewer: "Satoru" },
    forgeConfig,
    intake,
    assets: emptyAssets(forgeConfig.resolved.roles.assets.enabled),
    attempt: { current: initialAttempt },
    build: emptyBuild(forgeConfig, initialAttempt, initialAttempt > 0),
    review: { redCount: 0, redAttempts: [], lastRejectionSummary: "", lastPacket: null, stoppedAt: "", valueLedger: [] },
    runnerFailureCount: 0,
    runner: emptyRunner(),
    handoff: emptyHandoff(),
    humanTestHandoff: emptyHumanTestHandoff(),
    previewVerification: emptyPreviewVerification(),
    verdict: { result: "PENDING", reviewer: "", reviewerOpinion: "" },
    preview: cleanLine(configuredValues.preview),
    evidence: [],
    risks: [],
    notification: {
      enabled: toggle(configuredValues.notify, route === "LOOP"),
      channel: "${APPFORGE_UPDATE_CHANNEL:-telegram}",
      target: "${APPFORGE_UPDATE_TARGET:-${LOOP_GROUP_ID:-required}}",
      thread: "${APPFORGE_UPDATE_THREAD:-${LOOP_TOPIC_ID:-optional}}",
      mode: "best_effort",
      logMode: validateLogMode(configuredValues["log-mode"], "simple"),
      last: { status: "not_attempted", at: "", error: "", text: "", semanticKey: "" },
      lastDelivered: { at: "", semanticKey: "", text: "" },
    },
    chatgptUsage: emptyChatgptUsage("not_checked"),
    events: [],
  };
  configuredValues.preset ||= route === "FAST" ? "fast" : "vanilla";
  applyRunConfig(state, configuredValues);
  state.baton = {
    owner: cleanLine(configuredValues.owner || state.roles.planner),
    next: cleanLine(configuredValues.next || state.roles.builder),
  };
  validateRunState(state);
  return state;
}

function initialiseActiveRun(state, values) {
  mkdirSync(stateDir, { recursive: true });
  if (existsSync(progressPath)) fail("progress.json already exists; use new for an independent run or update for the current run");
  validateRouteForState(state);
  if (state.intake.status !== "pending") ensureContract();
  addEvent(state, values.message || "State initialised", values["event-type"] || "run-initialized");
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, values);
  persist(state);
  console.log(`Initialised ${stateDir}; notification=${state.notification.last.status}`);
}

if (command === "route") {
  const receipt = establishRoute(args);
  console.log(`AppForge route: ${receipt.route}; receipt=${routePath}; signals=${receipt.loopSignals.join(",") || "none"}`);
}

if (command === "route-close") {
  const receipt = closeRoute(args);
  console.log(`Closed AppForge ${receipt.route} route at ${routePath}; result=${receipt.closeResult}`);
}

if (command === "archive") {
  const archived = archiveActiveRun(args);
  console.log(`Archived AppForge run ${archived.runId} at ${archived.directory}`);
}

if (command === "verify-archive") {
  const verified = verifyArchivedRun(args);
  console.log(`Verified archived AppForge run ${verified.runId}: ${verified.fileCount} files at ${verified.directory}`);
}

if (command === "init") {
  initialiseActiveRun(createInitialState(args), args);
}

if (command === "new") {
  const prospectiveState = createInitialState(args);
  const prospectiveReceipt = buildRouteReceipt(args);
  if (prospectiveReceipt.route !== prospectiveState.route || prospectiveReceipt.summary !== prospectiveState.summary) {
    fail("new run route receipt does not match the proposed state");
  }
  if (existsSync(progressPath)) archiveActiveRun(args);
  writeRouteReceipt(prospectiveReceipt);
  initialiseActiveRun(prospectiveState, args);
}

if (command === "configure") {
  const state = readState();
  const resumeRequested = toggle(args.resume, false);
  const scopeFields = ["preset", "review-policy", "review-depth", "success", "criteria-ids", "required-evidence", "stop-rule"];
  const changesFrozenScope = scopeFields.some((field) => args[field] !== undefined);
  const approvedSameObjectiveChange = toggle(args["user-approved-scope-change"], false);
  if (state.attempt.current > 0 && changesFrozenScope && !approvedSameObjectiveChange) {
    fail("run scope is frozen after build starts; use new for a distinct objective, or --user-approved-scope-change on only when the user explicitly edits this same objective");
  }
  if (["blocked", "awaiting_user_test"].includes(state.status) && !resumeRequested
    && (changesFrozenScope || args["max-runner-failures"] !== undefined || args.owner !== undefined || args.next !== undefined)) {
    fail("a paused run cannot change scope or restart ownership without explicit --resume on");
  }
  state.updatedAt = now();
  applyRunConfig(state, args);
  applyReviewConfig(state, args);
  const buildHasNotStarted = state.attempt.current === 0
    && Object.values(state.build?.lanes || {}).every((lane) => lane.status === "pending");
  const intakeWasAutomaticallySkipped = state.intake.required === false
    && state.intake.status === "skipped"
    && !state.intake.startedAt
    && state.intake.files.length === 0;
  if (state.route === "LOOP"
    && state.run.preset === "one-shot-app"
    && state.intake.mode === "ask"
    && buildHasNotStarted
    && intakeWasAutomaticallySkipped) {
    state.intake.required = true;
    state.intake.status = "pending";
    state.intake.completedAt = "";
    state.phase = "intake";
    state.status = "planned";
    state.baton.owner = state.roles.planner;
    state.baton.next = "User";
  }
  if (args.owner) state.baton.owner = cleanLine(args.owner);
  if (args.next) state.baton.next = cleanLine(args.next);
  if (args.notify !== undefined) state.notification.enabled = toggle(args.notify, state.notification.enabled);
  if (args["log-mode"] !== undefined) state.notification.logMode = validateLogMode(args["log-mode"]);
  if (resumeRequested) {
    if (state.review.redCount >= state.run.stop.maxReds) {
      fail("resume requires --max-reds greater than the recorded RED count");
    }
    if (state.runnerFailureCount >= state.run.stop.maxRunnerFailures) {
      fail("resume after the runner cap requires --max-runner-failures greater than the recorded infrastructure failure count");
    }
    state.status = "planned";
    state.phase = "contract";
    state.verdict = { result: "PENDING", reviewer: "", reviewerOpinion: "" };
    state.run.success.status = "pending";
    state.review.stoppedAt = "";
    if (state.humanTestHandoff.status === "pending") state.humanTestHandoff.status = "resumed";
    if (state.review.lastPacket) {
      state.handoff = handoffForPacket(state, "pending");
      state.phase = "handoff";
      state.baton.owner = state.roles.reviewer;
      state.baton.next = state.roles.builder;
    }
  } else {
    enforceRedStop(state);
  }
  validateRunState(state);
  const configureEventType = args["event-type"] || (resumeRequested ? "run-resumed" : "run-configured");
  addEvent(state, args.message || "Run configuration updated", configureEventType);
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Configured ${progressPath}; preset=${state.run.preset}, attempts=${state.run.stop.maxAttempts}, notification=${state.notification.last.status}`);
}

if (command === "human-test-handoff") {
  const state = readState();
  if (state.route !== "LOOP") fail("human-test-handoff requires a LOOP run");
  const refreshingExistingHandoff = state.status === "awaiting_user_test"
    && state.humanTestHandoff.status === "pending"
    && state.humanTestHandoff.reason === "existing-app-user-acceptance";
  if (["complete", "stopped"].includes(state.status) || (state.status === "awaiting_user_test" && !refreshingExistingHandoff)) {
    fail(`cannot create human-test handoff from ${state.status}`);
  }
  if (state.attempt.current < 1 || !["build", "review", "runner", "blocker", "preview"].includes(state.phase)) {
    fail("human-test-handoff requires a built candidate in build, review, runner, blocker, or preview phase");
  }
  const preview = cleanLine(args.preview);
  const candidateRevision = cleanLine(args["candidate-revision"]).toLowerCase();
  const evidence = cleanLine(args.evidence);
  const testChecklist = parseTestChecklist(args["test-checklist-json"], cleanLine(args["test-instructions"]));
  if (!/^exps?:\/\//i.test(preview)) fail("human-test-handoff requires an exp:// or exps:// Expo Go preview");
  if (!/^[a-f0-9]{40}$/.test(candidateRevision)) fail("human-test-handoff requires a full lowercase --candidate-revision Git SHA");
  if (refreshingExistingHandoff && candidateRevision !== state.humanTestHandoff.candidateRevision) {
    fail("refreshing a human-test handoff cannot change the candidate revision");
  }
  if (!evidence) fail("human-test-handoff requires automated verification --evidence");
  const previewVerification = loadPreviewVerification(args["preview-verification-file"], preview, candidateRevision);

  state.updatedAt = now();
  state.status = "awaiting_user_test";
  state.phase = "preview";
  state.preview = preview;
  state.previewVerification = previewVerification;
  state.verdict = { result: "UNREVIEWED", reviewer: "", reviewerOpinion: "" };
  state.run.reviewPolicy = "user-device-acceptance";
  state.run.reviewDepth = "human";
  state.run.reviewLimits = reviewLimits("human");
  state.run.success.status = "pending";
  state.baton = { owner: state.roles.builder, next: cleanLine(args.next || "Mateus") };
  state.humanTestHandoff = {
    status: "pending",
    reason: "existing-app-user-acceptance",
    provider: "",
    reviewer: state.roles.reviewer,
    builder: state.roles.builder,
    candidateRevision,
    preview,
    evidence,
    testInstructions: testChecklist.join("; "),
    testChecklist,
    createdAt: state.updatedAt,
  };
  state.evidence.push(`Physical-device acceptance candidate ${candidateRevision}: ${evidence}`);
  state.risks.push("VPS emulator and independent device verdict intentionally skipped; final acceptance belongs to Mateus on a physical phone");
  validateRunState(state);
  addEvent(
    state,
    args.message || (refreshingExistingHandoff
      ? "The temporary Expo address was refreshed for the unchanged candidate; the same phone checklist still applies"
      : `${state.roles.builder}'s existing-app update passed automated checks and is ready for Mateus to test on a physical phone`),
    "human-test-handoff",
  );
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Handed existing-app candidate to Mateus for physical-device testing at ${preview}; notification=${state.notification.last.status}`);
}

if (command === "preview-expired") {
  const state = readState();
  if (state.status !== "awaiting_user_test" || state.previewVerification.status !== "live") {
    fail("preview-expired requires a live preview waiting for user testing");
  }
  const serviceUnit = cleanLine(args["service-unit"]);
  if (!/^[A-Za-z0-9_.@:-]+\.service$/u.test(serviceUnit)) fail("preview-expired requires an exact --service-unit");
  state.updatedAt = now();
  state.previewVerification.status = "expired";
  state.previewVerification.expiredAt = state.updatedAt;
  state.previewVerification.supervisorUnit = serviceUnit;
  state.risks.push("The temporary Expo preview expired and must be refreshed before physical-device testing");
  validateRunState(state);
  addEvent(state, args.message || "The temporary Expo preview expired and its persistent service was stopped", "preview-expired");
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Expired AppForge preview ${state.preview}; service=${serviceUnit}; notification=${state.notification.last.status}`);
}

if (command === "reviewer-limit-handoff") {
  const state = readState();
  if (state.route !== "LOOP") fail("reviewer-limit-handoff requires a LOOP run");
  if (["complete", "stopped", "awaiting_user_test"].includes(state.status)) {
    fail(`cannot create reviewer-limit handoff from ${state.status}`);
  }
  if (state.attempt.current < 1 || !["build", "review", "blocker", "preview"].includes(state.phase)) {
    fail("reviewer-limit-handoff requires a built candidate in build, review, blocker, or preview phase");
  }
  const preview = cleanLine(args.preview);
  const candidateRevision = cleanLine(args["candidate-revision"]).toLowerCase();
  const evidence = cleanLine(args.evidence);
  const testInstructions = cleanLine(args["test-instructions"]);
  const testChecklist = parseTestChecklist(args["test-checklist-json"], testInstructions);
  if (!/^exps?:\/\//i.test(preview)) fail("reviewer-limit-handoff requires an exp:// or exps:// Expo Go preview");
  if (!/^[a-f0-9]{40}$/.test(candidateRevision)) fail("reviewer-limit-handoff requires a full lowercase --candidate-revision Git SHA");
  if (!evidence) fail("reviewer-limit-handoff requires builder verification --evidence");
  if (!testInstructions) fail("reviewer-limit-handoff requires plain-language --test-instructions");
  const previewVerification = loadPreviewVerification(args["preview-verification-file"], preview, candidateRevision);

  state.updatedAt = now();
  state.status = "awaiting_user_test";
  state.phase = "preview";
  state.preview = preview;
  state.previewVerification = previewVerification;
  state.verdict = { result: "UNREVIEWED", reviewer: "", reviewerOpinion: "" };
  state.run.success.status = "pending";
  state.baton = { owner: state.roles.builder, next: cleanLine(args.next || "Mateus") };
  state.humanTestHandoff = {
    status: "pending",
    reason: "reviewer-provider-limit",
    provider: cleanLine(args.provider || "Claude"),
    reviewer: state.roles.reviewer,
    builder: state.roles.builder,
    candidateRevision,
    preview,
    evidence,
    testInstructions: testChecklist.join("; "),
    testChecklist,
    createdAt: state.updatedAt,
  };
  state.evidence.push(`Unreviewed human-test candidate ${candidateRevision}: ${evidence}`);
  state.risks.push("Independent review did not complete because the reviewer provider limit was reached; this preview is UNREVIEWED");
  validateRunState(state);
  addEvent(
    state,
    args.message || `${state.roles.reviewer} reached the reviewer provider limit; ${state.roles.builder}'s current patch is ready for Mateus to test in Expo Go without an independent verdict`,
    "human-test-handoff",
  );
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Stopped automated review for human testing at ${preview}; notification=${state.notification.last.status}`);
}

if (command === "runner-cap-handoff") {
  const state = readState();
  if (state.route !== "LOOP" || state.run.reviewPolicy !== "reviewer-owned-black-box") fail("runner-cap-handoff requires a reviewer-owned LOOP run");
  if (["complete", "stopped", "awaiting_user_test"].includes(state.status)) fail(`cannot create runner-cap handoff from ${state.status}`);
  const emulatorBootRetryAvailable = state.runner.status === "infrastructure_failed" && state.runner.classification === "emulator-boot" && state.runnerFailureCount < state.run.stop.maxRunnerFailures;
  if (state.runner.status !== "infrastructure_failed" || emulatorBootRetryAvailable) fail("runner-cap-handoff requires a non-retryable runner failure or the configured emulator-boot failure cap");
  const preview = cleanLine(args.preview);
  const candidateRevision = cleanLine(args["candidate-revision"]).toLowerCase();
  const evidence = cleanLine(args.evidence);
  const testInstructions = cleanLine(args["test-instructions"]);
  const testChecklist = parseTestChecklist(args["test-checklist-json"], testInstructions);
  if (!/^exps?:\/\//iu.test(preview)) fail("runner-cap-handoff requires an exp:// or exps:// Expo Go preview");
  if (!/^[a-f0-9]{40}$/u.test(candidateRevision)) fail("runner-cap-handoff requires a full lowercase --candidate-revision Git SHA");
  if (candidateRevision !== state.runner.candidateRevision) fail("runner-cap-handoff candidate must match the frozen device-run candidate");
  if (!evidence) fail("runner-cap-handoff requires builder verification --evidence");
  if (!testInstructions) fail("runner-cap-handoff requires plain-language --test-instructions");
  const previewVerification = loadPreviewVerification(args["preview-verification-file"], preview, candidateRevision);
  state.updatedAt = now(); state.status = "awaiting_user_test"; state.phase = "preview"; state.preview = preview; state.previewVerification = previewVerification;
  state.verdict = { result: "UNREVIEWED", reviewer: "", reviewerOpinion: "" }; state.run.success.status = "pending"; state.baton = { owner: state.roles.planner, next: cleanLine(args.next || "Mateus") };
  state.humanTestHandoff = { status: "pending", reason: "runner-infrastructure-cap", provider: "", reviewer: state.roles.reviewer, builder: state.roles.builder, candidateRevision, preview, evidence, testInstructions: testChecklist.join("; "), testChecklist, createdAt: state.updatedAt };
  state.evidence.push(`NOT DEVICE-REVIEWED candidate ${candidateRevision}: ${evidence}`);
  state.risks.push("The emulator infrastructure cap was reached; this live Expo Go candidate is NOT DEVICE-REVIEWED");
  validateRunState(state);
  addEvent(state, args.message || "The emulator infrastructure cap was reached; the unchanged candidate is live in Expo Go and ready for Mateus to test without a device-review verdict", "human-test-handoff");
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage); persist(state); deliverNotification(state, args); persist(state);
  console.log(`Handed NOT DEVICE-REVIEWED candidate to Mateus at ${preview}; notification=${state.notification.last.status}`);
}

if (command === "runner-result") {
  const state = readState();
  if (state.route !== "LOOP" || state.attempt.current < 1) fail("runner-result requires an active LOOP attempt");
  if (state.run.reviewPolicy !== "reviewer-owned-black-box") fail("runner-result is disabled for user-device-acceptance runs");
  if (["complete", "stopped", "awaiting_user_test"].includes(state.status)) fail(`cannot record a runner result from ${state.status}`);
  const report = loadValidatedDeviceRun(args.file, state.attempt.current);
  const classification = cleanLine(args.classification).toLowerCase();
  const allowedClassifications = ["pass", "product-assertion", "runner-infrastructure", "emulator-boot", "network-bootstrap"];
  if (!allowedClassifications.includes(classification)) fail("--classification must be pass, product-assertion, runner-infrastructure, emulator-boot, or network-bootstrap");
  if (report.summary.result === "pass" && classification !== "pass") fail("a passing device report must use classification=pass");
  if (report.summary.result !== "pass" && classification === "pass") fail("a failed or blocked device report cannot use classification=pass");
  const evidence = cleanLine(args.evidence);
  if (!evidence) fail("runner-result requires --evidence explaining the classification");

  state.updatedAt = now();
  const infrastructureFailure = ["runner-infrastructure", "emulator-boot", "network-bootstrap"].includes(classification);
  if (infrastructureFailure) state.runnerFailureCount += 1;
  state.runner = {
    status: classification === "pass" ? "passed" : infrastructureFailure ? "infrastructure_failed" : "product_failed",
    attempt: state.attempt.current,
    classification,
    reportPath: report.path,
    reportSha256: report.sha256,
    candidateRevision: cleanLine(report.summary.candidateRevision).toLowerCase(),
    result: cleanLine(report.summary.result).toLowerCase(),
    elapsedSeconds: Number(report.summary.elapsedSeconds),
    completedAt: state.updatedAt,
    evidence,
  };
  state.status = "in_progress";
  if (infrastructureFailure) {
    const emulatorBootRetryAvailable = classification === "emulator-boot" && state.runnerFailureCount < state.run.stop.maxRunnerFailures;
    const automationStopped = !emulatorBootRetryAvailable;
    state.phase = automationStopped ? "preview" : "runner";
    state.status = "in_progress";
    state.baton = automationStopped
      ? { owner: cleanLine(args.owner || "AppForge maintainer"), next: cleanLine(args.next || "Preview handoff") }
      : { owner: cleanLine(args.owner || "AppForge maintainer"), next: cleanLine(args.next || "Device runner") };
    state.risks.push(`Device runner ${classification}: ${evidence}`);
    if (automationStopped) state.risks.push(`Runner automation stopped after ${classification} (${state.runnerFailureCount}/${state.run.stop.maxRunnerFailures}); reviewer launch is blocked until a verified Expo Go handoff is delivered`);
  } else {
    state.phase = "review";
    state.baton = { owner: state.roles.reviewer, next: state.roles.planner };
    state.evidence.push(`Validated device-run ${report.summary.result} for ${report.summary.candidateRevision}: ${evidence}`);
  }
  validateRunState(state);
  addEvent(state, args.message || evidence, classification === "pass" ? "runner-completed" : "runner-failed");
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Recorded ${classification} device-run result for attempt ${state.attempt.current}; runnerFailures=${state.runnerFailureCount}/${state.run.stop.maxRunnerFailures}; notification=${state.notification.last.status}`);
}

if (command === "review-value") {
  const state = readState();
  const attempt = Number(args.attempt);
  if (!Number.isInteger(attempt) || attempt < 1) fail("review-value requires a positive --attempt");
  const metric = state.review.valueLedger.find((item) => item.attempt === attempt);
  if (!metric) fail(`no completed review metric exists for attempt ${attempt}`);
  const numbers = {};
  for (const [field, flag] of [["uniqueMaterial", "unique-material"], ["alreadyKnown", "already-known"], ["infrastructure", "infrastructure"], ["falsePositive", "false-positive"], ["fixesVerified", "fixes-verified"]]) {
    const value = Number(args[flag] ?? 0);
    if (!Number.isInteger(value) || value < 0) fail(`--${flag} must be a non-negative integer`);
    numbers[field] = value;
  }
  if (numbers.uniqueMaterial + numbers.alreadyKnown + numbers.infrastructure + numbers.falsePositive !== metric.findingsTotal) {
    fail("unique-material + already-known + infrastructure + false-positive must equal findingsTotal");
  }
  if (numbers.fixesVerified > metric.findingsTotal) fail("fixes-verified cannot exceed findingsTotal");
  state.updatedAt = now();
  Object.assign(metric, numbers, {
    notes: cleanLine(args.notes || metric.notes),
    recordedAt: state.updatedAt,
  });
  validateRunState(state);
  addEvent(state, args.message || `Review value classified: ${numbers.uniqueMaterial} unique material findings from ${metric.findingsTotal}`, "review-value-recorded");
  persist(state);
  console.log(`Recorded review value for attempt ${attempt}: unique=${numbers.uniqueMaterial}/${metric.findingsTotal}`);
}

if (command === "update") {
  const state = readState();
  if (state.status === "stopped") fail("run is stopped; use configure --max-reds <higher> --resume on after user approval");
  if (state.status === "awaiting_user_test") fail("loop is stopped for human testing; use configure --resume on only after explicit user feedback");
  state.updatedAt = now();
  const previous = {
    attempt: state.attempt.current,
    phase: state.phase,
    status: state.status,
    handoffStatus: state.handoff.status,
    preview: state.preview,
  };
  const previousAttempt = previous.attempt;
  applyRunConfig(state, args);
  applyReviewConfig(state, args);
  if (args.status) state.status = cleanLine(args.status);
  if (args.phase) state.phase = cleanLine(args.phase);
  if (args.summary) state.summary = cleanLine(args.summary);
  if (args.owner) state.baton.owner = cleanLine(args.owner);
  if (args.next) state.baton.next = cleanLine(args.next);
  applyHandoffUpdate(state, args);
  if (args.attempt !== undefined || args.cycle !== undefined) {
    const requestedAttempt = Number(args.attempt ?? args.cycle);
    if (requestedAttempt > previousAttempt && ["pending", "delivered"].includes(state.handoff.status)) {
      fail("cannot start the next attempt until the builder acknowledges the delivered review packet");
    }
    state.attempt.current = requestedAttempt;
    if (state.attempt.current > previousAttempt && !args.verdict) {
      state.verdict = { result: "PENDING", reviewer: "", reviewerOpinion: "" };
      state.run.success.status = "pending";
      state.runner = emptyRunner();
      state.build = emptyBuild(state.forgeConfig, state.attempt.current);
    }
  }
  if (args.verdict) {
    const reviewerOpinion = cleanLine(args.verdict).toUpperCase();
    if (!["PENDING", "GREEN", "YELLOW", "RED"].includes(reviewerOpinion)) fail(`invalid verdict ${reviewerOpinion}`);
    if (reviewerOpinion !== "PENDING") state.review.lastPacket = loadReviewPacket(args["review-file"], state, reviewerOpinion, {
      charter: args["charter-provenance-file"],
      verdict: args["review-provenance-file"],
    });
    const computedVerdict = reviewerOpinion === "PENDING"
      ? "PENDING"
      : state.review.lastPacket.computedVerdict;
    if (computedVerdict !== "RED" && ["pending", "delivered"].includes(state.handoff.status)) {
      fail("review handoff must be acknowledged before recording a new verdict");
    }
    state.verdict.result = computedVerdict;
    state.verdict.reviewerOpinion = reviewerOpinion === "PENDING" ? "" : reviewerOpinion;
    if (computedVerdict === "PENDING") state.verdict.reviewer = "";
    if (args["success-status"] !== undefined) {
      const suppliedSuccess = validateSuccessStatus(args["success-status"]);
      if (computedVerdict === "GREEN" && !["met", "waived"].includes(suppliedSuccess)) {
        fail("harness-computed GREEN requires success-status met or waived");
      }
      if (computedVerdict === "RED" && suppliedSuccess !== "unmet") {
        fail("harness-computed RED requires success-status unmet");
      }
    } else if (computedVerdict === "GREEN") {
      state.run.success.status = "met";
    } else if (computedVerdict === "RED") {
      state.run.success.status = "unmet";
    }
    if (computedVerdict === "RED") {
      const summary = cleanLine(args["rejection-summary"] || args.message);
      if (!summary) fail("harness-computed RED verdict requires --rejection-summary or --message");
      if (!state.review.redAttempts.includes(state.attempt.current)) {
        state.review.redAttempts.push(state.attempt.current);
        state.review.redCount += 1;
      }
      state.review.lastRejectionSummary = summary;
      if (state.handoff.packetSha256 !== state.review.lastPacket.sha256 || state.handoff.attempt !== state.attempt.current) {
        state.handoff = handoffForPacket(state, "pending");
      }
      state.baton.owner = state.roles.reviewer;
      state.baton.next = state.roles.builder;
    }
    if (computedVerdict !== "PENDING") upsertPendingReviewValue(state);
  }
  if (args["verdict-by"] || (args.verdict && args.reviewer)) {
    state.verdict.reviewer = cleanLine(args["verdict-by"] || args.reviewer);
  }
  if (args.preview) {
    const preview = cleanLine(args.preview);
    const candidateRevision = cleanLine(args["candidate-revision"] || state.runner.candidateRevision).toLowerCase();
    if (!/^exps?:\/\//iu.test(preview)) fail("--preview must be an exp:// or exps:// Expo Go address");
    if (!/^[a-f0-9]{40}$/u.test(candidateRevision)) fail("recording a preview requires --candidate-revision or a frozen runner candidate");
    state.preview = preview;
    state.previewVerification = loadPreviewVerification(args["preview-verification-file"], preview, candidateRevision);
  }
  if (args.evidence) state.evidence.push(cleanLine(args.evidence));
  if (args.risk) state.risks.push(cleanLine(args.risk));
  if (args.notify !== undefined) state.notification.enabled = toggle(args.notify, state.notification.enabled);
  if (args["log-mode"] !== undefined) state.notification.logMode = validateLogMode(args["log-mode"]);
  if (state.phase === "build" && state.status === "in_progress" && ["pending", "delivered"].includes(state.handoff.status)) {
    fail("builder cannot begin remediation until the delivered review packet is acknowledged");
  }
  const transitionType = inferUpdateEventType(args, state, previous);
  if (transitionType === "intake-started") {
    if (!state.intake.required || !["pending", "in_progress"].includes(state.intake.status)) {
      fail("intake-started requires a pending required intake");
    }
    state.intake.status = "in_progress";
    state.intake.startedAt ||= state.updatedAt;
    state.phase = "intake";
    state.status = "awaiting_input";
    state.baton.owner = state.roles.planner;
    state.baton.next = "User";
  } else if (transitionType === "intake-completed") {
    if (!state.intake.required || !["pending", "in_progress"].includes(state.intake.status)) {
      fail("intake-completed requires a pending required intake");
    }
    const skipped = toggle(args.skipped, false);
    state.intake.status = skipped ? "skipped" : "completed";
    state.intake.files = skipped
      ? []
      : ownedRelativeFiles(args["intake-files-json"] ?? args["files-json"], "inspiration", "intake files", { minimum: 1, maximum: 5 });
    state.intake.startedAt ||= state.updatedAt;
    state.intake.completedAt = state.updatedAt;
    state.phase = "contract";
    state.status = "planned";
    state.baton.owner = state.roles.planner;
    state.baton.next = state.roles.planner;
    ensureContract();
  } else if (transitionType === "assets-generated") {
    if (!["completed", "skipped"].includes(state.intake.status)) fail("assets cannot be generated before intake completes or is skipped");
    if (!state.assets.enabled) fail("assets-generated requires the configured assets lane to be enabled");
    const manifest = loadAssetManifest(args["asset-manifest"]);
    Object.assign(state.assets, manifest, { status: "generated", generatedAt: state.updatedAt });
  } else if (state.intake.required && !["completed", "skipped"].includes(state.intake.status)
    && !["run-initialized", "blocked", "state-updated"].includes(transitionType)) {
    fail(`intake is ${state.intake.status}; ${transitionType} is blocked until intake completes or is skipped`);
  }
  if (transitionType === "build-started" && ["review", "blocker", "preview"].includes(previous.phase)
    && state.attempt.current <= previous.attempt && previous.handoffStatus === "idle") {
    fail("cannot start another build inside an unresolved review; use new for a distinct objective or resume the same objective explicitly");
  }
  if (["build-started", "build-completed"].includes(transitionType)) {
    if (state.attempt.current < 1) fail(`${transitionType} requires attempt 1 or higher`);
    if (state.build.attempt !== state.attempt.current) state.build = emptyBuild(state.forgeConfig, state.attempt.current);
    const owner = cleanLine(args.owner || state.baton.owner);
    const lanes = builderLanesForOwner(state, owner);
    if (transitionType === "build-started") {
      for (const lane of lanes) {
        if (lane.status === "complete") fail(`${lane.id} builder lane is already complete for attempt ${state.attempt.current}`);
        lane.status = "in_progress";
        lane.startedAt ||= state.updatedAt;
      }
    } else {
      for (const lane of lanes) {
        if (lane.status !== "in_progress") fail(`${lane.id} builder lane must be started before it can complete`);
        lane.status = "complete";
        lane.completedAt = state.updatedAt;
      }
    }
    const remaining = Object.values(state.build.lanes).filter((lane) => lane.status !== "complete");
    state.build.status = remaining.length === 0 ? "complete" : "in_progress";
    state.baton.owner = owner;
    if (remaining.length > 0) {
      state.phase = "build";
      state.status = "in_progress";
      state.baton.next = remaining[0].agent;
    } else {
      state.baton.next = state.roles.reviewer;
    }
  }
  if (["runner-started", "runner-completed", "runner-failed", "review-started", "review-charter-started", "review-analysis-started"].includes(transitionType)
    && state.run.reviewPolicy === "user-device-acceptance") {
    fail("automated device review is disabled for user-device-acceptance runs");
  }
  if (transitionType === "runner-started") {
    if (state.runner.status === "infrastructure_failed" && state.runner.classification !== "emulator-boot") fail(`${state.runner.classification} is not automatically retryable; deliver the verified Expo Go runner-cap handoff`);
    if (state.runnerFailureCount >= state.run.stop.maxRunnerFailures) {
      fail("runner infrastructure failure cap reached; increase --max-runner-failures with explicit user approval and --resume on before another run");
    }
    state.runner = emptyRunner();
  }
  if (transitionType === "review-analysis-started" && !["passed", "product_failed"].includes(state.runner.status)) {
    fail("review evidence analysis cannot start until a validated device-run report is recorded; infrastructure failures never launch Satoru");
  }
  if (["runner-started", "review-started", "review-charter-started", "review-analysis-started", "review-completed", "preview-ready"].includes(transitionType)
    && state.attempt.current > 0 && state.build.status !== "complete") {
    fail(`${transitionType} is blocked until every configured builder lane completes attempt ${state.attempt.current}`);
  }
  enforceRedStop(state);
  if (state.route === "LOOP" && ["complete", "stopped"].includes(state.status)) requireFreshPreviewVerification(state);
  validateRunState(state);
  addEvent(state, args.message, transitionType);
  state.chatgptUsage = refreshChatgptUsage(state.chatgptUsage);
  persist(state);
  deliverNotification(state, args);
  persist(state);
  console.log(`Updated ${progressPath} at ${state.updatedAt}; notification=${state.notification.last.status}`);
}

if (command === "verify") {
  const state = readState();
  validateRunState(state);
  const receipt = readRouteReceipt();
  if (receipt.route !== state.route || cleanLine(receipt.summary) !== cleanLine(state.summary)) fail("route receipt does not match active state");
  const missing = [contractPath, logPath, dashboardPath].filter((path) => !existsSync(path));
  if (missing.length) fail(`missing required files: ${missing.join(", ")}`);
  const html = readFileSync(dashboardPath, "utf8");
  if (!html.includes(state.updatedAt)) fail("dashboard is stale relative to progress.json");
  if (!state.notification?.channel || !state.notification?.target) fail("notification channel/target placeholders are missing");
  if (state.status === "complete" && !["met", "waived"].includes(state.run.success.status)) {
    fail("complete state requires success-status met or waived");
  }
  console.log(`Verified AppForge state: ${state.route}/${state.run.preset} ${state.phase}/${state.status}, ${state.roles.builder}→${state.roles.reviewer}, attempt=${state.attempt.current}/${state.run.stop.maxAttempts}, REDs=${state.review.redCount}/${state.run.stop.maxReds}, runnerFailures=${state.runnerFailureCount}/${state.run.stop.maxRunnerFailures}, handoff=${state.handoff.status}, success=${state.run.success.status}, budget=${budgetSummary(state.run.budget)}, ChatGPT weekly usage=${chatgptUsageSummary(state.chatgptUsage)}, updates=${state.notification.logMode}:${state.notification.last.status}, updated ${state.updatedAt}`);
}
