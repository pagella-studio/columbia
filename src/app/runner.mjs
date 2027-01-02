import {
  agyAcpArgs,
  codexArgs,
  codexToolInfo,
  createAcpClient,
  deepseekArgs,
  dshAcpArgs,
  dshCredentialOverlayPath,
  extractAcpQuestions,
  findAutoApproveAcpPermissionOption,
  findAutoRejectAcpPermissionOutcome,
  flattenAcpSelectOptions,
  isMissingCodexThread,
  normalizeAcpCommands,
  resolveAcpModelSelection,
} from "../acp.mjs";
import { matchesDocPath, normalizeApplyDocument, resolveExampleApplyTarget } from "../apply.mjs";
import {
  chooseRewind,
  clearCheckpoints,
  confirmModal,
  planRewind,
  readSnapshot,
  sealCheckpoint,
  trackFile,
  trackTool,
} from "../checkpoint.mjs";
import { runOneShotTask, spawnCli } from "../cli.mjs";
import {
  checkpointStorageKey,
  MAX_CHECKPOINTS_PER_SESSION,
  MAX_PROMPT_SELECTION_CHARS,
  PROVIDERS,
  WORKFLOW_DETAIL_MAX_LEN,
} from "../constants.mjs";
import { renderDiff } from "../diff.mjs";
import { setElementTitle } from "../dom.mjs";
import { buildChatPromptWithMeta, buildTutorPromptWithMeta } from "../prompt.mjs";
import { extractColumbiaQuestions, sameQuestionList } from "../questions.mjs";
import {
  buildAcpPromptBlocks,
  buildChatContextAttachment,
  buildTitlePrompt,
  fallbackSessionTitle,
  normalizeChatContexts,
  normalizeChatFiles,
  normalizeChatImages,
  sanitizeGeneratedTitle,
} from "../session.mjs";
import { providerLabel } from "../settings.mjs";
import { addOrUpdateTool, appendTimelineQuestion, appendTimelineWaitingThought, sealTimelineOpenBlocks } from "../timeline.mjs";
import { tutorRuntimeConfig } from "../tutor/model.mjs";
import { deriveContextUsageFromTurn, normalizeContextUsage, normalizeUsage } from "../usage.mjs";
import {
  errorMessage,
  isPathInside,
  normalizedPath,
  stripAnsi,
  summarize,
  uid,
} from "../utils.mjs";
import { clipWorkflowText, normalizeWorkflowPlan, workflowToolKind } from "../workflow.mjs";
import { resolveProviderExecutable, resolveWorkspaceContext, scopeOf, writable } from "../workspace.mjs";

