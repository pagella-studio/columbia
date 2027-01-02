import { probeProvider } from "./cli.mjs";
import {
  DEFAULT_AGENT_CONTENT,
  DEFAULT_AGENT_ID,
  MAX_AGENT_DOC_CHARS,
  MAX_AGENT_DOCS,
  PROVIDERS,
} from "./constants.mjs";
import { escapeHtml, openFloatingDropdown } from "./dom.mjs";
import { cloneDefaults, normalizeAgentFileName, normalizeSettings, savePluginSettings } from "./settings.mjs";
import { runtimeStore } from "./state.mjs";
import { errorMessage, uid } from "./utils.mjs";

export function renderColumbiaSettingsPage(api, container) {
  let draft = normalizeSettings(runtimeStore.latestSettings || cloneDefaults());
  let probeResults = {};
  let statusMessage = "";
  let pendingDeleteId = null;
  let focusAgentEditor = false;
  let renamingAgentId = null;
  let renameDraft = "";
  let focusAgentRename = false;
  let disposed = false;
  container.innerHTML = "";
  const root = document.createElement("div");
  root.className = "columbia-settings-page";
  container.append(root);

  const options = (values, selected) => values.map(([value, label]) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`
  ).join("");
  const probe = (provider) => {
    const result = probeResults[provider];
    if (!result) return "";
    if (result.ok) {
      return `<span class="columbia-probe ok" title="${escapeHtml(result.path || "")}"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 1.9 1.9 3.7-4.1"/></svg><span>检测成功</span><span class="columbia-probe-detail">${escapeHtml(result.output || "可用")}${result.path ? ` · ${escapeHtml(result.path)}` : ""}</span></span>`;
    }
    if (result.output === "检测中…") {
      return `<span class="columbia-probe pending"><span class="columbia-probe-spinner" aria-hidden="true"></span><span>${escapeHtml(result.output)}</span></span>`;
    }
    return `<span class="columbia-probe bad"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.8M8 11.2h.01"/></svg><span>${escapeHtml(result.output || "不可用")}</span></span>`;
  };

  function render() {
    if (disposed) return;
    const cfg = draft;
    const activeAgent = draft.agentDocs.find((doc) => doc.id === draft.activeAgentId) || draft.agentDocs[0];
    const canDeleteAgent = Boolean(activeAgent && activeAgent.id !== DEFAULT_AGENT_ID && !activeAgent.builtin);
    const isRenamingAgent = Boolean(renamingAgentId && activeAgent && renamingAgentId === activeAgent.id);
    root.innerHTML = `
      <header class="columbia-settings-title">
        <div>
          <h1>Columbia</h1>
        </div>
      </header>
      <div class="columbia-settings-sections">
        <section class="columbia-settings-section columbia-agent-section" data-agent-section>
          <div class="columbia-settings-provider-head">
            <h3>agent.md <small>Agent 指令文件</small></h3>
            <p>在此落笔你的风格与边界，随每次对话悄然生效。</p>
          </div>
          <div class="columbia-agent-toolbar">
            ${isRenamingAgent ? `<div class="columbia-agent-rename-wrap">
              <span class="columbia-agent-trigger-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3M6 8h4M6 10.5h4"/></svg></span>
              <input class="columbia-agent-rename-input" data-agent-rename value="${escapeHtml(renameDraft || activeAgent.name)}" maxlength="64" autocomplete="off" spellcheck="false" aria-label="重命名 agent.md">
              <button type="button" class="columbia-agent-rename-btn confirm" data-action="commit-agent-rename" title="确认" aria-label="确认"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg></button>
              <button type="button" class="columbia-agent-rename-btn" data-action="cancel-agent-rename" title="取消 (Esc)" aria-label="取消"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button>
            </div>` : `<button type="button" class="columbia-agent-trigger" data-action="agent-menu" aria-haspopup="listbox" title="切换 agent.md">
              <span class="columbia-agent-trigger-icon" aria-hidden="true"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3M6 8h4M6 10.5h4"/></svg></span>
              <span class="columbia-agent-trigger-text">
                <span class="columbia-agent-trigger-name">${escapeHtml(activeAgent.name)}</span>
                <span class="columbia-agent-trigger-kind">${activeAgent.builtin ? "内置默认 · 当前启用" : "自定义 · 当前启用"}</span>
              </span>
              <svg class="columbia-agent-trigger-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
            </button>`}
            <div class="columbia-agent-toolbar-actions">
              <button type="button" class="columbia-btn columbia-agent-icon-btn" data-action="rename-agent" title="${canDeleteAgent ? "重命名" : "默认不可重命名"}" aria-label="重命名" ${canDeleteAgent ? "" : "disabled"}><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5M3 13l.5-2.8 7.4-7.4a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L5.8 12.5 3 13z"/></svg></button>
              <button type="button" class="columbia-btn columbia-agent-new-btn" data-action="new-agent" title="新建" ${draft.agentDocs.length >= MAX_AGENT_DOCS ? "disabled" : ""}><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg><span>新建</span></button>
              <button type="button" class="columbia-btn columbia-agent-delete-btn" data-action="delete-agent" title="${canDeleteAgent ? "删除" : "默认不可删除"}" ${canDeleteAgent ? "" : "disabled"}><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3.5M9.2 7v3.5"/></svg><span>删除</span></button>
            </div>
          </div>
          ${pendingDeleteId === activeAgent.id && canDeleteAgent ? `<div class="columbia-agent-confirm"><span>确定删除「${escapeHtml(activeAgent.name)}」？保存设置后生效。</span><div class="columbia-agent-confirm-actions"><button type="button" class="columbia-btn" data-action="cancel-delete-agent">取消</button><button type="button" class="columbia-btn columbia-danger-btn" data-action="confirm-delete-agent">确认删除</button></div></div>` : ""}
          <label class="columbia-agent-editor-label">指令内容
            <textarea class="columbia-agent-editor" data-agent-content rows="14" maxlength="${MAX_AGENT_DOC_CHARS}" spellcheck="false" placeholder="写下这个 agent.md 的角色、写作风格与行为约束…">${escapeHtml(activeAgent.content)}</textarea>
          </label>
          <div class="columbia-agent-meta">
            <span>${activeAgent.builtin ? "内置 agent.md：可编辑内容，不可删除。" : "自定义 agent.md：自动使用 agent-N.md 文件名，可切换或删除。"}保存后对下一条消息生效。</span>
            <span data-role="agent-count">${activeAgent.content.length} / ${MAX_AGENT_DOC_CHARS}</span>
          </div>
        </section>
        <section class="columbia-settings-section">
          <div class="columbia-settings-provider-head">
            <h3>Antigravity CLI</h3>
            <p>需要本机安装并登录 Antigravity CLI；Columbia 不内置 CLI，也不保存账号凭据。</p>
          </div>
          <label>可执行文件<input class="columbia-mono-input" data-setting="antigravity.executable" value="${escapeHtml(cfg.providers.antigravity.executable)}" placeholder="留空自动检测，或填写完整路径"></label>
          <div class="columbia-settings-grid">
            <label>默认模型<input data-setting="antigravity.model" value="${escapeHtml(cfg.providers.antigravity.model)}" placeholder="留空使用 CLI 默认；也可在输入框中选择"></label>
          </div>
          <div class="columbia-settings-row"><button type="button" class="columbia-btn" data-probe="antigravity">${PROVIDERS.antigravity.probeLabel}</button>${probe("antigravity")}</div>
        </section>
        <section class="columbia-settings-section">
          <div class="columbia-settings-provider-head">
            <h3>Codex CLI</h3>
            <p>需要本机安装 Codex CLI 并完成 <code>codex login</code> 或 API 凭据配置。</p>
          </div>
          <label>可执行文件<input class="columbia-mono-input" data-setting="codex.executable" value="${escapeHtml(cfg.providers.codex.executable)}" placeholder="留空自动检测，或填写完整路径"></label>
          <div class="columbia-settings-grid">
            <label>默认模型<input data-setting="codex.model" value="${escapeHtml(cfg.providers.codex.model)}" placeholder="留空使用 CLI 默认；也可在输入框中填写模型 ID"></label>
          </div>
          <div class="columbia-settings-row"><button type="button" class="columbia-btn" data-probe="codex">${PROVIDERS.codex.probeLabel}</button>${probe("codex")}</div>
        </section>
        <section class="columbia-settings-section">
          <div class="columbia-settings-provider-head">
            <h3>DeepSeek Harness</h3>
            <p>需要本机已安装并配置 DeepSeek Harness；若无法自动定位其运行入口，请填写完整路径。</p>
          </div>
          <label>运行入口<input class="columbia-mono-input" data-setting="deepseek.executable" value="${escapeHtml(cfg.providers.deepseek.executable)}" placeholder="留空自动检测，或填写完整路径"></label>
          <p class="columbia-settings-note">模型由 DeepSeek Harness 的配置与凭据服务管理；权限与审批策略在对话输入框底部调整。</p>
          <div class="columbia-settings-row"><button type="button" class="columbia-btn" data-probe="deepseek">${PROVIDERS.deepseek.probeLabel}</button>${probe("deepseek")}</div>
        </section>
        <p class="columbia-settings-note">提示：模型、推理强度与权限是会话运行选项，统一在对话输入框底部修改；此处只保存默认模型与启动入口路径。</p>
      </div>
      <footer class="columbia-settings-footer">
        <span class="columbia-settings-status" data-role="status">${escapeHtml(statusMessage)}</span>
        <div class="columbia-settings-footer-actions">
          <button type="button" class="columbia-btn" data-action="reset-settings">恢复默认</button>
          <button type="button" class="columbia-btn columbia-primary-btn" data-action="save-settings">保存</button>
        </div>
      </footer>`;
    if (focusAgentEditor) {
      focusAgentEditor = false;
      requestAnimationFrame(() => {
        const editor = root.querySelector("[data-agent-content]");
        if (editor) {
          editor.focus();
          editor.setSelectionRange(editor.value.length, editor.value.length);
        }
      });
    }
    if (focusAgentRename) {
      focusAgentRename = false;
      requestAnimationFrame(() => {
        const renameInput = root.querySelector("[data-agent-rename]");
        if (renameInput) {
          renameInput.focus();
          const dot = renameInput.value.lastIndexOf(".");
          renameInput.setSelectionRange(0, dot > 0 ? dot : renameInput.value.length);
        }
      });
    }
  }

  function commitAgentRename() {
    const doc = draft.agentDocs.find((item) => item.id === renamingAgentId);
    if (!doc || doc.builtin || doc.id === DEFAULT_AGENT_ID) {
      renamingAgentId = null;
      renameDraft = "";
      render();
      return;
    }
    const nextName = normalizeAgentFileName(renameDraft || doc.name);
    if (nextName.toLowerCase() === "agent.md") {
      statusMessage = "agent.md 是内置默认文件名，请换一个名称";
      focusAgentRename = true;
      render();
      return;
    }
    if (draft.agentDocs.some((other) => other.id !== doc.id && other.name.toLowerCase() === nextName.toLowerCase())) {
      statusMessage = `已存在 ${nextName}，请换一个名称`;
      focusAgentRename = true;
      render();
      return;
    }
    doc.name = nextName;
    renamingAgentId = null;
    renameDraft = "";
    statusMessage = `已重命名为 ${nextName}，点击保存生效`;
    render();
  }

  function cancelAgentRename() {
    renamingAgentId = null;
    renameDraft = "";
    render();
  }

  root.addEventListener("input", (event) => {
    const agentRename = event.target.closest("[data-agent-rename]");
    if (agentRename) {
      renameDraft = agentRename.value;
      return;
    }
    const agentContent = event.target.closest("[data-agent-content]");
    if (agentContent) {
      const doc = draft.agentDocs.find((item) => item.id === draft.activeAgentId);
      if (doc) {
        doc.content = agentContent.value.slice(0, MAX_AGENT_DOC_CHARS);
        const counter = root.querySelector('[data-role="agent-count"]');
        if (counter) counter.textContent = `${doc.content.length} / ${MAX_AGENT_DOC_CHARS}`;
      }
      return;
    }
    const input = event.target.closest("[data-setting]");
    if (!input) return;
    const [provider, key] = input.dataset.setting.split(".");
    if (!draft.providers[provider]) return;
    draft.providers[provider][key] = input.type === "checkbox" ? input.checked : input.value;
  });
  root.addEventListener("change", (event) => {
    const input = event.target.closest("[data-setting]");
    if (!input) return;
    const [provider, key] = input.dataset.setting.split(".");
    if (!draft.providers[provider]) return;
    draft.providers[provider][key] = input.type === "checkbox" ? input.checked : input.value;
  });
  root.addEventListener("keydown", (event) => {
    const renameInput = event.target.closest("[data-agent-rename]");
    if (!renameInput || event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitAgentRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelAgentRename();
    }
  });
  root.addEventListener("click", (event) => {
    const toggleBtn = event.target.closest("[data-toggle]");
    if (toggleBtn) {
      const [provider, key] = toggleBtn.dataset.toggle.split(".");
      if (draft.providers[provider]) {
        draft.providers[provider][key] = !draft.providers[provider][key];
        render();
      }
      return;
    }
    const probeBtn = event.target.closest("[data-probe]");
    if (probeBtn) {
      const provider = probeBtn.dataset.probe;
      if (!PROVIDERS[provider]) return;
      probeResults[provider] = { ok: false, output: "检测中…" };
      const file = draft.providers[provider].executable || PROVIDERS[provider].defaultExecutable;
      render();
      void probeProvider(api, provider, file).then((result) => {
        if (disposed) return;
        probeResults[provider] = result;
        render();
      });
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const activeAgent = draft.agentDocs.find((doc) => doc.id === draft.activeAgentId) || draft.agentDocs[0];
    if (button.dataset.action === "agent-menu") {
      openFloatingDropdown({
        trigger: button,
        options: draft.agentDocs.map((doc) => ({
          value: doc.id,
          label: doc.name,
          hint: doc.builtin ? "内置默认" : "自定义",
        })),
        value: draft.activeAgentId,
        prefer: "down",
        matchTriggerWidth: true,
        onSelect: (id) => {
          if (!draft.agentDocs.some((doc) => doc.id === id)) return;
          draft.activeAgentId = id;
          pendingDeleteId = null;
          renamingAgentId = null;
          renameDraft = "";
          statusMessage = "当前启用的 agent.md 已切换，点击保存生效";
          render();
        },
      });
    } else if (button.dataset.action === "rename-agent") {
      if (!activeAgent || activeAgent.builtin || activeAgent.id === DEFAULT_AGENT_ID) return;
      pendingDeleteId = null;
      renamingAgentId = activeAgent.id;
      renameDraft = activeAgent.name;
      focusAgentRename = true;
      statusMessage = "";
      render();
    } else if (button.dataset.action === "commit-agent-rename") {
      commitAgentRename();
    } else if (button.dataset.action === "cancel-agent-rename") {
      cancelAgentRename();
    } else if (button.dataset.action === "new-agent") {
      if (draft.agentDocs.length >= MAX_AGENT_DOCS) {
        statusMessage = `最多保存 ${MAX_AGENT_DOCS} 个 agent.md`;
        render();
        return;
      }
      const names = new Set(draft.agentDocs.map((doc) => doc.name.toLowerCase()));
      let index = 2;
      while (names.has(`agent-${index}.md`)) index++;
      const doc = {
        id: uid("agent"),
        name: `agent-${index}.md`,
        content: DEFAULT_AGENT_CONTENT,
        builtin: false,
      };
      draft.agentDocs.push(doc);
      draft.activeAgentId = doc.id;
      pendingDeleteId = null;
      renamingAgentId = null;
      renameDraft = "";
      focusAgentEditor = true;
      statusMessage = `已新建 ${doc.name}，点击保存生效`;
      render();
    } else if (button.dataset.action === "delete-agent") {
      if (!activeAgent || activeAgent.builtin || activeAgent.id === DEFAULT_AGENT_ID) return;
      renamingAgentId = null;
      renameDraft = "";
      pendingDeleteId = activeAgent.id;
      render();
    } else if (button.dataset.action === "cancel-delete-agent") {
      pendingDeleteId = null;
      render();
    } else if (button.dataset.action === "confirm-delete-agent") {
      if (!pendingDeleteId) return;
      const removed = draft.agentDocs.find((doc) => doc.id === pendingDeleteId);
      if (!removed || removed.builtin || removed.id === DEFAULT_AGENT_ID) {
        pendingDeleteId = null;
        render();
        return;
      }
      draft.agentDocs = draft.agentDocs.filter((doc) => doc.id !== pendingDeleteId);
      if (draft.activeAgentId === pendingDeleteId) draft.activeAgentId = DEFAULT_AGENT_ID;
      pendingDeleteId = null;
      statusMessage = `已删除 ${removed.name}，点击保存生效`;
      render();
    } else if (button.dataset.action === "save-settings") {
      pendingDeleteId = null;
      renamingAgentId = null;
      renameDraft = "";
      draft = JSON.parse(JSON.stringify(normalizeSettings(draft)));
      statusMessage = "正在保存…";
      root.inert = true;
      void savePluginSettings(api, draft).then(ok => {
        if (disposed) return;
        root.inert = false;
        statusMessage = ok ? "设置已保存" : "保存失败，请检查存储后重试";
        render();
      });
      render();
    } else if (button.dataset.action === "reset-settings") {
      pendingDeleteId = null;
      renamingAgentId = null;
      renameDraft = "";
      focusAgentRename = false;
      draft = cloneDefaults();
      probeResults = {};
      statusMessage = "已恢复默认值，点击保存生效";
      render();
    }
  });

  render();
  root.inert = true;
  void runtimeStore.settingsWrites.then(() => api.storage.get("settings")).then(stored => {
    if (disposed) return;
    if (stored != null && (typeof stored !== "object" || Array.isArray(stored))) throw new Error("设置格式异常");
    draft = normalizeSettings(stored);
    runtimeStore.latestSettings = draft;
    root.inert = false;
    render();
  }).catch(error => {
    if (!disposed) root.textContent = "读取设置失败，已停止写入：" + errorMessage(error);
  });
  return () => {
    disposed = true;
    container.innerHTML = "";
  };
}
