import {
  DEFAULT_AGENT_ID,
  DEFAULT_SETTINGS,
  MAX_AGENT_DOC_CHARS,
  MAX_AGENT_DOCS,
  PROVIDERS,
} from "./constants.mjs";
import { runtimeStore } from "./state.mjs";
import { errorMessage, uid } from "./utils.mjs";

export function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

export function normalizeAgentFileName(name) {
  let cleaned = String(name || "").trim()
    .replace(/[\\/:*?"<>|\r\n]+/g, "-")
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[. ]+$/g, "")
    .trim();
  if (!cleaned) cleaned = "agent";
  cleaned = cleaned.slice(0, 60);
  return `${cleaned}.md`;
}

function normalizeAgentDocs(rawDocs) {
  const docs = [];
  const seen = new Set();
  for (const entry of Array.isArray(rawDocs) ? rawDocs : []) {
    if (!entry || typeof entry !== "object") continue;
    const isDefault = entry.id === DEFAULT_AGENT_ID || entry.builtin === true && entry.name === "agent.md" && !entry.id;
    const id = isDefault ? DEFAULT_AGENT_ID : (typeof entry.id === "string" && entry.id.trim() ? entry.id.trim().slice(0, 80) : uid("agent"));
    if (seen.has(id)) continue;
    seen.add(id);
    docs.push({
      id,
      name: id === DEFAULT_AGENT_ID ? "agent.md" : normalizeAgentFileName(entry.name),
      content: String(entry.content ?? "").slice(0, MAX_AGENT_DOC_CHARS),
      builtin: id === DEFAULT_AGENT_ID,
    });
    if (docs.length >= MAX_AGENT_DOCS) break;
  }
  if (!docs.some((doc) => doc.id === DEFAULT_AGENT_ID)) {
    docs.unshift({ ...DEFAULT_AGENT_DOC });
  }
  return docs.slice(0, MAX_AGENT_DOCS);
}

export function normalizeSettings(raw) {
  const base = cloneDefaults();
  if (!raw || typeof raw !== "object") return base;
  const legacy = !raw.settingsVersion;
  const provider = Object.hasOwn(PROVIDERS, raw.provider) ? raw.provider : base.provider;
  const agentDocs = normalizeAgentDocs(raw.agentDocs);
  const activeAgentId = agentDocs.some((doc) => doc.id === raw.activeAgentId) ? raw.activeAgentId : DEFAULT_AGENT_ID;
  const result = {
    settingsVersion: 3,
    provider,
    providers: {
      antigravity: { ...base.providers.antigravity, ...(raw.providers && raw.providers.antigravity || {}) },
      codex: { ...base.providers.codex, ...(raw.providers && raw.providers.codex || {}) },
      deepseek: { ...base.providers.deepseek, ...(raw.providers && raw.providers.deepseek || {}) },
    },
    agentDocs,
    activeAgentId,
  };
  for (const id of ["deepseek", "codex"]) {
    if (!["read-only", "workspace-write", "danger-full-access"].includes(result.providers[id].permission)) {
      result.providers[id].permission = "read-only";
    }
  }
  if (!["default", "plan", "accept-edits", "auto"].includes(result.providers.antigravity.mode)) result.providers.antigravity.mode = "accept-edits";
  if (legacy || result.providers.antigravity.mode === "auto") result.providers.antigravity.sandbox = true;
  result.providers.antigravity.sandbox = Boolean(result.providers.antigravity.sandbox);
  for (const [id, info] of Object.entries(PROVIDERS)) {
    const executable = String(result.providers[id].executable ?? "").trim();
    result.providers[id].executable = executable.toLowerCase() === info.defaultExecutable.toLowerCase() ? "" : executable;
  }
  return result;
}

export function savePluginSettings(api, next) {
  const normalized = normalizeSettings(next);
  runtimeStore.settingsWrites = runtimeStore.settingsWrites.then(async () => {
    try {
      await api.storage.set("settings", normalized);
      runtimeStore.latestSettings = normalized;
      for (const listener of runtimeStore.settingsSubscribers) listener(normalized);
      return true;
    } catch (error) {
      api.notify("设置保存失败：" + errorMessage(error));
      return false;
    }
  });
  return runtimeStore.settingsWrites;
}

export function providerLabel(provider) {
  return (PROVIDERS[provider] || PROVIDERS.antigravity).label;
}

runtimeStore.latestSettings = normalizeSettings(null);
