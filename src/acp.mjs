import { normalizeQuestionItem } from "./questions.mjs";
import { escapeRegExp, summarize } from "./utils.mjs";

export function codexToolInfo(item) {
  const type = item.type;
  if (type === "command_execution") {
    return { kind: "execute", name: "执行命令", summary: summarize(item.command || "", 140) + (item.exit_code != null ? ` · exit ${item.exit_code}` : "") };
  }
  if (type === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    return { kind: "edit", name: "修改文件", paths: changes.flatMap((change) => change.path || []), summary: changes.map((c) => `${c.kind || "edit"} ${c.path || ""}`).join(" · ") || summarize(item, 140) };
  }
  if (type === "mcp_tool_call") return { name: `MCP · ${item.tool || item.name || "tool"}`, summary: summarize(item.arguments || "", 140) };
  if (type === "web_search") return { name: "网络搜索", summary: summarize(item.query || "", 140) };
  return { name: type || "tool", summary: summarize(item, 140) };
}

export function isMissingCodexThread(message) {
  return /\bthread\/resume\b[^\r\n]*\bno rollout found for thread id\b/i.test(message);
}

export function codexArgs(cfg, cwd, conversationId, inline) {
  const args = ["exec", "--json", "--skip-git-repo-check"];
  if (cwd) args.push("-C", cwd);
  if (cfg.model && cfg.model.trim()) args.push("--model", cfg.model.trim());
  const permission = !inline && ["workspace-write", "danger-full-access"].includes(cfg.permission)
    ? cfg.permission : "read-only";
  args.push("--sandbox", permission);
  if (conversationId) args.push("resume", conversationId);
  args.push("-");
  return args;
}

export function dshCredentialOverlayPath(api) {
  try {
    const dir = typeof api.getPluginDir === "function" ? api.getPluginDir() : "";
    if (!dir) return "";
    return `${String(dir).replace(/[\\/]+$/, "")}/dsh-headless-credentials.yml`;
  } catch {
    return "";
  }
}

export function deepseekArgs(cfg, conversationId, inline, patchPath) {
  const args = ["--profile", "headless"];
  if (patchPath) args.push("--patch", patchPath);
  args.push("--json");
  if (conversationId) args.push("--session-id", conversationId);
  args.push("--permission-mode", inline ? "read-only" : (cfg.permission || "workspace-write"));
  args.push("--approval-policy", inline ? "ask" : (cfg.approval || "ask"));
  args.push("-");
  return args;
}

export function agyModelSetsEffort(model = "") {
  return /-(?:low|medium|high|xhigh|max)$/i.test(model) || model === "gemini-pro-orchestrator";
}

export function agyRuntimeArgs(cfg, inline) {
  const args = ["--input-format", "stream-json", "--output-format", "stream-json"];
  if (cfg.model && cfg.model.trim()) args.push("--model", cfg.model.trim());
  if (cfg.effort && !agyModelSetsEffort(cfg.model)) args.push("--effort", cfg.effort);
  if (inline) args.push("--mode", "plan");
  else if (cfg.mode) args.push("--mode", cfg.mode);
  if (cfg.sandbox) args.push("--sandbox");
  return args;
}

export function agyAcpArgs(cfg) {
  const args = ["acp", "--stdio"];
  if (cfg && cfg.sandbox) args.push("--sandbox");
  return args;
}

function agyAcpMode(mode) {
  if (mode === "plan") return "plan";
  if (mode === "default") return "default";
  return "accept-edits";
}

export function findAutoApproveAcpPermissionOption(cfg, toolCall, options) {
  if (!cfg || cfg.mode !== "auto" || cfg.sandbox !== true) return null;
  if (!toolCall || toolCall.kind !== "execute") return null;
  if (!Array.isArray(options)) return null;
  return options.find((opt) => opt && opt.kind === "allow_once" && opt.optionId) || null;
}

export function findAutoRejectAcpPermissionOutcome(provider, cfg, options) {
  if (provider !== "deepseek" || !cfg || cfg.approval !== "never") return null;
  if (Array.isArray(options)) {
    const rejectOpt = options.find((opt) => opt && opt.kind === "reject_once" && opt.optionId);
    if (rejectOpt) return { outcome: "selected", optionId: rejectOpt.optionId };
  }
  return { outcome: "cancelled" };
}

