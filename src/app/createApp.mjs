import { ICON_CHECK, ICON_COPY } from "../constants.mjs";
import {
  closeFloatingDropdown,
  copyTextToClipboard,
  escapeHtml,
  getOwnerDoc,
  getOwnerWin,
} from "../dom.mjs";
import { parseMarkdownLinkTarget } from "../markdown.mjs";
import { bindMessagesDelegation } from "../questions.mjs";
import { normalizeSessions } from "../session.mjs";
import { normalizeSettings } from "../settings.mjs";
import { runtimeStore } from "../state.mjs";
import { normalizeTutorIndex } from "../tutor/model.mjs";
import { errorMessage } from "../utils.mjs";
import { resolveWorkspaceContext, scopeOf } from "../workspace.mjs";
import { createAppDom } from "./domScaffold.mjs";
import { createAppState } from "./appState.mjs";
import { createTutorSessionController } from "./tutorSession.mjs";
import { createTutorCanvasController } from "./tutorCanvas.mjs";
import { createComposerController } from "./composer.mjs";
import { createStreamingController } from "./streaming.mjs";
import { createViewController } from "./view.mjs";
import { createRunnerController } from "./runner.mjs";
export function createColumbiaApp(api, container, options = {}) {
  const dom = createAppDom(container);
  const appState = createAppState();
  const appActions = {};
  const ctx = { api, container, options, dom, state: appState, actions: appActions };

  Object.assign(
    appActions,
    createTutorSessionController(ctx),
    createTutorCanvasController(ctx),
    createComposerController(ctx),
    createStreamingController(ctx),
    createViewController(ctx),
    createRunnerController(ctx),
  );

  const {
    root,
    modelPicker,
    modelToggleBtn,
    modelMenu,
    modelCustomInput,
    messagesEl,
    composerBox,
    inputEl,
  } = dom;

  appActions.bindTutorCanvasEvents();
  appActions.bindStreamingEvents();
  appActions.bindViewEvents();
  appActions.bindComposerEvents();

  const homeOwnerDoc = root.ownerDocument;

  let observedOwnerDoc = homeOwnerDoc;

  let observedOwnerWin = observedOwnerDoc.defaultView || window;

  const checkOwnerDocumentChange = (fromTimer = false) => {
    if (appState.disposed) return false;
    const currentDoc = root.ownerDocument;
    if (!currentDoc || currentDoc === observedOwnerDoc) return false;
    const previousDoc = observedOwnerDoc;
    const previousWin = observedOwnerWin;
    observedOwnerDoc = currentDoc;
    observedOwnerWin = currentDoc.defaultView || null;
    const returningHome = currentDoc === homeOwnerDoc && previousDoc !== homeOwnerDoc;
    const previousDestroyed = Boolean(
      (previousWin && previousWin.closed) ||
      !previousDoc ||
      !previousDoc.defaultView
    );
    if ((previousDestroyed || (fromTimer && returningHome)) && typeof options.rebuild === "function") {
      options.rebuild();
      return true;
    }
    return false;
  };

  const closedDocumentWatcher = setInterval(() => checkOwnerDocumentChange(true), 100);

  appState.cleanups.push(() => clearInterval(closedDocumentWatcher));

  const unsubscribeSettings = (() => {
    const listener = (next) => {
      appState.settings = normalizeSettings(next);
      appActions.queueRender();
    };
    runtimeStore.settingsSubscribers.add(listener);
    return () => runtimeStore.settingsSubscribers.delete(listener);
  })();

  appState.cleanups.push(unsubscribeSettings);

  root.addEventListener("click", async (event) => {
    const sourceRef = event.target.closest?.("[data-tutor-source]");
    if (sourceRef) {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (appState.ready) void appActions.locateTutorSourceRef(sourceRef.dataset.tutorSource || "");
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button || !appState.ready || appState.rewindInFlight || appState.checkpointBusy) return;
    const action = button.dataset.action;
    if (action === "send") { appActions.handleSend(); return; }
    if (action === "tutor-start") { void appActions.startTutorOnboarding(); return; }
    if (action === "tutor-clear-all") { void appActions.clearTutorProjectContent(); return; }
    if (action === "set-mode") { void appActions.setTutorMode(button.dataset.mode || "agent"); return; }
    if (action === "tutor-zoom-out") { appActions.zoomTutorCanvasAt(appState.tutorCamera.zoom / 1.2); return; }
    if (action === "tutor-zoom-in") { appActions.zoomTutorCanvasAt(appState.tutorCamera.zoom * 1.2); return; }
    if (action === "tutor-fit") { appActions.fitTutorCanvas(); return; }
    if (action === "tutor-locate-active") { appActions.locateTutorActiveNode(); return; }
    if (action === "tutor-adjust") {
      appActions.switchTutorToOnboarding();
      return;
    }
    if (action === "tutor-accept-plan") { void appActions.acceptTutorProposal(); return; }
    if (action === "tutor-keep-current") { void appActions.keepCurrentTutorPath(); return; }
    if (action === "rename-tutor-branch-group") {
      appActions.openTutorBranchGroupRename(button.dataset.branchGroupId || "");
      return;
    }
    if (action === "select-tutor-node") {
      if (event.ctrlKey || event.metaKey) appActions.toggleTutorNodeSelection(button.dataset.nodeId || "");
      else void appActions.selectTutorNode(button.dataset.nodeId || "");
      return;
    }
    if (action === "remove-context") {
      appActions.removeContext(button.dataset.contextId || "");
      return;
    }
    if (action === "rename-session") {
      if (appActions.isTutorMode()) return;
      appActions.openRenameDialog();
      return;
    }
    if (action === "toggle-model-menu") {
      if (modelMenu.hidden) appActions.openModelMenu(); else appActions.closeModelMenu();
      return;
    }
    if (action === "apply-custom-model") {
      appActions.setModelValue(modelCustomInput.value);
      return;
    }
    if (action === "refresh-models") {
      const provider = appActions.activeSession() ? appActions.activeSession().provider : appState.settings.provider;
      if (provider === "antigravity" || provider === "deepseek") void appActions.loadModels(provider, true);
      return;
    }
    if (action === "toggle-sandbox") {
      if (appActions.isTutorMode()) return;
      const ag = appState.settings.providers.antigravity;
      ag.sandbox = !ag.sandbox;
      if (!ag.sandbox && ag.mode === "auto") ag.mode = "accept-edits";
      appActions.persistSettings();
      appActions.queueRender();
      return;
    }
    if (action === "new-session") {
      if (appActions.isTutorMode()) {
        api.notify("学习模式请在路径中选择节点，不能新建通用会话");
        return;
      }
      const current = appActions.activeSession();
      if (current && !current.messages.length && !appState.activeRuns.has(current.id)) {
        inputEl.focus();
        return;
      }
      appActions.createSession({ provider: current ? current.provider : appState.settings.provider });
      appActions.renderAll();
      inputEl.focus();
      return;
    }
    if (action === "settings") {
      api.ui.openSettings("settings");
      return;
    }
    if (action === "stop") {
      const session = appActions.activeSession();
      if (session) appActions.stopRun(appState.activeRuns.get(session.id));
      return;
    }
  });

  messagesEl.addEventListener("click", (event) => {
    const openPathBtn = event.target.closest("[data-open-path]");
    if (openPathBtn) {
      event.preventDefault();
      event.stopPropagation();
      let openPath = openPathBtn.dataset.openPath || "";
      if (openPath) {
        if (!/^[A-Za-z]:[\\/]/.test(openPath) && !openPath.startsWith("/")) {
          const ctx = resolveWorkspaceContext(api);
          if (ctx.cwd) {
            const sep = ctx.cwd.includes("\\") ? "\\" : "/";
            openPath = `${ctx.cwd.replace(/[\\/]+$/, "")}${sep}${openPath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep)}`;
          }
        }
        void Promise.resolve(api.workspace?.openFile?.(openPath, { targetGroup: "other" }))
          .catch(() => api.workspace?.openFile?.(openPath));
      }
      return;
    }
    const workflow = event.target.closest("[data-workflow] > summary")?.parentElement;
    if (workflow) workflow.dataset.workflowChoice = workflow.open ? "closed" : "open";
    const viewBtn = event.target.closest("[data-example-view]");
    if (viewBtn) {
      const example = viewBtn.closest("[data-columbia-example]");
      const raw = viewBtn.dataset.exampleView === "raw";
      if (example) {
        example.dataset.mode = raw ? "raw" : "preview";
        example.querySelector("[data-example-preview]").hidden = raw;
        example.querySelector("[data-example-raw]").hidden = !raw;
        example.querySelectorAll("[data-example-view]").forEach((button) =>
          button.setAttribute("aria-pressed", String(button === viewBtn)));
      }
      return;
    }
    const applyExampleBtn = event.target.closest("[data-example-apply]");
    if (applyExampleBtn) {
      const example = applyExampleBtn.closest("[data-columbia-example]");
      const rawEl = example && example.querySelector("[data-example-raw]");
      const msgId = applyExampleBtn.closest(".columbia-msg-assistant")?.dataset.messageId || "";
      const rawText = rawEl ? String(rawEl.value || "") : "";
      if (msgId && rawText) {
        const replaceLines = example.dataset.replaceLines === "true";
        void appActions.applyExampleToEditor(msgId, applyExampleBtn, rawText, replaceLines, example.dataset.exampleOriginal || "");
      }
      return;
    }
    const previewBtn = event.target.closest("[data-msg-image-preview]");
    if (previewBtn) {
      appActions.openImageLightbox(previewBtn.dataset.msgImagePreview, previewBtn.dataset.msgImageAlt || "图片预览");
      return;
    }
    const copyBtn = event.target.closest("[data-code-copy]");
    if (copyBtn) {
      const codeEl = copyBtn.closest(".columbia-code-block")?.querySelector("pre code");
      const codeText = codeEl ? codeEl.textContent || "" : "";
      if (codeText) {
        void copyTextToClipboard(codeText).then((ok) => {
          if (!ok) return;
          copyBtn.classList.add("is-copied");
          copyBtn.innerHTML = `${ICON_CHECK}<span>已复制</span>`;
          setTimeout(() => {
            if (!copyBtn.isConnected) return;
            copyBtn.classList.remove("is-copied");
            copyBtn.innerHTML = `${ICON_COPY}<span>复制</span>`;
          }, 1400);
        });
      }
      return;
    }
    const linkEl = event.target.closest("a.columbia-link[data-columbia-href]");
    if (linkEl) {
      event.preventDefault();
      const rawHref = linkEl.dataset.columbiaHref || linkEl.getAttribute("href") || "";
      const target = parseMarkdownLinkTarget(rawHref);
      if (!target) return;
      if (target.kind === "external") {
        if (api.ui && typeof api.ui.openExternalUrl === "function") {
          void api.ui.openExternalUrl(target.href);
        } else {
          getOwnerWin(root).open(target.href, "_blank", "noopener,noreferrer");
        }
        return;
      }
      if (target.kind === "file" && target.filePath) {
        let openPath = target.filePath;
        if (!/^[A-Za-z]:[\\/]/.test(openPath) && !openPath.startsWith("/")) {
          const ctx = resolveWorkspaceContext(api);
          if (ctx.cwd) {
            const sep = ctx.cwd.includes("\\") ? "\\" : "/";
            openPath = `${ctx.cwd.replace(/[\\/]+$/, "")}${sep}${openPath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep)}`;
          }
        }
        void Promise.resolve(api.workspace?.openFile?.(openPath, { targetGroup: "other" }))
          .catch(() => api.workspace?.openFile?.(openPath))
          .then(() => {
            if (target.line > 0) {
              setTimeout(() => {
                try {
                  const view = api.editor?.getView?.();
                  if (!view || !view.state?.doc) return;
                  const lineNo = Math.min(view.state.doc.lines, Math.max(1, target.line));
                  const lineObj = view.state.doc.line(lineNo);
                  view.dispatch({
                    selection: { anchor: lineObj.from },
                    scrollIntoView: true,
                  });
                  view.focus();
                } catch {}
              }, 60);
            }
          })
          .catch((err) => {
            api.notify("无法打开文件：" + errorMessage(err));
          });
      }
    }
  });

  bindMessagesDelegation(api, root, {
    getActiveSession: appActions.activeSession,
    retryMessage: appActions.retryMessage,
    rewindMessage: appActions.rewindMessage,
    toggleQuestionOption: appActions.toggleQuestionOption,
    setQuestionOther: appActions.setQuestionOther,
    hasQuestionAnswer: appActions.hasQuestionAnswer,
    submitQuestions: appActions.submitQuestions,
    respondPermission: appActions.respondPermission,
  });

  const messageTimeTimer = setInterval(appActions.refreshMessageTimes, 60_000);

  appState.cleanups.push(() => clearInterval(messageTimeTimer));

  const bindEvent = (name, listener) => {
    try {
      const off = api.on(name, listener);
      if (typeof off === "function") appState.cleanups.push(off);
    } catch {}
  };

  bindEvent("workspace:change", appActions.handleWorkspaceChanged);

  bindEvent("workspace:refresh", appActions.queueRender);

  bindEvent("tab:change", () => {
    const scope = scopeOf(resolveWorkspaceContext(api));
    if ([...appState.activeRuns.values()].some(run => run.scope !== scope) ||
        [...appState.runtimes.values()].some(runtime => runtime.session.scope !== scope)) appActions.handleWorkspaceChanged();
    else appActions.queueRender();
  });

  bindEvent("doc:open", appActions.queueRender);

  bindEvent("doc:save", appActions.queueRender);

  const onDocPointerDown = (event) => {
    const { pendingComposerFocus } = appState;
    if (pendingComposerFocus && !composerBox.contains(event.target)) {
      appActions.clearPendingComposerFocus();
    }
    if (!modelMenu.hidden && !modelPicker.contains(event.target)) appActions.closeModelMenu();
  };

  const onDocKeyDown = (event) => {
    if (event.key === "Escape" && !modelMenu.hidden) {
      appActions.closeModelMenu();
      modelToggleBtn.focus();
    }
  };

  const onWinFocus = () => {
    if (appState.pendingComposerFocus) {
      if (!appActions.flushPendingComposerFocus()) appActions.scheduleComposerFocusRetry();
    }
  };

  let boundDoc = null;

  let boundWin = null;

  function unbindDocListeners() {
    if (boundDoc) {
      boundDoc.removeEventListener("pointerdown", onDocPointerDown, true);
      boundDoc.removeEventListener("keydown", onDocKeyDown);
      boundDoc = null;
    }
    if (boundWin) {
      boundWin.removeEventListener("focus", onWinFocus);
      boundWin.removeEventListener("pagella-window-focus", onWinFocus);
      boundWin = null;
    }
  }

  function syncDocListeners() {
    const ownerDoc = getOwnerDoc(root);
    const ownerWin = getOwnerWin(root);
    if (ownerDoc === boundDoc && ownerWin === boundWin) return;
    unbindDocListeners();
    boundDoc = ownerDoc;
    boundWin = ownerWin;
    ownerDoc.addEventListener("pointerdown", onDocPointerDown, true);
    ownerDoc.addEventListener("keydown", onDocKeyDown);
    ownerWin.addEventListener("focus", onWinFocus);
    ownerWin.addEventListener("pagella-window-focus", onWinFocus);
  }
  appActions.syncDocListeners = syncDocListeners;

  const dockHost = root.closest("[data-dock-host]");

  const onDockReparent = () => {
    const {
      closeModelMenu, closeTutorNodeMenu, closeTutorGroupMenu, closeTutorBlankMenu,
      hideTutorTooltip, syncTutorDocListeners, syncTutorHostObservers,
      syncModelMenuListeners, syncModelMenuResizeObserver,
      flushPendingComposerFocus, scheduleComposerFocusRetry,
      applyTutorPanelGeometry, recenterTutorPinnedNode,
    } = appActions;
    if (checkOwnerDocumentChange()) return;
    closeFloatingDropdown();
    if (!modelMenu.hidden) closeModelMenu();
    if (appState.activeTutorPanCleanup) appState.activeTutorPanCleanup();
    if (appState.activeTutorNodeDragCleanup) appState.activeTutorNodeDragCleanup();
    if (appState.activeTutorGroupDragCleanup) appState.activeTutorGroupDragCleanup();
    if (appState.activeTutorGroupRenameCleanup) appState.activeTutorGroupRenameCleanup();
    if (appState.activeTutorMarqueeCleanup) appState.activeTutorMarqueeCleanup();
    if (appState.activeTutorPanelCleanup) appState.activeTutorPanelCleanup();
    closeTutorNodeMenu();
    closeTutorGroupMenu();
    closeTutorBlankMenu();
    hideTutorTooltip();
    appState.tutorNodeDragSuppressClick = null;
    appState.tutorMarqueeSuppressOnce = false;
    appState.tutorMarqueeSuppressUntil = 0;
    syncTutorDocListeners();
    syncTutorHostObservers();
    syncModelMenuListeners();
    syncModelMenuResizeObserver();
    syncDocListeners();
    if (appState.pendingComposerFocus) {
      if (!flushPendingComposerFocus()) scheduleComposerFocusRetry();
    }
    const ownerWin = getOwnerWin(root);
    const settleLayout = () => {
      if (appState.disposed) return;
      applyTutorPanelGeometry();
      recenterTutorPinnedNode();
    };
    if (typeof ownerWin.requestAnimationFrame === "function") ownerWin.requestAnimationFrame(settleLayout);
    else ownerWin.setTimeout(settleLayout, 16);
  };

  syncDocListeners();

  if (dockHost) dockHost.addEventListener("md-dock-reparent", onDockReparent);

  appState.cleanups.push(() => {
    appActions.clearPendingComposerFocus();
    closeFloatingDropdown();
    unbindDocListeners();
    if (dockHost) dockHost.removeEventListener("md-dock-reparent", onDockReparent);
  });

  async function init() {
    messagesEl.innerHTML = `<div class="columbia-loading">正在加载 Columbia…</div>`;
    try {
      await Promise.all([runtimeStore.sessionWrites, runtimeStore.settingsWrites]);
      let tutorIndexReadFailed = false;
      const [storedSettings, storedSessions, storedTutorIndex] = await Promise.all([
        api.storage.get("settings"),
        api.storage.get("sessions"),
        api.storage.get("tutor.v1.index").catch((error) => {
          tutorIndexReadFailed = true;
          api.notify("学习索引读取失败，已暂停学习模式并保留原有记录：" + errorMessage(error));
          return null;
        }),
      ]);
      if (appState.disposed) return;
      if (storedSessions != null && (!Array.isArray(storedSessions) ||
        new Set(storedSessions.map(s => s?.id)).size !== storedSessions.length || storedSessions.some(s =>
        !s || typeof s.id !== "string" || !Array.isArray(s.messages) ||
        new Set(s.messages.map(m => m?.id)).size !== s.messages.length ||
        s.messages.some(m => !m || typeof m.id !== "string" || typeof m.content !== "string" || !["assistant", "user"].includes(m.role))))) {
        throw new Error("会话结构异常，已停止写入，请检查存储备份");
      }
      if (storedSettings != null && (Array.isArray(storedSettings) || typeof storedSettings !== "object")) throw new Error("设置格式异常");
      appState.settings = normalizeSettings(storedSettings);
      runtimeStore.latestSettings = appState.settings;
      appState.sessions = normalizeSessions(storedSessions);
      const normalizedTutorIndex = normalizeTutorIndex(storedTutorIndex);
      const indexHealthy = !tutorIndexReadFailed && normalizedTutorIndex.valid && normalizedTutorIndex.warnings.length === 0;
      appState.tutorIndexWritable = indexHealthy;
      if (!indexHealthy) {
        if (!tutorIndexReadFailed) {
          if (normalizedTutorIndex.valid) {
            for (const warning of normalizedTutorIndex.warnings) api.notify(warning);
          }
          api.notify(normalizedTutorIndex.valid
            ? "学习索引含有格式异常记录，已暂停学习模式并保留原有记录"
            : "学习索引格式无效，已暂停学习模式并保留原有记录");
        }
        appState.tutorIndex = {
          schemaVersion: 1,
          mode: "agent",
          projects: normalizedTutorIndex.valid ? normalizedTutorIndex.value.projects : [],
        };
      } else {
        appState.tutorIndex = normalizedTutorIndex.value;
      }
      if (!appState.sessions.length) appActions.createSession({ persist: false });
      const generalSessions = [...appState.sessions]
        .filter((session) => !appActions.isTutorSession(session))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      appState.lastAgentSessionId = generalSessions[0]?.id || null;
      appState.activeSessionId = generalSessions[0]?.id || appState.sessions[0]?.id || null;
      appState.ready = true;
      if (!generalSessions.length && appState.tutorIndex.mode !== "tutor") {
        appActions.createSession({ provider: appState.settings.provider, persist: false });
        appState.lastAgentSessionId = appState.activeSessionId;
        await appActions.persistSessions();
      }
      if (appState.tutorIndex.mode === "tutor") {
        const entered = await appActions.enterTutorForCurrentDoc();
        if (!entered && appState.tutorIndex.mode === "tutor") {
          await appActions.activateAgentWorkspace();
        }
      }
      if (typeof options.consumePendingTutor === "function" && options.consumePendingTutor()) {
        await appActions.enterTutorForCurrentDoc();
      }
      appActions.renderAll();
      const queuedContexts = runtimeStore.pendingChatContexts.splice(0);
      for (const attachment of queuedContexts) appActions.addContext(attachment);
      if (queuedContexts.length || runtimeStore.pendingFocusAfterMount) {
        const { scheduleComposerFocus } = appActions;
        runtimeStore.pendingFocusAfterMount = false;
        scheduleComposerFocus({ focusWindow: true });
      }
    } catch (error) {
      if (!appState.disposed) {
        messagesEl.innerHTML = `<div class="columbia-msg-error">Columbia 初始化失败：${escapeHtml(errorMessage(error))}</div>`;
      }
    }
  }

  appActions.updateComposerState();

  void init();

  return {
    dispose() {
      appState.disposed = true;
      appState.sendRevision++;
      if (appState.workflowElapsedTimer) { clearInterval(appState.workflowElapsedTimer); appState.workflowElapsedTimer = null; }
      appActions.closeSuggestions();
      closeFloatingDropdown();
      for (const cleanup of appState.cleanups.splice(0)) {
        try { cleanup(); } catch {}
      }
      for (const runtime of [...appState.runtimes.values()]) {
        appActions.disposeRuntime(runtime);
      }
      appState.runtimes.clear();
      for (const run of appState.activeRuns.values()) {
        run.finished = true;
        if (run.handle) void run.handle.kill().catch(() => {});
      }
      appState.activeRuns.clear();
      for (const typewriter of appState.streamTypewriters.values()) {
        if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
        typewriter.done = true;
      }
      appState.streamTypewriters.clear();
      for (const tw of appState.thoughtTypewriters.values()) {
        if (tw.raf != null) cancelAnimationFrame(tw.raf);
        tw.done = true;
      }
      appState.thoughtTypewriters.clear();
      for (const job of appState.titleJobs.values()) {
        job.cancelled = true;
        try { if (job.cancel) job.cancel(); } catch {}
      }
      appState.titleJobs.clear();
      container.innerHTML = "";
    },
    addContext: appActions.addContext,
    focusComposer() {
      appActions.scheduleComposerFocus({ focusWindow: true });
    },
    enterTutorForCurrentDoc: appActions.enterTutorForCurrentDoc,
    getActiveSession: appActions.activeSession,
    rewindMessage: appActions.rewindMessage,
  };
}
