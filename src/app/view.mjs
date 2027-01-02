import {
  agyModelSetsEffort,
  createAcpClient,
  dshAcpArgs,
  dshCredentialOverlayPath,
  flattenAcpSelectOptions,
  stripAcpQuestionEcho,
} from "../acp.mjs";
import { extractColumbiaApplyRequests } from "../apply.mjs";
import { chooseProviderSwitch, clearCheckpoints } from "../checkpoint.mjs";
import { spawnCli } from "../cli.mjs";
import { ICON_COLUMBIA_LOGO, ICON_COPY, ICON_REWIND, PROVIDERS } from "../constants.mjs";
import {
  closeFloatingDropdown,
  escapeHtml,
  getOwnerDoc,
  getOwnerWin,
  openFloatingDropdown,
  setElementTitle,
} from "../dom.mjs";
import { renderMarkdown } from "../markdown.mjs";
import { extractColumbiaQuestions, renderPermissionCardHtml, renderQuestionCardsHtml } from "../questions.mjs";
import {
  contextChipHtml,
  normalizeChatContexts,
  normalizeChatFiles,
  normalizeChatImages,
  welcomeGreeting,
} from "../session.mjs";
import { providerLabel, savePluginSettings } from "../settings.mjs";
import { runtimeStore } from "../state.mjs";
import { renderTimelineBlocksHtml } from "../timeline.mjs";
import { normalizeTutorSessionMeta } from "../tutor/model.mjs";
import { stripTutorPlanFences } from "../tutor/plan.mjs";
import {
  contextRingColor,
  formatUsage,
  formatUsageCount,
  normalizeContextUsage,
  summarizeSessionUsage,
} from "../usage.mjs";
import {
  basenameOf,
  errorMessage,
  formatAbsoluteTime,
  formatRelativeTime,
  formatTime,
  stripAnsi,
  uid,
} from "../utils.mjs";
import { normalizeWorkflowSteps, renderWorkflowHtml } from "../workflow.mjs";
import { findProviderExecutable, resolveWorkspaceContext, scopeOf, writable } from "../workspace.mjs";
import {
  AG_MODE_OPTIONS,
  APPROVAL_OPTIONS,
  DSH_EFFORT_OPTIONS,
  EFFORT_OPTIONS,
  optionLabel,
  PERMISSION_OPTIONS,
  PROVIDER_OPTIONS,
} from "./domScaffold.mjs";