export function dshAcpArgs(patchPath) {
  const args = ["--profile", "acp"];
  if (patchPath) args.push("--patch", patchPath);
  return args;
}

export function flattenAcpSelectOptions(options) {
  if (!Array.isArray(options)) return [];
  const flat = [];
  for (const entry of options) {
    if (!entry || typeof entry !== "object") continue;
    if (Array.isArray(entry.options)) {
      const groupLabel = String(entry.name || entry.group || "").trim();
      for (const sub of entry.options) {
        if (!sub || typeof sub !== "object" || sub.value == null) continue;
        flat.push({
          value: String(sub.value),
          label: String(sub.name || sub.value),
          group: groupLabel,
          description: String(sub.description || ""),
        });
      }
    } else if (entry.value != null) {
      flat.push({
        value: String(entry.value),
        label: String(entry.name || entry.value),
        group: "",
        description: String(entry.description || ""),
      });
    }
  }
  return flat;
}

export function resolveAcpModelSelection(cfg, sessionResult, provider = "") {
  const configOptions = Array.isArray(sessionResult?.configOptions) ? sessionResult.configOptions : [];
  const findOpt = (predicate) => configOptions.find((item) => item && predicate(item));
  const optValues = (opt) => flattenAcpSelectOptions(opt?.options);
  const hasOpt = (opt, value) => {
    if (!opt) return false;
    const values = optValues(opt);
    return !values.length || values.some((item) => item.value === value);
  };
  const modelOpt = findOpt((item) => item.id === "model" || item.category === "model");
  const effortOpt = findOpt((item) => item.category === "thought_level" || item.id === "thought_level" || item.id === "reasoning_effort");
  const modeOpt = findOpt((item) => item.id === "mode" || item.category === "mode");

  const rawModel = String(cfg?.model || "").trim();
  const rawEffort = String(cfg?.effort || "").trim().toLowerCase();
  let desiredModel = "";
  let desiredEffort = "";
  if (rawModel) {
    if (modelOpt && hasOpt(modelOpt, rawModel)) {
      desiredModel = rawModel;
      desiredEffort = rawEffort;
    } else {
      const split = rawModel.match(/^(.+)-(low|medium|high|xhigh|max)$/i);
      if (split && (!modelOpt || hasOpt(modelOpt, split[1]))) {
        desiredModel = split[1];
        desiredEffort = split[2].toLowerCase();
      } else {
        desiredModel = rawModel;
      }
    }
  } else if (rawEffort) {
    desiredEffort = rawEffort;
  }
  if (desiredEffort === "max" && effortOpt && !hasOpt(effortOpt, "max") && hasOpt(effortOpt, "xhigh")) {
    desiredEffort = "xhigh";
  }
  const applyAgyMode = provider === "antigravity" || (!provider && typeof cfg?.mode === "string");
  const desiredMode = modeOpt && applyAgyMode ? agyAcpMode(cfg?.mode) : "";
  const updates = [];
  const pushIfChanged = (opt, value) => {
    if (!opt || !value || opt.currentValue === value || !hasOpt(opt, value)) return;
    updates.push({ configId: opt.id, value });
  };
  pushIfChanged(modelOpt, desiredModel);
  pushIfChanged(effortOpt, desiredEffort);
  pushIfChanged(modeOpt, desiredMode);
  return { model: desiredModel, thoughtLevel: desiredEffort, mode: desiredMode, updates };
}

export function normalizeAcpCommands(rawCommands) {
  if (!Array.isArray(rawCommands)) return [];
  const builtinSet = new Set(["grill-me", "plan", "goal", "compact", "schedule", "browser", "teamwork", "learn", "boost", "usage"]);
  const seen = new Set();
  const entries = [];
  for (const item of rawCommands) {
    const name = String(item?.name || "").trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    entries.push({
      name,
      description: String(item?.description || "").trim(),
      source: builtinSet.has(name.toLowerCase()) ? "Antigravity ACP" : "Antigravity 技能",
      kind: builtinSet.has(name.toLowerCase()) ? "command" : "skill",
    });
  }
  return entries;
}