export function createRunnerController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    inputEl,
  } = ctx.dom;

  let applyAttempt = 0;

  function makeTurn(run) {
    return {
      run,
      onDelta(delta) {
        appActions.appendAssistantDelta(run, delta);
      },
    };
  }

  function finishRun(run, result) {
    if (appState.disposed || !run || run.finished) return;
    run.finished = true;
    run.sealed = sealCheckpoint(api, run).catch(error => {
      api.notify("文件检查点未保存，本轮只能撤回对话：" + errorMessage(error));
    });
    const assistant = run.assistant;
    if (result && result.finalText) assistant.content = result.finalText;
    const outcome = {
      status: result && result.status ? result.status : "done",
      error: result && result.error ? result.error : "",
      usage: result && result.usage ? result.usage : null,
      finishedAt: Date.now(),
      finalText: assistant.content || "",
    };
    if (outcome.status === "done" && outcome.finalText) {
      const typewriter = appActions.ensureTypewriter(run);
      typewriter.targetDirty = true;
      typewriter.pendingFinish = { run, result: outcome };
      appActions.startTypewriter(typewriter);
      return;
    }
    finalizeRun(run, outcome);
  }

  async function finalizeRun(run, result) {
    if (!run || run.finalizing) return;
    run.finalizing = true;
    await run.sealed;
    if (appState.disposed) return;
    const assistant = run.assistant;
    const typewriter = appState.streamTypewriters.get(assistant.id);
    if (typewriter) {
      if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
      typewriter.raf = null;
      typewriter.done = true;
      appState.streamTypewriters.delete(assistant.id);
    }
    appActions.finishThoughtTypewriter(assistant);
    if (Array.isArray(assistant.timelineBlocks)) {
      sealTimelineOpenBlocks(assistant, Date.now(), { removeEmptyWaiting: true });
    }
    if (assistant.workflowStartedAt && !assistant.workflowDurationMs) {
      assistant.workflowDurationMs = Math.max(100, Date.now() - assistant.workflowStartedAt);
    }
    if (result && result.finalText !== undefined) assistant.content = result.finalText;
    assistant.status = result && result.status ? result.status : "done";
    assistant.error = result && result.error ? result.error : "";
    if (assistant.status === "done") appActions.scheduleTutorBranchPlanApply(run.session.id);
    if (result && result.usage) assistant.usage = result.usage;
    if (result && result.status === "done" && !run.review) {
      if (run.isCompactCommand) {
        run.session.rulesFingerprint = "";
      } else if (run.rulesFingerprint) {
        run.session.rulesFingerprint = run.rulesFingerprint;
      }
    }
    if (run.turn?.contextUsage && run.turn.contextUsage.used > 0) {
      run.session.contextUsage = run.turn.contextUsage;
    } else if (assistant.usage) {
      run.session.contextUsage = deriveContextUsageFromTurn(assistant.usage, run.session.contextUsage);
    }
    assistant.finishedAt = result && result.finishedAt ? result.finishedAt : Date.now();
    if (appState.activeRuns.get(run.session.id) === run) appState.activeRuns.delete(run.session.id);
    run.session.updatedAt = Date.now();
    const expired = run.session.messages.filter(m => m.role === "user").slice(0, -MAX_CHECKPOINTS_PER_SESSION)
      .filter(m => m.checkpoint === "ready").map(m => ({ ...m }));
    for (const m of expired) run.session.messages.find(item => item.id === m.id).checkpoint = "expired";
    appActions.queueRender();
    if (await appActions.persistSessions()) await clearCheckpoints(api, run.session.id, expired);
  }

  function cancelPendingPermissions(runtime) {
    if (!runtime || !runtime.pendingPermissions) return;
    for (const entry of runtime.pendingPermissions.values()) {
      if (!entry.responding && runtime.client && !runtime.client.isClosed()) {
        // Preserve the original JSON-RPC ID (including its type).
        void runtime.client.respond(entry.id, { outcome: { outcome: "cancelled" } });
      }
    }
    runtime.pendingPermissions.clear();
    appActions.queueRender();
  }

  function disposeRuntime(runtime) {
    if (!runtime) return;
    runtime.alive = false;
    runtime.turn = null;
    if (runtime.cancelTimer) { clearTimeout(runtime.cancelTimer); runtime.cancelTimer = null; }
    cancelPendingPermissions(runtime);
    if (appState.runtimes.get(runtime.session.id) === runtime) appState.runtimes.delete(runtime.session.id);
    if (runtime.client) runtime.client.dispose();
    else if (runtime.handle) void runtime.handle.kill().catch(() => {});
  }

  function cacheAcpModels(provider, file, sessionResult) {
    let models = [];
    if (provider === "antigravity") {
      const available = sessionResult?.models?.availableModels;
      if (Array.isArray(available) && available.length) {
        models = available
          .map((item) => ({ value: String(item?.modelId || "").trim(), label: String(item?.name || item?.modelId || "").trim(), group: "", description: "" }))
          .filter((item) => item.value);
      }
    } else {
      const modelOpt = (Array.isArray(sessionResult?.configOptions) ? sessionResult.configOptions : [])
        .find((item) => item && (item.id === "model" || item.category === "model"));
      models = flattenAcpSelectOptions(modelOpt?.options);
    }
    if (!models.length) return;
    appState.modelCache[provider] = { signature: file, loading: false, loaded: true, models };
    if (!appState.disposed) appActions.renderModelPicker();
  }

  function handleAcpNotification(runtime, msg) {
    if (appState.disposed || !runtime.alive || msg.method !== "session/update") return;
    const update = msg.params?.update;
    if (!update || typeof update !== "object") return;
    if (update.sessionUpdate === "available_commands_update") {
      const nextCommands = normalizeAcpCommands(update.availableCommands);
      if (nextCommands.length) {
        appState.acpCommands = nextCommands;
        for (const key of [...catalogs.keys()]) {
          if (key.startsWith("antigravity:")) catalogs.delete(key);
        }
      }
      return;
    }
    const turn = runtime.turn;
    if (!turn || turn.run.finished) return;
    if (update.sessionUpdate === "plan") {
      const nextPlan = normalizeWorkflowPlan(update);
      if (nextPlan) {
        turn.run.assistant.workflowPlan = nextPlan;
        appActions.queueRender();
      }
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = appActions.extractAcpChunkText(update.content);
      if (text) {
        if (appActions.hasActiveThought(turn.run.assistant)) {
          appActions.finishThoughtTypewriter(turn.run.assistant);
          appActions.queueRender();
        }
        if (turn.run.assistant.workflowStartedAt && !turn.run.assistant.workflowDurationMs) {
          turn.run.assistant.workflowDurationMs = Math.max(100, Date.now() - turn.run.assistant.workflowStartedAt);
          appActions.queueRender();
        }
        turn.onDelta(text);
      }
      return;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      const text = appActions.extractAcpChunkText(update.content);
      if (text) appActions.appendAssistantThought(turn.run, text, update.messageId || "");
      return;
    }
    if (update.sessionUpdate === "usage_update") {
      const rawTurnUsage = update._meta?.antigravity?.turnUsage
        || update._meta?.usage
        || update.usage;
      const turnUsage = normalizeUsage(rawTurnUsage)
        || (Number.isFinite(update.used) && update.used > 0 ? { total: update.used } : null);
      if (turnUsage) turn.usage = turnUsage;
      if (Number.isFinite(update.used) && update.used >= 0) {
        const prev = runtime.session.contextUsage;
        // Ignore transient `used: 0` updates emitted at turn start when the session already has usage.
        if (update.used === 0 && prev && prev.used > 0) {
          if (Number.isFinite(update.size) && update.size > 0 && prev.size !== Math.round(update.size)) {
            runtime.session.contextUsage = normalizeContextUsage({ ...prev, size: update.size });
            appActions.renderContextUsage();
          }
          return;
        }
        const ctxUsage = normalizeContextUsage({
          used: update.used,
          size: update.size,
          updatedAt: Date.now(),
        });
        if (ctxUsage) {
          turn.contextUsage = ctxUsage;
          runtime.session.contextUsage = ctxUsage;
          appActions.renderContextUsage();
        }
      }
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const key = String(update.toolCallId || update.name || "tool");
      const previous = turn.run.tools.get(key);
      const name = String(update.name || previous?.name || "tool");
      const params = update.rawInput ?? update.args;
      const kind = update.kind || previous?.kind;
      const locations = update.locations ?? previous?.locations;
      const input = params ?? previous?.params;
      const title = update.title || previous?.title;
      const statusRaw = String(update.status || "in_progress");
      const done = statusRaw === "completed" || statusRaw === "done";
      const failed = statusRaw === "failed" || statusRaw === "error";
      if (name === "ask_question") {
        const answeredRounds = Array.isArray(turn.run.assistant.questionRounds) ? turn.run.assistant.questionRounds : [];
        const alreadyAnsweredId = answeredRounds.some((r) => Array.isArray(r.toolCallIds) && r.toolCallIds.includes(key));
        if (alreadyAnsweredId) return;
        const questions = extractAcpQuestions(update);
        const lastRound = answeredRounds.at(-1);
        if (turn.isQuestionContinuation && lastRound && sameQuestionList(lastRound.questions, questions)) {
          return;
        }
        if (questions.length) {
          turn.run.assistant.questions = questions;
          turn.run.assistant.questionsToolCallId = key;
          appActions.queueRender();
        }
        if (appActions.hasActiveThought(turn.run.assistant)) {
          appActions.finishThoughtTypewriter(turn.run.assistant);
        }
        addOrUpdateTool(turn.run.assistant, key, {
          name: "提问确认",
          status: failed ? "error" : (done || statusRaw === "pending" ? "done" : "running"),
          summary: questions.map((item) => item.question).join(" · ") || summarize(params || "", 120),
        }, { skipTimeline: true });
        appActions.queueRender();
        return;
      }
      turn.run.tools.set(key, { name, params: input, locations, kind, title });
      const tracked = turn.run.tools.get(key);
      if (done && !failed && tracked) {
        trackTool(turn.run, tracked.name, tracked.params);
        if (tracked.kind === "edit" && Array.isArray(tracked.locations)) {
          for (const loc of tracked.locations) trackFile(turn.run, loc?.path);
        }
      }
      const summaryTarget = done
        ? (update.rawOutput && Object.keys(update.rawOutput).length ? update.rawOutput : (title || input || ""))
        : (title || input || "");
      const toolKind = workflowToolKind({ kind, name });
      const paths = (toolKind === "edit" || toolKind === "read") && Array.isArray(locations)
        ? locations.flatMap((loc) => typeof loc?.path === "string" ? [loc.path] : [])
        : [];
      const detail = toolKind === "execute" && typeof input?.command === "string"
        ? summarize(input.command, 280)
        : paths.length ? paths.join(" · ") : summarize(title || "", 160);
      const inputSummary = input != null ? summarize(input, WORKFLOW_DETAIL_MAX_LEN) : "";
      const outputSummary = done && !failed && update.rawOutput && Object.keys(update.rawOutput).length
        ? summarize(update.rawOutput, WORKFLOW_DETAIL_MAX_LEN)
        : "";
      const errorText = failed ? summarize(update.rawOutput?.error || update.rawOutput || title || "执行失败", WORKFLOW_DETAIL_MAX_LEN) : "";
      if (appActions.hasActiveThought(turn.run.assistant)) {
        appActions.finishThoughtTypewriter(turn.run.assistant);
      }
      addOrUpdateTool(turn.run.assistant, key, {
        name, kind: toolKind, paths, detail,
        ...(inputSummary ? { inputSummary } : {}),
        ...(outputSummary ? { outputSummary } : {}),
        ...(errorText ? { error: errorText } : {}),
        status: failed ? "error" : (done ? "done" : "running"),
        summary: summarize(summaryTarget, 160),
      });
      appActions.queueRender();
    }
  }

  function handleAcpRequest(runtime, msg) {
    if (appState.disposed || !runtime.alive) return;
    if (msg.method === "session/request_permission") {
      const turn = runtime.turn;
      // Do not let a repeated request replace or answer an outstanding card.
      if (Array.from(runtime.pendingPermissions.values()).some((entry) => entry.id === msg.id)) return;
      const options = Array.isArray(msg.params?.options)
        ? msg.params.options.filter((option) => typeof option?.optionId === "string" && option.optionId.length > 0)
        : [];
      if (!turn || turn.run.finished || runtime.cancelTimer || !options.length) {
        void runtime.client.respond(msg.id, { outcome: { outcome: "cancelled" } });
        return;
      }
      const toolCall = msg.params?.toolCall || {};
      const reqProvider = runtime.provider || turn.run.provider;
      if (reqProvider === "antigravity") {
        const autoOption = findAutoApproveAcpPermissionOption(turn.run.cfg, toolCall, options);
        if (autoOption) {
          void runtime.client.respond(msg.id, {
            outcome: { outcome: "selected", optionId: autoOption.optionId },
          });
          return;
        }
      }
      const autoRejectOutcome = findAutoRejectAcpPermissionOutcome(reqProvider, turn.run.cfg, options);
      if (autoRejectOutcome) {
        void runtime.client.respond(msg.id, { outcome: autoRejectOutcome });
        return;
      }
      // The UI key remains unique if a later runtime reuses the RPC ID.
      const perm = {
        key: uid("permission"),
        id: msg.id,
        toolCall,
        options,
        assistant: turn.run.assistant,
        responding: false,
      };
      runtime.pendingPermissions.set(perm.key, perm);
      appActions.queueRender();
      return;
    }
    void runtime.client.respondError(msg.id, -32601, `不支持的方法：${msg.method}`);
  }

  async function ensureAcpRuntime(provider, session, turn) {
    const cfg = turn.run.cfg;
    const isAgy = provider === "antigravity";
    const file = await resolveProviderExecutable(api, provider, cfg.executable);
    if (!canRun(turn.run)) return null;
    const baseArgs = isAgy ? agyAcpArgs(cfg) : dshAcpArgs(dshCredentialOverlayPath(api));
    const cwd = turn.run.cwd;
    const signature = JSON.stringify([provider, file, baseArgs, cwd]);
    let runtime = appState.runtimes.get(session.id);
    let fellBackFromResume = false;
    if (runtime && runtime.alive && runtime.client && !runtime.client.isClosed() && runtime.signature === signature && runtime.acpSessionId) {
      runtime.turn = turn;
      if (runtime.sessionConfig) {
        const selection = resolveAcpModelSelection(cfg, { configOptions: runtime.sessionConfig }, provider);
        for (const item of selection.updates) {
          const res = await runtime.client.request("session/set_config_option", {
            sessionId: runtime.acpSessionId,
            configId: item.configId,
            value: item.value,
          }, 15000);
          if (Array.isArray(res?.configOptions)) runtime.sessionConfig = res.configOptions;
        }
      }
      return { runtime, fellBackFromResume };
    }
    if (runtime) disposeRuntime(runtime);
    runtime = {
      alive: true,
      provider,
      signature,
      cwd,
      session,
      turn,
      stderr: [],
      handle: null,
      client: null,
      acpSessionId: "",
      sessionConfig: null,
      pendingPermissions: new Map(),
      cancelTimer: null,
    };
    appState.runtimes.set(session.id, runtime);
    try {
      const handle = await spawnCli(api, {
        file,
        args: baseArgs,
        cwd,
        onEvent: (event) => {
          if (runtime.client) runtime.client.handleEvent(event);
        },
      });
      runtime.handle = handle;
      runtime.client = createAcpClient({
        handle,
        onNotification: (msg) => handleAcpNotification(runtime, msg),
        onRequest: (msg) => handleAcpRequest(runtime, msg),
        onStderr: (line) => {
          if (line) {
            runtime.stderr.push(stripAnsi(line));
            if (runtime.stderr.length > 20) runtime.stderr.shift();
          }
        },
        onExit: (evt) => {
          runtime.alive = false;
          if (runtime.cancelTimer) { clearTimeout(runtime.cancelTimer); runtime.cancelTimer = null; }
          cancelPendingPermissions(runtime);
          if (appState.runtimes.get(runtime.session.id) === runtime) appState.runtimes.delete(runtime.session.id);
          const activeTurn = runtime.turn;
          runtime.turn = null;
          if (activeTurn && !activeTurn.run.finished) {
            const fallbackMsg = evt.type === "error"
              ? (evt.message || `${providerLabel(provider)} ACP 进程错误`)
              : (runtime.stderr.slice(-4).join("\n") || `${providerLabel(provider)} ACP 已退出（${evt.code}）`);
            finishRun(activeTurn.run, { status: "error", error: fallbackMsg });
          }
        },
      });
      if (!canRun(turn.run)) { disposeRuntime(runtime); return null; }
      await runtime.client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "Pagella-Columbia", version: "1.0.0" },
      }, 20000);
      if (!canRun(turn.run)) { disposeRuntime(runtime); return null; }
      let sessionResult = null;
      if (session.conversationId) {
        try {
          sessionResult = await runtime.client.request("session/resume", {
            sessionId: session.conversationId,
            cwd,
            mcpServers: [],
          }, 20000);
        } catch {
          session.conversationId = "";
          fellBackFromResume = session.messages.length > 1;
        }
      }
      if (!sessionResult) {
        const newParams = { cwd, mcpServers: [] };
        if (isAgy) {
          newParams._meta = {
            antigravity: {
              systemPrompt: {
                append: "你正在 Pagella 的 Columbia 面板中运行。若需要向用户发起单选或多选提问（如 /grill-me 访谈或方案确认），请直接调用 ask_question 工具。",
              },
            },
          };
        }
        sessionResult = await runtime.client.request("session/new", newParams, 20000);
      }
      if (!canRun(turn.run)) { disposeRuntime(runtime); return null; }
      runtime.acpSessionId = String(sessionResult?.sessionId || "");
      runtime.sessionConfig = Array.isArray(sessionResult?.configOptions) ? sessionResult.configOptions : null;
      if (runtime.acpSessionId) {
        session.conversationId = runtime.acpSessionId;
        session.replayHistory = false;
        appActions.persistSessions();
      }
      cacheAcpModels(provider, file, sessionResult);
      const selection = resolveAcpModelSelection(cfg, sessionResult, provider);
      for (const item of selection.updates) {
        const res = await runtime.client.request("session/set_config_option", {
          sessionId: runtime.acpSessionId,
          configId: item.configId,
          value: item.value,
        }, 15000);
        if (Array.isArray(res?.configOptions)) runtime.sessionConfig = res.configOptions;
      }
      return { runtime, fellBackFromResume };
    } catch (error) {
      disposeRuntime(runtime);
      throw new Error(`无法启动 ${providerLabel(provider)} ACP（${file}）：${errorMessage(error)}。${PROVIDERS[provider].startupHint}`);
    }
  }

  function startAcpRun(provider, run, session, prompt, buildReplayPrompt, options = {}) {
    const turn = makeTurn(run);
    turn.usage = null;
    turn.isQuestionContinuation = Boolean(options && options.isQuestionContinuation);
    run.turn = turn;
    (async () => {
      try {
        const ensured = await ensureAcpRuntime(provider, session, turn);
        if (!ensured) return;
        const { runtime, fellBackFromResume } = ensured;
        if (!canRun(run) || !runtime.alive || !runtime.client) { disposeRuntime(runtime); return; }
        const replayOut = fellBackFromResume && typeof buildReplayPrompt === "function"
          ? buildReplayPrompt()
          : null;
        const finalPrompt = replayOut
          ? (typeof replayOut === "string" ? replayOut : replayOut.prompt)
          : prompt;
        if (replayOut && typeof replayOut === "object" && replayOut.rulesFingerprint) {
          run.rulesFingerprint = replayOut.rulesFingerprint;
        }
        const promptBlocks = buildAcpPromptBlocks(finalPrompt, options.images ?? run.message?.images);
        const result = await runtime.client.request("session/prompt", {
          sessionId: runtime.acpSessionId,
          prompt: promptBlocks,
        });
        if (runtime.cancelTimer) { clearTimeout(runtime.cancelTimer); runtime.cancelTimer = null; }
        cancelPendingPermissions(runtime);
        if (runtime.turn === turn) runtime.turn = null;
        if (run.finished) return;
        const stopReason = String(result?.stopReason || "end_turn");
        const canceled = stopReason === "cancelled" || stopReason === "canceled";
        finishRun(run, {
          status: canceled ? "canceled" : "done",
          finalText: run.assistant.content || "",
          error: canceled ? "已停止" : "",
          usage: normalizeUsage(result?.usage || result?._meta?.usage) || turn.usage || null,
        });
      } catch (error) {
        const rt = appState.runtimes.get(session.id);
        if (rt && rt.turn === turn) {
          if (rt.cancelTimer) { clearTimeout(rt.cancelTimer); rt.cancelTimer = null; }
          cancelPendingPermissions(rt);
          rt.turn = null;
        }
        if (!run.finished) finishRun(run, { status: "error", error: errorMessage(error) });
      }
    })();
  }

  function startAntigravityRun(run, session, prompt, buildReplayPrompt, options = {}) {
    startAcpRun("antigravity", run, session, prompt, buildReplayPrompt, options);
  }

  async function runCodexAttempt(run, file, conversationId, prompt) {
    const args = codexArgs(run.cfg, run.cwd, conversationId, run.review);
    if (run.review) args.splice(-1, 1, "review", "--uncommitted");
    const stderr = [];
    let text = "";
    let outcome = null;
    let started = false;
    let resolveExit;
    const exited = new Promise(resolve => { resolveExit = resolve; });
    const spawning = spawnCli(api, {
      file, args, cwd: run.cwd,
      onEvent(event) {
        if (event.type === "exit") {
          resolveExit(event.code);
          return;
        }
        if (run.finished) return;
        if (event.type === "stderr" && event.line) {
          stderr.push(stripAnsi(event.line));
          if (stderr.length > 15) stderr.shift();
        } else if (event.type === "error") {
          outcome = { status: "error", error: event.message || "Codex 进程错误" };
          void run.terminateCodex?.().catch(() => {});
        }
        if (event.type !== "stdout") return;
        let data;
        try { data = JSON.parse(event.line || ""); } catch { return; }
        if (typeof data?.type !== "string") return;
        if (data.type === "thread.started" || data.type === "turn.started" || data.type.startsWith("item.")) started = true;
        // The host drains stdout before exit, including file events emitted during termination.
        if (data.type === "item.completed" && data.item?.type === "file_change" && data.item.status === "completed") {
          for (const change of data.item.changes || []) trackFile(run, change.path);
        }
        if (run.stopResult) return;
        if (data.type === "thread.started" && data.thread_id && !run.review) {
          run.session.conversationId = data.thread_id;
          run.session.replayHistory = false;
          appActions.persistSessions();
        } else if (data.type === "item.started" || data.type === "item.updated" || data.type === "item.completed") {
          const item = data.item || {};
          if (item.type === "reasoning") {
            const thoughtText = typeof item.text === "string"
              ? item.text
              : (Array.isArray(item.summary) ? item.summary.map((s) => (typeof s === "string" ? s : s?.text || "")).filter(Boolean).join("\n") : "");
            const key = item.id || "";
            if (thoughtText && !(key && run.codexThoughtIds && run.codexThoughtIds.has(key))) {
              if (key && data.type === "item.completed") {
                if (!run.codexThoughtIds) run.codexThoughtIds = new Set();
                run.codexThoughtIds.add(key);
              }
              if (data.type === "item.completed") appActions.appendAssistantThought(run, thoughtText, key);
            }
          } else if (item.type === "agent_message" && data.type === "item.completed") {
            if (appActions.hasActiveThought(run.assistant)) {
              appActions.finishThoughtTypewriter(run.assistant);
              appActions.queueRender();
            }
            const piece = item.text || "";
            text = text ? `${text}\n${piece}` : piece;
            appActions.setAssistantContent(run, text);
          } else if (["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(item.type)) {
            const info = codexToolInfo(item);
            const isFailed = data.type === "item.completed" && (item.status === "failed" || (item.exit_code != null && item.exit_code !== 0));
            addOrUpdateTool(run.assistant, item.id || info.name, {
              ...info,
              ...(item.command ? { inputSummary: clipWorkflowText(item.command, WORKFLOW_DETAIL_MAX_LEN) } : {}),
              ...(data.type === "item.completed" && item.aggregated_output ? { outputSummary: clipWorkflowText(item.aggregated_output, WORKFLOW_DETAIL_MAX_LEN) } : {}),
              ...(isFailed ? { error: clipWorkflowText(item.error || item.aggregated_output || `exit ${item.exit_code ?? "failed"}`, WORKFLOW_DETAIL_MAX_LEN) } : {}),
              status: data.type === "item.completed" ? (isFailed ? "error" : "done") : "running",
            });
            appActions.queueRender();
          }
        } else if (data.type === "turn.completed") {
          outcome = { status: "done", finalText: text, usage: normalizeUsage(data.usage) };
        } else if (data.type === "turn.failed") {
          outcome = { status: "error", error: data.error?.message || "Codex 运行失败" };
        } else if (data.type === "error") {
          outcome = { status: "error", error: data.message || "Codex 错误" };
        }
      },
    });
    run.terminateCodex = async () => (await spawning).kill();
    const handle = await spawning;
    run.handle = handle;
    if (outcome?.status === "error") {
      void handle.kill().catch(() => {});
    } else if (!run.stopResult && canRun(run)) {
      try {
        if (!run.review) await handle.write(prompt);
        if (!run.stopResult) await handle.closeStdin();
      } catch (error) {
        // A fast CLI exit can close stdin before the bridge resolves the write.
        // Prefer its drained stderr and exit result over the pipe error.
        if (!run.stopResult) {
          stderr.push(errorMessage(error));
          void handle.kill().catch(() => {});
        }
      }
    } else if (appState.disposed || run.finished || appState.activeRuns.get(run.session.id) !== run) {
      void handle.kill().catch(() => {});
    }
    const exitCode = await exited;
    run.terminateCodex = null;
    run.handle = null;
    const diagnostics = [outcome?.error, ...stderr].filter(Boolean).join("\n");
    return {
      missingThread: Boolean(conversationId) && !started && exitCode !== 0 && isMissingCodexThread(diagnostics),
      outcome: run.stopResult || (exitCode === 0 && outcome?.status === "done" ? outcome : {
        status: "error", error: outcome?.error || diagnostics || `Codex CLI 已退出（${exitCode}）`,
      }),
    };
  }

  function startCodexRun(run, session, prompt, buildReplayPrompt) {
    (async () => {
      try {
        const file = await resolveProviderExecutable(api, "codex", run.cfg.executable);
        if (run.stopResult) { finishRun(run, run.stopResult); return; }
        if (!canRun(run)) {
          if (run.stopResult) finishRun(run, run.stopResult);
          return;
        }
        const attempt = await runCodexAttempt(run, file, run.review ? "" : session.conversationId, prompt);
        if (!attempt.missingThread || run.stopResult || !canRun(run)) {
          finishRun(run, run.stopResult || attempt.outcome);
          return;
        }
        session.conversationId = "";
        session.replayHistory = true;
        session.rulesFingerprint = "";
        session.contextUsage = null;
        appActions.persistSessions();
        api.notify("Codex 旧线程已丢失，正在重放本地对话并恢复本轮");
        const replay = buildReplayPrompt();
        run.rulesFingerprint = replay.rulesFingerprint;
        const recovered = await runCodexAttempt(run, file, "", replay.prompt);
        finishRun(run, recovered.outcome);
      } catch (error) {
        finishRun(run, run.stopResult || { status: "error", error: errorMessage(error) });
      }
    })();
  }

  function startDeepSeekRun(run, session, prompt, inline) {
    const cfg = run.cfg;
    let file = (cfg.executable || "dsh").trim();
    const args = deepseekArgs(cfg, inline ? "" : session.conversationId, inline, dshCredentialOverlayPath(api));
    const cwd = run.cwd;
    const state = { text: "", stderr: [], terminal: false };
    const fail = (message) => {
      if (state.terminal) return;
      state.terminal = true;
      finishRun(run, { status: "error", error: message });
      if (run.handle) void run.handle.kill().catch(() => {});
    };
    const succeed = (text, usage) => {
      if (state.terminal) return;
      state.terminal = true;
      finishRun(run, { status: "done", finalText: text || state.text || "", usage: normalizeUsage(usage) });
      if (run.handle) void run.handle.kill().catch(() => {});
    };
    (async () => {
      try {
        file = await resolveProviderExecutable(api, "deepseek", cfg.executable);
        if (!canRun(run)) return;
        run.handle = await spawnCli(api, {
          file, args, cwd,
          onEvent: (event) => {
            if (run.finished) return;
            if (event.type === "stderr") {
              if (event.line) { state.stderr.push(stripAnsi(event.line)); if (state.stderr.length > 15) state.stderr.shift(); }
              return;
            }
            if (event.type === "error") { fail(event.message || "DeepSeek Harness 进程错误"); return; }
            if (event.type === "exit") {
              if (!state.terminal) fail(state.stderr.slice(-5).join("\n") || `DeepSeek Harness 已退出（${event.code}）`);
              return;
            }
            if (event.type !== "stdout") return;
            let data;
            try { data = JSON.parse(event.line || ""); } catch { return; }
            if (data.type === "session" && data.sessionId) {
              session.conversationId = data.sessionId;
              session.replayHistory = false;
              appActions.persistSessions();
            } else if (data.type === "thinking" || data.type === "reasoning" || data.type === "thought") {
              const thoughtText = typeof data.text === "string"
                ? data.text
                : (typeof data.content === "string" ? data.content : (typeof data.delta === "string" ? data.delta : ""));
              if (thoughtText) appActions.appendAssistantThought(run, thoughtText, data.stepId || data.id || "");
            } else if (data.type === "text" && typeof data.text === "string") {
              if (appActions.hasActiveThought(run.assistant)) {
                appActions.finishThoughtTypewriter(run.assistant);
                appActions.queueRender();
              }
              state.text += data.text;
              appActions.setAssistantContent(run, state.text);
            } else if (data.type === "tool_call") {
              if (data.callId) run.tools.set(data.callId, { name: data.tool, input: data.input });
              addOrUpdateTool(run.assistant, data.callId || uid("tool"), {
                name: data.tool || "tool",
                status: "running",
                summary: summarize(data.input || "", 160),
                ...(data.input != null ? { inputSummary: clipWorkflowText(data.input, WORKFLOW_DETAIL_MAX_LEN) } : {}),
              });
              appActions.queueRender();
            } else if (data.type === "tool_result") {
              const tool = run.tools.get(data.callId);
              if (tool && data.status === "completed") trackTool(run, tool.name, tool.input);
              run.tools.delete(data.callId);
              addOrUpdateTool(run.assistant, data.callId || "tool", {
                status: data.status === "error" ? "error" : "done",
                summary: summarize(data.result || data.error || "", 160),
                ...(data.status === "error"
                  ? { error: clipWorkflowText(data.error || data.result || "执行失败", WORKFLOW_DETAIL_MAX_LEN) }
                  : (data.result != null ? { outputSummary: clipWorkflowText(data.result, WORKFLOW_DETAIL_MAX_LEN) } : {})),
              });
              appActions.queueRender();
            } else if (data.type === "status" && data.phase === "step_end" && data.usage) {
              run.assistant.usage = normalizeUsage(data.usage) || run.assistant.usage;
            } else if (data.type === "error") {
              fail(data.message || "DeepSeek Harness 错误");
            } else if (data.type === "final") {
              if (data.sessionId) { session.conversationId = data.sessionId; session.replayHistory = false; }
              const reason = data.reason;
              if (reason && reason.kind === "error") fail((reason.error && reason.error.message) || "DeepSeek Harness 运行失败");
              else succeed(data.text || state.text, run.assistant.usage);
            }
          },
        });
        if (!canRun(run)) { void run.handle.kill().catch(() => {}); return; }
        if (!run.review) await run.handle.write(prompt);
        await run.handle.closeStdin();
      } catch (error) {
        fail(`无法启动 DeepSeek Harness（${file}）：${errorMessage(error)}。${PROVIDERS.deepseek.startupHint}`);
      }
    })();
  }

  function startRun(session, message, baseline, ctx, prompt, cfg, review, buildReplayPrompt, meta = {}) {
    const assistant = { id: uid("msg"), role: "assistant", content: "", status: "running", toolEvents: [], timelineBlocks: [], createdAt: Date.now() };
    session.messages.push(assistant);
    const run = {
      id: uid("run"), session, assistant, provider: session.provider, finished: false,
      handle: null, turn: null, cwd: ctx.cwd, scope: message.scope, cfg,
      message, baseline, review, edited: new Set(), tools: new Map(),
      rulesFingerprint: meta.rulesFingerprint || "",
      isCompactCommand: Boolean(meta.isCompactCommand),
    };
    appState.activeRuns.set(session.id, run);
    appActions.queueRender();
    if (session.provider === "antigravity") startAntigravityRun(run, session, prompt, buildReplayPrompt);
    else if (session.provider === "codex") {
      const inlineOnlyImages = Array.isArray(message.images) ? message.images.filter((img) => !img.path) : [];
      if (inlineOnlyImages.length) {
        api.notify("Codex CLI 暂不支持内联发送剪切板图片；本地路径图片已作为文件路径附带。");
      }
      startCodexRun(run, session, prompt, buildReplayPrompt);
    } else startAcpRun("deepseek", run, session, prompt, buildReplayPrompt);
  }

  function canRun(run) {
    if (appState.disposed || run.finished || appState.activeRuns.get(run.session.id) !== run) return false;
    if (scopeOf(resolveWorkspaceContext(api)) === run.scope) return true;
    stopRun(run);
    return false;
  }

  function requestCodexStop(run, result) {
    if (run.stopResult) return;
    run.stopResult = result;
    void run.terminateCodex?.().catch(error => {
      if (run.finished || appState.disposed) return;
      run.stopResult = null;
      api.notify("Codex 进程未确认停止：" + errorMessage(error));
    });
  }

  function stopRun(run) {
    if (!run) return;
    if (run.finished) {
      const typewriter = appState.streamTypewriters.get(run.assistant.id);
      if (typewriter?.pendingFinish) appActions.flushTypewriter(typewriter);
      return;
    }
    if (run.provider === "codex") {
      requestCodexStop(run, { status: "canceled", error: "已停止" });
      return;
    }
    if (run.provider === "antigravity" || run.provider === "deepseek") {
      const runtime = appState.runtimes.get(run.session.id);
      if (runtime && runtime.alive && runtime.client && !runtime.client.isClosed() && runtime.acpSessionId) {
        cancelPendingPermissions(runtime);
        void runtime.client.notify("session/cancel", { sessionId: runtime.acpSessionId });
        if (runtime.cancelTimer) clearTimeout(runtime.cancelTimer);
        runtime.cancelTimer = setTimeout(() => {
          if (!run.finished) {
            disposeRuntime(runtime);
            finishRun(run, { status: "canceled", error: "已停止" });
          }
        }, 4000);
        return;
      }
    }
    killSessionRuntime(run.session.id);
    finishRun(run, { status: "canceled", error: "已停止" });
  }

  function validateRunContext(ctx, write) {
    if (!ctx.cwd) throw new Error("请先打开文稿目录或工作区，避免在应用安装目录运行");
    if (ctx.docPath && !isPathInside(ctx.docPath, ctx.cwd) && !ctx.snapshot?.isVirtual) {
      throw new Error("当前文稿不在工作区中，请切换工作区或关闭此文稿");
    }
    if (write && [...appState.activeRuns.values()].some(run => !run.review && writable(run.provider, run.cfg) &&
      (isPathInside(run.cwd, ctx.cwd) || isPathInside(ctx.cwd, run.cwd)))) {
      throw new Error("这个工作区正在执行写入任务，请等待完成后再发送");
    }
  }

  function validateRunDocument(ctx) {
    const current = resolveWorkspaceContext(api);
    if (current.snapshot?.selection?.from !== ctx.snapshot?.selection?.from ||
        current.snapshot?.selection?.to !== ctx.snapshot?.selection?.to || current.snapshot?.docId !== ctx.snapshot?.docId || current.snapshot?.markdown !== ctx.snapshot?.markdown) {
      throw new Error("文稿已切换或改动，请核对后重新发送");
    }
  }

  async function prepareRunBaseline(ctx, write, valid, capture = write) {
    if (write && ctx.snapshot?.dirty && ctx.docPath && !ctx.snapshot.isVirtual) {
      const tab = api.workspace.getOpenTabs().find(t => t.id === ctx.snapshot.docId);
      const disk = await api.workspace.readFile(ctx.docPath);
      if (!valid()) return null;
      if (!tab || disk !== tab.savedContent || resolveWorkspaceContext(api).snapshot?.docId !== tab.id) {
        throw new Error("文稿已变化，请先核对并保存当前文稿");
      }
      await api.workspace.saveActiveDoc();
      if (!valid()) return null;
      if (await api.workspace.readFile(ctx.docPath) !== ctx.snapshot.markdown) {
        throw new Error("当前文稿未保存成功，已停止发送");
      }
    }
    if (!valid()) return null;
    let baseline = null;
    if (capture) {
      try { baseline = await readSnapshot(api, ctx.cwd); }
      catch (error) {
        if (!valid()) return null;
        if (!await confirmModal(api, {
          title: "文件检查点不可用",
          message: "无法创建完整的文件检查点：" + errorMessage(error) + "\n本轮只能撤回对话，仍要发送吗？",
          confirmLabel: "仍要发送",
        })) return null;
      }
    }
    if (!valid()) return null;
    return { baseline };
  }

  async function previousContinuationChanges(session, userMsg, ctx, scope) {
    if (userMsg.checkpoint === "empty") return [];
    if (userMsg.checkpoint !== "ready") throw new Error("此前的文件检查点不可用");
    const cp = await api.storage.get(checkpointStorageKey(session.id, userMsg.id));
    if (!cp || cp.version !== 2 || cp.scope !== scope || normalizedPath(cp.root) !== normalizedPath(ctx.cwd) ||
        cp.sessionId !== session.id || cp.messageId !== userMsg.id || !Array.isArray(cp.changes) || !cp.changes.length) {
      throw new Error("此前的文件检查点缺失或不匹配");
    }
    const paths = new Set();
    for (const item of cp.changes) {
      const key = normalizedPath(item?.path);
      if (!item || !isPathInside(item.path, ctx.cwd) || paths.has(key) ||
          ![item.before, item.after].every(value => value === null || typeof value === "string")) {
        throw new Error("此前的文件检查点内容无效");
      }
      paths.add(key);
    }
    return cp.changes;
  }

  async function handleSend(retry = null, retryContexts = null, retryFiles = null, retryImages = null) {
    if (!appState.ready || appState.disposed || appState.checkpointBusy || appState.rewindInFlight || appState.tutorMutationBusy) return false;
    appState.stickToBottom = true;
    let session = appActions.ensureSession();
    if (!session) {
      api.notify(appActions.isTutorMode() ? "请先进入学习项目并选择学习路径" : "请先打开工作区");
      return false;
    }
    const rawValue = retry != null ? retry : appActions.getComposerText().trim();
    let attachedContexts = retry != null ? normalizeChatContexts(retryContexts) : normalizeChatContexts(appActions.currentComposerContexts(session));
    let attachedImages = retry != null ? normalizeChatImages(retryImages) : normalizeChatImages(appActions.currentComposerImages(session));
    let attachedFiles = retry != null ? normalizeChatFiles(retryFiles) : normalizeChatFiles(appActions.currentComposerFiles(session));
    let attachmentSignature = JSON.stringify(attachedContexts.map((context) => [context.id, context.text]));
    const fallbackMediaPrompt = attachedImages.length && attachedFiles.length
      ? "请查看并分析附带的图片和文件。"
      : attachedImages.length
        ? "请查看并分析附带的图片。"
        : attachedFiles.length
          ? "请查看并分析附带的文件。"
          : "";
    const value = rawValue || fallbackMediaPrompt;
    if (retry == null && rawValue === "/stop") {
      appActions.closeSuggestions();
      appActions.clearComposer();
      if (appState.activeRuns.has(session.id)) stopRun(appState.activeRuns.get(session.id));
      else api.notify("当前没有运行中的任务");
      appActions.updateComposerState();
      return false;
    }
    const uiLocalMatch = retry == null && rawValue.match(/^\/([\p{L}\p{N}_.-]+)$/u);
    const uiLocalName = uiLocalMatch ? uiLocalMatch[1].toLowerCase() : "";
    const isUiLocalCommand = Boolean(
      uiLocalName &&
      ["help", "skills", "status", "new", "resume", "permissions", "settings", "model"].includes(uiLocalName)
    );
    if ((!rawValue && !attachedImages.length && !attachedFiles.length) || (!isUiLocalCommand && appState.activeRuns.has(session.id))) return false;
    const ctx = resolveWorkspaceContext(api);
    const scope = scopeOf(ctx);
    const provider = session.provider;
    const tutorSession = appActions.isTutorSession(session);
    const tutorProjectForSession = tutorSession ? appActions.currentTutorProject(session) : null;
    if (tutorSession) {
      if (!appActions.isTutorMode()) {
        api.notify("请切换回学习模式后继续该项目");
        return false;
      }
      if (!tutorProjectForSession) {
        api.notify("未找到当前学习项目，请重新进入学习模式");
        return false;
      }
      if (tutorProjectForSession.scope !== scope) {
        api.notify("请回到该项目所属的工作区后再继续学习");
        return false;
      }
    }
    const baseCfg = { ...appState.settings.providers[provider] };
    const cfg = tutorSession ? tutorRuntimeConfig(provider, baseCfg) : baseCfg;
    const expectedCfg = () => tutorSession
      ? tutorRuntimeConfig(provider, appState.settings.providers[provider])
      : appState.settings.providers[provider];
    const revision = ++appState.sendRevision;
    if (!isUiLocalCommand) {
      appState.checkpointBusy = true;
      appActions.updateComposerState();
    }
    const valid = () => !appState.disposed && revision === appState.sendRevision && session === appActions.activeSession()
      && provider === session.provider && scopeOf(resolveWorkspaceContext(api)) === scope
      && JSON.stringify(cfg) === JSON.stringify(expectedCfg())
      && (!tutorSession || appActions.currentTutorProject(session) === tutorProjectForSession)
      && (retry != null || appActions.getComposerText().trim() === rawValue)
      && (retry != null || JSON.stringify(appActions.currentComposerContexts(session).map((context) => [context.id, context.text])) === attachmentSignature);
    try {
      const command = await appActions.prepareCommand(value, provider, ctx);
      if (!command || !valid()) return false;
      const write = !command.review && writable(provider, cfg);
      validateRunContext(ctx, write);
      if (tutorSession && tutorProjectForSession && session.tutor?.role === "onboarding") {
        appState.tutorDismissedProposals.delete(tutorProjectForSession.id);
      }
      if (!tutorSession && session.messages.length && session.scope !== scope) {
        const droppedContexts = attachedContexts.length > 0;
        session = appActions.createSession({ provider, persist: false });
        attachedContexts = [];
        attachmentSignature = "[]";
        api.notify(droppedContexts
          ? "工作区已变化，已开启独立会话，原工作区的选区上下文未发送"
          : "工作区已变化，已开启独立会话，旧历史仍保留在近期会话中");
      }
      const prepared = await prepareRunBaseline(ctx, write, valid);
      if (!prepared || !valid()) return false;
      validateRunDocument(ctx);
      const { baseline } = prepared;
      const shouldAutoName = session.title === "新会话" && !session.titleManuallyRenamed;
      const applySelection = ctx.snapshot?.selection?.text?.trim()
        ? buildChatContextAttachment(ctx.snapshot)
        : undefined;
      if (applySelection?.chars > MAX_PROMPT_SELECTION_CHARS) applySelection.truncated = true;
      const message = { id: uid("msg"), role: "user", content: rawValue, contexts: attachedContexts.map((context) => ({ ...context })), images: attachedImages.map((img) => ({ ...img })), files: attachedFiles.map((file) => ({ ...file })), status: "done", createdAt: Date.now(),
        scope, checkpoint: write ? "unavailable" : "empty",
        applySelection, applyDocument: normalizeApplyDocument(ctx.snapshot) };
      const binding = JSON.stringify([provider, cfg, scope]);
      if (session.conversationId && session.binding !== binding) {
        killSessionRuntime(session.id);
        session.conversationId = "";
        session.rulesFingerprint = "";
        session.contextUsage = null;
        session.replayHistory = session.messages.length > 0 && session.scope === scope;
      }
      session.scope = scope;
      session.boundCwd = ctx.cwd;
      session.binding = binding;
      const isCompactCommand = /(?:^|\s)\/compact(?=\s|$)/i.test(String(command.prefix || ""));
      const promptSession = { ...session, messages: [...session.messages, message] };
      const promptMeta = tutorSession
        ? buildTutorPromptWithMeta(
            tutorProjectForSession,
            promptSession,
            command.text,
            command.prefix,
            { forceFullRules: isCompactCommand },
          )
        : buildChatPromptWithMeta(
            api,
            promptSession,
            command.text,
            command.prefix,
            attachedContexts,
            attachedFiles,
            attachedImages,
            { forceFullRules: isCompactCommand },
          );
      const prompt = promptMeta.prompt;
      const buildReplayPrompt = () => tutorSession
        ? buildTutorPromptWithMeta(
            tutorProjectForSession,
            { ...session, replayHistory: true, messages: [...session.messages] },
            command.text,
            command.prefix,
            { forceFullRules: true },
          )
        : buildChatPromptWithMeta(
            api,
            { ...session, replayHistory: true, messages: [...session.messages] },
            command.text,
            command.prefix,
            attachedContexts,
            attachedFiles,
            attachedImages,
            { forceFullRules: true },
          );
      if (retry == null) {
        appState.composerContexts.delete(session.id);
        appState.composerImages.delete(session.id);
        appState.composerFiles.delete(session.id);
        appActions.clearComposer();
        appActions.renderComposerContexts();
        appActions.renderComposerImages();
      }
      appActions.closeSuggestions();
      if (shouldAutoName) {
        session.title = fallbackSessionTitle(value);
        session.titleStatus = command.review ? "" : "pending";
      }
      session.messages.push(message);
      session.updatedAt = Date.now();
      startRun(session, message, baseline, ctx, prompt, cfg, command.review, buildReplayPrompt, {
        rulesFingerprint: promptMeta.rulesFingerprint,
        isCompactCommand,
      });
      appActions.persistSessions();
      if (shouldAutoName && !command.review) void generateSmartTitle(session.id, { content: value });
      return true;
    } catch (error) {
      if (!appState.disposed) api.notify(errorMessage(error));
      return false;
    } finally {
      if (!isUiLocalCommand) appState.checkpointBusy = false;
      if (!appState.disposed) { appActions.updateComposerState(); appActions.queueRender(); }
    }
  }

  async function retryMessage(messageId) {
    const session = appActions.activeSession();
    if (!session || appState.checkpointBusy || appState.rewindInFlight || appState.activeRuns.has(session.id)) return;
    const failed = session.messages.at(-1), user = session.messages.at(-2);
    if (failed?.id !== messageId || failed.status !== "error" || user?.role !== "user") return;
    if (user.scope !== scopeOf(resolveWorkspaceContext(api))) return api.notify("请在原工作区重试");
    if (user.checkpoint !== "empty" || user.untracked || failed.toolEvents?.length) {
      if (!await confirmModal(api, {
        title: "重试确认",
        message: "上次运行可能已经修改文件。请先核对当前文稿，仍要作为新一轮重试吗？",
        confirmLabel: "继续重试",
      })) return;
    }
    if (appState.disposed || session !== appActions.activeSession() || session.messages.at(-1) !== failed ||
        appState.activeRuns.has(session.id) || user.scope !== scopeOf(resolveWorkspaceContext(api))) return;
    killSessionRuntime(session.id);
    session.conversationId = "";
    session.rulesFingerprint = "";
    session.contextUsage = null;
    session.replayHistory = true;
    void handleSend(user.content || "", user.contexts || [], user.files || [], user.images || []);
  }

  function titleSourceForSession(session) {
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const firstUser = messages.find((message) => message.role === "user" && message.content);
    const lastUser = [...messages].reverse().find((message) => message.role === "user" && message.content);
    const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    const parts = [];
    if (firstUser) parts.push(`用户最初的请求：${firstUser.content}`);
    if (lastUser && lastUser !== firstUser) parts.push(`用户最近的请求：${lastUser.content}`);
    if (lastAssistant) parts.push(`Columbia 最近的回复：${lastAssistant.content}`);
    return parts.join("\n\n");
  }

  async function generateSmartTitle(sessionId, options = {}) {
    const { content = "", regenerate = false, apply = true } = options;
    const session = appState.sessions.find((item) => item.id === sessionId);
    if (!session) return "";
    const previous = appState.titleJobs.get(sessionId);
    const token = { cancel: null, cancelled: false };
    appState.titleJobs.set(sessionId, token);
    if (previous) {
      previous.cancelled = true;
      try { if (previous.cancel) previous.cancel(); } catch {}
    }
    if (apply && !regenerate) {
      session.titleStatus = "pending";
      appActions.persistSessions();
      if (appState.activeSessionId === sessionId) appActions.renderTopControls();
    }
    try {
      const source = content || titleSourceForSession(session);
      if (!source.trim()) throw new Error("empty title source");
      const provider = session.provider;
      const context = resolveWorkspaceContext(api);
      if (session.messages.length && session.scope !== scopeOf(context)) throw new Error("请在原工作区命名");
      const cwd = context.cwd;
      if (!cwd) throw new Error("请先打开工作区");
      const raw = await runOneShotTask(
        api,
        provider,
        cwd,
        buildTitlePrompt(source, { regenerate }),
        null,
        (cancel) => {
          token.cancel = cancel;
          if (token.cancelled && cancel) { try { cancel(); } catch {} }
        }
      );
      if (token.cancelled || appState.titleJobs.get(sessionId) !== token) return "";
      const title = sanitizeGeneratedTitle(raw);
      if (!title) throw new Error("invalid generated title");
      const target = appState.sessions.find((item) => item.id === sessionId);
      if (!target) return "";
      if (apply) {
        if (target.titleManuallyRenamed && !regenerate) {
          if (target.titleStatus === "pending") target.titleStatus = "failed";
          appActions.persistSessions();
          if (appState.activeSessionId === sessionId) appActions.renderTopControls();
          return "";
        }
        target.title = title;
        target.titleStatus = "success";
        appActions.persistSessions();
        if (appState.activeSessionId === sessionId) appActions.renderTopControls();
        return title;
      }
      return title;
    } catch {
      const target = appState.sessions.find((item) => item.id === sessionId);
      if (apply && !regenerate && target && appState.titleJobs.get(sessionId) === token) {
        target.titleStatus = "failed";
        appActions.persistSessions();
        if (appState.activeSessionId === sessionId) appActions.renderTopControls();
      }
      return "";
    } finally {
      if (appState.titleJobs.get(sessionId) === token) appState.titleJobs.delete(sessionId);
    }
  }

  async function rewindMessage(messageId) {
    if (!appState.ready || appState.disposed || appState.rewindInFlight || appState.checkpointBusy) return;
    if (appState.activeRuns.size) return api.notify("请先停止正在运行的任务，等待检查点保存完成");
    const session = appActions.activeSession();
    const index = session?.messages.findIndex(item => item.id === messageId && item.role === "user");
    if (!session || index < 0) return;
    appState.rewindInFlight = true;
    appActions.updateComposerState();
    const removed = session.messages.slice(index);
    try {
      const plan = await planRewind(api, session, removed);
      if (appState.disposed || session !== appActions.activeSession()) return;
      const choice = await chooseRewind(api, plan, removed.filter(m => m.role === "user").length);
      if (appState.disposed || choice === "cancel" || session !== appActions.activeSession() || !appState.sessions.includes(session)) return;
      let backup = "";
      if (choice === "both") {
        if (!plan.changes || plan.scope !== scopeOf(resolveWorkspaceContext(api))) throw new Error("工作区已变更");
        backup = await api.workspace.restoreFiles({ root: plan.root, changes: plan.changes });
      }
      killSessionRuntime(session.id);
      const job = appState.titleJobs.get(session.id);
      if (job) { job.cancelled = true; job.cancel?.(); appState.titleJobs.delete(session.id); }
      const saved = { ...session };
      session.messages = session.messages.slice(0, index);
      session.conversationId = "";
      session.boundCwd = "";
      session.binding = "";
      session.rulesFingerprint = "";
      session.contextUsage = null;
      session.replayHistory = session.messages.length > 0;
      if (!session.messages.length) {
        session.title = "新会话";
        session.titleManuallyRenamed = false;
        session.titleStatus = "";
      }
      session.updatedAt = Date.now();
      if (!await appActions.persistSessions()) {
        Object.assign(session, saved);
        if (backup) api.notify("文稿已恢复，对话未保存。操作前备份：" + backup);
        return;
      }
      appActions.setComposerText([removed[0].content, appActions.getComposerText()].filter(Boolean).join("\n\n"));
      appActions.placeCaretAtEnd(inputEl);
      inputEl.focus();
      api.notify(backup ? "已恢复文件并撤回对话。操作前备份：" + backup : "已仅撤回对话，文件未改动");
      await clearCheckpoints(api, session.id, removed);
    } catch (error) {
      api.notify("撤回中止，已保留对话和检查点：" + errorMessage(error));
    } finally {
      appState.rewindInFlight = false;
      if (!appState.disposed) { appActions.updateComposerState(); appActions.queueRender(); }
    }
  }

  function killSessionRuntime(sessionId) {
    const runtime = appState.runtimes.get(sessionId);
    if (runtime) disposeRuntime(runtime);
    const run = appState.activeRuns.get(sessionId);
    if (run) {
      if (run.handle) void run.handle.kill().catch(() => {});
    }
  }

  const getQuestionList = (messageId) => {
    const session = appActions.activeSession();
    const message = session && session.messages.find((item) => item.id === messageId);
    if (!message) return [];
    if (Array.isArray(message.questions) && message.questions.length > 0) return message.questions;
    return extractColumbiaQuestions(message.content).questions;
  };

  const respondPermission = async (messageId, permId, optionId) => {
    const session = appActions.activeSession();
    const runtime = session ? appState.runtimes.get(session.id) : null;
    if (!runtime || !runtime.alive || !runtime.client || runtime.client.isClosed() || runtime.turn?.run.finished) return;
    const key = String(permId || "");
    const entry = runtime.pendingPermissions.get(key);
    if (!entry || entry.responding || entry.assistant.id !== messageId ||
        runtime.turn?.run.assistant !== entry.assistant) return;
    if (optionId !== "" && (typeof optionId !== "string" || !entry.options.some((option) => option.optionId === optionId))) return;
    entry.responding = true;
    appActions.queueRender();
    const outcome = optionId === ""
      ? { outcome: "cancelled" }
      : { outcome: "selected", optionId };
    const sent = await runtime.client.respond(entry.id, { outcome });
    // Cancellation, process exit or a new turn may have cleared this entry
    // while the response was being written.
    if (runtime.pendingPermissions.get(key) !== entry) return;
    if (sent) {
      runtime.pendingPermissions.delete(key);
    } else {
      entry.responding = false;
      api.notify("权限答复发送失败，请重试或停止任务");
    }
    appActions.queueRender();
  };

  const ensureQuestionState = (messageId, qIndex) => {
    if (!appState.questionDrafts[messageId]) appState.questionDrafts[messageId] = Object.create(null);
    if (!appState.questionDrafts[messageId][qIndex]) appState.questionDrafts[messageId][qIndex] = { selected: [], other: "" };
    return appState.questionDrafts[messageId][qIndex];
  };

  const hasQuestionAnswer = (messageId) => {
    const questions = getQuestionList(messageId);
    const state = appState.questionDrafts[messageId] || {};
    return questions.some((_, qIdx) => {
      const qState = state[qIdx];
      return Boolean(qState && ((qState.selected && qState.selected.length) || String(qState.other || "").trim()));
    });
  };

  const toggleQuestionOption = (messageId, qIndex, oIndex, multi) => {
    const qState = ensureQuestionState(messageId, qIndex);
    if (multi) {
      const set = new Set(qState.selected || []);
      if (set.has(oIndex)) set.delete(oIndex);
      else set.add(oIndex);
      qState.selected = [...set].sort((a, b) => a - b);
    } else {
      qState.selected = (qState.selected && qState.selected[0] === oIndex) ? [] : [oIndex];
    }
    appActions.renderMessages();
  };

  const setQuestionOther = (messageId, qIndex, value) => {
    const qState = ensureQuestionState(messageId, qIndex);
    qState.other = String(value || "");
  };

  const submitQuestions = async (messageId) => {
    const session = appActions.activeSession();
    if (!appState.ready || appState.disposed || appState.checkpointBusy || appState.rewindInFlight || !session || appState.activeRuns.has(session.id)) return;
    const message = session.messages.find((item) => item.id === messageId);
    const questions = getQuestionList(messageId);
    if (!message || message !== session.messages.at(-1) || message.status === "running" || !questions.length) return;
    const state = appState.questionDrafts[messageId] || {};
    const lines = [];
    const answers = [];
    questions.forEach((item, qIdx) => {
      const qState = state[qIdx] || {};
      const selected = Array.isArray(qState.selected) ? [...qState.selected] : [];
      const other = String(qState.other || "").trim();
      answers.push({ selected, other });
      const picked = selected.map((idx) => item.options[idx]).filter(Boolean);
      if (other) picked.push(other);
      if (!picked.length) return;
      const prefix = questions.length > 1 ? `${qIdx + 1}. ` : "";
      lines.push(`${prefix}${item.question}：${picked.join("、")}`);
    });
    if (!lines.length) return;
    const savedDraft = appState.questionDrafts[messageId];
    const answerText = lines.join("\n");
    const hasNative = Array.isArray(message.questions) && message.questions.length > 0;
    let useNativeQuestionContinuation = session.provider === "antigravity" && hasNative;
    if (useNativeQuestionContinuation && appActions.isTutorSession(session)) {
      const ctx = resolveWorkspaceContext(api);
      const cfg = tutorRuntimeConfig("antigravity", { ...appState.settings.providers.antigravity });
      const binding = JSON.stringify(["antigravity", cfg, scopeOf(ctx)]);
      if (!session.conversationId || session.binding !== binding) {
        useNativeQuestionContinuation = false;
      }
    }
    if (useNativeQuestionContinuation) {
      const ctx = resolveWorkspaceContext(api);
      const scope = scopeOf(ctx);
      const tutorSession = appActions.isTutorSession(session);
      const tutorProjectForSession = tutorSession ? appActions.currentTutorProject(session) : null;
      if (tutorSession && (!appActions.isTutorMode() || !tutorProjectForSession)) {
        api.notify("请重新进入学习模式后再继续回答");
        return;
      }
      if (tutorSession && tutorProjectForSession.scope !== scope) {
        api.notify("请回到该项目所属的工作区后再继续学习");
        return;
      }
      const baseCfg = { ...appState.settings.providers.antigravity };
      const cfg = tutorSession ? tutorRuntimeConfig("antigravity", baseCfg) : baseCfg;
      const expectedCfg = () => tutorSession
        ? tutorRuntimeConfig("antigravity", appState.settings.providers.antigravity)
        : appState.settings.providers.antigravity;
      const write = writable("antigravity", cfg);
      const userMsg = [...session.messages].reverse().find((item) => item.role === "user");
      const binding = JSON.stringify(["antigravity", cfg, scope]);
      const revision = ++appState.sendRevision;
      const draftSignature = JSON.stringify(state);
      const valid = () => !appState.disposed && revision === appState.sendRevision && session === appActions.activeSession()
        && session.provider === "antigravity" && scopeOf(resolveWorkspaceContext(api)) === scope
        && JSON.stringify(cfg) === JSON.stringify(expectedCfg())
        && (!tutorSession || appActions.currentTutorProject(session) === tutorProjectForSession)
        && message === session.messages.at(-1) && Boolean(message.questions?.length)
        && !appState.activeRuns.has(session.id)
        && JSON.stringify(appState.questionDrafts[messageId] || {}) === draftSignature;
      appState.checkpointBusy = true;
      appActions.updateComposerState();
      try {
        validateRunContext(ctx, write);
        if (!userMsg || session.scope !== scope || userMsg.scope !== scope ||
            (session.boundCwd && normalizedPath(session.boundCwd) !== normalizedPath(ctx.cwd))) {
          throw new Error("请返回原工作区后再继续回答");
        }
        if (session.binding && session.binding !== binding) {
          throw new Error("会话的运行设置已变化，请恢复原设置后再继续回答");
        }

        let previousCheckpointChanges = null;
        if (write) {
          try { previousCheckpointChanges = await previousContinuationChanges(session, userMsg, ctx, scope); }
          catch (error) {
            if (!valid()) return;
            if (!await confirmModal(api, {
              title: "文件检查点不可用",
              message: errorMessage(error) + "\n本轮只能撤回对话，仍要继续回答吗？",
              confirmLabel: "仍要继续",
            })) return;
          }
        }
        if (!valid()) return;
        const prepared = await prepareRunBaseline(ctx, write, valid, write && previousCheckpointChanges !== null);
        if (!prepared || !valid()) return;
        validateRunDocument(ctx);
        // Do not mark an incomplete earlier phase as a fully restorable turn.
        const baseline = write && previousCheckpointChanges === null ? null : prepared.baseline;
        if (write) {
          const previousStatus = userMsg.checkpoint;
          userMsg.checkpoint = "unavailable";
          // Persist the invalidation before allowing another write phase, so
          // interruption cannot leave a stale earlier checkpoint advertised.
          if (!await appActions.persistSessions() || !valid()) {
            userMsg.checkpoint = previousStatus;
            await appActions.persistSessions();
            return;
          }
          try { validateRunDocument(ctx); }
          catch (error) {
            userMsg.checkpoint = previousStatus;
            await appActions.persistSessions();
            throw error;
          }
        }
        delete appState.questionDrafts[messageId];
        // Same-turn inline continuation: keep the answered card inside this
        // assistant message without spawning a new user chat bubble.
        const rounds = Array.isArray(message.questionRounds) ? [...message.questionRounds] : [];
        const toolCallId = message.questionsToolCallId ? String(message.questionsToolCallId) : "";
        rounds.push({
          questions: message.questions,
          answers,
          ...(toolCallId ? { toolCallIds: [toolCallId] } : {}),
        });
        message.questionRounds = rounds;
        if (Array.isArray(message.timelineBlocks)) {
          appendTimelineQuestion(message, message.questions, answers, toolCallId ? [toolCallId] : []);
          appendTimelineWaitingThought(message);
        }
        delete message.questions;
        delete message.questionsToolCallId;
        delete message.questionAnswers;
        const oldTw = appState.streamTypewriters.get(message.id);
        if (oldTw) {
          if (oldTw.raf != null) cancelAnimationFrame(oldTw.raf);
          oldTw.done = true;
          appState.streamTypewriters.delete(message.id);
        }
        message.status = "running";
        message.error = "";
        const run = {
          id: uid("run"), session, assistant: message, provider: "antigravity", finished: false,
          handle: null, turn: null, cwd: ctx.cwd, scope, cfg,
          message: userMsg, baseline, previousCheckpointChanges, review: false, edited: new Set(), tools: new Map(),
        };
        session.binding = binding;
        session.boundCwd = ctx.cwd;
        appState.activeRuns.set(session.id, run);
        session.updatedAt = Date.now();
        appActions.persistSessions();
        appActions.queueRender();
        const buildReplayPrompt = () => tutorSession
          ? buildTutorPromptWithMeta(
              tutorProjectForSession,
              { ...session, replayHistory: true, messages: [...session.messages] },
              answerText,
              "",
              { forceFullRules: true },
            )
          : buildChatPromptWithMeta(
              api,
              { ...session, replayHistory: true, messages: [...session.messages] },
              answerText,
              "",
              [],
              [],
              [],
              { forceFullRules: true },
            );
        startAntigravityRun(run, session, answerText, buildReplayPrompt, { isQuestionContinuation: true });
      } catch (error) {
        if (!appState.disposed) api.notify(errorMessage(error));
      } finally {
        appState.checkpointBusy = false;
        if (!appState.disposed) { appActions.updateComposerState(); appActions.queueRender(); }
      }
      return;
    }
    delete appState.questionDrafts[messageId];
    message.questionAnswers = answers;
    appActions.persistSessions();
    void handleSend(answerText).then((started) => {
      if (started || appState.disposed) return;
      if (message.questionAnswers === answers) delete message.questionAnswers;
      if (savedDraft) appState.questionDrafts[messageId] = savedDraft;
      appActions.persistSessions();
      appActions.queueRender();
    });
  };

  const applyExampleToEditor = async (messageId, btnEl, rawText, replaceLines, original) => {
    const session = appActions.activeSession();
    if (!session) return;
    const msgIdx = session.messages.findIndex((item) => item.id === messageId);
    if (msgIdx < 0) return;
    let priorUser = null;
    for (let i = msgIdx - 1; i >= 0; i--) {
      if (session.messages[i].role === "user") {
        priorUser = session.messages[i];
        break;
      }
    }
    const attachedContexts = priorUser?.contexts || [];
    const attachedSelections = attachedContexts.filter((c) => c.kind === "selection");
    const attachedFiles = attachedContexts.filter((c) => c.kind === "file");
    const applyDocument = original && attachedFiles.length === 1 ? attachedFiles[0] : priorUser?.applyDocument;
    const implicitSelection = priorUser?.applySelection;
    const priorContexts = attachedSelections.length ? attachedSelections :
      implicitSelection && (!original || !applyDocument?.path || matchesDocPath(implicitSelection.path, applyDocument.path))
        ? [implicitSelection] : [];
    const paths = [...new Map(priorContexts.filter((c) => c.path && !c.isVirtual)
      .map((c) => [normalizedPath(c.path), c.path])).values()];
    const targetPath = paths.length === 1 && priorContexts.every((c) => c.path && !c.isVirtual) ? paths[0] :
      original && !priorContexts.length ? applyDocument?.path : "";
    const folders = () => JSON.stringify((api.workspace?.getFolders?.() || []).map(normalizedPath).sort());
    const initialFolders = folders();
    const attempt = ++applyAttempt;
    const snapshot = await appActions.resolveSnapshotForPath(targetPath);
    if (appState.disposed || attempt !== applyAttempt || appActions.activeSession() !== session || folders() !== initialFolders) return;
    if (!snapshot && targetPath) {
      api.notify("无法打开示例对应的文档，请先打开原文档");
      return;
    }
    const exampleKey = String(btnEl?.dataset?.exampleApply ?? "");
    const assistantMsg = session.messages[msgIdx];
    const hintText = assistantMsg ? String(assistantMsg.content || "") : "";
    const resolved = resolveExampleApplyTarget(snapshot, priorContexts, rawText, hintText, replaceLines, original, applyDocument);
    if (!resolved.ok) {
      api.notify(resolved.reason);
      return;
    }
    if (!api.editor || typeof api.editor.startReview !== "function") {
      api.notify("当前宿主版本不支持编辑器内嵌审查");
      return;
    }
    const nextProposed = typeof resolved.proposed === "string" ? resolved.proposed : rawText;
    const diffHtml = renderDiff(resolved.expectedText, nextProposed, { startLine: resolved.startLine });
    const res = api.editor.startReview({
      docId: snapshot.docId,
      from: resolved.from,
      to: resolved.to,
      expectedText: resolved.expectedText,
      proposed: nextProposed,
      label: "Columbia",
      diffHtml,
      onDecision: (accepted) => {
        if (accepted === true) {
          if (exampleKey) {
            if (!appState.acceptedExamplesByMessage.has(messageId)) appState.acceptedExamplesByMessage.set(messageId, new Set());
            appState.acceptedExamplesByMessage.get(messageId).add(exampleKey);
          }
          if (btnEl && btnEl.isConnected) {
            btnEl.classList.add("is-applied");
            btnEl.textContent = "已应用";
            setElementTitle(btnEl, "已应用到编辑器");
          } else {
            appActions.queueRender();
          }
        }
      },
    });
    if (!res || res.started === false) {
      api.notify((res && res.reason) || "未能打开改写审查");
    }
  };
  return {
    makeTurn,
    finishRun,
    finalizeRun,
    cancelPendingPermissions,
    disposeRuntime,
    cacheAcpModels,
    handleAcpNotification,
    handleAcpRequest,
    ensureAcpRuntime,
    startAcpRun,
    startAntigravityRun,
    runCodexAttempt,
    startCodexRun,
    startDeepSeekRun,
    startRun,
    canRun,
    requestCodexStop,
    stopRun,
    validateRunContext,
    validateRunDocument,
    prepareRunBaseline,
    previousContinuationChanges,
    handleSend,
    retryMessage,
    titleSourceForSession,
    generateSmartTitle,
    rewindMessage,
    killSessionRuntime,
    getQuestionList,
    respondPermission,
    ensureQuestionState,
    hasQuestionAnswer,
    toggleQuestionOption,
    setQuestionOther,
    submitQuestions,
    applyExampleToEditor,
  };
}
