import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";

const clean = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();

function sha256(source) {
  return createHash("sha256").update(source).digest("hex");
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid ${label} ${path}: ${error.message}`);
  }
}

function assistantText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((item) => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object") return clean(item.text || item.content);
    return "";
  }).filter(Boolean).join("\n");
}

function readAssistantMessages(path) {
  const messages = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (value?.type === "message" && value?.message?.role === "assistant") messages.push(value.message);
  }
  if (messages.length === 0) throw new Error(`reviewer session has no assistant message: ${path}`);
  return messages;
}

function usageSummary(messages) {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reportedTotal: 0 };
  let responseCharacters = 0;
  for (const message of messages) {
    responseCharacters += assistantText(message.content).length;
    for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
      const amount = Number(message.usage?.[key]);
      if (Number.isFinite(amount) && amount >= 0) usage[key] += amount;
    }
    const total = Number(message.usage?.totalTokens);
    if (Number.isFinite(total) && total >= 0) usage.reportedTotal += total;
  }
  usage.activeTokens = usage.input + usage.output + usage.cacheWrite;
  usage.contextVolume = usage.activeTokens + usage.cacheRead;
  const reasons = [];
  if (responseCharacters >= 200 && usage.output < 20) {
    reasons.push(`provider reported ${usage.output} output tokens for ${responseCharacters} response characters`);
  }
  if (usage.reportedTotal > 0 && usage.reportedTotal < usage.input + usage.output) {
    reasons.push("reported total is smaller than input plus output");
  }
  return {
    ...usage,
    responseCharacters,
    telemetryReliable: reasons.length === 0,
    telemetryWarnings: reasons,
  };
}

export function openclawHome() {
  return resolve(process.env.OPENCLAW_HOME || resolve(homedir(), ".openclaw"));
}

export function loadReviewerSession(reviewer, sessionKey) {
  const reviewerSlug = clean(reviewer).toLowerCase();
  const key = clean(sessionKey);
  if (!reviewerSlug || !/^[a-z0-9_-]+$/u.test(reviewerSlug)) throw new Error("invalid reviewer name");
  if (!key.startsWith(`agent:${reviewerSlug}:`)) {
    throw new Error(`session key must belong to agent:${reviewerSlug}`);
  }
  const registryPath = resolve(openclawHome(), "agents", reviewerSlug, "sessions", "sessions.json");
  if (!existsSync(registryPath)) throw new Error(`missing reviewer session registry ${registryPath}`);
  const registrySource = readFileSync(registryPath, "utf8");
  const registry = readJson(registryPath, "reviewer session registry");
  const entry = registry[key];
  if (!entry || typeof entry !== "object") throw new Error(`reviewer session key not found: ${key}`);
  const sessionFile = resolve(clean(entry.sessionFile));
  if (!clean(entry.sessionFile) || !existsSync(sessionFile)) throw new Error(`missing reviewer session file for ${key}`);
  const sessionSource = readFileSync(sessionFile, "utf8");
  const messages = readAssistantMessages(sessionFile);
  const finalMessage = messages.at(-1);
  const provider = clean(entry.modelProvider || finalMessage.provider);
  const model = clean(entry.model || finalMessage.model);
  const sessionId = clean(entry.sessionId);
  if (!provider || !model || !sessionId) throw new Error(`reviewer session identity is incomplete for ${key}`);
  return {
    reviewer: clean(reviewer),
    sessionKey: key,
    sessionId,
    provider,
    model,
    startedAt: Number(entry.startedAt) > 0 ? new Date(Number(entry.startedAt)).toISOString() : "",
    endedAt: Number(entry.endedAt || entry.updatedAt) > 0 ? new Date(Number(entry.endedAt || entry.updatedAt)).toISOString() : "",
    runtimeMs: Number(entry.runtimeMs) >= 0 ? Number(entry.runtimeMs) : null,
    registryPath,
    registrySha256: sha256(registrySource),
    sessionFile,
    sessionFileName: basename(sessionFile),
    sessionFileSha256: sha256(sessionSource),
    assistantText: messages.map((message) => assistantText(message.content)).join("\n"),
    usage: usageSummary(messages),
  };
}

export function buildReviewerProvenance({ reviewer, requestedModel, sessionKey, attempt, phase, artifactPath, candidateRevision }) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("attempt must be a positive integer");
  const normalizedPhase = clean(phase).toLowerCase();
  if (!["charter", "verdict"].includes(normalizedPhase)) throw new Error("phase must be charter or verdict");
  const revision = clean(candidateRevision).toLowerCase();
  if (!/^[a-f0-9]{40}$/u.test(revision)) throw new Error("candidate revision must be a full lowercase Git SHA");
  const artifact = resolve(artifactPath);
  if (!existsSync(artifact)) throw new Error(`missing reviewer artifact ${artifact}`);
  const artifactSource = readFileSync(artifact, "utf8");
  const artifactSha256 = sha256(artifactSource);
  const session = loadReviewerSession(reviewer, sessionKey);
  const requested = clean(requestedModel);
  if (requested && requested.toLowerCase() !== session.model.toLowerCase()) {
    throw new Error(`reviewer session model ${session.model} does not match requested model ${requested}`);
  }
  if (!session.assistantText.includes(artifactSha256)) {
    throw new Error(`reviewer session did not report the exact ${normalizedPhase} artifact SHA-256`);
  }
  if (!session.assistantText.includes(basename(artifact))) {
    throw new Error(`reviewer session did not report the ${normalizedPhase} artifact path`);
  }
  return {
    schemaVersion: 1,
    role: "reviewer",
    phase: normalizedPhase,
    attempt,
    reviewer: session.reviewer,
    requestedModel: requested,
    candidateRevision: revision,
    session: {
      key: session.sessionKey,
      id: session.sessionId,
      provider: session.provider,
      model: session.model,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      runtimeMs: session.runtimeMs,
      fileName: session.sessionFileName,
      fileSha256: session.sessionFileSha256,
    },
    artifact: {
      path: artifact,
      sha256: artifactSha256,
    },
    usage: session.usage,
    capturedAt: new Date().toISOString(),
  };
}

export function validateReviewerProvenance(record, expected) {
  if (!record || typeof record !== "object" || record.schemaVersion !== 1) throw new Error("reviewer provenance schemaVersion must be 1");
  if (record.role !== "reviewer") throw new Error("reviewer provenance role must be reviewer");
  if (clean(record.phase).toLowerCase() !== expected.phase) throw new Error(`reviewer provenance phase must be ${expected.phase}`);
  if (Number(record.attempt) !== expected.attempt) throw new Error("reviewer provenance attempt mismatch");
  if (clean(record.reviewer) !== expected.reviewer) throw new Error("reviewer provenance agent mismatch");
  const requestedModel = clean(expected.requestedModel);
  if (requestedModel) {
    if (clean(record.requestedModel).toLowerCase() !== requestedModel.toLowerCase()) {
      throw new Error("reviewer provenance requested model mismatch");
    }
    if (clean(record.session?.model).toLowerCase() !== requestedModel.toLowerCase()) {
      throw new Error(`reviewer provenance actual model does not match requested model ${requestedModel}`);
    }
  }
  if (clean(record.candidateRevision).toLowerCase() !== expected.candidateRevision) throw new Error("reviewer provenance candidate revision mismatch");
  const recordedArtifact = clean(record.artifact?.path);
  const recordedArtifactPath = isAbsolute(recordedArtifact) ? resolve(recordedArtifact) : resolve(expected.root, recordedArtifact);
  if (recordedArtifactPath !== resolve(expected.artifactPath)) throw new Error("reviewer provenance artifact path mismatch");
  if (clean(record.artifact?.sha256).toLowerCase() !== expected.artifactSha256) throw new Error("reviewer provenance artifact SHA-256 mismatch");
  const live = loadReviewerSession(expected.reviewer, record.session?.key);
  if (clean(record.session?.id) !== live.sessionId
    || clean(record.session?.provider) !== live.provider
    || clean(record.session?.model) !== live.model
    || clean(record.session?.fileSha256).toLowerCase() !== live.sessionFileSha256) {
    throw new Error("reviewer provenance does not match the live reviewer session registry");
  }
  if (requestedModel && live.model.toLowerCase() !== requestedModel.toLowerCase()) {
    throw new Error(`live reviewer session model ${live.model} does not match requested model ${requestedModel}`);
  }
  if (!live.assistantText.includes(expected.artifactSha256) || !live.assistantText.includes(basename(expected.artifactPath))) {
    throw new Error("live reviewer session did not report the exact artifact path and SHA-256");
  }
  return {
    reviewer: live.reviewer,
    sessionKey: live.sessionKey,
    sessionId: live.sessionId,
    provider: live.provider,
    model: live.model,
    requestedModel,
    runtimeMs: live.runtimeMs,
    usage: live.usage,
  };
}