export function extractAcpQuestions(update) {
  if (!update || update.name !== "ask_question") return [];
  const input = update.rawInput ?? update.args;
  const rawList = Array.isArray(input?.questions)
    ? input.questions
    : (input && typeof input === "object" && input.question ? [input] : null);
  if (!Array.isArray(rawList)) return [];
  return rawList.map(normalizeQuestionItem).filter(Boolean).slice(0, 6);
}

export function stripAcpQuestionEcho(source, questions) {
  let text = String(source || "");
  if (!text || !Array.isArray(questions) || !questions.length) return text;
  for (const item of questions) {
    const qPat = escapeRegExp(item.question.trim());
    if (!qPat || !item.options.length) continue;
    const optAtoms = item.options.map((opt, idx) =>
      `\\r?\\n[ \\t]*(?:[-*•][ \\t]+)?(?:\\[${idx + 1}\\][ \\t]*|${idx + 1}\\.[ \\t]*)?${escapeRegExp(opt.trim())}[ \\t]*`
    );
    // Match the first option and any contiguous prefix of following options so partial streaming echoes also disappear cleanly.
    let suffix = "";
    for (let i = optAtoms.length - 1; i >= 1; i--) {
      suffix = `(?:${optAtoms[i]}${suffix})?`;
    }
    const optPats = `${optAtoms[0]}${suffix}`;
    const blockRe = new RegExp(`(?:^|\\r?\\n)[ \\t]*${qPat}[ \\t]*(?:[（(](?:可多选|多选|multi[- ]?select)[）)])?[ \\t]*${optPats}(?=\\r?\\n|$)`, "g");
    text = text.replace(blockRe, "");
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function createAcpClient({ handle, onNotification, onRequest, onStderr, onExit }) {
  let nextId = 1;
  let closed = false;
  const pending = new Map();
  const rejectAll = (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason || "ACP 连接已关闭"));
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };
  const sendJson = (payload) => {
    if (closed) return Promise.reject(new Error("ACP 连接已关闭"));
    return handle.writeLine(JSON.stringify(payload));
  };
  return {
    request(method, params, timeoutMs = 0) {
      if (closed) return Promise.reject(new Error("ACP 连接已关闭"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, timer: null };
        if (timeoutMs > 0) {
          entry.timer = setTimeout(() => {
            if (!pending.delete(id)) return;
            reject(new Error(`ACP 请求超时：${method}`));
          }, timeoutMs);
        }
        pending.set(id, entry);
        sendJson({ jsonrpc: "2.0", id, method, params }).catch((error) => {
          if (!pending.delete(id)) return;
          if (entry.timer) clearTimeout(entry.timer);
          reject(error);
        });
      });
    },
    notify(method, params) {
      return sendJson({ jsonrpc: "2.0", method, params }).catch(() => {});
    },
    async respond(id, result) {
      try {
        await sendJson({ jsonrpc: "2.0", id, result });
        return true;
      } catch {
        return false;
      }
    },
    respondError(id, code, message) {
      return sendJson({ jsonrpc: "2.0", id, error: { code, message: String(message || "error") } }).catch(() => {});
    },
    handleEvent(event) {
      if (closed) return;
      if (event.type === "stderr") {
        onStderr && onStderr(event.line || "");
        return;
      }
      if (event.type === "error") {
        closed = true;
        const message = event.message || "Antigravity ACP 进程错误";
        rejectAll(message);
        onExit && onExit({ type: "error", message });
        return;
      }
      if (event.type === "exit") {
        closed = true;
        const message = `Antigravity ACP 已退出（${event.code}）`;
        rejectAll(message);
        onExit && onExit({ type: "exit", code: event.code });
        return;
      }
      if (event.type !== "stdout") return;
      let msg;
      try { msg = JSON.parse(event.line || ""); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.id !== undefined && msg.id !== null && !msg.method) {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || `ACP 错误 (${msg.error.code ?? "unknown"})`);
          err.code = msg.error.code;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method && msg.id !== undefined && msg.id !== null) {
        onRequest && onRequest(msg);
        return;
      }
      if (msg.method) {
        onNotification && onNotification(msg);
      }
    },
    isClosed() {
      return closed;
    },
    dispose() {
      if (closed) return;
      closed = true;
      rejectAll("ACP 会话已关闭");
      void handle.kill().catch(() => {});
    },
  };
}
