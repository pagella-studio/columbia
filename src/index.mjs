import { createColumbiaApp } from "./app/createApp.mjs";
import { buildChatContextAttachment } from "./session.mjs";
import { normalizeSettings } from "./settings.mjs";
import { renderColumbiaSettingsPage } from "./settingsPage.mjs";
import { runtimeStore } from "./state.mjs";
import { basenameOf, errorMessage, isPathInside, uid } from "./utils.mjs";
import { resolveWorkspaceContext, scopeOf } from "./workspace.mjs";

let unloaded = false;

export function activate(api) {
  unloaded = false;
  runtimeStore.pendingFocusAfterMount = false;
  runtimeStore.hostMathRenderer = api && api.ui && typeof api.ui.renderMath === "function"
    ? (expr, displayMode) => api.ui.renderMath(expr, Boolean(displayMode))
    : null;
  let app = null;
  let pendingTutorEntry = false;
  let settingsReady = false;
  let settingsOk = false;
  const loadedSettings = api.storage.get("settings").then(raw => {
    if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) throw new Error("设置格式异常");
    runtimeStore.latestSettings = normalizeSettings(raw);
    settingsReady = true;
    settingsOk = true;
    return true;
  }).catch(error => {
    settingsReady = true;
    settingsOk = false;
    api.notify("Columbia 设置读取失败：" + errorMessage(error));
    return false;
  });
  api.registerWorkspaceTab({
    id: "assistant",
    label: "Columbia",
    defaultSide: "right",
    openOnDemand: true,
    railIcon: "columbia",
    render(container) {
      if (app) {
        app.dispose();
        app = null;
      }
      let mounted = null;
      let active = true;
      const mount = () => {
        if (mounted) {
          const previous = mounted;
          mounted = null;
          previous.dispose();
        }
        container.innerHTML = "";
        const next = createColumbiaApp(api, container, {
          consumePendingTutor: () => {
            const pending = pendingTutorEntry;
            pendingTutorEntry = false;
            return pending;
          },
          rebuild: () => {
            if (!active || unloaded || mounted !== next) return;
            app = mount();
          },
        });
        mounted = next;
        app = next;
        return next;
      };
      mount();
      return () => {
        active = false;
        if (!mounted) return;
        const previous = mounted;
        mounted = null;
        previous.dispose();
        if (app === previous) app = null;
      };
    },
  });
  api.registerSettingsPage({
    id: "settings",
    label: "Columbia",
    keywords: "AI CLI Antigravity Codex DeepSeek Harness 模型 权限",
    after: "plugins",
    render(container) {
      return renderColumbiaSettingsPage(api, container);
    },
  });
  function addSelectionToChat(snapshot = api.editor.getSnapshot()) {
    const attachment = buildChatContextAttachment(snapshot);
    if (!attachment) {
      api.notify("请先打开文档或将光标放在需要引用的内容行上");
      return;
    }
    const context = resolveWorkspaceContext(api);
    const path = attachment.isVirtual ? "" : (attachment.path || context.docPath);
    if (!context.cwd || (path && !isPathInside(path, context.cwd))) {
      api.notify("请先打开文稿所在的工作区");
      return;
    }
    const payload = { ...attachment, scope: scopeOf(context) };
    if (app && typeof app.addContext === "function") app.addContext(payload);
    else runtimeStore.pendingChatContexts.push(payload);
    runtimeStore.pendingFocusAfterMount = true;
    api.ui.openWorkspaceTab("assistant");
    if (!unloaded && app?.focusComposer) {
      runtimeStore.pendingFocusAfterMount = false;
      app.focusComposer();
    }
  }
  function addPathToChat(node) {
    if (!node || !node.path) return;
    const context = resolveWorkspaceContext(api);
    const inWorkspace = Boolean(
      (context.cwd && isPathInside(node.path, context.cwd)) ||
      context.folders.some((folder) => isPathInside(node.path, folder))
    );
    if (!inWorkspace) {
      api.notify("请先打开该路径所在的工作区");
      return;
    }
    const payload = {
      id: uid("ctx"),
      kind: node.isDir ? "folder" : "file",
      path: String(node.path),
      name: String(node.name || basenameOf(node.path) || node.path),
      scope: scopeOf(context),
    };
    if (app && typeof app.addContext === "function") app.addContext(payload);
    else runtimeStore.pendingChatContexts.push(payload);
    runtimeStore.pendingFocusAfterMount = true;
    api.ui.openWorkspaceTab("assistant");
    if (!unloaded && app?.focusComposer) {
      runtimeStore.pendingFocusAfterMount = false;
      app.focusComposer();
    }
  }
  async function openTutorFromEditor() {
    if (app && typeof app.enterTutorForCurrentDoc === "function") {
      api.ui.openWorkspaceTab("assistant");
      const started = await app.enterTutorForCurrentDoc();
      if (started && app && typeof app.focusComposer === "function") app.focusComposer();
      return;
    }
    const snapshot = api.editor?.getSnapshot?.() || null;
    if (!snapshot || !String(snapshot.markdown ?? "").trim()) {
      api.notify("当前文档为空，无法开始学习");
      return;
    }
    pendingTutorEntry = true;
    api.ui.openWorkspaceTab("assistant");
  }
  api.registerEditorCommand({
    id: "add-to-chat",
    label: "Ask Columbia",
    category: "Columbia",
    shortcut: "Ctrl+L",
    showInEditorMenu: true,
    run: async () => {
      if (settingsReady) {
        if (settingsOk && !unloaded) addSelectionToChat();
        return;
      }
      if (!await loadedSettings || unloaded) return;
      await runtimeStore.settingsWrites;
      if (!unloaded) addSelectionToChat();
    },
    runOnPreviewSelection: async (snapshot) => {
      if (settingsReady) {
        if (settingsOk && !unloaded) addSelectionToChat(snapshot);
        return;
      }
      const scope = scopeOf(resolveWorkspaceContext(api));
      if (!await loadedSettings || unloaded) return;
      await runtimeStore.settingsWrites;
      if (!unloaded && scope === scopeOf(resolveWorkspaceContext(api))) addSelectionToChat(snapshot);
    },
  });
  api.registerEditorCommand({
    id: "learn-with-columbia",
    label: "用 Columbia 学习",
    category: "Columbia",
    showInEditorMenu: true,
    run: async () => {
      if (!settingsReady) {
        if (!await loadedSettings || unloaded) return;
        await runtimeStore.settingsWrites;
      }
      if (!settingsOk || unloaded) return;
      await openTutorFromEditor();
    },
  });
  api.registerContextMenuItem?.({
    id: "ask-columbia",
    label: "Ask Columbia",
    target: "file-tree",
    onClick: async (node) => {
      if (settingsReady) {
        if (settingsOk && !unloaded) addPathToChat(node);
        return;
      }
      if (!await loadedSettings || unloaded) return;
      await runtimeStore.settingsWrites;
      if (!unloaded) addPathToChat(node);
    },
  });
  api.onUnload(() => {
    unloaded = true;
    runtimeStore.hostMathRenderer = null;
    for (const cancel of runtimeStore.pendingOneShot) cancel();
    if (app) { app.dispose(); app = null; }
  });
};