export function createViewController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    root,
    providerTrigger,
    providerTriggerLabel,
    modelPicker,
    modelToggleBtn,
    modelLabel,
    modelMenu,
    modelOptionsEl,
    modelCustomInput,
    modelStatusEl,
    dshNote,
    effortTrigger,
    effortTriggerLabel,
    permissionTrigger,
    permissionTriggerLabel,
    approvalTrigger,
    approvalTriggerLabel,
    sandboxBtn,
    recentTrigger,
    renameBtn,
    newSessionBtn,
    tutorPaneEl,
    tutorReadonlyNote,
    modeButtons,
    messagesEl,
    contextEl,
    contextUsageBtn,
    topChromeEl,
    sendBtn,
  } = ctx.dom;

  let boundModelDoc = null;
  let boundModelWin = null;
  let modelMenuResizeObserver = null;
  let modelMenuResizeWindow = null;

  function activeSession() {
    return appState.sessions.find((item) => item.id === appState.activeSessionId) || null;
  }

  function persistSettings() {
    return savePluginSettings(api, appState.settings);
  }

  function persistSessions() {
    const snapshot = appState.sessions.map((session) => ({
      ...session,
      messages: session.messages.map((message) => {
        const copy = { ...message };
        delete copy.thoughtStartedAt;
        delete copy.workflowStartedAt;
        return copy;
      }),
    }));
    if (!appState.ready || appState.disposed) return Promise.resolve(false);
    let payload;
    try { payload = structuredClone(snapshot); }
    catch (error) {
      api.notify("会话序列化失败：" + errorMessage(error));
      return Promise.resolve(false);
    }
    runtimeStore.sessionWrites = runtimeStore.sessionWrites.then(() => api.storage.set("sessions", payload)).then(() => true, error => {
      api.notify("会话未能保存，请重试：" + errorMessage(error));
      return false;
    });
    return runtimeStore.sessionWrites;
  }

  function createSession(options = {}) {
    const provider = PROVIDERS[options.provider] ? options.provider : (PROVIDERS[appState.settings.provider] ? appState.settings.provider : "antigravity");
    const tutor = normalizeTutorSessionMeta(options.tutor);
    const session = {
      id: typeof options.id === "string" && options.id ? options.id : uid("session"),
      title: typeof options.title === "string" && options.title.trim() ? options.title.trim() : "新会话",
      titleManuallyRenamed: false, titleStatus: "",
      provider, conversationId: "", boundCwd: "", replayHistory: false,
      rulesFingerprint: "", contextUsage: null,
      messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    };
    if (tutor) session.tutor = tutor;
    if (typeof options.scope === "string") session.scope = options.scope;
    appState.sessions.unshift(session);
    appState.activeSessionId = session.id;
    if (options.persist !== false) persistSessions();
    return session;
  }

  function ensureSession() {
    let session = activeSession();
    if (appActions.isTutorMode()) {
      return session && appActions.isTutorSession(session) && appActions.currentTutorProject(session) ? session : null;
    }
    if (!session || appActions.isTutorSession(session)) session = createSession({ persist: false });
    return session;
  }

  function renderTopControls() {
    const session = activeSession();
    const provider = session ? session.provider : appState.settings.provider;
    const tutor = appActions.isTutorMode();
    root.classList.toggle("is-tutor", tutor);
    tutorPaneEl.hidden = !tutor;
    for (const button of modeButtons) {
      const selected = button.dataset.mode === (tutor ? "tutor" : "agent");
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    providerTriggerLabel.textContent = PROVIDERS[provider].label;
    setElementTitle(providerTrigger, PROVIDERS[provider].label);
    renderRuntimeOptions(provider);
    renderModelPicker();
    if (provider === "antigravity") void loadModels(provider);
    const recent = recentSessions();
    setElementTitle(recentTrigger, session ? `近期会话：${session.title}` : "暂无近期会话");
    recentTrigger.hidden = tutor;
    renameBtn.hidden = tutor;
    if (newSessionBtn) newSessionBtn.hidden = tutor;
    recentTrigger.disabled = tutor || !recent.length;
    renameBtn.disabled = tutor || !session || appActions.isTutorSession(session);
    if (newSessionBtn) newSessionBtn.disabled = tutor;
    updateComposerState();
  }

  function recentSessions() {
    const recent = [...appState.sessions]
      .filter((item) => !appActions.isTutorSession(item))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 14);
    const session = activeSession();
    if (session && !appActions.isTutorSession(session) && !recent.some((item) => item.id === session.id)) recent.unshift(session);
    return recent;
  }

  function renderRuntimeOptions(provider) {
    const cfg = appState.settings.providers[provider];
    const isDsh = provider === "deepseek";
    const isAgy = provider === "antigravity";
    const tutor = appActions.isTutorMode();
    modelPicker.hidden = false;
    dshNote.hidden = true;
    effortTrigger.hidden = !(isDsh || (isAgy && !agyModelSetsEffort(cfg.model)));
    permissionTrigger.hidden = tutor;
    approvalTrigger.hidden = tutor || !isDsh;
    sandboxBtn.hidden = tutor || !isAgy;
    tutorReadonlyNote.hidden = !tutor;
    if (isAgy) {
      effortTriggerLabel.textContent = optionLabel(EFFORT_OPTIONS, cfg.effort || "");
      setElementTitle(permissionTrigger, "权限模式");
      permissionTriggerLabel.textContent = optionLabel(AG_MODE_OPTIONS, cfg.mode || "accept-edits");
      const sandboxOn = Boolean(cfg.sandbox);
      sandboxBtn.classList.toggle("on", sandboxOn);
      sandboxBtn.setAttribute("aria-pressed", sandboxOn ? "true" : "false");
      setElementTitle(sandboxBtn, sandboxOn ? "终端沙箱：开" : "终端沙箱：关");
    } else if (provider === "codex") {
      setElementTitle(permissionTrigger, "权限");
      permissionTriggerLabel.textContent = optionLabel(PERMISSION_OPTIONS, cfg.permission || "workspace-write");
    } else {
      effortTriggerLabel.textContent = optionLabel(DSH_EFFORT_OPTIONS, cfg.effort || "");
      setElementTitle(permissionTrigger, "权限");
      permissionTriggerLabel.textContent = optionLabel(PERMISSION_OPTIONS, cfg.permission || "workspace-write");
      approvalTriggerLabel.textContent = optionLabel(APPROVAL_OPTIONS, cfg.approval || "ask");
    }
  }

  function formatModelFallbackLabel(provider, value) {
    if (!value) return "默认模型";
    if (provider === "deepseek" && value.startsWith("[")) {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed) && parsed.length >= 2 && typeof parsed[1] === "string") {
          return parsed[1];
        }
      } catch {}
    }
    return value;
  }

  function renderModelPicker() {
    const provider = activeSession() ? activeSession().provider : appState.settings.provider;
    const current = appState.settings.providers[provider].model || "";
    const models = (appState.modelCache[provider] && appState.modelCache[provider].models) || [];
    const found = models.find((item) => item.value === current);
    const text = current ? (found ? found.label : formatModelFallbackLabel(provider, current)) : "默认模型";
    const modelTitle = found && found.group ? `${found.group} · ${found.label}` : (current || text);
    modelLabel.textContent = text;
    setElementTitle(modelLabel, modelTitle);
    modelLabel.classList.toggle("is-default", !current);
    if (!modelMenu.hidden) renderModelMenu();
  }

  function renderModelMenu() {
    const provider = activeSession() ? activeSession().provider : appState.settings.provider;
    const current = appState.settings.providers[provider].model || "";
    const cache = appState.modelCache[provider];
    const models = (cache && cache.models) || [];
    const optionHtml = (value, label, hint, selected) =>
      `<button type="button" class="columbia-model-option${selected ? " selected" : ""}" data-model-value="${escapeHtml(value)}" role="option" aria-selected="${selected ? "true" : "false"}"><span class="columbia-model-option-label">${escapeHtml(label)}</span><span class="columbia-model-option-hint">${escapeHtml(hint)}</span></button>`;
    let html = optionHtml("", "默认模型", `使用 ${PROVIDERS[provider].label} 默认`, !current);
    if (provider === "antigravity" || provider === "deepseek") {
      for (const item of models) {
        const hint = item.group ? `${item.group}${item.description ? " · " + item.description : ""}` : item.value;
        html += optionHtml(item.value, item.label || item.value, hint, current === item.value);
      }
      if (current && !models.some((item) => item.value === current)) html += optionHtml(current, current, "当前自定义模型", true);
    } else if (current) {
      html += optionHtml(current, current, "当前自定义模型", true);
    }
    modelOptionsEl.innerHTML = html;
    modelCustomInput.value = current;
    modelCustomInput.placeholder = provider === "codex"
      ? "输入模型 ID，例如 gpt-5-codex"
      : (provider === "deepseek" ? '例如 ["deepseek-official","deepseek-v4-pro"]' : "输入自定义模型 slug");
    let status = "";
    if (provider === "antigravity" || provider === "deepseek") {
      const label = providerLabel(provider);
      if (!cache) status = "尚未读取模型列表";
      else if (cache.loading) status = "正在读取模型列表…";
      else if (cache.missing) status = `未找到 ${label}，无法读取模型列表`;
      else if (cache.models.length) status = `已从 ${label} 读取 ${cache.models.length} 个模型`;
      else status = "未读取到模型列表，点击刷新或手动输入";
    } else {
      status = "可输入任意模型 ID";
    }
    modelStatusEl.textContent = status;
    positionModelMenu();
  }

  function positionModelMenu() {
    if (modelMenu.hidden) return;
    const ownerWin = getOwnerWin(root);
    const bounds = root.getBoundingClientRect();
    const anchor = modelToggleBtn.getBoundingClientRect();
    const left = Math.max(0, bounds.left) + 6;
    const right = Math.min(ownerWin.innerWidth, bounds.right) - 6;
    const top = Math.max(0, bounds.top) + 6;
    const bottom = Math.min(ownerWin.innerHeight, bounds.bottom) - 6;
    if (right <= left || bottom <= top || !anchor.height) {
      closeModelMenu();
      return;
    }
    const width = Math.min(310, right - left);
    const above = Math.max(0, anchor.top - 6 - top);
    const below = Math.max(0, bottom - anchor.bottom - 6);
    const openAbove = above >= Math.min(modelMenu.scrollHeight, 310) || above >= below;
    modelMenu.style.width = width + "px";
    modelMenu.style.left = Math.max(left, Math.min(anchor.left, right - width)) + "px";
    modelMenu.style.maxHeight = (openAbove ? above : below) + "px";
    modelMenu.style.top = (openAbove ? anchor.top - 6 - modelMenu.offsetHeight : anchor.bottom + 6) + "px";
  }

  function unbindModelMenuListeners() {
    if (boundModelWin) boundModelWin.removeEventListener("resize", positionModelMenu);
    if (boundModelDoc) boundModelDoc.removeEventListener("scroll", positionModelMenu, true);
    boundModelWin = null;
    boundModelDoc = null;
  }

  function syncModelMenuListeners() {
    const ownerDoc = getOwnerDoc(root);
    const ownerWin = getOwnerWin(root);
    if (ownerDoc === boundModelDoc && ownerWin === boundModelWin) return;
    unbindModelMenuListeners();
    boundModelDoc = ownerDoc;
    boundModelWin = ownerWin;
    ownerWin.addEventListener("resize", positionModelMenu);
    ownerDoc.addEventListener("scroll", positionModelMenu, true);
  }

  const syncModelMenuResizeObserver = () => {
    const ownerWin = getOwnerWin(root);
    if (modelMenuResizeObserver && ownerWin === modelMenuResizeWindow) return;
    if (modelMenuResizeObserver) {
      try { modelMenuResizeObserver.disconnect(); } catch {}
      modelMenuResizeObserver = null;
    }
    modelMenuResizeWindow = ownerWin;
    const ModelResizeObserver = ownerWin.ResizeObserver
      || (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (!ModelResizeObserver) return;
    modelMenuResizeObserver = new ModelResizeObserver(positionModelMenu);
    modelMenuResizeObserver.observe(root);
    modelMenuResizeObserver.observe(modelToggleBtn);
  };

  function openModelMenu() {
    const provider = activeSession() ? activeSession().provider : appState.settings.provider;
    syncModelMenuListeners();
    appActions.syncDocListeners();
    closeFloatingDropdown();
    renderModelMenu();
    modelMenu.hidden = false;
    modelMenu.showPopover();
    positionModelMenu();
    modelPicker.classList.add("open");
    modelToggleBtn.setAttribute("aria-expanded", "true");
    if (provider === "antigravity" || provider === "deepseek") {
      const cached = appState.modelCache[provider];
      if (!cached || (!cached.loading && !cached.loaded && !cached.missing)) void loadModels(provider);
    }
  }

  function closeModelMenu() {
    if (typeof modelMenu.matches === "function" && modelMenu.matches(":popover-open")) modelMenu.hidePopover();
    modelMenu.hidden = true;
    modelPicker.classList.remove("open");
    modelToggleBtn.setAttribute("aria-expanded", "false");
  }

  function setModelValue(value) {
    const session = activeSession();
    const provider = session ? session.provider : appState.settings.provider;
    if (!appState.ready || appState.checkpointBusy || appState.rewindInFlight) return;
    if (session && appState.activeRuns.has(session.id)) {
      closeModelMenu();
      api.notify("当前会话正在生成回复，请等待完成或停止后再切换模型");
      appActions.queueRender();
      return;
    }
    const nextModel = String(value || "").trim();
    if ((appState.settings.providers[provider].model || "") === nextModel) {
      closeModelMenu();
      return;
    }
    appState.settings.providers[provider].model = nextModel;
    persistSettings();
    if (session) {
      // A native CLI thread is bound to the model that created it. Keep the
      // visible conversation, but start a fresh native thread and replay the
      // retained messages with the newly selected model.
      appActions.killSessionRuntime(session.id);
      session.conversationId = "";
      session.boundCwd = "";
      session.rulesFingerprint = "";
      session.contextUsage = null;
      session.replayHistory = session.messages.length > 0;
      session.updatedAt = Date.now();
      persistSessions();
    }
    closeModelMenu();
    appActions.queueRender();
  }

  async function loadModels(provider, force = false) {
    if (provider !== "antigravity" && provider !== "deepseek") return;
    const cfg = appState.settings.providers[provider];
    const before = appState.modelCache[provider];
    if (!force && before && before.missing) return;
    const file = await findProviderExecutable(api, provider, cfg.executable);
    if (appState.disposed) return;
    if (!file) {
      appState.modelCache[provider] = { signature: "", loading: false, loaded: true, missing: true, models: [] };
      if (!appState.disposed) renderModelPicker();
      return;
    }
    const cached = appState.modelCache[provider];
    if (!force && cached && cached.signature === file && (cached.loading || cached.loaded)) return;
    const token = {};
    const entry = { signature: file, loading: true, loaded: false, models: [], token };
    appState.modelCache[provider] = entry;
    if (!appState.disposed) renderModelPicker();
    if (provider === "deepseek") {
      let client = null;
      let handle = null;
      const finishDsh = (models) => {
        if (appState.modelCache[provider] && appState.modelCache[provider].token === token) {
          appState.modelCache[provider] = { signature: file, loading: false, loaded: true, models: models || [] };
          if (!appState.disposed) renderModelPicker();
        }
        if (client) client.dispose();
        else if (handle) void handle.kill().catch(() => {});
      };
      try {
        handle = await spawnCli(api, {
          file,
          args: dshAcpArgs(dshCredentialOverlayPath(api)),
          onEvent: (event) => { if (client) client.handleEvent(event); },
        });
        client = createAcpClient({
          handle,
          onNotification: () => {},
          onRequest: (msg) => { void client.respondError(msg.id, -32601, "unsupported"); },
          onStderr: () => {},
          onExit: () => {},
        });
        await client.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "Pagella-Columbia", version: "1.0.0" },
        }, 15000);
        const sess = await client.request("session/new", { cwd: resolveWorkspaceContext(api).cwd || undefined, mcpServers: [] }, 20000);
        const modelOpt = (Array.isArray(sess?.configOptions) ? sess.configOptions : [])
          .find((item) => item && (item.id === "model" || item.category === "model"));
        const models = flattenAcpSelectOptions(modelOpt?.options);
        if (sess?.sessionId) void client.request("session/close", { sessionId: sess.sessionId }, 5000).catch(() => {});
        finishDsh(models);
      } catch {
        finishDsh([]);
      }
      return;
    }
    const lines = [];
    let finished = false;
    let handle = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const models = [];
      for (const line of lines) {
        const index = line.indexOf("\t");
        if (index <= 0) continue;
        const value = line.slice(0, index).trim();
        const label = line.slice(index + 1).trim();
        if (value && /^[\w.\-:/]+$/.test(value)) models.push({ value, label: label || value });
        if (models.length >= 60) break;
      }
      if (appState.modelCache[provider] && appState.modelCache[provider].token === token) {
        appState.modelCache[provider] = { signature: file, loading: false, loaded: true, models };
        if (!appState.disposed) renderModelPicker();
      }
      if (handle) void handle.kill().catch(() => {});
    };
    const timer = setTimeout(finish, 15000);
    try {
      handle = await spawnCli(api, {
        file, args: ["models"],
        onEvent: (event) => {
          if (event.type === "stdout" && event.line) lines.push(stripAnsi(event.line));
          else if (event.type === "exit" || event.type === "error") finish();
        },
      });
      if (appState.disposed || finished) void handle.kill().catch(() => {});
    } catch {
      finish();
    }
  }

  function updateComposerState() {
    const session = activeSession();
    const running = session ? appState.activeRuns.has(session.id) : false;
    const text = appActions.getComposerText().trim();
    const hasAttachments = appActions.currentComposerImages(session).length > 0 || appActions.currentComposerFiles(session).length > 0;
    const sendTitle = running ? "停止" : "发送";
    sendBtn.dataset.action = running ? "stop" : "send";
    setElementTitle(sendBtn, sendTitle);
    sendBtn.setAttribute("aria-label", sendTitle);
    sendBtn.disabled = !appState.ready || appState.rewindInFlight || appState.checkpointBusy || appState.tutorMutationBusy || (!running && !text && !hasAttachments);
    appActions.syncComposerEmpty();
  }

  function renderContext() {
    const ctx = resolveWorkspaceContext(api);
    const snapshot = ctx.snapshot;
    if (!snapshot) {
      contextEl.textContent = ctx.label || "未打开文档";
      setElementTitle(contextEl, "");
      return;
    }
    const parts = [];
    if (ctx.label) parts.push(ctx.label);
    parts.push(snapshot.name || basenameOf(snapshot.path) || "未命名");
    if (snapshot.isVirtual || snapshot.dirty || !snapshot.path) parts.push("未保存");
    if (snapshot.selection && snapshot.selection.text) parts.push(`已选 ${snapshot.selection.text.length} 字符`);
    contextEl.textContent = parts.join(" · ");
    if (appActions.isTutorMode() && appState.tutorProject) {
      setElementTitle(contextEl, [
        `学习材料：${appState.tutorProject.sourceName}`,
        "学习模式只读，发送完整原文与学习路径上下文",
        "当前文档与学习材料可分别保留",
      ].join("\n"));
      return;
    }
    const cfg = appState.settings.providers[currentProvider()];
    setElementTitle(contextEl, [snapshot.path || snapshot.name,
      activeSession()?.conversationId && !activeSession()?.replayHistory && activeSession()?.rulesFingerprint
        ? "发送内容：当前文稿路径、选区（规则未变更时不重复注入）"
        : "发送内容：当前文稿路径、选区、母版和 agent.md",
      snapshot.dirty || snapshot.isVirtual ? (writable(currentProvider(),cfg) && !snapshot.isVirtual ? "发送前保存当前文稿" : "附带当前未保存正文（最多 24000 字符）") : "",
      activeSession()?.replayHistory ? "将重放本会话历史（上限 60k 字符）" : ""].filter(Boolean).join("\n"));
  }

  function renderContextUsage() {
    if (appState.disposed || !contextUsageBtn) return;
    const session = activeSession();
    const ctxUsage = session ? normalizeContextUsage(session.contextUsage) : null;
    const cumulative = summarizeSessionUsage(session?.messages);
    if ((!ctxUsage || ctxUsage.used <= 0) && !cumulative) {
      contextUsageBtn.hidden = true;
      setElementTitle(contextUsageBtn, "");
      contextUsageBtn.classList.remove("is-warn", "is-high");
      return;
    }
    const hasWindow = Boolean(ctxUsage && ctxUsage.used > 0);
    const hasSize = Boolean(hasWindow && Number.isFinite(ctxUsage.size) && ctxUsage.size > 0);
    const ratio = hasSize ? Math.min(1, ctxUsage.used / ctxUsage.size) : null;
    const rawPct = ratio !== null ? ratio * 100 : null;
    const detailPctLabel = rawPct !== null
      ? (rawPct > 0 && rawPct < 0.1 ? "<0.1%" : (rawPct < 10 ? `${rawPct.toFixed(1).replace(/\.0$/, "")}%` : `${Math.round(rawPct)}%`))
      : null;
    const isWarn = Boolean(hasWindow && !ctxUsage.estimated && (ratio !== null ? ratio >= 0.75 : ctxUsage.used >= 150000));
    const isHigh = Boolean(hasWindow && !ctxUsage.estimated && (ratio !== null ? ratio >= 0.9 : ctxUsage.used >= 200000));
    contextUsageBtn.hidden = false;
    contextUsageBtn.classList.toggle("is-warn", isWarn);
    contextUsageBtn.classList.toggle("is-high", isHigh);
    const labelText = cumulative ? formatUsageCount(cumulative.total) : formatUsageCount(ctxUsage.used);
    const r = 4.6;
    const circ = 2 * Math.PI * r;
    const dashOffset = ratio !== null ? circ * (1 - ratio) : 0;
    const ringColor = hasWindow && !ctxUsage.estimated && ratio !== null ? contextRingColor(ratio) : "";
    const ringStroke = ringColor ? `stroke="${ringColor}"` : `stroke="currentColor"`;
    const ringHtml = ratio !== null
      ? `<svg class="columbia-ctx-ring" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.5"/><circle class="columbia-ctx-arc" cx="6" cy="6" r="${r}" fill="none" ${ringStroke} stroke-width="1.5" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" stroke-linecap="round" transform="rotate(-90 6 6)"/></svg>`
      : `<span class="columbia-ctx-dot" aria-hidden="true"></span>`;
    contextUsageBtn.innerHTML = `${ringHtml}<span class="columbia-ctx-label">${escapeHtml(labelText)}</span>`;
    const lines = [];
    if (cumulative) {
      if (cumulative.cachedRead > 0) {
        const hitText = cumulative.hitRate != null ? `，命中率 ${cumulative.hitRate}%` : "";
        lines.push(`本会话累计 ${formatUsageCount(cumulative.total)} tokens（含缓存 ${formatUsageCount(cumulative.cachedRead)}${hitText}）`);
      } else {
        lines.push(`本会话累计 ${formatUsageCount(cumulative.total)} tokens`);
      }
    }
    if (hasWindow) {
      const prefix = ctxUsage.estimated ? "约 " : "";
      lines.push(hasSize
        ? `当前窗口 ${prefix}${formatUsageCount(ctxUsage.used)} / ${formatUsageCount(ctxUsage.size)} (${detailPctLabel})`
        : `当前窗口 ${prefix}${formatUsageCount(ctxUsage.used)} tokens`);
    }
    const detail = lines.join("\n");
    setElementTitle(contextUsageBtn, detail);
    contextUsageBtn.setAttribute("aria-label", detail);
  }

  function renderMessages() {
    const session = activeSession();
    if (!session) { messagesEl.innerHTML = ""; return; }
    const tutorSession = appActions.isTutorSession(session);
    if (appActions.isTutorMode() && appActions.isTutorGateActive()) {
      messagesEl.innerHTML = `<div class="columbia-tutor-start-gate" data-role="tutor-start-gate">
        <div class="columbia-welcome-badge" aria-hidden="true">${ICON_COLUMBIA_LOGO}</div>
        <h2>Tutor</h2>
        <p>点击后开始问答与学习路径构建</p>
        <button type="button" class="columbia-tutor-primary-btn columbia-tutor-start-btn" data-action="tutor-start">Tutor</button>
      </div>`;
      return;
    }
    const rawExamplesByMessage = new Map();
    for (const example of messagesEl.querySelectorAll('[data-columbia-example][data-mode="raw"]')) {
      const id = example.closest(".columbia-msg-assistant")?.dataset.messageId;
      if (!id) continue;
      if (!rawExamplesByMessage.has(id)) rawExamplesByMessage.set(id, new Set());
      rawExamplesByMessage.get(id).add(example.dataset.columbiaExample);
    }
    const appliedExamplesByMessage = new Map();
    for (const btn of messagesEl.querySelectorAll('[data-example-apply].is-applied')) {
      const id = btn.closest(".columbia-msg-assistant")?.dataset.messageId;
      if (!id) continue;
      if (!appliedExamplesByMessage.has(id)) appliedExamplesByMessage.set(id, new Set());
      appliedExamplesByMessage.get(id).add(btn.dataset.exampleApply);
    }
    for (const [msgId, keys] of appState.acceptedExamplesByMessage) {
      if (!appliedExamplesByMessage.has(msgId)) appliedExamplesByMessage.set(msgId, new Set());
      for (const key of keys) appliedExamplesByMessage.get(msgId).add(key);
    }
    const workflowChoices = new Map();
    for (const block of messagesEl.querySelectorAll("[data-workflow-choice]")) {
      const id = block.closest(".columbia-msg-assistant")?.dataset.messageId;
      if (id) workflowChoices.set(`${id}:${block.dataset.workflow}`, block.dataset.workflowChoice);
    }
    const openWorkflowItemsByMessage = new Map();
    for (const item of messagesEl.querySelectorAll("details[data-wf-item][open]")) {
      const id = item.closest(".columbia-msg-assistant")?.dataset.messageId;
      if (!id) continue;
      if (!openWorkflowItemsByMessage.has(id)) openWorkflowItemsByMessage.set(id, new Set());
      openWorkflowItemsByMessage.get(id).add(item.dataset.wfItem);
    }
    const tlChoicesByMessage = new Map();
    for (const item of messagesEl.querySelectorAll("details[data-tl-node][data-tl-choice]")) {
      const id = item.closest(".columbia-msg-assistant")?.dataset.messageId;
      if (!id) continue;
      if (!tlChoicesByMessage.has(id)) tlChoicesByMessage.set(id, new Map());
      tlChoicesByMessage.get(id).set(item.dataset.tlNode, item.dataset.tlChoice);
    }
    appState.renderingMessages = true;
    const provider = providerLabel(session.provider);
    if (!session.messages.length) {
      const workspaceLabel = resolveWorkspaceContext(api).label || "未绑定工作区";
      const greeting = welcomeGreeting(workspaceLabel);
      messagesEl.innerHTML = `<div class="columbia-welcome">
        <div class="columbia-welcome-badge" aria-hidden="true">${ICON_COLUMBIA_LOGO}</div>
        <h2>Columbia</h2>
        <p class="columbia-welcome-greeting">${escapeHtml(greeting)}</p>
        <p class="columbia-welcome-meta">${escapeHtml(provider)} · ${escapeHtml(workspaceLabel)}</p>
      </div>`;
      return;
    }
    messagesEl.innerHTML = session.messages.map((message) => {
      if (message.role === "user") {
        const createdAt = Number(message.createdAt);
        const hasTime = Number.isFinite(createdAt) && createdAt > 0;
        const timeLabel = hasTime ? formatRelativeTime(createdAt) : "";
        const absoluteTime = hasTime ? formatAbsoluteTime(createdAt) : "";
        const isoTime = hasTime ? (() => { try { return new Date(createdAt).toISOString(); } catch { return ""; } })() : "";
        const attachedContexts = normalizeChatContexts(message.contexts);
        const attachedHtml = attachedContexts.length
          ? `<div class="columbia-msg-contexts" role="list" aria-label="本条消息附带的选区上下文">${attachedContexts.map((item) => contextChipHtml(item, false)).join("")}</div>`
          : "";
        const attachedImages = normalizeChatImages(message.images);
        const attachedFiles = normalizeChatFiles(message.files);
        const attachedMediaHtml = (attachedImages.length || attachedFiles.length)
          ? `<div class="columbia-msg-images" role="list" aria-label="本条消息附带的附件">${attachedImages.map((img) => `<button type="button" class="columbia-msg-image" data-msg-image-preview="${escapeHtml(img.dataUrl)}" data-msg-image-alt="${escapeHtml(img.name)}" title="${escapeHtml(img.path || img.name)}"><img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}"></button>`).join("")}${attachedFiles.map((file) => appActions.fileChipHtml(file, false)).join("")}</div>`
          : "";
        return `<div class="columbia-msg columbia-msg-user">
          ${attachedHtml}
          ${attachedMediaHtml}
          ${message.content ? `<div class="columbia-bubble columbia-user-bubble">${escapeHtml(message.content).replace(/\n/g, "<br>")}</div>` : ""}
          <div class="columbia-msg-user-meta">
            ${timeLabel ? `<time class="columbia-msg-time" data-message-time data-timestamp="${createdAt}" datetime="${escapeHtml(isoTime)}" title="${escapeHtml(absoluteTime)}">${escapeHtml(timeLabel)}</time>` : ""}
            <span class="columbia-msg-icon-actions">
              <button type="button" class="columbia-msg-icon-btn" data-message-action="copy" data-message-id="${escapeHtml(message.id)}" title="复制" aria-label="复制">${ICON_COPY}</button>
              <button type="button" class="columbia-msg-icon-btn" data-message-action="rewind" data-message-id="${escapeHtml(message.id)}" title="撤回" aria-label="撤回">${ICON_REWIND}</button>
            </span>
          </div>
        </div>`;
      }
      const statusLabel = message.status === "running" ? "运行中" : message.status === "error" ? "出错" : message.status === "canceled" ? "已停止" : "";
      const usage = formatUsage(message.usage);
      const typewriter = appState.streamTypewriters.get(message.id);
      const displayContent = typewriter ? typewriter.displayed : message.content;
      const streaming = Boolean(typewriter && !typewriter.done);
      const rounds = Array.isArray(message.questionRounds) ? message.questionRounds : [];
      const allKnownQuestions = [
        ...rounds.flatMap((r) => r.questions || []),
        ...(Array.isArray(message.questions) ? message.questions : []),
      ];
      const hasNativeQuestions = Array.isArray(message.questions) && message.questions.length > 0;
      const displayContentForCards = tutorSession ? stripTutorPlanFences(displayContent) : displayContent;
      const parsedQuestions = allKnownQuestions.length > 0
        ? { content: stripAcpQuestionEcho(displayContentForCards, allKnownQuestions), questions: hasNativeQuestions ? message.questions : [], pending: false }
        : extractColumbiaQuestions(displayContentForCards);
      const parsedApply = extractColumbiaApplyRequests(parsedQuestions.content);
      const hasActiveToolAfterRounds =
        message.status === "running" &&
        rounds.length > 0 &&
        normalizeWorkflowSteps(message).some((s) => s.type !== "thought" && s.status !== "done" && s.status !== "error");
      const activeWorkingLabel = message.status === "running"
        ? appActions.runningStatusLabel(message, rounds.length)
        : "";
      const contentHtml = parsedApply.content
        ? renderMarkdown(parsedApply.content, {
          exampleViews: !streaming && message.status !== "running",
          rawExamples: rawExamplesByMessage.get(message.id),
          appliedExamples: appliedExamplesByMessage.get(message.id),
          hideTutorPlan: tutorSession,
          tutorSources: tutorSession,
        })
        : (message.status === "running" || parsedQuestions.pending || parsedApply.pending ? appActions.thinkingMarkup(activeWorkingLabel || "Columbia 正在处理…") : "");
      const roundCardsHtml = rounds.map((round, rIdx) =>
        renderQuestionCardsHtml(`${message.id}-r${rIdx}`, round.questions || [], false, null, round.answers || [])
      ).join("");
      const canAnswerQuestions =
        parsedQuestions.questions.length > 0 &&
        message === session.messages.at(-1) &&
        message.status !== "running" &&
        !streaming &&
        !appState.activeRuns.has(session.id);
      const questionCardsHtml = parsedQuestions.questions.length > 0 && (hasNativeQuestions ? message.status !== "running" : true)
        ? renderQuestionCardsHtml(
            message.id,
            parsedQuestions.questions,
            canAnswerQuestions,
            appState.questionDrafts,
            message.questionAnswers || null,
            message.status === "running" || streaming
          )
        : "";
      const permissionHtml = message.status === "running"
        ? Array.from(appState.runtimes.get(session.id)?.pendingPermissions?.values() || [])
          .filter((permission) => permission.assistant === message)
          .map((permission) => renderPermissionCardHtml(message.id, permission)).join("")
        : "";
      const actions = message.status === "error" && message === session.messages.at(-1)
        ? `<div class="columbia-msg-actions"><button type="button" class="columbia-msg-action" data-message-action="retry" data-message-id="${escapeHtml(message.id)}">重试</button></div>`
        : "";
      const thoughtTw = appState.thoughtTypewriters.get(message.id);
      const hasAnswer = Boolean(parsedQuestions.content);
      const thoughtStreaming = Boolean(thoughtTw && !thoughtTw.done && message.status === "running" && !hasAnswer);
      const thoughtDisplay = thoughtTw && !thoughtTw.done ? thoughtTw.displayed : undefined;
      const workflowHtml = renderWorkflowHtml(message, {
        choice: workflowChoices.get(`${message.id}:timeline`),
        hasAnswer,
        forceActive: hasActiveToolAfterRounds,
        thoughtStreaming,
        thoughtDisplay,
        openItems: openWorkflowItemsByMessage.get(message.id),
        renderThoughtMarkdown: (raw) => renderMarkdown(raw, { streaming: thoughtStreaming, hideTutorPlan: tutorSession, tutorSources: tutorSession }),
      });
      const showFollowWorking =
        message.status === "running" &&
        !streaming &&
        hasAnswer &&
        !hasNativeQuestions &&
        !permissionHtml &&
        parsedQuestions.questions.length === 0;
      const followWorkingHtml = showFollowWorking
        ? appActions.thinkingMarkup(activeWorkingLabel, "columbia-thinking-follow")
        : "";
      const hasTimeline = Array.isArray(message.timelineBlocks) && message.timelineBlocks.length > 0;
      if (hasTimeline) {
        const lastTextBlock = [...message.timelineBlocks].reverse().find((b) => b && b.type === "text");
        const lastTlBlock = message.timelineBlocks.at(-1);
        const activeThoughtDisplay =
          thoughtTw && !thoughtTw.done && lastTlBlock && lastTlBlock.type === "thought" && !lastTlBlock.sealed
            ? (thoughtTw.activeBlockId === lastTlBlock.id ? thoughtTw.displayed : "")
            : undefined;
        const canAnswerTl =
          hasNativeQuestions &&
          message === session.messages.at(-1) &&
          message.status !== "running" &&
          !streaming &&
          !appState.activeRuns.has(session.id);
        const canAnswerInlineTl =
          !hasNativeQuestions &&
          message === session.messages.at(-1) &&
          message.status !== "running" &&
          !streaming &&
          !appState.activeRuns.has(session.id);
        const tlHtml = renderTimelineBlocksHtml(message, {
          openItems: openWorkflowItemsByMessage.get(message.id),
          tlChoices: tlChoicesByMessage.get(message.id),
          allKnownQuestions,
          activeTextBlockId: lastTextBlock ? lastTextBlock.id : "",
          activeTextStreaming: streaming && Boolean(lastTextBlock),
          activeThoughtDisplay,
          activeTextDisplay: typewriter && lastTextBlock && typewriter.activeBlockId === lastTextBlock.id ? typewriter.displayed : undefined,
          canAnswerQuestions: canAnswerInlineTl,
          questionDraftsState: appState.questionDrafts,
          messageAnswers: message.questionAnswers || null,
          hasNativeQuestions,
          renderThoughtMarkdown: (raw, isLive) => renderMarkdown(raw, { streaming: isLive, hideTutorPlan: tutorSession, tutorSources: tutorSession }),
          renderTextMarkdown: (raw, isLive, blockId) => renderMarkdown(raw, {
            streaming: isLive,
            exampleBlockId: blockId,
            exampleViews: !isLive && message.status !== "running",
            rawExamples: rawExamplesByMessage.get(message.id),
            appliedExamples: appliedExamplesByMessage.get(message.id),
            hideTutorPlan: tutorSession,
            tutorSources: tutorSession,
          }),
        });
        const pendingNativeCardsHtml = hasNativeQuestions && message.status !== "running"
          ? renderQuestionCardsHtml(message.id, message.questions, canAnswerTl, appState.questionDrafts, null, false)
          : "";
        const tlStatusLabel = message.status === "running" ? "运行中" : message.status === "error" ? "出错" : message.status === "canceled" ? "已停止" : "";
        return `<div class="columbia-msg columbia-msg-assistant" data-message-id="${escapeHtml(message.id)}">
          <div class="columbia-msg-head"><span>Columbia</span>${tlStatusLabel ? `<span class="columbia-msg-status ${escapeHtml(message.status || "done")}">${tlStatusLabel}</span>` : ""}</div>
          ${tlHtml}
          ${permissionHtml}
          ${pendingNativeCardsHtml}
          ${message.error ? `<div class="columbia-msg-error">${escapeHtml(message.error)}</div>` : ""}
          ${actions}
          ${usage ? `<div class="columbia-msg-footer"><span class="columbia-msg-usage">${escapeHtml(usage)}</span></div>` : ""}
        </div>`;
      }
      return `<div class="columbia-msg columbia-msg-assistant" data-message-id="${escapeHtml(message.id)}">
        <div class="columbia-msg-head"><span>Columbia</span>${statusLabel ? `<span class="columbia-msg-status ${escapeHtml(message.status || "done")}">${statusLabel}</span>` : ""}</div>
        ${workflowHtml}
        ${roundCardsHtml}
        <div class="columbia-msg-content${streaming && parsedApply.content ? " is-streaming" : ""}">${contentHtml}</div>
        ${permissionHtml}
        ${questionCardsHtml}
        ${followWorkingHtml}
        ${message.error ? `<div class="columbia-msg-error">${escapeHtml(message.error)}</div>` : ""}
        ${actions}
        ${usage ? `<div class="columbia-msg-footer"><span class="columbia-msg-usage">${escapeHtml(usage)}</span></div>` : ""}
      </div>`;
    }).join("");
    appState.renderingMessages = false;
    appActions.syncWorkflowElapsedTimer();
    if (appState.stickToBottom) {
      appActions.scrollStreamToBottom();
      for (const body of messagesEl.querySelectorAll(".columbia-workflow-body.is-streaming, .columbia-thought-body.is-streaming")) {
        body.scrollTop = body.scrollHeight;
      }
    }
  }

  function renderAll() {
    if (appState.disposed) return;
    appActions.hideTutorTooltip();
    renderTopControls();
    appActions.renderTutorPane();
    renderContext();
    renderContextUsage();
    appActions.renderComposerContexts();
    appActions.renderComposerImages();
    renderMessages();
  }

  function openRenameDialog() {
    const session = activeSession();
    if (!session) return;
    const existing = root.querySelector(".columbia-rename-layer");
    if (existing) existing.remove();
    const layer = getOwnerDoc(root).createElement("div");
    layer.className = "columbia-rename-layer";
    layer.innerHTML = `<form class="columbia-rename-dialog" role="dialog" aria-modal="true" aria-label="重命名会话">
      <div class="columbia-rename-head">
        <h3>给这段对话起个名字</h3>
        <p>名字只保存在本机，随时可以再改。</p>
      </div>
      <input class="columbia-rename-input" data-rename="input" maxlength="32" autocomplete="off" spellcheck="false" placeholder="例如：润色摘要与关键词" aria-label="会话名称">
      <div class="columbia-rename-status" data-rename="status" role="status"></div>
      <div class="columbia-rename-actions">
        <button type="button" class="columbia-rename-btn" data-rename="smart" title="智能命名">✦ 智能命名</button>
        <button type="button" class="columbia-rename-btn" data-rename="cancel">取消</button>
        <button type="submit" class="columbia-rename-btn primary" data-rename="save">保存</button>
      </div>
    </form>`;
    root.appendChild(layer);
    const form = layer.querySelector("form");
    const input = layer.querySelector('[data-rename="input"]');
    const status = layer.querySelector('[data-rename="status"]');
    const smartBtn = layer.querySelector('[data-rename="smart"]');
    const cancelBtn = layer.querySelector('[data-rename="cancel"]');
    const sessionId = session.id;
    input.value = session.title === "新会话" ? "" : session.title;
    const ownerDoc = getOwnerDoc(root);
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    const close = () => {
      ownerDoc.removeEventListener("keydown", onKey, true);
      layer.remove();
    };
    ownerDoc.addEventListener("keydown", onKey, true);
    layer.addEventListener("mousedown", (event) => {
      if (event.target === layer) close();
    });
    cancelBtn.addEventListener("click", close);
    smartBtn.addEventListener("click", async () => {
      const target = appState.sessions.find((item) => item.id === sessionId);
      if (!target) { close(); return; }
      const source = appActions.titleSourceForSession(target);
      if (!source.trim()) {
        status.textContent = "先发一条消息，我才能从对话里拟标题。";
        return;
      }
      smartBtn.disabled = true;
      status.textContent = "正在从这段对话里找一个合适的名字…";
      const suggestion = await appActions.generateSmartTitle(sessionId, { content: source, regenerate: true, apply: false });
      if (!layer.isConnected) return;
      smartBtn.disabled = false;
      if (suggestion) {
        input.value = suggestion;
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch {}
        status.textContent = "已拟好，可以接着改，也可以直接保存。";
      } else {
        status.textContent = "这次没拟出合适的标题，可以再试一次，或自己写一个。";
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const target = appState.sessions.find((item) => item.id === sessionId);
      if (!target) { close(); return; }
      const next = Array.from(input.value.replace(/\s+/g, " ").trim()).slice(0, 32).join("");
      if (!next) {
        status.textContent = "名字不能为空。";
        input.focus();
        return;
      }
      target.title = next;
      target.titleManuallyRenamed = true;
      target.titleStatus = "success";
      target.updatedAt = Date.now();
      persistSessions();
      renderTopControls();
      close();
      appActions.queueRender();
      api.notify("已重命名会话");
    });
    requestAnimationFrame(() => {
      if (!layer.isConnected) return;
      input.focus();
      try { input.select(); } catch {}
    });
  }

  function currentProvider() {
    const session = activeSession();
    return session ? session.provider : appState.settings.provider;
  }

  function handleEffortSelect(value) {
    const provider = currentProvider();
    if (provider !== "antigravity" && provider !== "deepseek") return;
    appState.settings.providers[provider].effort = value;
    persistSettings();
    appActions.queueRender();
  }

  function handlePermissionSelect(value) {
    if (appActions.isTutorMode()) return;
    const provider = currentProvider();
    if (provider === "antigravity") {
      appState.settings.providers.antigravity.mode = value;
      if (value === "auto" && !appState.settings.providers.antigravity.sandbox) appState.settings.providers.antigravity.sandbox = true;
    } else if (provider === "codex") {
      appState.settings.providers.codex.permission = value;
    } else {
      appState.settings.providers.deepseek.permission = value;
    }
    persistSettings();
    appActions.queueRender();
  }

  function handleApprovalSelect(value) {
    if (appActions.isTutorMode()) return;
    appState.settings.providers.deepseek.approval = value;
    persistSettings();
  }

  async function selectProvider(provider) {
    if (!appState.ready || appState.rewindInFlight || appState.checkpointBusy || !PROVIDERS[provider]) return;
    const session = activeSession();
    const tutorSession = Boolean(session && appActions.isTutorSession(session));
    if (appActions.isTutorMode() && !tutorSession) {
      api.notify("请先进入学习项目并选择学习路径");
      return;
    }
    if (session && appState.activeRuns.has(session.id)) {
      closeModelMenu();
      api.notify("当前会话正在生成回复，请等待完成或停止后再切换提供方");
      appActions.queueRender();
      return;
    }
    closeModelMenu();
    const scope = scopeOf(resolveWorkspaceContext(api));
    const changing = Boolean(session && session.provider !== provider && session.messages.length);
    let choice = "carry";
    if (changing && !tutorSession) {
      choice = await chooseProviderSwitch(api, provider, session.scope === scope);
    }
    if (choice === "cancel") return;
    if (appState.disposed || appState.checkpointBusy || appState.rewindInFlight || activeSession() !== session ||
        appState.activeRuns.has(session?.id) || scope !== scopeOf(resolveWorkspaceContext(api))) return;
    appState.settings.provider = provider;
    persistSettings();
    appActions.closeSuggestions();
    if (!session || (changing && choice === "new")) {
      createSession({ provider });
      closeModelMenu();
      renderAll();
      return;
    }
    if (session.provider !== provider) {
      session.provider = provider;
      // Provider thread IDs are not portable between CLIs. Preserve the
      // visible session and messages, clear the old native binding, and
      // replay the retained history on the next send.
      appActions.killSessionRuntime(session.id);
      session.conversationId = "";
      session.boundCwd = "";
      session.binding = "";
      session.rulesFingerprint = "";
      session.contextUsage = null;
      session.replayHistory = session.messages.length > 0;
      session.updatedAt = Date.now();
      void persistSessions();
    }
    closeModelMenu();
    renderAll();
  }

  function selectRecentSession(id) {
    if (appActions.isTutorMode()) return;
    if (!appState.checkpointBusy && !appState.rewindInFlight && id && appState.sessions.some((item) => item.id === id)) {
      const target = appState.sessions.find((item) => item.id === id);
      if (!target || appActions.isTutorSession(target)) return;
      appState.activeSessionId = id;
      closeModelMenu();
      appActions.queueRender();
    }
  }

  async function deleteSessionById(id) {
    if (!appState.ready || appState.rewindInFlight || appState.checkpointBusy || !id) return;
    if (appState.activeRuns.has(id)) return api.notify("请先停止该会话的任务并等待保存完成");
    const deletedSession = appState.sessions.find((item) => item.id === id);
    if (!deletedSession) return;
    if (appActions.isTutorSession(deletedSession)) return api.notify("学习会话由学习路径管理，不能在这里删除");
    const job = appState.titleJobs.get(id);
    if (job) {
      job.cancelled = true;
      try { if (job.cancel) job.cancel(); } catch {}
      appState.titleJobs.delete(id);
    }
    for (const [messageId, typewriter] of [...appState.streamTypewriters]) {
      if (typewriter.sessionId !== id) continue;
      if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
      typewriter.done = true;
      appState.streamTypewriters.delete(messageId);
    }
    for (const [messageId, tw] of [...appState.thoughtTypewriters]) {
      if (tw.sessionId !== id) continue;
      if (tw.raf != null) cancelAnimationFrame(tw.raf);
      tw.done = true;
      appState.thoughtTypewriters.delete(messageId);
    }
    appActions.killSessionRuntime(id);
    const original = appState.sessions;
    const originalActiveId = appState.activeSessionId;
    appState.sessions = appState.sessions.filter((item) => item.id !== id);
    if (appState.activeSessionId === id) {
      appState.activeSessionId = appState.sessions[0] ? appState.sessions[0].id : null;
      if (!appState.sessions.length) createSession({ persist: false });
    }
    appState.rewindInFlight = true;
    if (await persistSessions()) {
      appState.composerContexts.delete(id);
      appState.composerImages.delete(id);
      appState.composerFiles.delete(id);
      await clearCheckpoints(api, id, deletedSession.messages);
    } else {
      appState.sessions = original;
      appState.activeSessionId = originalActiveId;
    }
    appState.rewindInFlight = false;
    appActions.queueRender();
  }

  function bindDropdown(trigger, getState) {
    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!modelMenu.hidden) closeModelMenu();
      const state = getState();
      if (!state || state.disabled) return;
      openFloatingDropdown({
        trigger,
        options: state.options,
        value: state.value,
        onSelect: state.onSelect,
        onDelete: state.onDelete,
        deleteTitle: state.deleteTitle,
        align: state.align || "start",
        prefer: state.prefer || "up",
      });
    });
  }

  function handleWorkspaceChanged() {
    appState.sendRevision++;
    appActions.closeSuggestions();
    for (const job of appState.titleJobs.values()) { job.cancelled = true; job.cancel?.(); }
    appState.titleJobs.clear();
    for (const [sessionId, runtime] of [...appState.runtimes.entries()]) {
      if (runtime.session.scope === scopeOf(resolveWorkspaceContext(api))) continue;
      const turn = runtime.turn;
      appActions.disposeRuntime(runtime);
      if (turn && !turn.run.finished) appActions.finishRun(turn.run, { status: "error", error: "工作区已变更，当前任务已停止" });
    }
    for (const run of [...appState.activeRuns.values()]) {
      if (run.scope === scopeOf(resolveWorkspaceContext(api))) continue;
      const result = { status: "error", error: "工作区已变更，当前任务已停止" };
      if (run.provider === "codex") appActions.requestCodexStop(run, result);
      else {
        if (run.handle) void run.handle.kill().catch(() => {});
        appActions.finishRun(run, result);
      }
    }
    const currentScope = scopeOf(resolveWorkspaceContext(api));
    if (appActions.isTutorMode() && (!appState.tutorProject || appState.tutorProject.scope !== currentScope)) {
      if (appState.tutorMutationBusy) appState.pendingTutorAgentSwitch = true;
      else void appActions.setTutorMode("agent");
    }
    appActions.queueRender();
  }

  const refreshMessageTimes = () => {
    messagesEl.querySelectorAll("[data-message-time]").forEach((node) => {
      const timestamp = Number(node.dataset.timestamp);
      const label = formatRelativeTime(timestamp);
      if (label) node.textContent = label;
    });
  };

  function bindViewEvents() {
    if (topChromeEl) {
      let topHideTimer = null;
      let topHideTimerWin = null;
      const clearTopHideTimer = () => {
        if (topHideTimer === null) return;
        (topHideTimerWin || getOwnerWin(root)).clearTimeout(topHideTimer);
        topHideTimer = null;
        topHideTimerWin = null;
      };
      const showTopChrome = () => {
        clearTopHideTimer();
        topChromeEl.classList.add("is-visible");
      };
      const scheduleHideTopChrome = () => {
        clearTopHideTimer();
        topHideTimerWin = getOwnerWin(root);
        topHideTimer = topHideTimerWin.setTimeout(() => {
          topHideTimer = null;
          topHideTimerWin = null;
          topChromeEl.classList.remove("is-visible");
        }, 300);
      };
      topChromeEl.addEventListener("pointerenter", showTopChrome);
      topChromeEl.addEventListener("pointerleave", scheduleHideTopChrome);
      appState.cleanups.push(() => {
        clearTopHideTimer();
        topChromeEl.removeEventListener("pointerenter", showTopChrome);
        topChromeEl.removeEventListener("pointerleave", scheduleHideTopChrome);
      });
    }
    syncModelMenuResizeObserver();
    syncModelMenuListeners();
    appState.cleanups.push(() => {
      if (modelMenuResizeObserver) {
        try { modelMenuResizeObserver.disconnect(); } catch {}
        modelMenuResizeObserver = null;
      }
      unbindModelMenuListeners();
    });
    bindDropdown(providerTrigger, () => ({
      options: PROVIDER_OPTIONS,
      value: currentProvider(),
      onSelect: selectProvider,
    }));
    bindDropdown(effortTrigger, () => {
      const provider = currentProvider();
      if (provider === "deepseek") {
        return { options: DSH_EFFORT_OPTIONS, value: appState.settings.providers.deepseek.effort || "", onSelect: handleEffortSelect };
      }
      if (provider !== "antigravity" || agyModelSetsEffort(appState.settings.providers.antigravity.model)) return null;
      return { options: EFFORT_OPTIONS, value: appState.settings.providers.antigravity.effort || "", onSelect: handleEffortSelect };
    });
    bindDropdown(permissionTrigger, () => {
      if (appActions.isTutorMode()) return null;
      const provider = currentProvider();
      if (provider === "antigravity") {
        return { options: AG_MODE_OPTIONS, value: appState.settings.providers.antigravity.mode || "accept-edits", onSelect: handlePermissionSelect };
      }
      return { options: PERMISSION_OPTIONS, value: appState.settings.providers[provider].permission || "workspace-write", onSelect: handlePermissionSelect };
    });
    bindDropdown(approvalTrigger, () => {
      if (appActions.isTutorMode()) return null;
      if (currentProvider() !== "deepseek") return null;
      return { options: APPROVAL_OPTIONS, value: appState.settings.providers.deepseek.approval || "ask", onSelect: handleApprovalSelect };
    });
    bindDropdown(recentTrigger, () => {
      const recent = recentSessions();
      return {
        options: recent.map((session) => ({
          value: session.id,
          label: session.title,
          hint: session.titleStatus === "pending" ? "正在拟定标题…" : formatTime(session.updatedAt),
        })),
        value: appState.activeSessionId || "",
        onSelect: selectRecentSession,
        onDelete: (id) => { void deleteSessionById(id); },
        deleteTitle: "删除会话",
        align: "end",
        prefer: "down",
        disabled: !recent.length,
      };
    });
    modelOptionsEl.addEventListener("click", (event) => {
      const option = event.target.closest("[data-model-value]");
      if (option) setModelValue(option.dataset.modelValue);
    });
    modelCustomInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        setModelValue(modelCustomInput.value);
      }
    });
  }

  return {
    activeSession,
    persistSettings,
    persistSessions,
    createSession,
    ensureSession,
    renderTopControls,
    recentSessions,
    renderRuntimeOptions,
    formatModelFallbackLabel,
    renderModelPicker,
    renderModelMenu,
    positionModelMenu,
    unbindModelMenuListeners,
    syncModelMenuListeners,
    syncModelMenuResizeObserver,
    openModelMenu,
    closeModelMenu,
    setModelValue,
    loadModels,
    updateComposerState,
    renderContext,
    renderContextUsage,
    renderMessages,
    renderAll,
    openRenameDialog,
    currentProvider,
    handleEffortSelect,
    handlePermissionSelect,
    handleApprovalSelect,
    selectProvider,
    selectRecentSession,
    deleteSessionById,
    bindDropdown,
    handleWorkspaceChanged,
    refreshMessageTimes,
    bindViewEvents,
  };
}
