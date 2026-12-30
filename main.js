(function () {
  "use strict";

  const PROVIDERS = {
    antigravity: {
      label: "Antigravity CLI",
      defaultExecutable: "agy",
      probeLabel: "检测 CLI",
      missingHint: "未找到 Antigravity CLI。请先安装并登录，或填写可执行文件的完整路径。",
      startupHint: "请确认已安装并登录 Antigravity CLI，或在独立设置页填写可执行文件的完整路径。",
    },
    codex: {
      label: "Codex CLI",
      defaultExecutable: "codex",
      probeLabel: "检测 CLI",
      missingHint: "未找到 Codex CLI。请先安装并完成登录，或填写可执行文件的完整路径。",
      startupHint: "请确认已安装并登录 Codex CLI，或在独立设置页填写可执行文件的完整路径。",
    },
    deepseek: {
      label: "DeepSeek Harness",
      defaultExecutable: "dsh",
      probeLabel: "检测运行时",
      missingHint: "未找到 DeepSeek Harness 的本地运行入口。请确认已安装并配置模型凭据，或填写其运行入口的完整路径。",
      startupHint: "请确认已安装并配置 DeepSeek Harness，或在独立设置页填写其运行入口的完整路径。",
    },
  };

  const MAX_AGENT_DOCS = 20;
  const MAX_AGENT_DOC_CHARS = 30000;
  const DEFAULT_AGENT_ID = "default";
  const DEFAULT_AGENT_CONTENT = [
    "# 我的 Columbia 自定义指令",
    "",
    "本文件只保存用户自定义偏好，作为宿主程序规则之外的补充；程序定位、当前母版、题注/引用与导出规则始终由 Pagella 自动提供。",
    "",
    "- 回答简洁直接，先给结论，再补充必要说明。",
    "- 修改文件前先理解当前内容，不修改与任务无关的部分。",
    "- 不确定的内容明确说明，不编造来源、事实或未读取的文件内容。",
  ].join("\n");
  const DEFAULT_AGENT_DOC = {
    id: DEFAULT_AGENT_ID,
    name: "agent.md",
    content: DEFAULT_AGENT_CONTENT,
    builtin: true,
  };

  const DEFAULT_SETTINGS = {
    settingsVersion: 3,
    provider: "deepseek",
    providers: {
      antigravity: { executable: "", model: "", effort: "", mode: "accept-edits", sandbox: true },
      codex: { executable: "", model: "", permission: "workspace-write" },
      deepseek: { executable: "", model: "", effort: "", permission: "workspace-write", approval: "ask" },
    },
    agentDocs: [DEFAULT_AGENT_DOC],
    activeAgentId: DEFAULT_AGENT_ID,
  };

  const EXECUTABLE_CANDIDATES = {
    antigravity: [
      "%USERPROFILE%\\.gemini\\bin\\agy.exe",
      "%APPDATA%\\npm\\agy.cmd",
      "%LOCALAPPDATA%\\Programs\\Antigravity\\agy.exe",
      "/usr/local/bin/agy",
      "/opt/homebrew/bin/agy",
    ],
    codex: [
      "%APPDATA%\\npm\\codex.cmd",
      "%LOCALAPPDATA%\\Programs\\ChatGPT\\codex.exe",
      "%USERPROFILE%\\.local\\bin\\codex.exe",
      "/usr/local/bin/codex",
      "/opt/homebrew/bin/codex",
    ],
    deepseek: [
      "%DSH_INSTALL_DIR%\\..\\..\\..\\..\\..\\..\\resources\\runtime\\cli\\bin\\dsh.cmd",
      "%LOCALAPPDATA%\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd",
      "%PROGRAMFILES%\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd",
      "%DSH_HOME%\\resources\\runtime\\cli\\bin\\dsh.cmd",
      "%USERPROFILE%\\.dsh\\bin\\dsh.cmd",
      "%APPDATA%\\npm\\dsh.cmd",
      "%LOCALAPPDATA%\\Programs\\DeepSeek Harness\\dsh.cmd",
      "%LOCALAPPDATA%\\Programs\\DeepSeek Harness\\bin\\dsh.cmd",
      "/usr/local/bin/dsh",
      "/opt/homebrew/bin/dsh",
    ],
  };

  let sessionWrites = Promise.resolve(true);
  let settingsWrites = Promise.resolve(true);
  let latestSettings = normalizeSettings(null);
  const settingsSubscribers = new Set();
  const MAX_CHAT_CONTEXTS = 8;
  const MAX_CHAT_CONTEXT_CHARS = 12000;
  const MAX_PROMPT_SELECTION_CHARS = 6000;
  const pendingChatContexts = [];
  let activeDropdown = null;

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  function normalizeAgentFileName(name) {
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

  function normalizeSettings(raw) {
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

  function savePluginSettings(api, next) {
    const normalized = normalizeSettings(next);
    settingsWrites = settingsWrites.then(async () => {
      try {
        await api.storage.set("settings", normalized);
        latestSettings = normalized;
        for (const listener of settingsSubscribers) listener(normalized);
        return true;
      } catch (error) {
        api.notify("设置保存失败：" + errorMessage(error));
        return false;
      }
    });
    return settingsWrites;
  }

  function uid(prefix) {
    try {
      return `${prefix}-${crypto.randomUUID()}`;
    } catch {
      return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function closeFloatingDropdown() {
    if (!activeDropdown) return;
    const current = activeDropdown;
    activeDropdown = null;
    try { current.cleanup(); } catch {}
  }

  function insertPlainTextInto(inputEl, text) {
    if (!inputEl || typeof text !== "string") return false;
    const ownerDoc = getOwnerDoc(inputEl);
    const ownerWin = getOwnerWin(inputEl);
    let sel = ownerWin.getSelection?.() || null;
    if (!sel || !sel.rangeCount || !inputEl.contains(sel.anchorNode)) {
      inputEl.focus?.({ preventScroll: true });
      sel = ownerWin.getSelection?.() || null;
      if (sel) {
        try {
          const endRange = ownerDoc.createRange();
          endRange.selectNodeContents(inputEl);
          endRange.collapse(false);
          sel.removeAllRanges();
          sel.addRange(endRange);
        } catch {}
      }
    }
    let inserted = false;
    try {
      if (typeof ownerDoc.execCommand === "function") {
        inserted = ownerDoc.execCommand("insertText", false, text);
      }
    } catch {}
    if (!inserted && sel && sel.rangeCount > 0 && inputEl.contains(sel.anchorNode)) {
      try {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = ownerDoc.createTextNode(text);
        range.insertNode(node);
        const nextRange = ownerDoc.createRange();
        nextRange.setStartAfter(node);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        inserted = true;
      } catch {}
    }
    return inserted;
  }

  function getOwnerDoc(el) {
    return el?.ownerDocument || document;
  }

  function getOwnerWin(el) {
    return getOwnerDoc(el).defaultView || window;
  }

  // Update tooltip text without re-adding native `title` while the host tooltip
  // controller has suppressed it into `data-md-tooltip` during hover.
  function setElementTitle(el, text) {
    if (!el) return;
    const value = String(text ?? "");
    const hasMdTooltip = Boolean(el.dataset && el.dataset.mdTooltip !== undefined);
    if (!value) {
      el.removeAttribute("title");
      if (hasMdTooltip) delete el.dataset.mdTooltip;
      return;
    }
    if (hasMdTooltip) {
      el.dataset.mdTooltip = value;
      el.removeAttribute("title");
    } else {
      el.title = value;
    }
  }

  function openFloatingDropdown({ trigger, options, value, onSelect, onDelete, deleteTitle = "删除", align = "start", prefer = "up", matchTriggerWidth = false }) {
    if (!trigger || !Array.isArray(options) || options.length === 0) return;
    if (activeDropdown && activeDropdown.trigger === trigger) {
      closeFloatingDropdown();
      return;
    }
    closeFloatingDropdown();
    const ownerDoc = getOwnerDoc(trigger);
    const ownerWin = getOwnerWin(trigger);
    const menu = ownerDoc.createElement("div");
    menu.className = "columbia-dropdown-menu";
    menu.setAttribute("role", "listbox");
    const hasDelete = typeof onDelete === "function";
    menu.innerHTML = options.map((option) => {
      const selected = option.value === value;
      const optionBtn = `<button type="button" class="columbia-dropdown-option${selected ? " selected" : ""}" role="option" aria-selected="${selected ? "true" : "false"}" data-dropdown-value="${escapeHtml(option.value)}"><span class="columbia-dropdown-text"><span class="columbia-dropdown-label">${escapeHtml(option.label)}</span>${option.hint ? `<span class="columbia-dropdown-hint">${escapeHtml(option.hint)}</span>` : ""}</span><svg class="columbia-dropdown-check" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg></button>`;
      if (!hasDelete) return optionBtn;
      const label = option.deleteLabel || deleteTitle;
      return `<div class="columbia-dropdown-row${selected ? " selected" : ""}">${optionBtn}<button type="button" class="columbia-dropdown-delete" data-dropdown-delete="${escapeHtml(option.value)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${ICON_TRASH}</button></div>`;
    }).join("");
    ownerDoc.body.appendChild(menu);
    const rect = trigger.getBoundingClientRect();
    if (matchTriggerWidth) {
      const width = Math.min(Math.max(rect.width, 184), ownerWin.innerWidth - 16);
      menu.style.width = `${width}px`;
      menu.style.minWidth = `${width}px`;
      menu.style.maxWidth = `${width}px`;
    }
    const menuRect = menu.getBoundingClientRect();
    let left = align === "end" ? rect.right - menuRect.width : rect.left;
    left = Math.max(8, Math.min(left, ownerWin.innerWidth - menuRect.width - 8));
    let top;
    const fitsAbove = rect.top - menuRect.height - 6 >= 8;
    const fitsBelow = rect.bottom + menuRect.height + 6 <= ownerWin.innerHeight - 8;
    if (prefer === "down" && fitsBelow) top = rect.bottom + 6;
    else if (fitsAbove) top = rect.top - menuRect.height - 6;
    else if (fitsBelow) top = rect.bottom + 6;
    else top = Math.max(8, Math.min(rect.bottom + 6, ownerWin.innerHeight - menuRect.height - 8));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    trigger.setAttribute("aria-expanded", "true");
    const onPointerDown = (event) => {
      if (!menu.contains(event.target) && !trigger.contains(event.target)) closeFloatingDropdown();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeFloatingDropdown();
        trigger.focus();
        return;
      }
      if (!menu.contains(ownerDoc.activeElement)) return;
      const buttons = [...menu.querySelectorAll(".columbia-dropdown-option")];
      if (!buttons.length) return;
      const index = buttons.indexOf(ownerDoc.activeElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    };
    const onViewportChange = () => closeFloatingDropdown();
    const onScroll = (event) => {
      const target = event?.target;
      if (target && menu.contains(target)) return;
      if (
        target
        && target !== ownerDoc
        && target !== ownerDoc.documentElement
        && !(typeof target.contains === "function" && target.contains(trigger))
      ) {
        return;
      }
      closeFloatingDropdown();
    };
    const onMenuClick = (event) => {
      const delButton = event.target.closest("[data-dropdown-delete]");
      if (delButton) {
        event.preventDefault();
        event.stopPropagation();
        const targetId = delButton.dataset.dropdownDelete;
        closeFloatingDropdown();
        if (typeof onDelete === "function") onDelete(targetId);
        return;
      }
      const button = event.target.closest("[data-dropdown-value]");
      if (!button) return;
      const next = button.dataset.dropdownValue;
      closeFloatingDropdown();
      onSelect(next);
    };
    menu.addEventListener("click", onMenuClick);
    ownerDoc.addEventListener("pointerdown", onPointerDown, true);
    ownerDoc.addEventListener("keydown", onKeyDown, true);
    ownerWin.addEventListener("resize", onViewportChange);
    ownerWin.addEventListener("scroll", onScroll, true);
    activeDropdown = {
      trigger,
      cleanup() {
        menu.remove();
        trigger.setAttribute("aria-expanded", "false");
        menu.removeEventListener("click", onMenuClick);
        ownerDoc.removeEventListener("pointerdown", onPointerDown, true);
        ownerDoc.removeEventListener("keydown", onKeyDown, true);
        ownerWin.removeEventListener("resize", onViewportChange);
        ownerWin.removeEventListener("scroll", onScroll, true);
      },
    };
  }

  function errorMessage(error) {
    if (!error) return "未知错误";
    if (typeof error === "string") return error;
    return error.message || String(error);
  }

  function stripAnsi(text) {
    return String(text || "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  }

  function summarize(value, max = 150) {
    let text = "";
    if (typeof value === "string") text = value;
    else {
      try { text = JSON.stringify(value); } catch { text = String(value); }
    }
    text = text.replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
  }

  function dirnameOf(filePath) {
    const normalized = String(filePath || "").replaceAll("/", "\\");
    const index = normalized.lastIndexOf("\\");
    return index > 0 ? normalized.slice(0, index) : "";
  }

  function basenameOf(filePath) {
    return String(filePath || "").split(/[\\/]/).pop() || String(filePath || "");
  }

  async function findProviderExecutable(api, provider, configured) {
    const value = String(configured || "").trim();
    const defaultName = (PROVIDERS[provider] && PROVIDERS[provider].defaultExecutable) || "";
    if (!api.process || typeof api.process.resolveExecutable !== "function") {
      return value || defaultName || null;
    }
    try {
      if (value && value !== defaultName) return (await api.process.resolveExecutable([value])) || null;
      const candidates = [defaultName, ...(EXECUTABLE_CANDIDATES[provider] || [])].filter(Boolean);
      return (await api.process.resolveExecutable(candidates)) || null;
    } catch {
      return null;
    }
  }

  async function resolveProviderExecutable(api, provider, configured) {
    const value = String(configured || "").trim();
    const defaultName = (PROVIDERS[provider] && PROVIDERS[provider].defaultExecutable) || "";
    const found = await findProviderExecutable(api, provider, value || defaultName);
    if (!found) throw new Error(PROVIDERS[provider].missingHint);
    return found;
  }

  function normalizedPath(value) {
    return String(value || "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  }

  function isPathInside(filePath, folder) {
    const file = normalizedPath(filePath);
    const root = normalizedPath(folder);
    return Boolean(root) && (file === root || file.startsWith(`${root}/`));
  }

  function resolveWorkspaceContext(api) {
    const folders = (api.workspace.getFolders() || []).filter(Boolean);
    let snapshot = null;
    try { snapshot = api.editor.getSnapshot(); } catch {}
    let doc = null;
    try { doc = api.getActiveDoc(); } catch {}
    const docPath = snapshot?.isVirtual ? "" : (snapshot?.path || doc?.path || "");
    let cwd = "";
    let label = "";
    if (docPath) {
      const containing = folders.filter(folder => isPathInside(docPath, folder)).sort((a,b) => b.length - a.length)[0];
      if (containing) { cwd = containing; label = basenameOf(containing); }
    }
    if (!cwd && folders.length) { cwd = folders[0]; label = basenameOf(cwd); }
    if (!cwd && docPath) { cwd = dirnameOf(docPath); label = basenameOf(cwd) || "文档目录"; }
    return { cwd, label, folders, snapshot, doc, docPath };
  }

  const MAX_CHECKPOINTS_PER_SESSION = 30;
  const checkpointStorageKey = (sessionId, messageId) => 'checkpoint:v2:' + sessionId + ':' + messageId;

  function scopeOf(ctx) {
    return JSON.stringify([normalizedPath(ctx.cwd), ...ctx.folders.map(normalizedPath).sort()]);
  }

  function writable(provider, cfg) {
    return provider === "antigravity" ? cfg.mode !== "plan" : cfg.permission !== "read-only";
  }

  // Track file tools only. A command string, a directory listing or a new tab is not evidence.
  function trackFile(run, path) {
    if (typeof path !== "string" || !/\.(md|markdown)$/i.test(path)) return;
    const file = path.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
    if (file.split("/").includes("..")) return;
    const absolute = /^(?:[a-z]:\/|\/)/i.test(file) ? file : run.cwd + "/" + file;
    if (isPathInside(absolute, run.cwd)) run.edited.add(normalizedPath(absolute));
  }

  function trackTool(run, name, input) {
    if (!/^(edit|write|delete|create|replace_file_content|multi_replace_file_content|write_to_file|edit_file|write_file|delete_file|create_file)$/i.test(name)) return;
    if (typeof input === "string") {
      try { input = JSON.parse(input); } catch { return; }
    }
    trackFile(run, input?.file_path || input?.path || input?.Path || input?.TargetFile || input?.target_file);
  }

  async function readSnapshot(api, root) {
    const result = await api.workspace.snapshotMarkdown(root);
    if (!result || !result.files || result.skippedCount !== 0) {
      throw new Error("扫描不完整，跳过 " + (result?.skippedCount || 0) + " 项");
    }
    const files = new Map();
    for (const [path, content] of Object.entries(result.files)) {
      const key = normalizedPath(path);
      if (!isPathInside(path, root) || typeof content !== "string" || files.has(key)) throw new Error("文稿路径或内容不明确");
      files.set(key, { path, content });
    }
    return files;
  }

  async function sealCheckpoint(api, run) {
    const { message, baseline, cwd, scope, edited } = run;
    if (!message || !baseline) return;
    run.baseline = null;
    const post = await readSnapshot(api, cwd);
    // A native question is another execution phase of the same user turn.
    // Retain earlier changes instead of replacing their checkpoint with this phase.
    const changesByPath = new Map((run.previousCheckpointChanges || []).map(change => [normalizedPath(change.path), change]));
    for (const [key, earlier] of changesByPath) {
      const baselineText = baseline.get(key)?.content ?? null;
      const finalText = post.get(key)?.content ?? null;
      if (earlier.after !== baselineText || (!edited.has(key) && earlier.after !== finalText)) {
        throw new Error("两次执行之间文稿已有其他修改，无法安全合并检查点");
      }
    }
    for (const key of new Set([...baseline.keys(), ...post.keys()])) {
      const old = baseline.get(key), next = post.get(key);
      const before = old?.content ?? null, after = next?.content ?? null;
      if (before === after) continue;
      if (!edited.has(key)) {
        run.message.untracked = true;
        continue;
      }
      const earlier = changesByPath.get(key);
      changesByPath.set(key, { path: (next || old).path, before: earlier ? earlier.before : before, after });
    }
    const changes = [...changesByPath.values()].filter(change => change.before !== change.after);
    if (changes.length) {
      await api.storage.set(checkpointStorageKey(run.session.id, message.id), {
        version: 2, scope, root: cwd, sessionId: run.session.id, messageId: message.id, changes,
      });
    }
    if (!changes.length && run.previousCheckpointChanges?.length) {
      await api.storage.delete(checkpointStorageKey(run.session.id, message.id));
    }
    message.checkpoint = changes.length ? "ready" : "empty";
    if (message.untracked) api.notify("发现没有文件工具记录的变化，撤回不会触碰这些文件");
  }

  async function clearCheckpoints(api, sessionId, messages) {
    for (const msg of messages) {
      if (msg.role !== "user" || msg.checkpoint !== "ready") continue;
      try { await api.storage.delete(checkpointStorageKey(sessionId, msg.id)); }
      catch (error) { api.notify("未能清理检查点：" + errorMessage(error)); break; }
    }
  }

  async function planRewind(api, session, removed) {
    const ctx = resolveWorkspaceContext(api);
    const scope = scopeOf(ctx);
    const files = new Map();
    let untracked = false;
    for (const msg of [...removed].reverse()) {
      if (msg.role !== "user") continue;
      if (msg.scope !== scope) return { reason: "工作区已切换或旧记录缺少工作区标识" };
      if (msg.untracked) untracked = true;
      if (msg.checkpoint === "empty") continue;
      if (msg.checkpoint !== "ready") return { reason: "检查点已过期、未完成或不可用" };
      const cp = await api.storage.get(checkpointStorageKey(session.id, msg.id));
      if (!cp || cp.version !== 2 || cp.scope !== scope || normalizedPath(cp.root) !== normalizedPath(ctx.cwd)
        || cp.sessionId !== session.id || cp.messageId !== msg.id || !Array.isArray(cp.changes) || !cp.changes.length) {
        throw new Error("检查点缺失或不匹配，已保留原记录");
      }
      for (const item of cp.changes) {
        const { path, before, after } = item;
        if (!isPathInside(path, ctx.cwd) || ![before, after].every(v => v === null || typeof v === "string")) throw new Error("检查点内容无效");
        const key = normalizedPath(path);
        const later = files.get(key);
        if (later && later.before !== after) return { reason: "两次提问之间有其他修改，无法安全合并" };
        files.set(key, { path, before, after: later ? later.after : after });
      }
    }
    const changes = [...files.values()].filter(c => c.before !== c.after);
    if (!changes.length) return { reason: untracked ? "没有可确认归属的文件改动" : "没有需要恢复的文件" };
    const live = await readSnapshot(api, ctx.cwd);
    const tabs = api.workspace.getOpenTabs();
    for (const change of changes) {
      const key = normalizedPath(change.path);
      if ((live.get(key)?.content ?? null) !== change.after ||
        tabs.some(t => normalizedPath(t.path) === key && (t.dirty || t.loading))) {
        return { reason: "文件已有其他变化或未保存修改：" + change.path };
      }
    }
    return { root: ctx.cwd, scope, changes, untracked };
  }

  function chooseProviderSwitch(api, provider, sameScope) {
    return new Promise((resolve) => {
      let settled = false;
      let activeContainer = null;
      const finish = (choice) => {
        if (settled) return;
        settled = true;
        resolve(choice);
      };
      const label = providerLabel(provider);
      api.ui.openModal({
        title: `切换至 ${label}`,
        render(container, close) {
          activeContainer = container;
          container.innerHTML = `<div class="columbia-restore">
            <p>${sameScope
              ? `当前会话已有对话记录。你可以把当前历史带到 ${escapeHtml(label)} 继续，或保留原记录并新开独立会话。`
              : `当前会话属于其他工作区，无法携带历史切换。是否使用 ${escapeHtml(label)} 新开独立会话？`}</p>
            <div class="columbia-inline-buttons">
              <button type="button" class="columbia-btn" data-switch="cancel">取消</button>
              <button type="button" class="columbia-btn${sameScope ? "" : " columbia-primary-btn"}" data-switch="new">新开独立会话</button>
              ${sameScope ? `<button type="button" class="columbia-btn columbia-primary-btn" data-switch="carry">保留历史并切换</button>` : ""}
            </div>
          </div>`;
          for (const btn of container.querySelectorAll("[data-switch]")) {
            btn.onclick = () => { finish(btn.dataset.switch); close(); };
          }
          // Defer cancel so React StrictMode's immediate unmount/remount does not settle the promise before user interaction.
          return () => {
            if (activeContainer === container) activeContainer = null;
            queueMicrotask(() => {
              if (!activeContainer) finish("cancel");
            });
          };
        },
      });
    });
  }

  function confirmModal(api, { title, message, confirmLabel = "继续", cancelLabel = "取消" }) {
    return new Promise((resolve) => {
      let settled = false;
      let activeContainer = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      api.ui.openModal({
        title,
        render(container, close) {
          activeContainer = container;
          container.innerHTML = `<div class="columbia-restore">
            <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
            <div class="columbia-inline-buttons">
              <button type="button" class="columbia-btn" data-confirm="cancel">${escapeHtml(cancelLabel)}</button>
              <button type="button" class="columbia-btn columbia-primary-btn" data-confirm="ok">${escapeHtml(confirmLabel)}</button>
            </div>
          </div>`;
          container.querySelector('[data-confirm="cancel"]').onclick = () => { finish(false); close(); };
          container.querySelector('[data-confirm="ok"]').onclick = () => { finish(true); close(); };
          return () => {
            if (activeContainer === container) activeContainer = null;
            queueMicrotask(() => {
              if (!activeContainer) finish(false);
            });
          };
        },
      });
    });
  }

  function chooseRewind(api, plan, count) {
    return new Promise(resolve => {
      let activeContainer = null;
      api.ui.openModal({
        title: "撤回 " + count + " 轮对话", width: "wide",
        render(container, close) {
          activeContainer = container;
          const rows = (plan.changes || []).map(c => {
            const action = c.before === null ? "移除本轮新建文件" : c.after === null ? "恢复已删除文稿" : "恢复原文";
            return '<details><summary>' + action + ' · ' + escapeHtml(c.path) + '</summary></details>';
          }).join("");
          container.innerHTML = '<div class="columbia-restore"><p>' +
            escapeHtml(plan.reason || "请逐项核对。展开文件可查看回退差异，恢复前会在本机保留备份。") +
            (plan.untracked ? " 未确认归属的文件将保留。" : "") +
            '</p>' + rows + '<div class="columbia-inline-buttons"><button class="columbia-btn" data-rewind="cancel">取消</button>' +
            '<button class="columbia-btn" data-rewind="chat">仅撤回对话</button>' +
            (rows ? '<button class="columbia-btn columbia-primary-btn" data-rewind="both">恢复以上文件并撤回对话</button>' : "") +
            '</div></div>';
          container.querySelectorAll("details").forEach((el, i) => {
            el.ontoggle = () => {
              if (!el.open || el.childElementCount > 1) return;
              const c = plan.changes[i], diff = document.createElement("div");
              diff.className = "columbia-diff";
              diff.innerHTML = renderDiff(c.after || "", c.before || "");
              el.appendChild(diff);
            };
          });
          for (const btn of container.querySelectorAll("[data-rewind]")) {
            btn.onclick = () => { resolve(btn.dataset.rewind); close(); };
          }
          return () => {
            if (activeContainer === container) activeContainer = null;
            queueMicrotask(() => { if (!activeContainer) resolve("cancel"); });
          };
        },
      });
    });
  }


  function formatTime(timestamp) {
    try {
      return new Date(timestamp).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function formatRelativeTime(timestamp) {
    const time = Number(timestamp);
    if (!Number.isFinite(time) || time <= 0) return "";
    const diff = Math.max(0, Date.now() - time);
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < minute) return "刚刚";
    if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
    if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
    if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
    try {
      return new Date(time).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {
      return "";
    }
  }

  function formatAbsoluteTime(timestamp) {
    try {
      return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
    } catch {
      return "";
    }
  }

  const hasClipboard = () => typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function";
  async function copyTextToClipboard(text, contextEl = null) {
    const ownerDoc = getOwnerDoc(contextEl);
    const ownerWin = getOwnerWin(contextEl);
    try {
      const clip = ownerWin.navigator?.clipboard;
      if (clip && typeof clip.writeText === "function") {
        await clip.writeText(text);
        return true;
      }
      if (hasClipboard()) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const textarea = ownerDoc.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      ownerDoc.body.appendChild(textarea);
      textarea.select();
      const copied = ownerDoc.execCommand("copy");
      textarea.remove();
      return copied;
    } catch {
      return false;
    }
  }

  const ICON_COLUMBIA_LOGO = '<svg viewBox="0 0 100 100" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M47.1 76.2Q47.1 76.2 47.4 76.5Q47.6 76.7 47.9 76.9Q48.2 77.1 48.6 77.2Q48.9 77.3 49.4 77.3Q49.9 77.4 50.4 77.3Q51.0 77.2 51.4 77.1Q51.9 76.9 52.3 76.6Q52.7 76.3 52.7 76.2Q52.7 76.1 52.3 76.2Q51.9 76.3 51.3 76.3Q50.7 76.4 49.9 76.4Q49.1 76.4 48.5 76.3Q47.9 76.3 47.5 76.2Q47.2 76.1 47.1 76.2ZM43.5 72.6Q43.4 72.6 43.4 72.8Q43.5 72.9 43.6 73.0Q43.8 73.1 44.0 73.2Q44.2 73.3 44.8 73.4Q45.4 73.4 46.2 73.4Q47.1 73.4 47.7 73.5Q48.4 73.5 48.7 73.6Q49.1 73.7 50.0 73.7Q50.9 73.7 52.4 73.6Q53.9 73.5 54.8 73.4Q55.7 73.2 56.0 73.1Q56.3 72.9 56.4 72.8Q56.6 72.6 56.5 72.6Q56.5 72.5 56.2 72.5Q56.0 72.5 55.5 72.5Q55.1 72.6 54.5 72.5Q54.0 72.4 53.4 72.1Q52.8 71.9 52.2 71.8Q51.6 71.7 51.0 71.8Q50.4 71.9 49.9 71.9Q49.4 71.9 49.1 71.8Q48.7 71.6 48.1 71.7Q47.4 71.8 46.5 72.1Q45.6 72.4 45.0 72.5Q44.4 72.6 44.0 72.6Q43.6 72.5 43.5 72.6ZM53.0 66.5Q52.9 66.4 52.6 66.4Q52.4 66.3 52.1 66.4Q51.9 66.5 51.6 66.8Q51.3 67.0 51.4 67.1Q51.5 67.2 52.0 67.1Q52.5 66.9 52.7 66.8Q53.0 66.7 53.1 66.6Q53.1 66.6 53.0 66.5ZM46.8 66.5Q46.7 66.6 46.8 66.6Q46.8 66.7 47.1 66.8Q47.3 66.9 47.8 67.1Q48.3 67.2 48.5 67.1Q48.6 67.0 48.4 66.8Q48.1 66.5 47.9 66.4Q47.7 66.2 47.6 66.2Q47.4 66.1 47.3 66.2Q47.1 66.2 47.0 66.3Q46.9 66.4 46.8 66.5ZM32.4 53.2Q31.9 53.1 32.3 53.6Q32.7 54.0 32.8 54.3Q32.8 54.6 32.5 54.7Q32.1 54.8 32.2 54.9Q32.4 55.0 32.9 55.1Q33.5 55.2 33.8 55.3Q34.0 55.4 33.8 55.6Q33.7 55.7 33.6 55.8Q33.6 55.9 33.7 55.9Q33.8 56.0 34.0 56.0Q34.3 56.0 34.7 55.9Q35.1 55.9 35.3 56.0Q35.5 56.0 35.4 56.2Q35.4 56.3 35.8 56.4Q36.2 56.4 37.2 56.4Q38.1 56.4 39.0 56.2Q39.9 56.1 40.8 55.9Q41.7 55.6 42.3 55.6Q42.9 55.5 43.2 55.5Q43.6 55.6 43.6 55.5Q43.7 55.4 43.5 55.2Q43.4 55.0 43.2 54.9Q43.0 54.8 42.8 54.7Q42.6 54.6 41.9 54.6Q41.1 54.6 39.8 54.6Q38.5 54.7 37.1 54.4Q35.7 54.2 34.3 53.7Q32.9 53.2 32.4 53.2ZM67.6 53.1Q67.1 53.1 65.6 53.6Q64.2 54.2 62.8 54.4Q61.4 54.7 60.1 54.6Q58.7 54.6 57.9 54.7Q57.1 54.7 56.9 54.8Q56.6 54.9 56.4 55.1Q56.3 55.2 56.2 55.4Q56.1 55.5 56.2 55.5Q56.4 55.6 56.7 55.5Q57.1 55.5 57.7 55.6Q58.3 55.6 59.1 55.9Q60.0 56.1 60.9 56.2Q61.8 56.4 62.7 56.4Q63.6 56.4 64.1 56.4Q64.5 56.3 64.5 56.2Q64.4 56.0 64.6 56.0Q64.8 55.9 65.2 55.9Q65.7 56.0 65.9 55.9Q66.0 55.8 65.9 55.6Q65.9 55.5 66.1 55.3Q66.4 55.2 66.9 55.1Q67.5 55.0 67.6 54.9Q67.8 54.8 67.4 54.7Q67.1 54.6 67.1 54.3Q67.2 54.0 67.6 53.5Q68.1 53.1 67.6 53.1ZM68.7 47.1Q68.6 47.0 67.8 46.6Q67.0 46.2 66.2 45.9Q65.3 45.7 64.4 45.6Q63.4 45.6 62.3 45.7Q61.2 45.8 60.0 46.1Q58.8 46.3 58.0 46.6Q57.2 46.8 56.8 47.1Q56.5 47.3 56.2 47.6Q55.9 47.9 55.8 48.3Q55.6 48.7 56.6 48.6Q57.6 48.6 59.7 48.1Q61.9 47.6 63.3 47.3Q64.7 47.0 65.4 47.0Q66.0 47.0 66.7 47.0Q67.4 47.1 68.1 47.2Q68.7 47.3 68.7 47.1ZM31.1 47.1Q31.1 47.3 31.9 47.2Q32.6 47.1 33.3 47.0Q34.0 47.0 34.6 47.0Q35.2 47.0 36.5 47.3Q37.9 47.6 40.1 48.1Q42.2 48.6 43.2 48.7Q44.2 48.8 44.1 48.5Q44.0 48.1 43.8 47.8Q43.7 47.6 43.5 47.4Q43.3 47.1 42.4 46.9Q41.6 46.6 40.2 46.2Q38.7 45.9 37.6 45.7Q36.4 45.6 35.5 45.6Q34.6 45.7 33.7 45.9Q32.8 46.2 32.0 46.6Q31.2 47.0 31.1 47.1ZM41.3 5.9Q38.7 6.5 36.8 7.4Q34.9 8.2 33.6 9.1Q32.4 9.9 29.8 12.1Q27.3 14.4 25.3 16.9Q23.3 19.5 21.8 22.4Q20.2 25.3 19.3 27.9Q18.4 30.5 16.9 35.5Q15.5 40.6 14.2 46.4Q12.9 52.1 12.6 54.7Q12.4 57.3 12.4 59.4Q12.4 61.5 13.0 64.6Q13.6 67.8 14.8 69.9Q16.0 72.1 15.4 70.3Q14.7 68.5 14.4 66.1Q14.0 63.8 14.1 61.1Q14.2 58.4 14.8 55.8Q15.4 53.3 15.4 56.9Q15.3 60.6 15.7 63.9Q16.1 67.3 16.9 69.7Q17.6 72.1 18.3 73.4Q18.9 74.6 20.4 76.3Q21.8 78.0 20.9 75.3Q20.0 72.6 19.8 71.4Q19.6 70.1 19.7 68.9Q19.8 67.6 20.9 71.6Q22.1 75.6 22.9 77.2Q23.6 78.7 24.6 79.4Q25.5 80.1 25.1 78.9Q24.7 77.6 25.9 79.4Q27.2 81.2 28.6 81.9Q30.1 82.7 32.2 83.4Q34.2 84.1 33.0 82.1Q31.8 80.0 31.0 77.6Q30.2 75.3 30.4 75.4Q30.6 75.4 31.6 77.4Q32.7 79.3 33.9 78.8Q35.1 78.4 35.9 78.3Q36.8 78.2 36.9 78.4Q37.1 78.5 37.1 81.6Q37.2 84.8 36.7 86.9Q36.2 89.1 35.7 89.9Q35.2 90.8 34.4 91.6Q33.6 92.4 32.1 93.5Q30.5 94.6 32.2 94.0Q34.0 93.4 35.2 92.4Q36.5 91.4 37.5 91.8Q38.5 92.2 40.0 92.4Q41.5 92.5 43.1 92.2Q44.7 91.9 45.9 91.4Q47.2 90.9 49.4 89.8Q51.5 88.6 53.2 87.4Q54.9 86.1 58.1 83.2Q61.3 80.2 61.4 83.3Q61.5 86.4 62.1 88.2Q62.6 90.0 63.1 90.8Q63.6 91.6 64.3 92.2Q64.9 92.8 66.2 93.5Q67.4 94.1 68.4 94.4Q69.4 94.6 67.9 93.5Q66.4 92.5 65.5 91.6Q64.6 90.7 64.1 89.9Q63.6 89.2 63.2 87.1Q62.7 84.9 62.8 81.6Q62.9 78.4 64.1 78.4Q65.3 78.5 66.2 78.9Q67.2 79.3 68.2 77.3Q69.3 75.3 69.5 75.2Q69.6 75.2 68.9 77.5Q68.1 79.9 66.8 82.0Q65.5 84.1 67.8 83.4Q70.0 82.6 71.9 81.6Q73.8 80.6 74.8 79.8Q75.9 79.1 76.7 77.5Q77.5 76.0 78.3 73.9Q79.1 71.9 79.6 69.8Q80.1 67.6 80.2 68.6Q80.2 69.5 80.0 71.2Q79.8 72.8 78.9 75.4Q78.0 78.0 79.0 77.1Q80.0 76.1 81.2 74.1Q82.5 72.1 83.2 69.8Q84.0 67.5 84.5 64.0Q84.9 60.5 84.9 56.4Q84.8 52.4 85.4 55.1Q86.0 57.8 86.1 60.5Q86.1 63.2 85.8 65.2Q85.5 67.2 85.1 68.6Q84.7 70.0 85.5 68.5Q86.2 66.9 86.7 65.2Q87.2 63.5 87.4 60.2Q87.5 56.8 87.1 53.3Q86.6 49.8 85.5 45.1Q84.4 40.4 82.5 34.0Q80.6 27.6 79.3 24.8Q78.0 21.9 76.2 19.1Q74.4 16.4 72.2 14.1Q70.0 11.8 67.4 9.9Q64.7 8.0 62.5 7.1Q60.4 6.1 58.4 5.7Q56.5 5.3 54.7 5.3Q52.9 5.3 51.6 5.6Q50.2 5.9 48.5 5.6Q46.8 5.3 45.4 5.3Q43.9 5.3 41.3 5.9ZM76.4 48.8Q76.6 49.0 76.9 49.4Q77.1 49.7 77.3 50.3Q77.4 50.9 77.5 51.6Q77.5 52.4 77.4 53.2Q77.3 54.1 77.0 54.9Q76.7 55.8 76.4 56.7Q76.0 57.5 75.5 58.3Q75.1 59.1 75.0 58.7Q74.9 58.4 75.1 56.8Q75.4 55.3 75.6 53.9Q75.7 52.5 75.8 51.2Q75.9 50.0 76.0 49.3Q76.1 48.7 76.2 48.6Q76.3 48.6 76.4 48.8ZM23.5 48.7Q23.6 48.7 23.7 48.8Q23.8 48.9 23.9 49.5Q24.0 50.2 24.1 51.5Q24.1 52.8 24.3 54.2Q24.5 55.6 24.8 57.1Q25.0 58.5 24.9 58.9Q24.9 59.3 24.4 58.5Q24.0 57.8 23.6 57.0Q23.2 56.1 22.9 55.2Q22.6 54.2 22.5 53.4Q22.4 52.6 22.4 51.9Q22.4 51.2 22.4 50.7Q22.4 50.2 22.5 49.9Q22.6 49.7 22.8 49.4Q22.9 49.2 23.1 49.0Q23.3 48.8 23.5 48.7ZM38.8 31.7Q39.1 32.1 39.4 34.1Q39.6 36.1 39.8 37.6Q40.1 39.1 40.4 40.0Q40.6 40.9 41.0 41.8Q41.4 42.7 41.8 43.5Q42.2 44.3 42.5 44.7Q42.9 45.1 43.2 45.1Q43.6 45.1 43.6 44.5Q43.6 43.9 43.2 42.6Q42.9 41.3 42.7 40.1Q42.6 38.9 42.5 37.8Q42.5 36.7 42.7 36.9Q42.9 37.1 43.3 38.5Q43.7 40.0 44.1 41.2Q44.5 42.4 44.9 43.3Q45.4 44.2 46.6 44.7Q47.9 45.2 50.1 45.2Q52.2 45.3 53.2 44.7Q54.3 44.1 54.2 42.9Q54.1 41.7 54.2 41.7Q54.4 41.6 54.8 42.8Q55.2 44.0 55.9 44.5Q56.6 45.1 57.5 45.0Q58.5 44.9 59.0 44.2Q59.4 43.5 59.5 42.2Q59.5 40.9 59.5 39.7Q59.4 38.4 59.4 37.2Q59.3 35.9 59.4 35.8Q59.6 35.7 59.9 36.6Q60.3 37.6 60.7 38.9Q61.0 40.1 61.4 41.6Q61.7 43.1 62.0 43.8Q62.3 44.6 62.6 44.6Q62.9 44.6 63.0 44.5Q63.2 44.5 63.2 44.4Q63.3 44.3 63.3 43.7Q63.3 43.1 63.2 41.9Q63.2 40.7 63.4 40.8Q63.6 40.8 63.9 42.1Q64.3 43.4 64.9 44.1Q65.6 44.8 66.4 44.9Q67.3 45.1 68.0 45.2Q68.8 45.4 69.4 45.6Q70.1 45.8 70.4 46.7Q70.7 47.6 70.8 49.2Q70.8 50.9 70.7 52.3Q70.6 53.7 70.5 55.0Q70.3 56.3 70.0 57.5Q69.7 58.8 69.3 60.1Q68.9 61.3 68.5 62.3Q68.1 63.2 67.8 63.8Q67.5 64.4 67.1 65.0Q66.8 65.6 66.4 66.1Q66.0 66.6 66.1 66.7Q66.1 66.8 66.6 66.5Q67.1 66.3 67.6 66.0Q68.0 65.7 68.4 65.4Q68.8 65.0 69.0 64.9Q69.2 64.8 69.2 64.9Q69.3 65.1 69.1 65.6Q68.9 66.1 68.6 67.1Q68.2 68.0 67.7 69.0Q67.2 70.1 66.5 71.2Q65.9 72.4 64.9 73.6Q63.9 74.9 62.7 76.2Q61.5 77.5 60.3 78.6Q59.1 79.7 57.9 80.6Q56.8 81.5 55.7 82.1Q54.6 82.8 53.6 83.2Q52.6 83.7 51.8 83.9Q50.9 84.1 50.2 84.2Q49.5 84.2 48.9 84.1Q48.2 84.1 47.6 83.9Q47.0 83.7 46.3 83.4Q45.6 83.1 44.8 82.6Q44.1 82.2 43.2 81.6Q42.4 81.1 41.5 80.4Q40.6 79.6 39.7 78.8Q38.8 78.0 37.9 77.1Q36.9 76.1 36.2 75.3Q35.5 74.5 35.0 73.9Q34.5 73.2 34.0 72.5Q33.5 71.7 33.0 70.8Q32.5 69.9 32.1 69.0Q31.6 68.0 31.2 67.0Q30.9 66.0 30.7 65.4Q30.5 64.9 30.6 64.8Q30.6 64.8 31.1 65.0Q31.6 65.3 32.4 65.9Q33.3 66.5 33.4 66.2Q33.4 66.0 32.8 64.9Q32.1 63.8 31.5 62.6Q31.0 61.5 30.6 60.3Q30.2 59.1 29.9 57.7Q29.6 56.4 29.4 54.8Q29.1 53.3 29.1 51.8Q29.0 50.4 29.0 48.9Q29.0 47.5 29.1 46.8Q29.2 46.0 29.4 45.9Q29.6 45.8 30.4 45.6Q31.2 45.4 32.7 45.1Q34.2 44.8 34.9 44.3Q35.6 43.9 35.6 43.2Q35.6 42.6 35.7 41.8Q35.8 41.1 35.9 40.1Q36.1 39.2 36.3 38.3Q36.4 37.4 36.6 36.6Q36.9 35.9 37.2 34.8Q37.5 33.8 38.0 32.6Q38.5 31.4 38.8 31.7ZM43.2 30.4Q43.8 29.9 45.1 30.0Q46.3 30.1 47.7 30.2Q49.1 30.2 50.6 30.2Q52.1 30.2 53.3 30.2Q54.5 30.1 55.4 30.1Q56.3 30.0 56.8 30.4Q57.4 30.9 57.5 31.9Q57.7 32.9 57.1 33.5Q56.5 34.1 55.2 34.3Q53.8 34.5 52.0 34.6Q50.2 34.6 47.9 34.6Q45.7 34.5 44.5 34.5Q43.3 34.4 43.2 34.3Q43.1 34.2 43.0 33.6Q42.9 33.0 42.8 31.9Q42.7 30.9 43.2 30.4ZM33.3 27.1Q34.1 27.0 35.4 27.5Q36.6 28.0 36.9 28.8Q37.3 29.6 36.8 30.8Q36.4 32.0 35.5 32.4Q34.6 32.7 33.2 32.3Q31.9 31.9 31.3 31.4Q30.8 30.9 30.9 30.4Q31.1 29.8 31.4 29.2Q31.7 28.6 32.1 27.9Q32.5 27.2 33.3 27.1ZM66.0 27.0Q66.3 27.3 66.9 28.3Q67.4 29.3 67.9 30.2Q68.3 31.2 68.5 32.2Q68.8 33.1 68.7 33.3Q68.6 33.5 68.2 32.9Q67.7 32.3 66.7 32.2Q65.7 32.1 64.1 32.5Q62.4 33.0 61.4 32.7Q60.4 32.5 59.9 31.5Q59.5 30.6 60.0 29.9Q60.5 29.2 61.9 28.8Q63.4 28.4 64.2 28.1Q65.1 27.9 65.3 27.7Q65.5 27.6 65.6 27.4Q65.8 27.1 65.8 26.9Q65.8 26.6 66.0 27.0ZM56.4 14.3Q56.4 14.1 57.4 14.4Q58.4 14.7 59.5 15.1Q60.5 15.5 61.6 16.1Q62.7 16.6 63.6 17.2Q64.6 17.8 65.4 18.4Q66.1 19.0 67.0 19.9Q67.9 20.8 68.9 22.0Q69.9 23.2 70.6 23.6Q71.3 24.1 71.6 23.8Q72.0 23.5 72.3 23.1Q72.6 22.6 72.8 22.1Q73.0 21.6 73.0 21.1Q73.1 20.5 73.1 20.0Q73.0 19.5 72.8 18.8Q72.6 18.2 72.4 17.5Q72.1 16.7 72.2 16.7Q72.3 16.7 72.9 17.4Q73.4 18.0 74.2 19.1Q74.9 20.3 75.8 21.8Q76.7 23.4 77.5 25.1Q78.3 26.9 79.0 28.8Q79.7 30.8 80.0 31.8Q80.3 32.8 80.3 32.9Q80.3 33.0 80.0 32.6Q79.8 32.2 79.4 31.4Q78.9 30.5 78.5 29.8Q78.0 29.1 77.5 28.5Q77.1 27.9 76.7 27.6Q76.4 27.3 76.1 27.2Q75.9 27.2 75.4 27.4Q75.0 27.6 74.4 28.0Q73.7 28.4 73.5 28.9Q73.3 29.5 73.5 30.1Q73.8 30.8 74.0 31.6Q74.2 32.5 74.5 33.6Q74.7 34.7 74.9 35.6Q75.0 36.6 75.1 37.4Q75.2 38.2 75.2 39.0Q75.3 39.7 75.2 40.4Q75.2 41.0 75.0 40.6Q74.8 40.1 74.4 38.6Q73.9 37.1 73.5 35.9Q73.1 34.6 72.7 33.6Q72.3 32.6 71.6 31.1Q70.8 29.7 69.8 27.8Q68.7 26.0 67.6 24.4Q66.4 22.7 65.2 21.4Q63.9 20.0 62.9 19.0Q61.9 18.0 61.1 17.4Q60.2 16.7 59.3 16.1Q58.4 15.6 57.4 15.0Q56.4 14.4 56.4 14.3ZM43.7 14.1Q44.3 14.0 44.3 14.1Q44.3 14.1 43.8 14.4Q43.3 14.7 42.4 15.1Q41.5 15.6 40.7 16.1Q39.8 16.6 39.1 17.1Q38.3 17.7 37.6 18.3Q36.9 18.9 36.2 19.5Q35.6 20.1 34.9 20.8Q34.3 21.5 33.6 22.4Q32.9 23.2 32.3 24.1Q31.6 25.0 31.0 25.9Q30.4 26.9 29.8 27.9Q29.3 28.9 28.8 29.9Q28.3 30.9 27.8 32.0Q27.3 33.1 26.8 34.4Q26.4 35.6 26.0 36.8Q25.6 38.1 25.2 39.3Q24.9 40.5 24.7 40.9Q24.6 41.2 24.5 40.7Q24.5 40.2 24.5 39.4Q24.6 38.6 24.7 37.5Q24.8 36.4 25.1 35.1Q25.3 33.9 25.6 32.5Q26.0 31.1 25.9 30.3Q25.7 29.5 25.1 29.2Q24.4 28.9 24.0 28.8Q23.5 28.7 23.3 28.8Q23.1 28.9 22.8 29.1Q22.5 29.4 22.1 29.8Q21.8 30.2 21.3 30.9Q20.9 31.7 20.3 32.8Q19.7 33.9 19.4 34.5Q19.1 35.0 19.1 34.9Q19.1 34.9 19.4 33.9Q19.6 32.9 20.2 30.9Q20.8 28.9 21.4 27.4Q21.9 25.9 22.4 24.9Q22.8 23.9 23.3 23.0Q23.9 22.0 24.4 21.1Q25.0 20.2 25.7 19.2Q26.5 18.2 27.4 17.2Q28.4 16.1 28.6 16.0Q28.9 15.8 28.5 16.5Q28.1 17.3 27.9 17.9Q27.6 18.5 27.5 19.0Q27.3 19.5 27.3 20.0Q27.3 20.6 27.4 21.1Q27.4 21.7 27.6 22.1Q27.7 22.5 27.9 22.7Q28.1 22.9 28.3 23.1Q28.5 23.3 28.8 23.5Q29.0 23.6 29.5 23.3Q30.0 22.9 30.7 22.1Q31.4 21.2 32.2 20.4Q33.1 19.6 34.0 18.8Q34.9 18.1 35.9 17.4Q36.8 16.8 37.7 16.3Q38.6 15.8 39.7 15.4Q40.7 14.9 41.9 14.6Q43.1 14.2 43.7 14.1Z"/></svg>';
  const ICON_COPY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="10" height="10" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const ICON_CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
  const ICON_REWIND = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3.5M9.2 7v3.5"/></svg>';

  function normalizeContextUsage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const used = Number(raw.used);
    if (!Number.isFinite(used) || used < 0) return null;
    const size = Number(raw.size);
    const updatedAt = Number(raw.updatedAt);
    return {
      used: Math.round(used),
      ...(Number.isFinite(size) && size > 0 ? { size: Math.round(size) } : {}),
      ...(raw.estimated ? { estimated: true } : {}),
      ...(Number.isFinite(updatedAt) && updatedAt > 0 ? { updatedAt: Math.round(updatedAt) } : {}),
    };
  }

  function deriveContextUsageFromTurn(usage, existingContextUsage) {
    if (!usage || typeof usage !== "object") return existingContextUsage || null;
    const input = Number.isFinite(usage.input) ? usage.input : 0;
    const output = Number.isFinite(usage.output) ? usage.output : 0;
    const cachedRead = Number.isFinite(usage.cachedRead) ? usage.cachedRead : 0;
    const cachedWrite = Number.isFinite(usage.cachedWrite) ? usage.cachedWrite : 0;
    const total = Number.isFinite(usage.total) && usage.total > 0 ? usage.total : 0;
    const cachedInclusive = Boolean(usage.cachedReadInclusive)
      || (cachedRead > 0 && total > 0 && input + cachedRead + output > total);
    let promptTokens = cachedInclusive ? input : input + cachedRead;
    if (cachedWrite > 0 && !cachedInclusive && (total <= 0 || promptTokens + output + cachedWrite <= total)) {
      promptTokens += cachedWrite;
    }
    const fallbackUsed = promptTokens > 0 ? promptTokens : total;
    if (fallbackUsed <= 0) return existingContextUsage || null;
    const size = Number.isFinite(existingContextUsage?.size) && existingContextUsage.size > 0
      ? existingContextUsage.size
      : undefined;
    return normalizeContextUsage({
      used: fallbackUsed,
      ...(size ? { size } : {}),
      estimated: true,
      updatedAt: Date.now(),
    });
  }

  function normalizeUsage(usage) {
    if (!usage || typeof usage !== "object") return null;
    const input = usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens;
    const output = usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens;
    const total = usage.total_tokens ?? usage.totalTokens;
    const exclusiveCachedRead = usage.cachedReadTokens ?? usage.cached_read_tokens ?? usage.cache_read_input_tokens;
    const inclusiveCachedRead = usage.cached_input_tokens
      ?? usage.prompt_tokens_details?.cached_tokens
      ?? usage.input_tokens_details?.cached_tokens
      ?? usage.prompt_cache_hit_tokens;
    const legacyCachedRead = usage.cached_tokens;
    const cachedRead = exclusiveCachedRead ?? inclusiveCachedRead ?? legacyCachedRead;
    const cachedReadInclusive = exclusiveCachedRead == null && inclusiveCachedRead != null;
    const cachedWrite = usage.cachedWriteTokens ?? usage.cached_write_tokens ?? usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens;
    const thought = usage.thoughtTokens
      ?? usage.thought_tokens
      ?? usage.reasoning_tokens
      ?? usage.reasoning_output_tokens
      ?? usage.completion_tokens_details?.reasoning_tokens;
    const result = {};
    if (Number.isFinite(input)) result.input = input;
    if (Number.isFinite(output)) result.output = output;
    if (Number.isFinite(total)) result.total = total;
    if (Number.isFinite(cachedRead)) result.cachedRead = cachedRead;
    if (cachedReadInclusive && Number.isFinite(cachedRead)) result.cachedReadInclusive = true;
    if (Number.isFinite(cachedWrite)) result.cachedWrite = cachedWrite;
    if (Number.isFinite(thought)) result.thought = thought;
    return Object.keys(result).length ? result : null;
  }

  function summarizeSessionUsage(messages) {
    if (!Array.isArray(messages) || !messages.length) return null;
    let total = 0;
    let promptTotal = 0;
    let cachedRead = 0;
    let turns = 0;
    for (const msg of messages) {
      if (!msg || msg.role !== "assistant" || !msg.usage) continue;
      const u = msg.usage;
      const input = Number.isFinite(u.input) ? u.input : 0;
      const output = Number.isFinite(u.output) ? u.output : 0;
      const cRead = Number.isFinite(u.cachedRead) ? u.cachedRead : 0;
      const cWrite = Number.isFinite(u.cachedWrite) ? u.cachedWrite : 0;
      const cachedInclusive = Boolean(u.cachedReadInclusive)
        || (cRead > 0 && Number.isFinite(u.total) && u.total > 0 && input + cRead + output > u.total);
      const turnPrompt = input + (cachedInclusive ? 0 : cRead + cWrite);
      const turnTotal = Number.isFinite(u.total) && u.total > 0
        ? u.total
        : turnPrompt + output;
      if (turnTotal <= 0) continue;
      total += turnTotal;
      promptTotal += turnPrompt;
      cachedRead += cRead;
      turns++;
    }
    if (total <= 0) return null;
    const hitRate = cachedRead > 0 && promptTotal > 0
      ? Math.min(100, Math.round((cachedRead / promptTotal) * 100))
      : null;
    return {
      total: Math.round(total),
      cachedRead: Math.round(cachedRead),
      turns,
      ...(hitRate !== null ? { hitRate } : {}),
    };
  }

  function contextRingColor(ratio) {
    if (!Number.isFinite(ratio) || ratio <= 0.5) return "";
    const lerp = (a, b, t) => Math.round(a + (b - a) * t);
    const rgb = (c1, c2, t) =>
      `rgb(${lerp(c1[0], c2[0], t)}, ${lerp(c1[1], c2[1], t)}, ${lerp(c1[2], c2[2], t)})`;
    const neutral = [161, 161, 170]; // zinc-400
    const amber = [234, 179, 8];     // yellow-500
    const red = [239, 68, 68];       // red-500
    if (ratio <= 0.8) {
      return rgb(neutral, amber, Math.min(1, Math.max(0, (ratio - 0.5) / 0.3)));
    }
    return rgb(amber, red, Math.min(1, Math.max(0, (ratio - 0.8) / 0.2)));
  }

  function formatUsageCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "";
    if (n >= 1000000) {
      const m = n % 1048576 === 0 ? n / 1048576 : n / 1000000;
      return `${Number.isInteger(m) || m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
    }
    if (n >= 1000) {
      const k = n / 1000;
      return `${Number.isInteger(k) || k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
    }
    return String(Math.round(n));
  }

  function formatUsage(usage) {
    if (!usage) return "";
    const parts = [];
    if (usage.cachedRead > 0) {
      if (usage.input != null) {
        const freshInput = usage.cachedReadInclusive ? Math.max(0, usage.input - usage.cachedRead) : usage.input;
        parts.push(`新增 ${formatUsageCount(freshInput)}`);
      }
      const totalPrompt = usage.input != null
        ? (usage.cachedReadInclusive ? usage.input : usage.input + usage.cachedRead)
        : 0;
      const hitRate = totalPrompt > 0 ? Math.min(100, Math.round((usage.cachedRead / totalPrompt) * 100)) : null;
      parts.push(
        hitRate !== null
          ? `缓存 ${formatUsageCount(usage.cachedRead)} (${hitRate}%)`
          : `缓存 ${formatUsageCount(usage.cachedRead)}`
      );
      if (usage.cachedWrite > 0) parts.push(`写入 ${formatUsageCount(usage.cachedWrite)}`);
      if (usage.thought > 0) parts.push(`思考 ${formatUsageCount(usage.thought)}`);
      if (usage.output != null) parts.push(`输出 ${formatUsageCount(usage.output)}`);
      if (usage.total != null) parts.push(`总计 ${formatUsageCount(usage.total)}`);
    } else if (usage.input != null || usage.output != null) {
      if (usage.input != null) parts.push(`输入 ${formatUsageCount(usage.input)}`);
      if (usage.cachedWrite > 0) parts.push(`写入 ${formatUsageCount(usage.cachedWrite)}`);
      if (usage.thought > 0) parts.push(`思考 ${formatUsageCount(usage.thought)}`);
      if (usage.output != null) parts.push(`输出 ${formatUsageCount(usage.output)}`);
      if (usage.total != null) parts.push(`总计 ${formatUsageCount(usage.total)}`);
    } else if (usage.total != null) {
      parts.push(`总计 ${formatUsageCount(usage.total)} tokens`);
    }
    return parts.join(" · ");
  }

  let hostMathRenderer = null;

  const FALLBACK_MATH_COMMANDS = {
    "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ",
    "\\varepsilon": "ε", "\\epsilon": "ϵ", "\\zeta": "ζ", "\\eta": "η",
    "\\theta": "θ", "\\vartheta": "ϑ", "\\iota": "ι", "\\kappa": "κ",
    "\\lambda": "λ", "\\mu": "μ", "\\nu": "ν", "\\xi": "ξ",
    "\\pi": "π", "\\rho": "ρ", "\\sigma": "σ", "\\tau": "τ",
    "\\upsilon": "υ", "\\phi": "ϕ", "\\varphi": "φ", "\\chi": "χ",
    "\\psi": "ψ", "\\omega": "ω",
    "\\Gamma": "Γ", "\\Delta": "Δ", "\\Theta": "Θ", "\\Lambda": "Λ",
    "\\Xi": "Ξ", "\\Pi": "Π", "\\Sigma": "Σ", "\\Phi": "Φ",
    "\\Psi": "Ψ", "\\Omega": "Ω",
    "\\cdot": "·", "\\times": "×", "\\div": "÷", "\\pm": "±", "\\mp": "∓",
    "\\le": "≤", "\\leq": "≤", "\\ge": "≥", "\\geq": "≥",
    "\\ne": "≠", "\\neq": "≠", "\\approx": "≈", "\\equiv": "≡", "\\sim": "∼",
    "\\infty": "∞", "\\partial": "∂", "\\nabla": "∇",
    "\\sum": "∑", "\\prod": "∏", "\\int": "∫", "\\oint": "∮",
    "\\in": "∈", "\\notin": "∉", "\\subset": "⊂", "\\subseteq": "⊆",
    "\\cup": "∪", "\\cap": "∩", "\\forall": "∀", "\\exists": "∃",
    "\\to": "→", "\\rightarrow": "→", "\\leftarrow": "←",
    "\\Rightarrow": "⇒", "\\Leftarrow": "⇐", "\\Leftrightarrow": "⇔",
    "\\quad": " ", "\\qquad": "  ", "\\,": " ", "\\;": " ", "\\!": "",
  };

  function renderMathFallback(expr, displayMode) {
    let text = String(expr || "").trim();
    text = text
      .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, "")
      .replace(/\\(?:mathrm|text|operatorname|mathbf|mathit|boldsymbol|bf|rm)\{([^{}]*)\}/g, "$1")
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
      .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
      .replace(/\\[A-Za-z]+|\\[,;!]/g, (cmd) => (
        Object.prototype.hasOwnProperty.call(FALLBACK_MATH_COMMANDS, cmd)
          ? FALLBACK_MATH_COMMANDS[cmd]
          : cmd
      ));
    let html = escapeHtml(text)
      .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
      .replace(/\^([A-Za-z0-9*′'])/g, "<sup>$1</sup>")
      .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
      .replace(/_([A-Za-z0-9])/g, "<sub>$1</sub>");
    return `<span class="columbia-math-fallback${displayMode ? " is-display" : ""}">${html}</span>`;
  }

  function renderMathHtml(expr, displayMode, customRenderer) {
    const clean = String(expr || "").trim();
    if (!clean) return "";
    const fn = typeof customRenderer === "function"
      ? customRenderer
      : (typeof hostMathRenderer === "function"
        ? hostMathRenderer
        : (typeof globalThis !== "undefined" && globalThis.katex && typeof globalThis.katex.renderToString === "function"
          ? (tex, display) => globalThis.katex.renderToString(tex, { displayMode: Boolean(display), output: "html", throwOnError: false, strict: false })
          : null));
    if (fn) {
      try {
        const rendered = fn(clean, Boolean(displayMode));
        if (typeof rendered === "string" && rendered.trim()) return rendered;
      } catch {}
    }
    return renderMathFallback(clean, Boolean(displayMode));
  }

  function parseMarkdownLinkTarget(rawHref) {
    const trimmed = String(rawHref || "").trim().replace(/^<(.+)>$/, "$1").trim();
    if (!trimmed) return null;
    if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return null;
    if (/^(?:https?|mailto):/i.test(trimmed)) {
      return { kind: "external", href: trimmed, title: trimmed };
    }
    if (/^file:/i.test(trimmed)) {
      const hashIdx = trimmed.indexOf("#");
      const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
      const hash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";
      let filePath = rawBase.replace(/^file:\/\//i, "");
      if (/^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1);
      try { filePath = decodeURIComponent(filePath); } catch {}
      const lineMatch = /^L(\d+)(?:-L?(\d+))?$/i.exec(hash);
      const line = lineMatch ? Number(lineMatch[1]) : 0;
      const endLine = lineMatch && lineMatch[2] ? Number(lineMatch[2]) : line;
      const title = line > 0 ? `${filePath}:${line}` : filePath;
      return { kind: "file", href: trimmed, filePath, line, endLine, title };
    }
    if (/^[A-Za-z]:[\\/]/.test(trimmed) || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      const hashIdx = trimmed.indexOf("#");
      const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
      const hash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";
      let filePath = rawBase;
      try { filePath = decodeURIComponent(filePath); } catch {}
      const lineMatch = /^L?(\d+)(?:-L?(\d+))?$/i.exec(hash);
      const line = lineMatch ? Number(lineMatch[1]) : 0;
      const endLine = lineMatch && lineMatch[2] ? Number(lineMatch[2]) : line;
      return { kind: "file", href: trimmed, filePath, line, endLine, title: line > 0 ? `${filePath}:${line}` : filePath };
    }
    return null;
  }

  function renderMarkdown(source, options) {
    const text = String(source || "").replace(/\r\n?/g, "\n");
    const mathFn = options && typeof options.renderMath === "function" ? options.renderMath : null;
    let exampleIndex = 0;

    function splitTableCells(line) {
      let s = String(line || "").trim();
      if (s.startsWith("|")) s = s.slice(1);
      if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
      const cells = [];
      let cur = "";
      let inCode = 0;
      for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
          cur += "|";
          i += 1;
          continue;
        }
        if (ch === "`") {
          let run = 1;
          while (i + run < s.length && s[i + run] === "`") run += 1;
          cur += s.slice(i, i + run);
          if (inCode === 0) inCode = run;
          else if (inCode === run) inCode = 0;
          i += run - 1;
          continue;
        }
        if (ch === "|" && inCode === 0) {
          cells.push(cur.trim());
          cur = "";
          continue;
        }
        cur += ch;
      }
      cells.push(cur.trim());
      return cells;
    }

    function parseTableAlignments(line) {
      const s = String(line || "").trim();
      if (!s || !s.includes("|")) return null;
      const cells = splitTableCells(s);
      if (cells.length === 0) return null;
      const aligns = [];
      for (const cell of cells) {
        const c = cell.trim();
        if (!/^:?-{2,}:?$/.test(c)) return null;
        if (c.startsWith(":") && c.endsWith(":")) aligns.push("center");
        else if (c.endsWith(":")) aligns.push("right");
        else if (c.startsWith(":")) aligns.push("left");
        else aligns.push("");
      }
      return aligns;
    }

    function isHorizontalRule(line) {
      return /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
    }

    function renderInline(raw) {
      const input = String(raw || "");
      if (!input) return "";
      const tokens = [];
      const stash = (html) => {
        const id = tokens.length;
        tokens.push(html);
        return `\u0000M${id}\u0000`;
      };
      const restore = (str) => {
        let out = str;
        let prev = null;
        while (out !== prev) {
          prev = out;
          out = out.replace(/\u0000M(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? "");
        }
        return out;
      };

      // 1. Protect inline code spans (`...` or ``...``) first.
      let work = "";
      for (let i = 0; i < input.length; ) {
        if (input[i] === "`") {
          let run = 1;
          while (i + run < input.length && input[i + run] === "`") run += 1;
          const delim = "`".repeat(run);
          const close = input.indexOf(delim, i + run);
          if (close !== -1) {
            let code = input.slice(i + run, close);
            if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
              code = code.slice(1, -1);
            }
            work += stash(`<code class="columbia-inline-code">${escapeHtml(code)}</code>`);
            i = close + run;
            continue;
          }
          work += delim;
          i += run;
          continue;
        }
        work += input[i];
        i += 1;
      }

      // 2. Protect inline LaTeX math (\(...\) and $...$).
      let mathPass = "";
      for (let i = 0; i < work.length; ) {
        if (work[i] === "\\" && work[i + 1] === "$") {
          mathPass += stash("$");
          i += 2;
          continue;
        }
        if (work[i] === "\\" && work[i + 1] === "(") {
          const close = work.indexOf("\\)", i + 2);
          if (close !== -1) {
            const expr = work.slice(i + 2, close).trim();
            if (expr) {
              mathPass += stash(`<span class="columbia-math-inline">${renderMathHtml(expr, false, mathFn)}</span>`);
              i = close + 2;
              continue;
            }
          }
        }
        if (work[i] === "$" && work[i + 1] !== "$" && work[i + 1] && !/\s/.test(work[i + 1])) {
          let j = i + 1;
          let found = -1;
          while (j < work.length) {
            if (work[j] === "\\" && j + 1 < work.length) {
              j += 2;
              continue;
            }
            if (work[j] === "$" && work[j - 1] !== " " && work[j - 1] !== "\t" && work[j + 1] !== "$") {
              // Avoid misparsing currency like "$100 and $200" when closing $ is followed immediately by a digit.
              if (!/\d/.test(work[j + 1] || "")) {
                found = j;
                break;
              }
            }
            if (work[j] === "\n") break;
            j += 1;
          }
          if (found !== -1) {
            const expr = work.slice(i + 1, found).trim();
            if (expr && !/\u0000M\d+\u0000/.test(expr)) {
              mathPass += stash(`<span class="columbia-math-inline">${renderMathHtml(expr, false, mathFn)}</span>`);
              i = found + 1;
              continue;
            }
          }
        }
        mathPass += work[i];
        i += 1;
      }

      function applyInlineFormatting(segment) {
        let escaped = escapeHtml(segment);
        // Bare http(s) autolinks
        escaped = escaped.replace(
          /(^|[\s(（【\[])((?:https?:\/\/)[^\s<>"')\]），。；：、）】]+)/g,
          (_, prefix, url) => {
            let cleanUrl = url;
            let trailing = "";
            while (/[.,;:!?)]$/.test(cleanUrl)) {
              const lastChar = cleanUrl.slice(-1);
              if (lastChar === ")" && (cleanUrl.match(/\(/g) || []).length >= (cleanUrl.match(/\)/g) || []).length) break;
              trailing = lastChar + trailing;
              cleanUrl = cleanUrl.slice(0, -1);
            }
            if (!cleanUrl) return prefix + url;
            return `${prefix}<a class="columbia-link" href="${cleanUrl}" data-columbia-href="${cleanUrl}" title="${cleanUrl}">${cleanUrl}</a>${trailing}`;
          }
        );
        escaped = escaped
          .replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
          .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
          .replace(/(^|[^\p{L}\p{N}_])__([^_\n]+?)__(?![\p{L}\p{N}_])/gu, "$1<strong>$2</strong>")
          .replace(/~~([^~\n]+?)~~/g, "<del>$1</del>")
          .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>")
          .replace(/(^|[^\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])/gu, "$1<em>$2</em>");
        return escaped;
      }

      // 3. Parse Markdown links [label](destination) with balanced parentheses in destination.
      let linkPass = "";
      for (let i = 0; i < mathPass.length; ) {
        if (mathPass[i] === "[") {
          let depth = 1;
          let j = i + 1;
          while (j < mathPass.length && depth > 0) {
            if (mathPass[j] === "\\" && j + 1 < mathPass.length) { j += 2; continue; }
            if (mathPass[j] === "[") depth += 1;
            else if (mathPass[j] === "]") depth -= 1;
            j += 1;
          }
          if (depth === 0 && mathPass[j] === "(") {
            const labelRaw = mathPass.slice(i + 1, j - 1);
            let k = j + 1;
            let pDepth = 1;
            if (mathPass[k] === "<") {
              const angleEnd = mathPass.indexOf(">", k + 1);
              if (angleEnd !== -1 && mathPass[angleEnd + 1] === ")") {
                k = angleEnd + 2;
                pDepth = 0;
              }
            }
            while (k < mathPass.length && pDepth > 0) {
              if (mathPass[k] === "\\" && k + 1 < mathPass.length) { k += 2; continue; }
              if (mathPass[k] === "(") pDepth += 1;
              else if (mathPass[k] === ")") pDepth -= 1;
              k += 1;
            }
            if (pDepth === 0) {
              const rawDest = mathPass.slice(j + 1, k - 1).trim();
              const target = parseMarkdownLinkTarget(rawDest);
              if (target) {
                const labelHtml = restore(applyInlineFormatting(labelRaw));
                const fileCls = target.kind === "file" ? " is-file" : "";
                linkPass += stash(
                  `<a class="columbia-link${fileCls}" href="${escapeHtml(target.href)}" data-columbia-href="${escapeHtml(target.href)}" title="${escapeHtml(target.title)}">${labelHtml}</a>`
                );
                i = k;
                continue;
              }
            }
          }
        }
        linkPass += mathPass[i];
        i += 1;
      }

      return restore(applyInlineFormatting(linkPass));
    }

    function renderCodeBlock(lang, codeText) {
      const cleanCode = String(codeText || "").replace(/\n$/, "");
      const langLabel = String(lang || "").trim();
      const headHtml = `<div class="columbia-code-head"><span class="columbia-code-lang">${escapeHtml(langLabel || "code")}</span><button type="button" class="columbia-code-copy" data-code-copy="true" title="复制代码" aria-label="复制代码">${ICON_COPY}<span>复制</span></button></div>`;
      return `<div class="columbia-code-block">${headHtml}<pre class="columbia-code"><code>${escapeHtml(cleanCode)}</code></pre></div>`;
    }

    function renderExample(lines, index, replaceLines, original = "") {
      // Timeline text blocks are rendered independently; their local indexes
      // must not share view or applied state with another block in the message.
      const key = options.exampleBlockId ? `${options.exampleBlockId}:${index}` : String(index);
      const raw = options.rawExamples?.has(key);
      const applied = options.appliedExamples?.has(key);
      const applyBtnHtml = options.exampleViews
        ? `<span class="columbia-example-sep" aria-hidden="true"></span><button type="button" class="columbia-example-apply${applied ? " is-applied" : ""}" data-example-apply="${escapeHtml(key)}" title="${applied ? "已应用到编辑器" : "在编辑器中预览差异并应用"}">${applied ? "已应用" : "应用"}</button>`
        : "";
      return `<blockquote class="columbia-example" data-columbia-example="${escapeHtml(key)}" data-mode="${raw ? "raw" : "preview"}"${replaceLines ? ' data-replace-lines="true"' : ""}${original ? ` data-example-original="${escapeHtml(original)}"` : ""}>
        <div class="columbia-example-switch" role="group" aria-label="Example view">
          <button type="button" data-example-view="preview" aria-pressed="${!raw}">Preview</button>
          <button type="button" data-example-view="raw" aria-pressed="${Boolean(raw)}">Raw</button>
          ${applyBtnHtml}
        </div>
        <div data-example-preview${raw ? " hidden" : ""}>${renderBlocks(lines, false)}</div>
        <textarea class="columbia-example-raw" data-example-raw readonly spellcheck="false" aria-label="Raw Markdown"${raw ? "" : " hidden"}>\n${escapeHtml(lines.join("\n"))}</textarea>
      </blockquote>`;
    }

    function renderBlocks(lines, topLevel = true) {
      let html = "";
      let paragraph = [];
      const listStack = []; // { tag: "ul" | "ol", indent: number, liOpen: boolean }

      const flushParagraph = () => {
        if (!paragraph.length) return;
        html += `<p>${paragraph.map(renderInline).join("<br>")}</p>`;
        paragraph = [];
      };

      const closeListsTo = (targetLen) => {
        while (listStack.length > targetLen) {
          const top = listStack.pop();
          if (top.liOpen) html += "</li>";
          html += `</${top.tag}>`;
        }
      };

      for (let i = 0; i < lines.length; i += 1) {
        const rawLine = lines[i];
        const line = rawLine.trimEnd();

        // Fenced code block (``` or ~~~)
        const fenceOpen = /^\s{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
        if (fenceOpen) {
          flushParagraph();
          closeListsTo(0);
          const fenceChar = fenceOpen[1][0];
          const fenceLen = fenceOpen[1].length;
          const lang = fenceOpen[2].trim();
          const body = [];
          const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
          let j = i + 1;
          while (j < lines.length && !closeRe.test(lines[j].trimEnd())) {
            body.push(lines[j]);
            j += 1;
          }
          html += renderCodeBlock(lang, body.join("\n"));
          i = j < lines.length ? j : lines.length - 1;
          continue;
        }

        // Single-line display math: $$ ... $$ or \[ ... \]
        const singleDollarMath = /^\s*\$\$(.+?)\$\$\s*$/.exec(line);
        if (singleDollarMath) {
          flushParagraph();
          closeListsTo(0);
          html += `<div class="columbia-math-block">${renderMathHtml(singleDollarMath[1], true, mathFn)}</div>`;
          continue;
        }
        const singleBracketMath = /^\s*\\\[(.+?)\\\]\s*$/.exec(line);
        if (singleBracketMath) {
          flushParagraph();
          closeListsTo(0);
          html += `<div class="columbia-math-block">${renderMathHtml(singleBracketMath[1], true, mathFn)}</div>`;
          continue;
        }

        // Multi-line display math: $$ ... $$ or \[ ... \]
        if (/^\s*\$\$\s*$/.test(line) || /^\s*\\\[\s*$/.test(line)) {
          flushParagraph();
          closeListsTo(0);
          const isBracket = /^\s*\\\[\s*$/.test(line);
          const closeRe = isBracket ? /^\s*\\\]\s*$/ : /^\s*\$\$\s*$/;
          const body = [];
          let j = i + 1;
          while (j < lines.length && !closeRe.test(lines[j].trimEnd())) {
            body.push(lines[j]);
            j += 1;
          }
          const expr = body.join("\n").trim();
          if (expr) {
            html += `<div class="columbia-math-block">${renderMathHtml(expr, true, mathFn)}</div>`;
          }
          i = j < lines.length ? j : lines.length - 1;
          continue;
        }

        if (!line.trim()) {
          flushParagraph();
          closeListsTo(0);
          continue;
        }

        // GFM pipe table: header row + alignment separator row
        if (line.includes("|") && i + 1 < lines.length) {
          const aligns = parseTableAlignments(lines[i + 1]);
          if (aligns) {
            flushParagraph();
            closeListsTo(0);
            const headers = splitTableCells(line);
            const colCount = Math.max(headers.length, aligns.length);
            const normCell = (arr, idx) => (idx < arr.length ? arr[idx] : "");
            const alignAttr = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "");
            const thHtml = Array.from({ length: colCount }, (_, ci) =>
              `<th${alignAttr(ci)}>${renderInline(normCell(headers, ci))}</th>`
            ).join("");
            const bodyRows = [];
            let j = i + 2;
            while (j < lines.length) {
              const rowLine = lines[j].trimEnd();
              if (!rowLine.trim() || !rowLine.includes("|")) break;
              if (/^\s{0,3}(?:```|~~~|#{1,6}\s|>\s?)/.test(rowLine) || isHorizontalRule(rowLine)) break;
              const cells = splitTableCells(rowLine);
              const tdHtml = Array.from({ length: colCount }, (_, ci) =>
                `<td${alignAttr(ci)}>${renderInline(normCell(cells, ci))}</td>`
              ).join("");
              bodyRows.push(`<tr>${tdHtml}</tr>`);
              j += 1;
            }
            html += `<div class="columbia-table-wrap"><table class="columbia-table"><thead><tr>${thHtml}</tr></thead>${bodyRows.length ? `<tbody>${bodyRows.join("")}</tbody>` : ""}</table></div>`;
            i = j - 1;
            continue;
          }
        }

        // Blockquote (group consecutive `>` lines and recursively render inner Markdown)
        if (/^\s{0,3}>/.test(line)) {
          flushParagraph();
          closeListsTo(0);
          const quoteLines = [];
          let j = i;
          while (j < lines.length && /^\s{0,3}>/.test(lines[j])) {
            quoteLines.push(lines[j].replace(/^[ \t]{0,3}>[ \t]?/, ""));
            j += 1;
          }
          const marker = topLevel && /^\[!EXAMPLE(?::(LINE|REPLACE))?\]\s*$/i.exec(quoteLines[0]);
          const markedExample = Boolean(marker);
          let preceding = i - 1;
          while (preceding >= 0 && !lines[preceding].trim()) preceding -= 1;
          const intro = lines[preceding] || "";
          const introducedExample = topLevel && !/^\s{0,3}>/.test(intro) &&
            /(?:示例|示范|参考写法|改写如下|\bexample\b|\bsample\b).*[:：]\s*$/i.test(intro);
          const body = markedExample ? quoteLines.slice(1) : quoteLines;
          const mode = marker?.[1]?.toUpperCase();
          if (mode === "REPLACE") {
            const divider = body.indexOf("[!REPLACEMENT]");
            const original = body.slice(0, divider).join("\n");
            const replacement = body.slice(divider + 1);
            const complete = divider > 0 && original.trim() && replacement.some((line) => line.trim()) &&
              !replacement.includes("[!REPLACEMENT]");
            html += options?.exampleViews && complete
              ? renderExample(replacement, exampleIndex++, false, original)
              : `<blockquote>${renderBlocks(complete ? replacement : quoteLines, false)}</blockquote>`;
          } else {
            html += options?.exampleViews && (markedExample || introducedExample) && body.some((line) => line.trim())
              ? renderExample(body, exampleIndex++, mode === "LINE")
              : `<blockquote>${renderBlocks(body, false)}</blockquote>`;
          }
          i = j - 1;
          continue;
        }

        // Horizontal rule (---, ***, ___)
        if (isHorizontalRule(line)) {
          flushParagraph();
          closeListsTo(0);
          html += '<hr class="columbia-hr">';
          continue;
        }

        // ATX Heading (# to ######)
        const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(line);
        if (heading) {
          flushParagraph();
          closeListsTo(0);
          const level = Math.min(6, Math.max(2, heading[1].length + 1));
          html += `<h${level}>${renderInline(heading[2].trim())}</h${level}>`;
          continue;
        }

        // Unordered / Ordered / Task list item (supports nesting)
        const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
        const olMatch = !ulMatch ? /^(\s*)(\d{1,9})[.)]\s+(.+)$/.exec(line) : null;
        if (ulMatch || olMatch) {
          flushParagraph();
          const indent = (ulMatch ? ulMatch[1] : olMatch[1]).replace(/\t/g, "  ").length;
          const tag = ulMatch ? "ul" : "ol";
          const startNum = olMatch ? Number(olMatch[2]) : 1;
          const itemRaw = ulMatch ? ulMatch[2] : olMatch[3];

          while (listStack.length > 0 && indent < listStack[listStack.length - 1].indent) {
            closeListsTo(listStack.length - 1);
          }
          if (listStack.length === 0 || indent >= listStack[listStack.length - 1].indent + 2) {
            const startAttr = tag === "ol" && startNum !== 1 ? ` start="${startNum}"` : "";
            html += `<${tag}${startAttr}>`;
            listStack.push({ tag, indent, liOpen: false });
          } else if (listStack[listStack.length - 1].tag !== tag) {
            closeListsTo(listStack.length - 1);
            const startAttr = tag === "ol" && startNum !== 1 ? ` start="${startNum}"` : "";
            html += `<${tag}${startAttr}>`;
            listStack.push({ tag, indent, liOpen: false });
          } else if (listStack[listStack.length - 1].liOpen) {
            html += "</li>";
            listStack[listStack.length - 1].liOpen = false;
          }

          const taskMatch = ulMatch ? /^\[([ xX])\]\s+(.+)$/.exec(itemRaw) : null;
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === "x";
            html += `<li class="columbia-task-item"><span class="columbia-task-box${checked ? " is-checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span><span class="columbia-task-label">${renderInline(taskMatch[2])}</span>`;
          } else {
            html += `<li>${renderInline(itemRaw)}`;
          }
          listStack[listStack.length - 1].liOpen = true;
          continue;
        }

        closeListsTo(0);
        paragraph.push(line);
      }

      flushParagraph();
      closeListsTo(0);
      return html;
    }

    return renderBlocks(text.split("\n"));
  }

  function tokenize(text) {
    return String(text || "").match(/\s+|[\u3400-\u9fff]|[A-Za-z0-9_]+|[^\sA-Za-z0-9_\u3400-\u9fff]/g) || [];
  }

  function buildWordDiff(before, after) {
    const a = tokenize(before);
    const b = tokenize(after);
    const n = a.length, m = b.length;
    if (n * m > 500000) {
      return [{ type: "del", text: before }, { type: "ins", text: after }];
    }
    const dp = new Uint32Array((n + 1) * (m + 1));
    const at = (i, j) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[at(i, j)] = a[i] === b[j] ? dp[at(i + 1, j + 1)] + 1 : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
      }
    }
    const parts = [];
    const push = (type, text) => {
      if (!text) return;
      const last = parts[parts.length - 1];
      if (last && last.type === type) last.text += text;
      else parts.push({ type, text });
    };
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
      else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) push("del", a[i++]);
      else push("ins", b[j++]);
    }
    while (i < n) push("del", a[i++]);
    while (j < m) push("ins", b[j++]);
    return parts;
  }

  function splitDiffLines(text) {
    return String(text || "").replace(/\r\n?/g, "\n").split("\n");
  }

  function buildLineDiffOps(before, after) {
    const a = splitDiffLines(before);
    const b = splitDiffLines(after);
    const n = a.length, m = b.length;
    if (n * m > 400000) {
      let first = 0, tail = 0;
      while (first < n && first < m && a[first] === b[first]) first++;
      while (tail < n - first && tail < m - first && a[n - 1 - tail] === b[m - 1 - tail]) tail++;
      const ops = a.slice(0, first).map((text, i) => ({ type: "same", text, oldNo: i + 1, newNo: i + 1 }));
      const left = a.slice(first, n - tail), right = b.slice(first, m - tail);
      if (left.length && right.length && left.length * right.length <= 400000) {
        for (const op of buildLineDiffOps(left.join("\n"), right.join("\n"))) {
          ops.push({ ...op, oldNo: op.oldNo && op.oldNo + first, newNo: op.newNo && op.newNo + first });
        }
      } else {
        left.forEach((text, i) => ops.push({ type: "del", text, oldNo: first + i + 1 }));
        right.forEach((text, i) => ops.push({ type: "ins", text, newNo: first + i + 1 }));
        if (left.length && right.length) ops.simplified = true;
      }
      for (let i = tail; i > 0; i--) ops.push({ type: "same", text: a[n-i], oldNo: n-i+1, newNo: m-i+1 });
      return ops;
    }
    const dp = new Uint32Array((n + 1) * (m + 1));
    const at = (i, j) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[at(i, j)] = a[i] === b[j]
          ? dp[at(i + 1, j + 1)] + 1
          : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
      }
    }
    const ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: "same", text: a[i], oldNo: i + 1, newNo: j + 1 });
        i++; j++;
      } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) {
        ops.push({ type: "del", text: a[i], oldNo: i + 1 });
        i++;
      } else {
        ops.push({ type: "ins", text: b[j], newNo: j + 1 });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: "del", text: a[i], oldNo: i + 1 });
      i++;
    }
    while (j < m) {
      ops.push({ type: "ins", text: b[j], newNo: j + 1 });
      j++;
    }
    return ops;
  }

  function renderWordDiffSide(text, otherText, side) {
    const parts = side === "del"
      ? buildWordDiff(text, otherText)
      : buildWordDiff(otherText, text);
    return parts
      .filter((part) => part.type === "same" || part.type === side)
      .map((part) => `<span class="columbia-diff-${part.type}">${escapeHtml(part.text)}</span>`)
      .join("");
  }

  function renderDiff(before, after, options = {}) {
    const ops = buildLineDiffOps(before, after);
    const offset = Math.max(0, (Number(options.startLine) || 1) - 1);
    let deletions = 0, additions = 0;
    for (const op of ops) {
      if (op.type === "del") deletions++;
      else if (op.type === "ins") additions++;
    }
    const row = (type, oldNo, newNo, sign, html) =>
      `<div class="columbia-diff-row ${type}" role="row">` +
      `<span class="columbia-diff-num" aria-hidden="true">${oldNo || ""}</span>` +
      `<span class="columbia-diff-num" aria-hidden="true">${newNo || ""}</span>` +
      `<span class="columbia-diff-sign" aria-hidden="true">${sign}</span>` +
      `<span class="columbia-diff-code">${html || " "}</span>` +
      `</div>`;
    const rows = [];
    let index = 0;
    while (index < ops.length) {
      const op = ops[index];
      if (op.type === "same") {
        rows.push(row("same", op.oldNo + offset, op.newNo + offset, " ", escapeHtml(op.text)));
        index++;
        continue;
      }
      const deleted = [], inserted = [];
      while (index < ops.length && ops[index].type !== "same") {
        if (ops[index].type === "del") deleted.push(ops[index]);
        else inserted.push(ops[index]);
        index++;
      }
      const paired = Math.min(deleted.length, inserted.length);
      for (let p = 0; p < deleted.length; p++) {
        const html = p < paired
          ? renderWordDiffSide(deleted[p].text, inserted[p].text, "del")
          : escapeHtml(deleted[p].text);
        rows.push(row("del", deleted[p].oldNo + offset, "", "−", html));
      }
      for (let p = 0; p < inserted.length; p++) {
        const html = p < paired
          ? renderWordDiffSide(inserted[p].text, deleted[p].text, "ins")
          : escapeHtml(inserted[p].text);
        rows.push(row("ins", "", inserted[p].newNo + offset, "+", html));
      }
    }
    return `<div class="columbia-diff-summary">` + (ops.simplified ? "大段差异已简化" : "") +
      `<span class="columbia-diff-badge del">− ${deletions} 行</span>` +
      `<span class="columbia-diff-badge ins">+ ${additions} 行</span>` +
      `${deletions + additions === 0 ? `<span class="columbia-diff-badge plain">无文字变化</span>` : ""}` +
      `</div>` +
      `<div class="columbia-diff-lines" role="table" aria-label="差异">${rows.join("")}</div>`;
  }

function normalizeQuestionAnswers(raw) {
  if (!Array.isArray(raw)) return undefined;
  return raw.slice(0, 6).map((item) => {
    if (!item || typeof item !== "object") return { selected: [], other: "" };
    const selected = Array.isArray(item.selected)
      ? item.selected.filter((idx) => Number.isInteger(idx) && idx >= 0).slice(0, 12)
      : [];
    return { selected, other: String(item.other || "").slice(0, 1000) };
  });
}

function normalizeQuestionRounds(raw) {
  if (!Array.isArray(raw)) return undefined;
  const rounds = raw.slice(0, 12).map((round) => {
    if (!round || typeof round !== "object") return null;
    const questions = Array.isArray(round.questions)
      ? round.questions.map(normalizeQuestionItem).filter(Boolean).slice(0, 6)
      : [];
    if (!questions.length) return null;
    const toolCallIds = Array.isArray(round.toolCallIds)
      ? round.toolCallIds.map((id) => String(id || "")).filter(Boolean).slice(0, 6)
      : [];
    return {
      questions,
      answers: normalizeQuestionAnswers(round.answers) || [],
      ...(toolCallIds.length ? { toolCallIds } : {}),
    };
  }).filter(Boolean);
  return rounds.length ? rounds : undefined;
}

function sameQuestionList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((item, idx) => {
    const other = b[idx];
    if (!item || !other) return false;
    if (item.question !== other.question || Boolean(item.multi) !== Boolean(other.multi)) return false;
    if (!Array.isArray(item.options) || !Array.isArray(other.options) || item.options.length !== other.options.length) return false;
    return item.options.every((opt, oIdx) => opt === other.options[oIdx]);
  });
}

  const MAX_CHAT_IMAGES = 6;
  const MAX_CHAT_IMAGE_BYTES = 10 * 1024 * 1024;
  const ALLOWED_IMAGE_MIME = /^image\/(png|jpe?g|webp|gif)$/i;
  const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
  const MAX_CHAT_FILES = 10;
  const MAX_INLINE_FILE_BYTES = 256 * 1024;
  const MAX_INLINE_FILE_CHARS = 24000;
  const TEXT_FILE_EXT_RE = /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|hpp|cs|sh|ps1|bat|sql|tex|bib|log|env|svg)$/i;

  function formatByteSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileExtLabel(nameOrPath) {
    const base = basenameOf(nameOrPath || "");
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot >= base.length - 1) return "FILE";
    return base.slice(dot + 1).toUpperCase().slice(0, 6);
  }

  function normalizeChatImages(raw) {
    if (!Array.isArray(raw)) return [];
    const result = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const dataUrl = typeof item.dataUrl === "string" ? item.dataUrl : "";
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(dataUrl)) continue;
      const mimeType = typeof item.mimeType === "string" && ALLOWED_IMAGE_MIME.test(item.mimeType)
        ? item.mimeType.toLowerCase()
        : (dataUrl.match(/^data:([^;]+);/i)?.[1] || "image/png").toLowerCase();
      const path = typeof item.path === "string" && item.path.trim() ? item.path.trim() : "";
      result.push({
        id: typeof item.id === "string" && item.id ? item.id : uid("img"),
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 120) : "image.png",
        ...(path ? { path } : {}),
        mimeType,
        size: Number.isFinite(Number(item.size)) && Number(item.size) >= 0 ? Math.round(Number(item.size)) : 0,
        dataUrl,
      });
      if (result.length >= MAX_CHAT_IMAGES) break;
    }
    return result;
  }

  function normalizeChatFiles(raw) {
    if (!Array.isArray(raw)) return [];
    const result = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const path = typeof item.path === "string" ? item.path.trim() : "";
      const inlineText = typeof item.inlineText === "string" ? item.inlineText.slice(0, MAX_INLINE_FILE_CHARS) : "";
      const name = typeof item.name === "string" && item.name.trim()
        ? item.name.trim().slice(0, 160)
        : (basenameOf(path) || "");
      if (!name || (!path && !inlineText)) continue;
      result.push({
        id: typeof item.id === "string" && item.id ? item.id : uid("file"),
        name,
        ...(path ? { path } : {}),
        ext: typeof item.ext === "string" && item.ext.trim() ? item.ext.trim().toUpperCase().slice(0, 6) : fileExtLabel(name),
        size: Number.isFinite(Number(item.size)) && Number(item.size) >= 0 ? Math.round(Number(item.size)) : 0,
        ...(inlineText ? { inlineText, truncated: Boolean(item.truncated) } : {}),
      });
      if (result.length >= MAX_CHAT_FILES) break;
    }
    return result;
  }

  function buildAcpPromptBlocks(text, images) {
    const blocks = [{ type: "text", text: String(text || "") }];
    for (const img of normalizeChatImages(images)) {
      const match = img.dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
      if (match) {
        blocks.push({ type: "image", mimeType: match[1] || img.mimeType, data: match[2] });
      }
    }
    return blocks;
  }

  function normalizeSessions(raw) {
    if (!Array.isArray(raw)) return [];
    const result = [];
    for (const item of raw) {
      if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
      const provider = Object.hasOwn(PROVIDERS, item.provider) ? item.provider : "antigravity";
      const messages = Array.isArray(item.messages) ? item.messages.filter((m) => m && typeof m.content === "string").map((m) => ({
        id: typeof m.id === "string" ? m.id : uid("msg"),
        scope: m.scope, checkpoint: m.checkpoint, untracked: m.untracked,
        role: m.role === "user" ? "user" : "assistant",
        content: String(m.content || ""),
        status: m.status === "running" ? "error" : (m.status || "done"),
        error: m.status === "running" ? "上次运行被中断" : (m.error || ""),
        toolEvents: Array.isArray(m.toolEvents) ? m.toolEvents.slice(-WORKFLOW_MAX_TOOL_EVENTS) : [],
        workflowSteps: Array.isArray(m.workflowSteps) ? normalizePersistedWorkflowSteps(m.workflowSteps) : undefined,
        workflowPlan: normalizeWorkflowPlan(m.workflowPlan),
        workflowDurationMs: Number.isFinite(Number(m.workflowDurationMs)) && Number(m.workflowDurationMs) > 0 ? Math.round(Number(m.workflowDurationMs)) : undefined,
        timelineBlocks: Array.isArray(m.timelineBlocks) ? normalizeTimelineBlocks(m.timelineBlocks) : undefined,
        thought: typeof m.thought === "string" && m.thought ? m.thought.slice(0, 24000) : undefined,
        thoughtDurationMs: Number.isFinite(Number(m.thoughtDurationMs)) && Number(m.thoughtDurationMs) > 0 ? Math.round(Number(m.thoughtDurationMs)) : undefined,
        questions: Array.isArray(m.questions) ? m.questions.map(normalizeQuestionItem).filter(Boolean).slice(0, 6) : undefined,
        questionAnswers: normalizeQuestionAnswers(m.questionAnswers),
        questionRounds: normalizeQuestionRounds(m.questionRounds),
        contexts: normalizeChatContexts(m.contexts),
        applySelection: normalizeChatContexts([m.applySelection])[0],
        applyDocument: normalizeApplyDocument(m.applyDocument),
        images: normalizeChatImages(m.images),
        files: normalizeChatFiles(m.files),
        usage: m.usage || null,
        createdAt: m.createdAt || Date.now(),
      })) : [];
      result.push({
        id: item.id,
        title: typeof item.title === "string" && item.title.trim() ? item.title : "新会话",
        titleManuallyRenamed: Boolean(item.titleManuallyRenamed),
        titleStatus: ["success", "failed"].includes(item.titleStatus) ? item.titleStatus : "",
        provider,
        conversationId: typeof item.conversationId === "string" ? item.conversationId : "",
        scope: item.scope, binding: item.binding,
        boundCwd: typeof item.boundCwd === "string" ? item.boundCwd : "",
        replayHistory: Boolean(item.replayHistory),
        rulesFingerprint: typeof item.rulesFingerprint === "string" ? item.rulesFingerprint : "",
        contextUsage: normalizeContextUsage(item.contextUsage),
        messages,
        createdAt: item.createdAt || Date.now(),
        updatedAt: item.updatedAt || item.createdAt || Date.now(),
      });
    }
    return result;
  }

  function providerLabel(provider) {
    return (PROVIDERS[provider] || PROVIDERS.antigravity).label;
  }

  function fallbackSessionTitle(text) {
    const cleaned = String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[#>*_`~]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return "新会话";
    const sentence = (cleaned.split(/[。！？!?；;\n]/)[0] || cleaned).trim();
    const chars = Array.from(sentence);
    return chars.length > 24 ? `${chars.slice(0, 23).join("").trim()}…` : sentence;
  }

  function sanitizeGeneratedTitle(raw) {
    let text = String(raw || "").trim();
    if (!text) return "";
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    text = (lines.find((line) => !/^```/.test(line)) || lines[0] || "")
      .replace(/^```[a-z]*\s*/i, "")
      .replace(/```.*$/, "")
      .trim();
    text = text.replace(/^(?:title|标题|会话标题|标题建议)\s*[:：]\s*/i, "").trim();
    text = text.replace(/^[#>*•\-\s]+/, "").trim();
    text = text.replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "").trim();
    text = text.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    text = text.replace(/[。.!！?？:：;,，、]+$/g, "").trim();
    if (!text || text === "新会话") return "";
    const chars = Array.from(text);
    return chars.length > 24 ? `${chars.slice(0, 23).join("").trim()}…` : text;
  }

  function buildTitlePrompt(content, options = {}) {
    const source = clipText(String(content || "").replace(/\s+/g, " ").trim(), 600);
    return [
      "【会话命名任务】",
      "请为下面这段写作对话拟一个简短、有辨识度的中文标题，就像给笔记本页边写下一枚小标签。",
      "要求：",
      "1. 直接点出主题或动作，例如“核对第三章引文”“润色摘要与关键词”；",
      "2. 6–16 个汉字为宜，最多 24 个字符；",
      "3. 不要引号、书名号、句号、冒号或表情符号，不要 Markdown；",
      "4. 不要使用“对话”“会话”“关于”“帮我”“请问”“新会话”这类空泛词；",
      "5. 保留必要的专业名词或英文术语，不编造内容中没有的信息；",
      "6. 只输出标题本身，不要解释。",
      `7. ${options.regenerate ? "这是对已有会话的重新命名，请综合整段对话的主题，而不是只复述最后一句。" : "这是对话的第一次请求，请抓住用户真正想完成的事。"}`,
      "",
      "对话内容：",
      '"""',
      source,
      '"""',
      "",
      "标题：",
    ].join("\n");
  }

  function welcomeGreeting(workspaceLabel) {
    const now = new Date();
    const hour = now.getHours();
    const slot = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : hour >= 18 && hour < 23 ? "evening" : "night";
    const pools = {
      morning: [
        "早上好，新的一天，想从哪里写起？",
        "早安，先喝口水。{place}今天想写点什么？",
        "早上好，思路还清亮，慢慢把想法写下来吧。",
      ],
      afternoon: [
        "下午好，慢慢来，今天想写点什么？",
        "午后好，{place}想改一改稿子，还是写点新的？",
        "下午好，阳光正好，思路也可以慢慢铺开。",
      ],
      evening: [
        "晚上好，忙完一天，想写点什么就写点什么。",
        "晚上好，灯亮着，{place}我在这儿陪你改稿。",
        "夜色刚落，今天想留下哪几行字？",
      ],
      night: [
        "夜深了，还醒着的话，我陪你写一会儿。",
        "夜深了，记得别太累。写不动的时候，也可以先聊聊想法。",
        "世界很安静，适合把心里的话慢慢写下来。",
      ],
    };
    const seed = now.getFullYear() * 372 + (now.getMonth() + 1) * 31 + now.getDate() + Math.floor(hour / 4);
    const line = pools[slot][seed % pools[slot].length];
    const hasPlace = Boolean(workspaceLabel && workspaceLabel !== "未绑定工作区");
    const place = hasPlace ? `回到「${workspaceLabel}」，` : "";
    return line.replace("{place}", place);
  }

  async function spawnCli(api, options) {
    return api.process.spawn({
      file: options.file,
      args: options.args || [],
      cwd: options.cwd || undefined,
      env: options.env,
      onEvent: options.onEvent,
    });
  }

  async function probeCli(api, file, args = ["--version"]) {
    return new Promise((resolve) => {
      let output = [];
      let settled = false;
      let handle = null;
      const finish = (ok, text) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok, output: text.slice(0, 500) });
      };
      const timer = setTimeout(() => {
        if (handle) void handle.kill().catch(() => {});
        finish(false, output.join("\n") || "检测超时");
      }, 8000);
      spawnCli(api, {
        file: (file || "").trim(),
        args,
        onEvent: (event) => {
          if (event.type === "stdout" || event.type === "stderr") {
            if (event.line) output.push(stripAnsi(event.line));
          } else if (event.type === "error") {
            finish(false, event.message || "检测失败");
          } else if (event.type === "exit") {
            const text = output.filter(Boolean).join("\n");
            finish(event.code === 0, text || `退出码 ${event.code}`);
          }
        },
      }).then((proc) => {
        handle = proc;
        if (settled) void proc.kill().catch(() => {});
      }).catch((error) => finish(false, errorMessage(error)));
    });
  }

  async function probeProvider(api, provider, configured) {
    const found = await findProviderExecutable(api, provider, configured);
    if (!found) {
      return { ok: false, output: PROVIDERS[provider].missingHint };
    }
    const result = await probeCli(api, found);
    if (result.ok && provider === "antigravity") {
      const check = await probeCli(api, found, ["acp", "--help"]);
      if (!check.ok) return { ok: false, path: found, output: "当前 Antigravity CLI 不支持 acp --stdio：" + check.output };
    }
    if (result.ok && provider === "codex") {
      const check = await probeCli(api, found, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--help"]);
      if (!check.ok) return { ok: false, path: found, output: "当前 Codex 不支持所需的只读参数：" + check.output };
    }
    return { ...result, path: found };
  }

  const WORKFLOW_MAX_TOOL_EVENTS = 120;
  const WORKFLOW_MAX_STEPS = 180;
  const WORKFLOW_DETAIL_MAX_LEN = 800;

  function clipWorkflowText(value, maxLen = WORKFLOW_DETAIL_MAX_LEN) {
    if (value == null) return "";
    const text = typeof value === "string" ? value : summarize(value, maxLen);
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
  }

  function formatWorkflowDuration(ms, compact = false) {
    const val = Number(ms);
    if (!Number.isFinite(val) || val <= 0) return "";
    if (val < 1000) return compact ? "0.1s" : "0.1 秒";
    if (val < 10000) {
      const sec = (Math.round(val / 100) / 10).toFixed(1).replace(/\.0$/, "");
      return compact ? `${sec}s` : `${sec} 秒`;
    }
    if (val < 60000) {
      const sec = Math.round(val / 1000);
      return compact ? `${sec}s` : `${sec} 秒`;
    }
    const mins = Math.floor(val / 60000);
    const secs = Math.round((val % 60000) / 1000);
    return compact ? `${mins}m${secs}s` : `${mins} 分 ${secs} 秒`;
  }

  function normalizeWorkflowPlan(raw) {
    if (!raw || typeof raw !== "object") return undefined;
    const list = Array.isArray(raw.entries) ? raw.entries : (Array.isArray(raw) ? raw : []);
    const entries = list
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const content = String(item.content || item.title || "").trim();
        if (!content) return null;
        const s = String(item.status || "pending").toLowerCase();
        const status = (s === "completed" || s === "done") ? "completed"
          : (s === "in_progress" || s === "running" || s === "active") ? "in_progress"
            : "pending";
        const priority = typeof item.priority === "string" ? item.priority : undefined;
        return { content: content.slice(0, 240), status, ...(priority ? { priority } : {}) };
      })
      .filter(Boolean)
      .slice(0, 24);
    return entries.length ? { entries } : undefined;
  }

  function normalizePersistedWorkflowSteps(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const step of raw) {
      if (!step || typeof step !== "object") continue;
      if (step.type === "thought") {
        const text = typeof step.text === "string" ? step.text.slice(0, 24000) : "";
        if (!text) continue;
        const entry = {
          id: typeof step.id === "string" && step.id ? step.id : uid("wf"),
          type: "thought",
          text,
          ...(typeof step.groupId === "string" && step.groupId ? { groupId: step.groupId } : {}),
          ...(Number.isFinite(Number(step.durationMs)) && Number(step.durationMs) > 0 ? { durationMs: Math.round(Number(step.durationMs)) } : {}),
        };
        out.push(entry);
      } else if (step.type === "tool") {
        const entry = {
          id: typeof step.id === "string" && step.id ? step.id : uid("wf"),
          type: "tool",
          key: String(step.key || step.name || "tool"),
          name: String(step.name || "tool"),
          kind: workflowToolKind(step),
          status: step.status === "running" ? "incomplete" : (step.status || "done"),
          ...(Array.isArray(step.paths) && step.paths.length ? { paths: step.paths.filter((p) => typeof p === "string" && p).slice(0, 12) } : {}),
          ...(step.detail ? { detail: clipWorkflowText(step.detail, 280) } : {}),
          ...(step.summary ? { summary: clipWorkflowText(step.summary, 280) } : {}),
          ...(step.inputSummary ? { inputSummary: clipWorkflowText(step.inputSummary, WORKFLOW_DETAIL_MAX_LEN) } : {}),
          ...(step.outputSummary ? { outputSummary: clipWorkflowText(step.outputSummary, WORKFLOW_DETAIL_MAX_LEN) } : {}),
          ...(step.error ? { error: clipWorkflowText(step.error, WORKFLOW_DETAIL_MAX_LEN) } : {}),
          ...(Number.isFinite(Number(step.durationMs)) && Number(step.durationMs) > 0 ? { durationMs: Math.round(Number(step.durationMs)) } : {}),
        };
        out.push(entry);
      }
    }
    return out.slice(-WORKFLOW_MAX_STEPS);
  }

  function addOrUpdateTool(assistant, key, patch, options = {}) {
    if (!Array.isArray(assistant.toolEvents)) assistant.toolEvents = [];
    const now = Date.now();
    if (!assistant.workflowStartedAt) assistant.workflowStartedAt = now;
    let entry = assistant.toolEvents.find((item) => item.key === key);
    if (!entry) {
      entry = { key, name: "tool", status: "running", summary: "", startedAt: now };
      assistant.toolEvents.push(entry);
      if (assistant.toolEvents.length > WORKFLOW_MAX_TOOL_EVENTS) assistant.toolEvents.shift();
    }
    Object.assign(entry, patch);
    if ((entry.status === "done" || entry.status === "error") && entry.startedAt && !entry.durationMs) {
      entry.durationMs = Math.max(50, now - entry.startedAt);
    }

    if (!Array.isArray(assistant.workflowSteps)) assistant.workflowSteps = [];
    let step = assistant.workflowSteps.find((item) => item.type === "tool" && item.key === key);
    if (!step) {
      step = {
        id: uid("wf"),
        type: "tool",
        key,
        name: "tool",
        kind: "other",
        status: "running",
        summary: "",
        startedAt: entry.startedAt || now,
      };
      assistant.workflowSteps.push(step);
      if (assistant.workflowSteps.length > WORKFLOW_MAX_STEPS) assistant.workflowSteps.shift();
    }
    const cleanPatch = { ...patch };
    if (cleanPatch.inputSummary != null) cleanPatch.inputSummary = clipWorkflowText(cleanPatch.inputSummary, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.outputSummary != null) cleanPatch.outputSummary = clipWorkflowText(cleanPatch.outputSummary, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.error != null) cleanPatch.error = clipWorkflowText(cleanPatch.error, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.detail != null) cleanPatch.detail = clipWorkflowText(cleanPatch.detail, 280);
    if (cleanPatch.summary != null) cleanPatch.summary = clipWorkflowText(cleanPatch.summary, 280);
    Object.assign(step, cleanPatch);
    step.kind = workflowToolKind(step);
    if ((step.status === "done" || step.status === "error") && step.startedAt && !step.durationMs) {
      step.durationMs = Math.max(50, now - step.startedAt);
    }
    if (Array.isArray(assistant.timelineBlocks) && !options.skipTimeline) {
      appendTimelineTool(assistant, key, patch, now);
    }
  }

  function appendWorkflowThought(assistant, text, groupId = "") {
    if (!assistant || !text) return;
    const now = Date.now();
    if (!assistant.workflowStartedAt) assistant.workflowStartedAt = now;
    if (!Array.isArray(assistant.workflowSteps)) assistant.workflowSteps = [];
    const last = assistant.workflowSteps.at(-1);
    const sameGroup = last && last.type === "thought" && ((!groupId && !last.groupId) || (groupId && last.groupId === groupId));
    if (sameGroup) {
      last.text = (last.text + text).slice(0, 24000);
      if (!last.startedAt) last.startedAt = now;
    } else {
      assistant.workflowSteps.push({
        id: uid("wf"),
        type: "thought",
        text: String(text).slice(0, 24000),
        ...(groupId ? { groupId } : {}),
        startedAt: now,
      });
      if (assistant.workflowSteps.length > WORKFLOW_MAX_STEPS) assistant.workflowSteps.shift();
    }
    if (Array.isArray(assistant.timelineBlocks)) {
      appendTimelineThought(assistant, text, groupId, now);
    }
  }

  function finishWorkflowThoughts(assistant, now = Date.now()) {
    if (!assistant || !Array.isArray(assistant.workflowSteps)) return;
    for (const step of assistant.workflowSteps) {
      if (step.type === "thought" && step.startedAt && !step.durationMs) {
        step.durationMs = Math.max(100, now - step.startedAt);
      }
    }
  }

  const TIMELINE_MAX_BLOCKS = 240;

  function ensureTimelineBlocks(assistant) {
    if (!Array.isArray(assistant.timelineBlocks)) assistant.timelineBlocks = [];
    return assistant.timelineBlocks;
  }

  function sealTimelineOpenBlocks(assistant, now = Date.now(), options = {}) {
    if (!assistant || !Array.isArray(assistant.timelineBlocks)) return;
    const removeEmptyWaiting = Boolean(options && options.removeEmptyWaiting);
    for (let i = assistant.timelineBlocks.length - 1; i >= 0; i--) {
      const block = assistant.timelineBlocks[i];
      if (!block) continue;
      if (block.type === "thought" && !block.sealed) {
        if (removeEmptyWaiting && block.waiting && !String(block.text || "").trim()) {
          assistant.timelineBlocks.splice(i, 1);
          continue;
        }
        block.sealed = true;
        block.waiting = false;
        if (block.startedAt && !block.durationMs) {
          block.durationMs = Math.max(100, now - block.startedAt);
        }
      } else if (block.type === "text" && !block.sealed) {
        block.sealed = true;
      }
    }
  }

  function appendTimelineThought(assistant, text, groupId = "", now = Date.now()) {
    if (!assistant || !text) return;
    const blocks = ensureTimelineBlocks(assistant);
    const last = blocks.at(-1);
    if (last && last.type === "thought" && !last.sealed && last.waiting && !String(last.text || "").trim()) {
      last.waiting = false;
      last.text = String(text).slice(0, 24000);
      if (groupId) last.groupId = groupId;
      if (!last.startedAt) last.startedAt = now;
      return;
    }
    const sameGroup = last && last.type === "thought" && !last.sealed
      && ((!groupId && !last.groupId) || (groupId && last.groupId === groupId));
    if (sameGroup) {
      last.text = (last.text + text).slice(0, 24000);
      if (!last.startedAt) last.startedAt = now;
      return;
    }
    sealTimelineOpenBlocks(assistant, now, { removeEmptyWaiting: true });
    blocks.push({
      id: uid("tl"),
      type: "thought",
      text: String(text).slice(0, 24000),
      ...(groupId ? { groupId } : {}),
      startedAt: now,
    });
    if (blocks.length > TIMELINE_MAX_BLOCKS) blocks.shift();
  }

  function appendTimelineWaitingThought(assistant, now = Date.now()) {
    if (!assistant) return;
    const blocks = ensureTimelineBlocks(assistant);
    sealTimelineOpenBlocks(assistant, now, { removeEmptyWaiting: true });
    blocks.push({
      id: uid("tl"),
      type: "thought",
      text: "",
      waiting: true,
      startedAt: now,
    });
    if (blocks.length > TIMELINE_MAX_BLOCKS) blocks.shift();
  }

  function appendTimelineTool(assistant, key, patch, now = Date.now()) {
    if (!assistant) return;
    const blocks = ensureTimelineBlocks(assistant);
    let block = blocks.find((item) => item.type === "tool" && item.key === key);
    if (!block) {
      sealTimelineOpenBlocks(assistant, now, { removeEmptyWaiting: true });
      block = {
        id: uid("tl"),
        type: "tool",
        key,
        name: "tool",
        kind: "other",
        status: "running",
        summary: "",
        startedAt: now,
      };
      blocks.push(block);
      if (blocks.length > TIMELINE_MAX_BLOCKS) blocks.shift();
    }
    const cleanPatch = { ...patch };
    if (cleanPatch.inputSummary != null) cleanPatch.inputSummary = clipWorkflowText(cleanPatch.inputSummary, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.outputSummary != null) cleanPatch.outputSummary = clipWorkflowText(cleanPatch.outputSummary, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.error != null) cleanPatch.error = clipWorkflowText(cleanPatch.error, WORKFLOW_DETAIL_MAX_LEN);
    if (cleanPatch.detail != null) cleanPatch.detail = clipWorkflowText(cleanPatch.detail, 280);
    if (cleanPatch.summary != null) cleanPatch.summary = clipWorkflowText(cleanPatch.summary, 280);
    Object.assign(block, cleanPatch);
    block.kind = workflowToolKind(block);
    if ((block.status === "done" || block.status === "error") && block.startedAt && !block.durationMs) {
      block.durationMs = Math.max(50, now - block.startedAt);
    }
  }

  function appendTimelineText(assistant, delta, mode = "delta", now = Date.now()) {
    if (!assistant || !delta) return null;
    const blocks = ensureTimelineBlocks(assistant);
    const last = blocks.at(-1);
    if (mode === "delta" && last && last.type === "text" && !last.sealed) {
      last.text = String(last.text || "") + delta;
      return { block: last, created: false };
    }
    sealTimelineOpenBlocks(assistant, now, { removeEmptyWaiting: true });
    const block = {
      id: uid("tl"),
      type: "text",
      text: String(delta),
      startedAt: now,
    };
    blocks.push(block);
    if (blocks.length > TIMELINE_MAX_BLOCKS) blocks.shift();
    return { block, created: true };
  }

  function appendTimelineQuestion(assistant, questions, answers, toolCallIds = [], now = Date.now()) {
    if (!assistant || !Array.isArray(questions) || !questions.length) return null;
    const blocks = ensureTimelineBlocks(assistant);
    sealTimelineOpenBlocks(assistant, now, { removeEmptyWaiting: true });
    const block = {
      id: uid("tl"),
      type: "question",
      questions: questions.map(normalizeQuestionItem).filter(Boolean).slice(0, 6),
      answers: normalizeQuestionAnswers(answers) || [],
      ...(Array.isArray(toolCallIds) && toolCallIds.length ? { toolCallIds: toolCallIds.map(String) } : {}),
      startedAt: now,
    };
    blocks.push(block);
    if (blocks.length > TIMELINE_MAX_BLOCKS) blocks.shift();
    return block;
  }

  function normalizeTimelineBlocks(raw) {
    if (!Array.isArray(raw)) return undefined;
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "thought") {
        const text = String(item.text || "").slice(0, 24000);
        if (!text.trim()) continue;
        out.push({
          id: typeof item.id === "string" && item.id ? item.id : uid("tl"),
          type: "thought",
          text,
          ...(typeof item.groupId === "string" && item.groupId ? { groupId: item.groupId } : {}),
          ...(Number.isFinite(Number(item.startedAt)) ? { startedAt: Number(item.startedAt) } : {}),
          ...(Number.isFinite(Number(item.durationMs)) && Number(item.durationMs) > 0 ? { durationMs: Math.round(Number(item.durationMs)) } : {}),
          sealed: true,
        });
      } else if (item.type === "tool") {
        const normalized = normalizePersistedWorkflowSteps([{ ...item, type: "tool" }]);
        if (normalized && normalized.length) {
          const tool = normalized[0];
          out.push({
            ...tool,
            id: typeof item.id === "string" && item.id ? item.id : tool.id,
            type: "tool",
            ...(typeof item.key === "string" && item.key ? { key: item.key } : {}),
          });
        }
      } else if (item.type === "text") {
        const text = String(item.text || "");
        if (!text) continue;
        out.push({
          id: typeof item.id === "string" && item.id ? item.id : uid("tl"),
          type: "text",
          text,
          ...(Number.isFinite(Number(item.startedAt)) ? { startedAt: Number(item.startedAt) } : {}),
          sealed: true,
        });
      } else if (item.type === "question") {
        const questions = Array.isArray(item.questions) ? item.questions.map(normalizeQuestionItem).filter(Boolean).slice(0, 6) : [];
        if (!questions.length) continue;
        out.push({
          id: typeof item.id === "string" && item.id ? item.id : uid("tl"),
          type: "question",
          questions,
          answers: normalizeQuestionAnswers(item.answers) || [],
          ...(Array.isArray(item.toolCallIds) && item.toolCallIds.length ? { toolCallIds: item.toolCallIds.map(String) } : {}),
          ...(Number.isFinite(Number(item.startedAt)) ? { startedAt: Number(item.startedAt) } : {}),
        });
      }
      if (out.length > TIMELINE_MAX_BLOCKS) out.shift();
    }
    return out.length ? out : undefined;
  }

  function groupTimelineBlocks(blocks) {
    const out = [];
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.type !== "tool") {
        out.push(block);
        continue;
      }
      const prev = out.at(-1);
      if (prev && prev.type === "tool") {
        out[out.length - 1] = {
          type: "tool_group",
          id: prev.id,
          items: [prev, block],
          durationMs: (prev.durationMs || 0) + (block.durationMs || 0),
        };
      } else if (prev && prev.type === "tool_group") {
        prev.items.push(block);
        prev.durationMs = (prev.durationMs || 0) + (block.durationMs || 0);
      } else {
        out.push(block);
      }
    }
    return out;
  }

  function formatTimelineThoughtHeader(block, isLive) {
    if (isLive) {
      const start = Number(block.startedAt) || Date.now();
      const secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
      return `正在思考 (<span class="columbia-tl-timer" data-tl-started-at="${start}">${secs}</span> 秒)`;
    }
    const ms = Number(block.durationMs);
    if (Number.isFinite(ms) && ms >= 1000) {
      return `思考了 ${Math.max(1, Math.round(ms / 1000))} 秒`;
    }
    if (Number.isFinite(ms) && ms > 0) {
      return `思考了 ${(ms / 1000).toFixed(1)} 秒`;
    }
    return "思考过程";
  }

  function summarizeTimelineToolGroup(items, running) {
    let active = 0;
    let errors = 0;
    let reads = 0;
    let searches = 0;
    let edits = 0;
    let cmds = 0;
    let other = 0;
    let lastActiveLabel = "";
    for (const item of items) {
      const kind = workflowToolKind(item);
      const status = item.status === "error" ? "error" : (item.status === "done" ? "done" : (running ? "running" : "incomplete"));
      if (status === "error") errors++;
      else if (status === "running") {
        active++;
        const paths = Array.isArray(item.paths) ? item.paths.filter((p) => typeof p === "string" && p) : [];
        const target = paths.length === 1 ? workflowShortPath(paths[0]) : String(item.detail || item.summary || "").slice(0, 44);
        const verb = workflowToolLabel(kind, "running", item.name);
        lastActiveLabel = target ? `${verb} ${target}` : verb;
      } else if (kind === "read") reads++;
      else if (kind === "search") searches++;
      else if (kind === "edit") edits++;
      else if (kind === "execute") cmds++;
      else other++;
    }
    if (active > 0 && lastActiveLabel) return { label: lastActiveLabel, errors, active };
    const parts = [
      reads && `已读取 ${reads} 个文件`,
      searches && `已搜索 ${searches} 次`,
      edits && `已编辑 ${edits} 个文件`,
      cmds && `已运行 ${cmds} 条命令`,
      other && `${other} 项操作`,
    ].filter(Boolean);
    const label = parts.length ? parts.join(" · ") : `${items.length} 项操作`;
    return { label, errors, active };
  }

  function renderTimelineQuestionCardHtml(blockId, questions, answers) {
    const list = Array.isArray(questions) ? questions : [];
    if (!list.length) return "";
    const ansList = Array.isArray(answers) ? answers : [];
    const countLabel = list.length === 1 ? "1 个问题" : `${list.length} 个问题`;
    const previewRows = list.map((item, qIdx) => {
      const qState = ansList[qIdx] || {};
      const picked = (qState.selected || []).map((idx) => item.options[idx]).filter(Boolean);
      const other = String(qState.other || "").trim();
      if (other) picked.push(other);
      const answerText = picked.join("、") || "（未选择）";
      return `<div class="columbia-tl-q-row">
        <div class="columbia-tl-q-prompt">${escapeHtml(item.question)}</div>
        <div class="columbia-tl-q-answer">${escapeHtml(answerText)}</div>
      </div>`;
    }).join("");
    const detailRows = list.map((item, qIdx) => {
      const qState = ansList[qIdx] || {};
      const selectedSet = new Set(qState.selected || []);
      const optsHtml = item.options.map((opt, oIdx) => {
        const active = selectedSet.has(oIdx);
        return `<div class="columbia-tl-q-opt${active ? " is-selected" : ""}"><span class="columbia-q-check" aria-hidden="true">${active ? ICON_CHECK : ""}</span><span>${escapeHtml(opt)}</span></div>`;
      }).join("");
      const other = String(qState.other || "").trim();
      return `<div class="columbia-tl-q-detail-item">
        <div class="columbia-tl-q-prompt">${escapeHtml(item.question)}</div>
        <div class="columbia-tl-q-opts">${optsHtml}</div>
        ${other ? `<div class="columbia-q-other-summary">自定义：${escapeHtml(other)}</div>` : ""}
      </div>`;
    }).join("");
    const qIcon = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.4"/><path d="M6.4 6.2a1.7 1.7 0 1 1 2.6 1.4c-.5.3-.9.7-.9 1.3M8 11.2h.01"/></svg>`;
    return `<details class="columbia-tl-question" data-wf-item="tlq:${escapeHtml(blockId)}">
      <summary class="columbia-tl-q-summary">
        <div class="columbia-tl-q-head">${qIcon}<span>${countLabel}</span></div>
        ${previewRows}
      </summary>
      <div class="columbia-tl-q-body">${detailRows}</div>
    </details>`;
  }

  function timelineOpenAttrs(key, choiceMap, defaultOpen) {
    const choice = choiceMap && choiceMap.get(key);
    if (choice === "open") return ` data-tl-node="${escapeHtml(key)}" data-tl-choice="open" open`;
    if (choice === "closed") return ` data-tl-node="${escapeHtml(key)}" data-tl-choice="closed"`;
    return ` data-tl-node="${escapeHtml(key)}"${defaultOpen ? " open" : ""}`;
  }

  function summarizeTimelineProcessRun(nodes) {
    let thoughtCount = 0;
    let thoughtMs = 0;
    let toolMs = 0;
    let reads = 0;
    let searches = 0;
    let edits = 0;
    let cmds = 0;
    let other = 0;
    let errors = 0;
    const countTool = (item) => {
      if (item.status === "error") errors++;
      const kind = workflowToolKind(item);
      if (kind === "read") reads++;
      else if (kind === "search") searches++;
      else if (kind === "edit") edits++;
      else if (kind === "execute") cmds++;
      else other++;
      if (Number.isFinite(Number(item.durationMs)) && Number(item.durationMs) > 0) {
        toolMs += Number(item.durationMs);
      }
    };
    for (const node of nodes) {
      if (node.type === "thought") {
        thoughtCount++;
        if (Number.isFinite(Number(node.durationMs)) && Number(node.durationMs) > 0) {
          thoughtMs += Number(node.durationMs);
        }
      } else if (node.type === "tool") {
        countTool(node);
      } else if (node.type === "tool_group" && Array.isArray(node.items)) {
        for (const child of node.items) countTool(child);
      }
    }
    const toolCount = reads + searches + edits + cmds + other;
    const parts = [
      reads && `读取 ${reads} 个文件`,
      searches && `搜索 ${searches} 次`,
      edits && `编辑 ${edits} 个文件`,
      cmds && `运行 ${cmds} 条命令`,
      other && `${other} 项操作`,
      thoughtCount > 0 && (toolCount > 0
        ? `思考 ${thoughtCount} 次`
        : (thoughtMs >= 1000
          ? `思考了 ${Math.max(1, Math.round(thoughtMs / 1000))} 秒`
          : `思考 ${thoughtCount} 次`)),
    ].filter(Boolean);
    const label = parts.length ? parts.join(" · ") : `${nodes.length} 步工作过程`;
    const totalMs = thoughtMs + toolMs;
    return { label, errors, totalMs };
  }

  function renderTimelineBlocksHtml(message, opts = {}) {
    const rawBlocks = Array.isArray(message.timelineBlocks) ? message.timelineBlocks : [];
    const running = message.status === "running";
    const grouped = groupTimelineBlocks(rawBlocks);
    const openItems = opts.openItems instanceof Set ? opts.openItems : null;
    const tlChoices = opts.tlChoices instanceof Map ? opts.tlChoices : null;
    const allKnownQuestions = Array.isArray(opts.allKnownQuestions) ? opts.allKnownQuestions : [];
    const renderThoughtMd = typeof opts.renderThoughtMarkdown === "function" ? opts.renderThoughtMarkdown : null;
    const renderTextMd = typeof opts.renderTextMarkdown === "function" ? opts.renderTextMarkdown : null;
    const activeTextBlockId = opts.activeTextBlockId || "";
    const activeTextStreaming = Boolean(opts.activeTextStreaming);
    const activeThoughtDisplay = opts.activeThoughtDisplay;
    const activeTextDisplay = opts.activeTextDisplay;
    const canAnswerQuestions = Boolean(opts.canAnswerQuestions);
    const questionDraftsState = opts.questionDraftsState || null;
    const messageAnswers = opts.messageAnswers || null;
    const hasNativeQuestions = Boolean(opts.hasNativeQuestions);

    const planHtml = message.workflowPlan && Array.isArray(message.workflowPlan.entries) && message.workflowPlan.entries.length
      ? `<div class="columbia-tl-plan">${renderWorkflowPlanHtml(message.workflowPlan)}</div>`
      : "";

    const renderNode = (node, idx) => {
      const isLast = idx === grouped.length - 1;
      if (node.type === "thought") {
        const isLive = running && isLast && !node.sealed;
        const rawText = isLive && typeof activeThoughtDisplay === "string" && !node.waiting
          ? activeThoughtDisplay
          : String(node.text || "");
        const headerHtml = formatTimelineThoughtHeader(node, isLive);
        const bodyHtml = node.waiting && !rawText.trim()
          ? `<div class="columbia-tl-waiting"><span></span><span></span><span></span><em>正在等待回复…</em></div>`
          : (renderThoughtMd ? renderThoughtMd(rawText, isLive) : escapeHtml(rawText).replace(/\n/g, "<br>"));
        const nodeKey = `thought:${node.id}`;
        const openAttrs = timelineOpenAttrs(nodeKey, tlChoices, isLive);
        return `<details class="columbia-tl-thought${isLive ? " is-streaming" : ""}"${openAttrs}>
          <summary class="columbia-tl-summary">${headerHtml}</summary>
          <div class="columbia-thought-body${isLive && !node.waiting ? " is-streaming" : ""}">${bodyHtml}${isLive && !node.waiting && rawText ? `<span class="columbia-stream-caret" aria-hidden="true"></span>` : ""}</div>
        </details>`;
      }
      if (node.type === "tool") {
        return `<ul class="columbia-tl-single-tool">${renderWorkflowToolRow(node, running, openItems, false)}</ul>`;
      }
      if (node.type === "tool_group") {
        const summary = summarizeTimelineToolGroup(node.items, running);
        const isLive = running && summary.active > 0;
        const groupKey = `tlgroup:${node.id}`;
        const defaultOpen = running;
        const openAttrs = timelineOpenAttrs(groupKey, tlChoices, defaultOpen);
        const errorBadge = summary.errors > 0 ? `<span class="columbia-wf-badge is-error">${summary.errors} 项失败</span>` : "";
        const dur = !isLive && node.durationMs > 0 ? `<span class="columbia-wf-dur">${escapeHtml(formatWorkflowDuration(node.durationMs, true))}</span>` : "";
        const childrenHtml = node.items.map((child) => renderWorkflowToolRow(child, running, openItems, true)).join("");
        return `<details class="columbia-tl-tool-group${isLive ? " is-streaming" : ""}"${openAttrs}>
          <summary class="columbia-tl-summary"><span>${escapeHtml(summary.label)}</span>${errorBadge}${dur}</summary>
          <ul class="columbia-wf-sublist">${childrenHtml}</ul>
        </details>`;
      }
      if (node.type === "question") {
        return renderTimelineQuestionCardHtml(node.id, node.questions, node.answers);
      }
      if (node.type === "text") {
        const isActiveText = node.id === activeTextBlockId;
        const sourceText = isActiveText && activeTextStreaming && typeof activeTextDisplay === "string"
          ? activeTextDisplay
          : String(node.text || "");
        const parsed = allKnownQuestions.length > 0
          ? { content: stripAcpQuestionEcho(sourceText, allKnownQuestions), questions: [], pending: false }
          : extractColumbiaQuestions(sourceText);
        const parsedApply = extractColumbiaApplyRequests(parsed.content);
        const mdHtml = parsedApply.content
          ? (renderTextMd ? renderTextMd(parsedApply.content, isActiveText && activeTextStreaming, node.id) : escapeHtml(parsedApply.content))
          : "";
        const inlineQuestionCards = !hasNativeQuestions && parsed.questions.length > 0
          ? renderQuestionCardsHtml(
              message.id,
              parsed.questions,
              canAnswerQuestions,
              questionDraftsState,
              messageAnswers,
              running || activeTextStreaming
            )
          : "";
        const pendingDots = parsed.pending ? thinkingMarkup("正在生成选项…") : "";
        return `${mdHtml ? `<div class="columbia-msg-content columbia-tl-text${isActiveText && activeTextStreaming ? " is-streaming" : ""}" data-tl-block-id="${escapeHtml(node.id)}"${isActiveText ? ' data-tl-active-text="1"' : ""}>${mdHtml}</div>` : ""}${pendingDots}${inlineQuestionCards}`;
      }
      return "";
    };

    const isProcessNode = (node) => node && (node.type === "thought" || node.type === "tool" || node.type === "tool_group");
    const bodyParts = [];
    if (running) {
      for (let i = 0; i < grouped.length; i++) bodyParts.push(renderNode(grouped[i], i));
    } else {
      for (let i = 0; i < grouped.length; i++) {
        if (!isProcessNode(grouped[i])) {
          bodyParts.push(renderNode(grouped[i], i));
          continue;
        }
        let j = i;
        while (j < grouped.length && isProcessNode(grouped[j])) j++;
        const runNodes = grouped.slice(i, j);
        if (runNodes.length < 2) {
          bodyParts.push(renderNode(runNodes[0], i));
        } else {
          const procSummary = summarizeTimelineProcessRun(runNodes);
          const procKey = `tlproc:${runNodes[0].id}`;
          const openAttrs = timelineOpenAttrs(procKey, tlChoices, false);
          const errorBadge = procSummary.errors > 0 ? `<span class="columbia-wf-badge is-error">${procSummary.errors} 项失败</span>` : "";
          const dur = procSummary.totalMs > 0 ? `<span class="columbia-wf-dur">${escapeHtml(formatWorkflowDuration(procSummary.totalMs, true))}</span>` : "";
          const innerHtml = runNodes.map((item, offset) => renderNode(item, i + offset)).join("");
          bodyParts.push(`<details class="columbia-tl-process"${openAttrs}>
            <summary class="columbia-tl-summary"><span>${escapeHtml(procSummary.label)}</span>${errorBadge}${dur}</summary>
            <div class="columbia-tl-process-body">${innerHtml}</div>
          </details>`);
        }
        i = j - 1;
      }
    }

    return `${planHtml}<div class="columbia-tl-stream">${bodyParts.join("")}</div>`;
  }

  function workflowToolKind(tool) {
    if (tool.kind === "edit" || tool.kind === "execute" || tool.kind === "read" || tool.kind === "search") return tool.kind;
    const name = String(tool.name || "").toLowerCase();
    if (["执行命令", "shell", "bash", "run_command", "terminal", "execute_command", "command_execution"].includes(name)) return "execute";
    if (["修改文件", "edit", "write_file", "edit_file", "apply_patch", "replace_file_content", "multi_replace_file_content", "file_change"].includes(name)) return "edit";
    if (["读取文件", "read", "read_file", "view_file", "view_file_outline", "list_dir", "list_files", "find_by_name", "stat"].includes(name)) return "read";
    if (["网络搜索", "搜索", "search", "grep", "grep_search", "find", "web_search", "search_web", "locate"].includes(name)) return "search";
    return "other";
  }

  function normalizeWorkflowSteps(message) {
    if (!message) return [];
    if (Array.isArray(message.workflowSteps) && message.workflowSteps.length > 0) {
      return message.workflowSteps.filter(Boolean);
    }
    const synthetic = [];
    if (typeof message.thought === "string" && message.thought) {
      synthetic.push({
        id: `${message.id || "m"}:thought`,
        type: "thought",
        text: message.thought,
        ...(message.thoughtDurationMs ? { durationMs: message.thoughtDurationMs } : {}),
      });
    }
    const events = Array.isArray(message.toolEvents) ? message.toolEvents.filter(Boolean) : [];
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      synthetic.push({
        id: `${message.id || "m"}:tool:${i}`,
        type: "tool",
        key: ev.key || `tool-${i}`,
        name: ev.name || "tool",
        kind: workflowToolKind(ev),
        status: ev.status || "done",
        paths: Array.isArray(ev.paths) ? ev.paths : undefined,
        detail: ev.detail,
        summary: ev.summary,
        inputSummary: ev.inputSummary,
        outputSummary: ev.outputSummary,
        error: ev.error,
        durationMs: ev.durationMs,
      });
    }
    return synthetic;
  }

  function groupWorkflowSteps(steps) {
    const out = [];
    for (const step of steps) {
      if (!step) continue;
      const isGroupable = step.type === "tool" && (step.kind === "read" || step.kind === "search") && step.status !== "error";
      const prev = out.at(-1);
      if (isGroupable && prev && prev.type === "tool_group" && prev.kind === step.kind) {
        prev.items.push(step);
        if (step.status === "running") prev.status = "running";
        else if (prev.status !== "running" && step.status === "incomplete") prev.status = "incomplete";
        if (Number.isFinite(step.durationMs)) prev.durationMs = (prev.durationMs || 0) + step.durationMs;
      } else if (isGroupable) {
        out.push({
          type: "tool_group",
          id: step.id || uid("wfg"),
          kind: step.kind,
          status: step.status || "done",
          items: [step],
          durationMs: Number.isFinite(step.durationMs) ? step.durationMs : 0,
        });
      } else {
        out.push(step);
      }
    }
    return out.map((item) => (item.type === "tool_group" && item.items.length === 1 ? item.items[0] : item));
  }

  function workflowToolLabel(kind, status, name) {
    if (kind === "execute") return { running: "正在运行", done: "已运行", error: "运行失败", incomplete: "运行未完成" }[status];
    if (kind === "edit") return { running: "正在编辑", done: "已编辑", error: "编辑失败", incomplete: "编辑未完成" }[status];
    if (kind === "read") return { running: "正在读取", done: "已读取", error: "读取失败", incomplete: "读取未完成" }[status];
    if (kind === "search") return { running: "正在搜索", done: "已搜索", error: "搜索失败", incomplete: "搜索未完成" }[status];
    return `${{ running: "正在执行", done: "已完成", error: "执行失败", incomplete: "未完成" }[status]} ${name || ""}`.trim();
  }

  function workflowIconSvg(kind, status) {
    if (status === "error") return '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.8v3.7m0 2.6h.01"/>';
    if (kind === "execute") return '<rect x="2.5" y="3" width="15" height="14" rx="3"/><path d="m6 7 3 3-3 3m5 0h3"/>';
    if (kind === "edit") return '<path d="M12 2.8H6a2 2 0 0 0-2 2v10.4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7zm0 0V7h4M7 11h6m-6 3h4"/>';
    if (kind === "read") return '<path d="M12 2.8H6a2 2 0 0 0-2 2v10.4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7zm0 0V7h4"/>';
    if (kind === "search") return '<circle cx="9" cy="9" r="5"/><path d="m13 13 3.8 3.8"/>';
    return '<circle cx="10" cy="10" r="6.5"/><path d="M6.5 10h1.8l1-2 1.5 4 1-2h1.7"/>';
  }

  function workflowShortPath(p) {
    const s = String(p || "");
    const parts = s.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts.at(-1) : s;
  }

  function renderWorkflowPlanHtml(plan) {
    const entries = plan && Array.isArray(plan.entries) ? plan.entries : [];
    if (!entries.length) return "";
    const doneCount = entries.filter((e) => e.status === "completed").length;
    const rows = entries.map((entry) => {
      const icon = entry.status === "completed" ? "✓" : entry.status === "in_progress" ? "●" : "○";
      return `<li class="columbia-wf-plan-item is-${entry.status}"><span class="columbia-wf-plan-glyph" aria-hidden="true">${icon}</span><span class="columbia-wf-plan-text">${escapeHtml(entry.content)}</span></li>`;
    }).join("");
    return `<div class="columbia-wf-plan"><div class="columbia-wf-plan-head"><span>计划</span><span class="columbia-wf-plan-count">${doneCount}/${entries.length}</span></div><ul class="columbia-wf-plan-list">${rows}</ul></div>`;
  }

  function renderWorkflowToolRow(tool, running, openItems, isChild = false) {
    const kind = workflowToolKind(tool);
    const status = tool.status === "error" ? "error"
      : tool.status === "done" ? "done" : running ? "running" : "incomplete";
    const label = workflowToolLabel(kind, status, tool.name);
    const paths = Array.isArray(tool.paths) ? tool.paths.filter((p) => typeof p === "string" && p) : [];
    const detail = String(tool.detail || tool.summary || "");
    const displayDetail = paths.length === 1 ? workflowShortPath(paths[0]) : detail;
    const dur = formatWorkflowDuration(tool.durationMs, true);
    const icon = workflowIconSvg(kind, status);
    const hasDetails = Boolean(tool.inputSummary || tool.outputSummary || tool.error || paths.length > 1 || (detail && detail.length > 60));
    const itemKey = String(tool.id || tool.key || "");
    const isOpen = openItems && itemKey && openItems.has(itemKey);

    const pathBtnHtml = paths.length === 1
      ? `<button type="button" class="columbia-wf-path-btn" data-open-path="${escapeHtml(paths[0])}" title="${escapeHtml(paths[0])}">${escapeHtml(displayDetail)}</button>`
      : (displayDetail ? `<span class="columbia-tool-summary${kind === "execute" ? " is-command" : ""}">${escapeHtml(displayDetail)}</span>` : "");

    const rowHead = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span class="columbia-tool-name">${escapeHtml(label)}</span>${pathBtnHtml}${dur ? `<span class="columbia-wf-dur">${escapeHtml(dur)}</span>` : ""}`;

    if (!hasDetails) {
      return `<li class="columbia-tool${isChild ? " is-child" : ""} is-${status}"${detail ? ` title="${escapeHtml(detail)}"` : ""}>${rowHead}</li>`;
    }

    const detailBlocks = [];
    if (paths.length > 1) {
      const pathLinks = paths.map((p) => `<button type="button" class="columbia-wf-path-btn" data-open-path="${escapeHtml(p)}" title="${escapeHtml(p)}">${escapeHtml(workflowShortPath(p))}</button>`).join("");
      detailBlocks.push(`<div class="columbia-wf-detail-section"><span class="columbia-wf-detail-label">文件</span><div class="columbia-wf-detail-paths">${pathLinks}</div></div>`);
    }
    if (tool.inputSummary) {
      detailBlocks.push(`<div class="columbia-wf-detail-section"><span class="columbia-wf-detail-label">参数</span><pre class="columbia-wf-detail-pre">${escapeHtml(tool.inputSummary)}</pre></div>`);
    }
    if (tool.outputSummary) {
      detailBlocks.push(`<div class="columbia-wf-detail-section"><span class="columbia-wf-detail-label">输出</span><pre class="columbia-wf-detail-pre">${escapeHtml(tool.outputSummary)}</pre></div>`);
    }
    if (tool.error) {
      detailBlocks.push(`<div class="columbia-wf-detail-section is-error"><span class="columbia-wf-detail-label">错误</span><pre class="columbia-wf-detail-pre">${escapeHtml(tool.error)}</pre></div>`);
    } else if (!tool.inputSummary && !tool.outputSummary && detail) {
      detailBlocks.push(`<div class="columbia-wf-detail-section"><pre class="columbia-wf-detail-pre">${escapeHtml(detail)}</pre></div>`);
    }

    return `<li class="columbia-tool columbia-wf-tool-item${isChild ? " is-child" : ""} is-${status}">
      <details class="columbia-wf-tool-details" data-wf-item="${escapeHtml(itemKey)}"${isOpen ? " open" : ""}>
        <summary class="columbia-wf-tool-summary-row">${rowHead}</summary>
        <div class="columbia-wf-detail-body">${detailBlocks.join("")}</div>
      </details>
    </li>`;
  }

  function renderWorkflowHtml(message, opts = {}) {
    const steps = normalizeWorkflowSteps(message);
    const plan = message.workflowPlan;
    const hasPlan = Boolean(plan && Array.isArray(plan.entries) && plan.entries.length);
    if (!steps.length && !hasPlan) return "";

    const running = message.status === "running";
    const hasAnswer = Boolean(opts.hasAnswer);
    const isStreamingActive = running && (!hasAnswer || Boolean(opts.forceActive));
    const counts = { files: new Set(), edits: 0, reads: 0, searches: 0, commands: 0, running: 0, errors: 0, other: 0 };
    let lastActiveLabel = "";

    for (const step of steps) {
      if (step.type === "thought") {
        if (isStreamingActive) lastActiveLabel = "正在思考…";
        continue;
      }
      const kind = workflowToolKind(step);
      const status = step.status === "error" ? "error"
        : step.status === "done" ? "done" : running ? "running" : "incomplete";
      const paths = Array.isArray(step.paths) ? step.paths.filter((p) => typeof p === "string" && p) : [];
      if (status === "error") counts.errors++;
      else if (status === "running") {
        counts.running++;
        const target = paths.length === 1 ? workflowShortPath(paths[0]) : String(step.detail || step.summary || "").slice(0, 48);
        const verb = workflowToolLabel(kind, "running", step.name);
        lastActiveLabel = target ? `${verb} ${target}` : verb;
      } else if (status === "incomplete") counts.other++;
      else if (kind === "execute") counts.commands++;
      else if (kind === "edit" && paths.length) paths.forEach((p) => counts.files.add(p));
      else if (kind === "edit") counts.edits++;
      else if (kind === "read") counts.reads++;
      else if (kind === "search") counts.searches++;
      else counts.other++;
    }

    const totalMs = Number.isFinite(Number(message.workflowDurationMs)) && message.workflowDurationMs > 0
      ? Number(message.workflowDurationMs)
      : (Number.isFinite(Number(message.thoughtDurationMs)) ? Number(message.thoughtDurationMs) : 0);
    const thoughtMs = steps.reduce((sum, s) => s.type === "thought" && Number.isFinite(s.durationMs) ? sum + s.durationMs : sum, 0)
      || (Number.isFinite(Number(message.thoughtDurationMs)) ? Number(message.thoughtDurationMs) : 0);

    const statParts = [
      counts.running && `正在执行 ${counts.running} 项`,
      !isStreamingActive && totalMs > 0 && `已处理 ${formatWorkflowDuration(totalMs)}`,
      !isStreamingActive && thoughtMs > 0 && thoughtMs !== totalMs && `思考 ${formatWorkflowDuration(thoughtMs)}`,
      counts.reads && `读取 ${counts.reads} 个`,
      counts.searches && `搜索 ${counts.searches} 次`,
      counts.files.size && `已编辑 ${counts.files.size} 个文件`,
      counts.edits && `${counts.edits} 次编辑`,
      counts.commands && `已运行 ${counts.commands} 条命令`,
      counts.other && `${counts.other} 项操作`,
    ].filter(Boolean);
    if (!statParts.length) {
      statParts.push(isStreamingActive ? "正在处理…" : (hasPlan ? "执行计划" : "工作流"));
    }

    const summaryText = isStreamingActive ? (lastActiveLabel || statParts.join(" · ")) : statParts.join(" · ");
    const errorBadge = counts.errors > 0 ? `<span class="columbia-wf-badge is-error">${counts.errors} 项失败</span>` : "";
    const liveElapsed = isStreamingActive && message.workflowStartedAt
      ? `<span class="columbia-wf-elapsed" data-wf-started-at="${message.workflowStartedAt}">${escapeHtml(formatWorkflowDuration(Date.now() - message.workflowStartedAt, true))}</span>`
      : (totalMs > 0 && isStreamingActive ? `<span class="columbia-wf-elapsed">${escapeHtml(formatWorkflowDuration(totalMs, true))}</span>` : "");

    const defaultOpen = isStreamingActive;
    const openItems = opts.openItems instanceof Set ? opts.openItems : null;
    const grouped = groupWorkflowSteps(steps);
    const thoughtStreaming = Boolean(opts.thoughtStreaming);
    const thoughtDisplay = opts.thoughtDisplay;
    const renderThoughtMd = typeof opts.renderThoughtMarkdown === "function" ? opts.renderThoughtMarkdown : null;

    const rowsHtml = grouped.map((node, idx) => {
      if (node.type === "thought") {
        const isLast = idx === grouped.length - 1;
        const streamingThis = thoughtStreaming && isLast;
        const rawText = streamingThis && typeof thoughtDisplay === "string" ? thoughtDisplay : node.text;
        const bodyHtml = renderThoughtMd ? renderThoughtMd(rawText) : escapeHtml(rawText).replace(/\n/g, "<br>");
        const dur = formatWorkflowDuration(node.durationMs, true);
        return `<li class="columbia-wf-thought${streamingThis ? " is-streaming" : ""}">
          <div class="columbia-wf-thought-head"><span>思考</span>${dur ? `<span class="columbia-wf-dur">${escapeHtml(dur)}</span>` : ""}</div>
          <div class="columbia-thought-body${streamingThis ? " is-streaming" : ""}">${bodyHtml}${streamingThis ? `<span class="columbia-stream-caret" aria-hidden="true"></span>` : ""}</div>
        </li>`;
      }
      if (node.type === "tool_group") {
        const status = node.status === "running" && running ? "running" : (node.status === "incomplete" ? "incomplete" : "done");
        const label = node.kind === "search"
          ? `${status === "running" ? "正在搜索" : "已搜索"} ${node.items.length} 次`
          : `${status === "running" ? "正在读取" : "已读取"} ${node.items.length} 个文件`;
        const icon = workflowIconSvg(node.kind, status);
        const dur = formatWorkflowDuration(node.durationMs, true);
        const groupKey = `group:${node.id}`;
        const isOpen = openItems && openItems.has(groupKey);
        const childrenHtml = node.items.map((child) => renderWorkflowToolRow(child, running, openItems, true)).join("");
        return `<li class="columbia-wf-group-item is-${status}">
          <details class="columbia-wf-group" data-wf-item="${escapeHtml(groupKey)}"${isOpen ? " open" : ""}>
            <summary class="columbia-wf-group-summary"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span class="columbia-tool-name">${escapeHtml(label)}</span>${dur ? `<span class="columbia-wf-dur">${escapeHtml(dur)}</span>` : ""}</summary>
            <ul class="columbia-wf-sublist">${childrenHtml}</ul>
          </details>
        </li>`;
      }
      return renderWorkflowToolRow(node, running, openItems, false);
    }).join("");

    return `<details class="columbia-workflow columbia-workflow-timeline${isStreamingActive ? " is-streaming" : ""}" data-workflow="timeline"${workflowOpenAttrs(opts.choice, defaultOpen)}>
      <summary><span class="columbia-wf-summary-label">${escapeHtml(summaryText)}</span>${errorBadge}${liveElapsed}</summary>
      <div class="columbia-workflow-body${isStreamingActive ? " is-streaming" : ""}">
        ${renderWorkflowPlanHtml(plan)}
        ${rowsHtml ? `<ol class="columbia-wf-list">${rowsHtml}</ol>` : ""}
      </div>
    </details>`;
  }

  function workflowOpenAttrs(choice, defaultOpen) {
    if (choice === "open") return ' data-workflow-choice="open" open';
    if (choice === "closed") return ' data-workflow-choice="closed"';
    return defaultOpen ? " open" : "";
  }

  function toolEventsHtml(message, choice) {
    const events = (Array.isArray(message.toolEvents) ? message.toolEvents : []).filter(Boolean);
    if (!events.length) return "";
    const running = message.status === "running";
    const counts = { files: new Set(), edits: 0, commands: 0, running: 0, errors: 0, other: 0 };
    const terminal = '<rect x="2.5" y="3" width="15" height="14" rx="3"/><path d="m6 7 3 3-3 3m5 0h3"/>';
    const file = '<path d="M12 2.8H6a2 2 0 0 0-2 2v10.4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7zm0 0V7h4M7 11h6m-6 3h4"/>';
    const activity = '<circle cx="10" cy="10" r="6.5"/><path d="M6.5 10h1.8l1-2 1.5 4 1-2h1.7"/>';
    const failed = '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.8v3.7m0 2.6h.01"/>';
    const rows = events.map((tool) => {
      const kind = workflowToolKind(tool);
      const status = tool.status === "error" ? "error"
        : tool.status === "done" ? "done" : running ? "running" : "incomplete";
      const paths = Array.isArray(tool.paths) ? tool.paths.filter((path) => typeof path === "string" && path) : [];
      if (status === "error") counts.errors++;
      else if (status === "running") counts.running++;
      else if (status === "incomplete") counts.other++;
      else if (kind === "execute") counts.commands++;
      else if (kind === "edit" && paths.length) paths.forEach((path) => counts.files.add(path));
      else if (kind === "edit") counts.edits++;
      else counts.other++;
      const label = kind === "execute"
        ? { running: "正在运行", done: "已运行", error: "运行失败", incomplete: "运行未完成" }[status]
        : kind === "edit"
          ? { running: "正在编辑", done: "已编辑", error: "编辑失败", incomplete: "编辑未完成" }[status]
          : `${{ running: "正在执行", done: "已完成", error: "执行失败", incomplete: "未完成" }[status]} ${tool.name || ""}`.trim();
      const detail = String(tool.detail || tool.summary || "");
      const icon = status === "error" ? failed : kind === "execute" ? terminal : kind === "edit" ? file : activity;
      return `<li class="columbia-tool is-${status}"${detail ? ` title="${escapeHtml(detail)}"` : ""}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span class="columbia-tool-name">${escapeHtml(label)}</span>${detail ? `<span class="columbia-tool-summary${kind === "execute" ? " is-command" : ""}">${escapeHtml(detail)}</span>` : ""}
      </li>`;
    }).join("");
    const parts = [
      counts.running && `正在执行 ${counts.running} 项`,
      counts.files.size && `已编辑 ${counts.files.size} 个文件`,
      counts.edits && `${counts.edits} 次编辑`,
      counts.commands && `已运行 ${counts.commands} 条命令`,
      counts.errors && `${counts.errors} 项失败`,
      counts.other && `${counts.other} 项操作`,
    ].filter(Boolean);
    return `<details class="columbia-workflow columbia-tools" data-workflow="tools"${workflowOpenAttrs(choice, running)}><summary>${parts.join(" · ")}</summary><ul class="columbia-tool-list">${rows}</ul></details>`;
  }

  function codexToolInfo(item) {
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

  function isMissingCodexThread(message) {
    return /\bthread\/resume\b[^\r\n]*\bno rollout found for thread id\b/i.test(message);
  }

  function codexArgs(cfg, cwd, conversationId, inline) {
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

  function dshCredentialOverlayPath(api) {
    try {
      const dir = typeof api.getPluginDir === "function" ? api.getPluginDir() : "";
      if (!dir) return "";
      return `${String(dir).replace(/[\\/]+$/, "")}/dsh-headless-credentials.yml`;
    } catch {
      return "";
    }
  }

  function deepseekArgs(cfg, conversationId, inline, patchPath) {
    const args = ["--profile", "headless"];
    if (patchPath) args.push("--patch", patchPath);
    args.push("--json");
    if (conversationId) args.push("--session-id", conversationId);
    args.push("--permission-mode", inline ? "read-only" : (cfg.permission || "workspace-write"));
    args.push("--approval-policy", inline ? "ask" : (cfg.approval || "ask"));
    args.push("-");
    return args;
  }

  function agyModelSetsEffort(model = "") {
    return /-(?:low|medium|high|xhigh|max)$/i.test(model) || model === "gemini-pro-orchestrator";
  }

  function agyRuntimeArgs(cfg, inline) {
    const args = ["--input-format", "stream-json", "--output-format", "stream-json"];
    if (cfg.model && cfg.model.trim()) args.push("--model", cfg.model.trim());
    if (cfg.effort && !agyModelSetsEffort(cfg.model)) args.push("--effort", cfg.effort);
    if (inline) args.push("--mode", "plan");
    else if (cfg.mode) args.push("--mode", cfg.mode);
    if (cfg.sandbox) args.push("--sandbox");
    return args;
  }

  function agyAcpArgs(cfg) {
    const args = ["acp", "--stdio"];
    if (cfg && cfg.sandbox) args.push("--sandbox");
    return args;
  }

  function agyAcpMode(mode) {
    if (mode === "plan") return "plan";
    if (mode === "default") return "default";
    return "accept-edits";
  }

  function findAutoApproveAcpPermissionOption(cfg, toolCall, options) {
    if (!cfg || cfg.mode !== "auto" || cfg.sandbox !== true) return null;
    if (!toolCall || toolCall.kind !== "execute") return null;
    if (!Array.isArray(options)) return null;
    return options.find((opt) => opt && opt.kind === "allow_once" && opt.optionId) || null;
  }

  function findAutoRejectAcpPermissionOutcome(provider, cfg, options) {
    if (provider !== "deepseek" || !cfg || cfg.approval !== "never") return null;
    if (Array.isArray(options)) {
      const rejectOpt = options.find((opt) => opt && opt.kind === "reject_once" && opt.optionId);
      if (rejectOpt) return { outcome: "selected", optionId: rejectOpt.optionId };
    }
    return { outcome: "cancelled" };
  }

  function dshAcpArgs(patchPath) {
    const args = ["--profile", "acp"];
    if (patchPath) args.push("--patch", patchPath);
    return args;
  }

  function flattenAcpSelectOptions(options) {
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

  function resolveAcpModelSelection(cfg, sessionResult, provider = "") {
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

  function normalizeAcpCommands(rawCommands) {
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

  function extractAcpQuestions(update) {
    if (!update || update.name !== "ask_question") return [];
    const input = update.rawInput ?? update.args;
    const rawList = Array.isArray(input?.questions)
      ? input.questions
      : (input && typeof input === "object" && input.question ? [input] : null);
    if (!Array.isArray(rawList)) return [];
    return rawList.map(normalizeQuestionItem).filter(Boolean).slice(0, 6);
  }

  function escapeRegExp(text) {
    return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function stripAcpQuestionEcho(source, questions) {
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

  function createAcpClient({ handle, onNotification, onRequest, onStderr, onExit }) {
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

  function clipText(text, limit) {
    const value = String(text || "");
    return value.length > limit ? `${value.slice(0, limit)}\n…（已截断，共 ${value.length} 字符）` : value;
  }

  function contextLineAt(text, offset) {
    const value = String(text || "");
    const limit = Math.max(0, Math.min(value.length, Math.round(Number(offset) || 0)));
    let line = 1;
    for (let index = 0; index < limit; index++) {
      if (value.charCodeAt(index) === 10) line += 1;
    }
    return line;
  }

  function contextRangeText(context, short = false) {
    const start = Math.max(1, Math.round(Number(context?.startLine) || 1));
    const end = Math.max(start, Math.round(Number(context?.endLine) || start));
    if (short) return start === end ? `:${start}` : `:${start}–${end}`;
    return start === end ? `第 ${start} 行` : `第 ${start}–${end} 行`;
  }

  function normalizeChatContexts(raw) {
    if (!Array.isArray(raw)) return [];
    const result = [];
    for (const item of raw) {
      if (result.length >= MAX_CHAT_CONTEXTS) break;
      if (!item || typeof item !== "object") continue;
      const kind = item.kind === "file" || item.kind === "folder" ? item.kind : "selection";
      const path = typeof item.path === "string" ? item.path : "";
      if (kind === "file" || kind === "folder") {
        if (!path.trim()) continue;
        result.push({
          id: typeof item.id === "string" && item.id ? item.id : uid("ctx"),
          kind,
          docId: "",
          path,
          name: typeof item.name === "string" && item.name ? item.name : basenameOf(path) || path,
          from: null,
          to: null,
          startLine: 1,
          endLine: 1,
          text: "",
          chars: 0,
          truncated: false,
          isVirtual: false,
          dirty: false,
          capturedAt: Math.round(Number(item.capturedAt) || Date.now()),
        });
        continue;
      }
      const rawText = typeof item.text === "string" ? item.text : "";
      const normalized = rawText.replace(/\r\n?/g, "\n");
      if (!normalized.trim()) continue;
      const text = normalized.slice(0, MAX_CHAT_CONTEXT_CHARS);
      const startLine = Math.max(1, Math.round(Number(item.startLine) || 1));
      const endLine = Math.max(startLine, Math.round(Number(item.endLine) || startLine));
      const fromValue = Number(item.from);
      const toValue = Number(item.to);
      result.push({
        id: typeof item.id === "string" && item.id ? item.id : uid("ctx"),
        kind: "selection",
        docId: typeof item.docId === "string" ? item.docId : "",
        path,
        name: typeof item.name === "string" && item.name ? item.name : basenameOf(path) || "未命名",
        from: Number.isFinite(fromValue) ? Math.max(0, Math.round(fromValue)) : null,
        to: Number.isFinite(toValue) ? Math.max(0, Math.round(toValue)) : null,
        startLine,
        endLine,
        text,
        chars: Math.max(normalized.length, Math.round(Number(item.chars) || 0)),
        truncated: Boolean(item.truncated) || normalized.length > MAX_CHAT_CONTEXT_CHARS,
        ...(item.repeated === true ? { repeated: true } : {}),
        ...(typeof item.before === "string" && typeof item.after === "string"
          ? { before: item.before.slice(-48), after: item.after.slice(0, 48) } : {}),
        isVirtual: Boolean(item.isVirtual),
        dirty: Boolean(item.dirty),
        capturedAt: Math.round(Number(item.capturedAt) || Date.now()),
      });
    }
    return result;
  }

  function buildChatContextAttachment(snapshot) {
    if (!snapshot) return null;
    const markdown = String(snapshot.markdown || "");
    const rawSelection = String(snapshot?.selection?.text || "");
    if (!rawSelection.trim()) {
      const lines = markdown.split(/\r?\n/);
      const cursorLine = Math.max(1, Math.min(lines.length || 1, Math.round(Number(snapshot.cursorLine) || 1)));
      const lineText = String(lines[cursorLine - 1] ?? "");
      if (lineText.trim()) {
        let from = 0;
        for (let i = 1; i < cursorLine; i++) from = markdown.indexOf("\n", from) + 1;
        const to = from + lineText.length;
        const text = lineText.slice(0, MAX_CHAT_CONTEXT_CHARS);
        return {
          id: uid("ctx"),
          kind: "selection",
          docId: String(snapshot.docId || ""),
          path: String(snapshot.path || ""),
          name: String(snapshot.name || basenameOf(snapshot.path) || "未命名"),
          from,
          to,
          startLine: cursorLine,
          endLine: cursorLine,
          text,
          chars: lineText.length,
          truncated: lineText.length > MAX_CHAT_CONTEXT_CHARS,
          repeated: findTextRangeInDoc(markdown, lineText).ambiguous === true,
          before: markdown.slice(Math.max(0, from - 48), from),
          after: markdown.slice(to, to + 48),
          isVirtual: Boolean(snapshot.isVirtual),
          dirty: Boolean(snapshot.dirty),
          capturedAt: Date.now(),
        };
      }
      if (snapshot.path && !snapshot.isVirtual) {
        return {
          id: uid("ctx"),
          kind: "file",
          path: String(snapshot.path),
          name: String(snapshot.name || basenameOf(snapshot.path) || "未命名"),
          capturedAt: Date.now(),
        };
      }
      return null;
    }
    const parsedFrom = Number(snapshot.selection.from);
    const parsedTo = Number(snapshot.selection.to);
    const from = Number.isFinite(parsedFrom) ? Math.max(0, Math.min(markdown.length, Math.round(parsedFrom))) : 0;
    const to = Number.isFinite(parsedTo)
      ? Math.max(from, Math.min(markdown.length, Math.round(parsedTo)))
      : Math.min(markdown.length || rawSelection.length, from + rawSelection.length);
    const startLine = markdown ? contextLineAt(markdown, from) : Math.max(1, Math.round(Number(snapshot.cursorLine) || 1));
    const endProbe = rawSelection.endsWith("\n") && to > from ? to - 1 : Math.max(from, to);
    const endLine = markdown ? contextLineAt(markdown, endProbe) : startLine;
    const normalized = rawSelection.replace(/\r\n?/g, "\n");
    const text = normalized.slice(0, MAX_CHAT_CONTEXT_CHARS);
    return {
      id: uid("ctx"),
      kind: "selection",
      docId: String(snapshot.docId || ""),
      path: String(snapshot.path || ""),
      name: String(snapshot.name || basenameOf(snapshot.path) || "未命名"),
      from,
      to,
      startLine,
      endLine,
      text,
      chars: normalized.length,
      truncated: normalized.length > MAX_CHAT_CONTEXT_CHARS,
      repeated: findTextRangeInDoc(markdown, normalized).ambiguous === true,
      before: markdown.slice(Math.max(0, from - 48), from),
      after: markdown.slice(to, to + 48),
      isVirtual: Boolean(snapshot.isVirtual),
      dirty: Boolean(snapshot.dirty),
      capturedAt: Date.now(),
    };
  }

  function contextPreviewText(text, limit = 120) {
    const compact = String(text || "").replace(/\s+/g, " ").trim();
    return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
  }

  function contextChipHtml(context, removable = false) {
    const value = normalizeChatContexts([context])[0];
    if (!value) return "";
    const name = value.name || basenameOf(value.path) || "未命名";
    const isFolder = value.kind === "folder";
    const isFile = value.kind === "file";
    const remove = removable
      ? `<button type="button" class="columbia-context-remove" data-action="remove-context" data-context-id="${escapeHtml(value.id)}" title="移除" aria-label="移除 ${escapeHtml(name)}"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>`
      : "";
    if (isFolder || isFile) {
      const kindLabel = isFolder ? "文件夹" : "文件";
      const iconSvg = isFolder
        ? `<svg class="columbia-context-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2h4l1.4 1.6h7v6.8a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/></svg>`
        : `<svg class="columbia-context-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/></svg>`;
      return `<div class="columbia-context-chip${removable ? "" : " is-sent"}" role="listitem" title="${escapeHtml(`${kindLabel}：${value.path}`)}">
        ${iconSvg}
        <span class="columbia-context-copy">
          <span class="columbia-context-title"><span class="columbia-context-name">${escapeHtml(name)}</span><span class="columbia-context-count">${kindLabel}</span></span>
          <span class="columbia-context-preview">${escapeHtml(value.path)}</span>
        </span>
        ${remove}
      </div>`;
    }
    const preview = contextPreviewText(value.text, removable ? 120 : 96);
    const fullPreview = contextPreviewText(value.text, 500);
    const title = [
      value.path || name,
      `${contextRangeText(value)} · ${value.chars} 字符${value.truncated ? `（仅附加前 ${MAX_CHAT_CONTEXT_CHARS} 字符）` : ""}`,
      "",
      fullPreview,
    ].join("\n");
    return `<div class="columbia-context-chip${removable ? "" : " is-sent"}" role="listitem" title="${escapeHtml(title)}">
      <svg class="columbia-context-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/></svg>
      <span class="columbia-context-copy">
        <span class="columbia-context-title"><span class="columbia-context-name">${escapeHtml(name)}</span><span class="columbia-context-range">${escapeHtml(contextRangeText(value, true))}</span><span class="columbia-context-count">${value.chars} 字符</span></span>
        <span class="columbia-context-preview">${escapeHtml(preview)}</span>
      </span>
      ${remove}
    </div>`;
  }

  const MAX_HISTORY_REPLAY_CHARS = 60000;
  const MAX_REPLAY_MESSAGE_CHARS = 8000;
  const MAX_REPLAY_CONTEXT_CHARS = 2400;
  const MAX_REPLAY_RECENT_MESSAGES = 6;
  const RULES_UNCHANGED_NOTE = "【所在程序与写作规则】（与本会话先前注入一致，继续遵循当前母版、题注引用与 agent.md 规则）";

  function hashTextFingerprint(text) {
    const s = String(text || "");
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + ((h2 << 5) + (h2 >>> 2));
    }
    return `${s.length.toString(36)}-${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
  }

  function clipReplayTextHeadTail(text, limit) {
    const value = String(text || "");
    if (value.length <= limit) return value;
    const omitted = value.length - limit;
    const marker = `\n…（已省略 ${omitted} 字符）…\n`;
    const budget = Math.max(0, limit - marker.length);
    const headLen = Math.ceil(budget * 0.45);
    const tailLen = Math.max(0, budget - headLen);
    return value.slice(0, headLen) + marker + (tailLen > 0 ? value.slice(-tailLen) : "");
  }

  function buildHistoryReplay(session, options = {}) {
    const maxTotalChars = Number.isFinite(options.maxChars) && options.maxChars > 0 ? Math.floor(options.maxChars) : MAX_HISTORY_REPLAY_CHARS;
    const maxMsgChars = Number.isFinite(options.maxMessageChars) && options.maxMessageChars > 0 ? Math.floor(options.maxMessageChars) : MAX_REPLAY_MESSAGE_CHARS;
    const messages = Array.isArray(session.messages) ? session.messages : [];
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") { lastUserIndex = i; break; }
    }
    const history = lastUserIndex >= 0 ? messages.slice(0, lastUserIndex) : messages.slice(0, -1);
    const chunks = [];
    for (let i = 0; i < history.length; i++) {
      const message = history[i];
      if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
      if (message.role === "assistant" && !message.content
        && !(Array.isArray(message.questionRounds) && message.questionRounds.length)
        && !(Array.isArray(message.questions) && message.questions.length)) continue;
      const isRecent = i >= history.length - MAX_REPLAY_RECENT_MESSAGES;
      let text = String(message.content || "");
      if (message.role === "assistant" && Array.isArray(message.questionRounds) && message.questionRounds.length) {
        const qa = message.questionRounds.map((round) => round.questions.map((item, idx) => {
          const ans = round.answers?.[idx] || {};
          const picked = (ans.selected || []).map((oIdx) => item.options[oIdx]).filter(Boolean);
          if (ans.other && ans.other.trim()) picked.push(ans.other.trim());
          return `Q: ${item.question}\nA: ${picked.join("、") || "（未作答）"}`;
        }).join("\n")).join("\n");
        text = [text, qa].filter(Boolean).join("\n\n");
      }
      if (message.role === "user") {
        const contexts = normalizeChatContexts(message.contexts);
        const files = normalizeChatFiles(message.files);
        const images = normalizeChatImages(message.images);
        const extras = [];
        for (const context of contexts) {
          if (context.kind === "folder") extras.push(`[文件夹 ${context.path}]`);
          else if (context.kind === "file") extras.push(`[文件 ${context.path}]`);
          else if (isRecent) {
            const excerpt = clipReplayTextHeadTail(context.text, MAX_REPLAY_CONTEXT_CHARS);
            extras.push(`[选区 ${context.path || context.name}${contextRangeText(context, true)}]\n${excerpt}`);
          } else {
            const charCount = context.chars || context.text.length;
            extras.push(`[选区 ${context.path || context.name}${contextRangeText(context, true)} · ${charCount} 字符（历史已折叠）]`);
          }
        }
        for (const file of files) {
          extras.push(file.path ? `[文件 ${file.path}]` : `[文件 ${file.name}]`);
        }
        for (const img of images) {
          extras.push(img.path ? `[图片 ${img.path}]` : `[图片 ${img.name}]`);
        }
        if (extras.length) {
          text = extras.join("\n\n") + (text ? "\n\n" + text : "");
        }
      }
      const rolePrefix = message.role === "user" ? "用户：" : "Columbia：";
      const bodyLimit = Math.max(200, maxMsgChars - rolePrefix.length);
      chunks.push(rolePrefix + clipReplayTextHeadTail(text, bodyLimit));
    }
    if (!chunks.length) return "";
    const kept = [];
    let usedChars = 0;
    for (let i = chunks.length - 1; i >= 0; i--) {
      const chunk = chunks[i];
      const sep = kept.length ? 2 : 0;
      if (kept.length > 0 && usedChars + sep + chunk.length > maxTotalChars) break;
      if (!kept.length && chunk.length > maxTotalChars) {
        kept.push(clipReplayTextHeadTail(chunk, maxTotalChars));
        usedChars = kept[0].length;
        break;
      }
      kept.push(chunk);
      usedChars += sep + chunk.length;
    }
    kept.reverse();
    const omittedCount = chunks.length - kept.length;
    if (omittedCount > 0) {
      kept.unshift(`（更早的 ${omittedCount} 条历史消息已省略，仅保留最近对话）`);
    }
    return kept.join("\n\n");
  }

  function buildProgramRulesContext(api, options = {}) {
    const nativeQuestions = Boolean(options && options.nativeQuestions);
    let rules = {};
    let settings = {};
    let recognition = null;
    try { rules = api.getRules() || {}; } catch {}
    try { settings = api.getSettings() || {}; } catch {}
    try { if (typeof api.getRecognition === "function") recognition = api.getRecognition(); } catch {}
    if (!recognition) recognition = (rules && rules.recognition) || (settings && settings.recognition) || null;
    const lines = [];
    lines.push("【所在程序与写作规则】");
    lines.push("你位于 Pagella 中：一个 Windows 桌面 Markdown 写作、实时分页预览与 Word（.docx）导出程序。用户通常用它写论文、研究报告和知识库笔记。Markdown 源文件是唯一事实来源，Word 版式由当前母版（预设）按参数生成，而不是靠正文中的手工排版标记。");
    lines.push("通用写作约定：");
    lines.push("- 只维护标准 Markdown：标题用 #，公式用 $...$ / $$...$$，表格用 GFM 管道表格，图片用 ![说明](路径)，交叉引用严格使用下文配置的语法。");
    lines.push("- 回复中可直接粘贴进文稿的 Markdown 示例，用顶层引用块呈现，首行写 `> [!EXAMPLE]`，其余引用行放原始正文。普通引用、代码示例和分析请沿用常规 Markdown。");
    lines.push("- 示例改写句内选区时，只返回选区对应的片段。若要替换选区所在的完整行，首行用 `> [!EXAMPLE:LINE]` 并返回这些行的完整新文。改写整张表格时返回完整的 Markdown 表格，包含表头和分隔行。");
    lines.push("- 建议对文稿的具体改写使用 `> [!EXAMPLE:REPLACE]`。随后逐行照抄要替换的 Markdown 原文，用独立一行 `> [!REPLACEMENT]` 分隔，再逐行给出新文。每行（含段间空行）均保留引用标记 `>`。原文应在目标文档中唯一匹配，保留空格、标记和公式，必要时扩大原文范围并在新文保留这部分上下文。每处修改单独成块；无法核对原文时提供普通建议。");
    lines.push("- 不要在正文里手写字体、字号、颜色、页边距或缩进空格来模拟 Word 排版；不要把整篇文档包进代码围栏，也不要自行生成 .docx 替代 Markdown。");
    lines.push("- 在 Word 预览与导出中，正文 Markdown 加粗 **...** 会被去除，只有标题和题注使用母版定义的强调样式；不要依赖正文加粗表达重点。");
    lines.push("- 修改已有文件时保留 YAML Frontmatter、原有标题结构和引用标记，只改与用户任务相关的内容。");
    if (!nativeQuestions) {
      lines.push("- 当前宿主不支持原生 ask_question 弹窗。若需要向用户发起单选/多选提问（如 /grill-me 访谈或方案确认），请在回复末尾输出一个 fenced JSON 代码块（语言标记固定为 columbia-question），宿主会自动渲染为可点击的选项卡片。示例：\n```columbia-question\n{\"question\":\"问题标题\",\"multi\":false,\"options\":[\"(推荐) 选项一\",\"选项二\",\"选项三\"]}\n```\n每次访谈优先只问 1 个关键问题，推荐项放首位并加前缀 \"(推荐) \"；multi 为 true 时允许多选。不要声称“没有预设选项”或等待原生弹窗。");
    }

    const page = rules.page || {};
    const fonts = rules.fonts || {};
    const body = rules.body || {};
    const table = rules.table || {};
    const tableCaption = rules.table_caption || {};
    const figureCaption = rules.figure_caption || {};
    const image = rules.image || {};
    const headerFooter = rules.header_footer || {};
    const math = rules.math || {};
    const headings = Array.isArray(rules.headings) ? rules.headings : [];
    const alignName = (value) => ({ left: "左对齐", center: "居中", right: "右对齐", justify: "两端对齐" }[value] || value || "沿用默认");
    if (Object.keys(rules).length > 0) {
      lines.push(`当前母版（${rules.name || rules.preset_id || "未命名"}）：`);
      lines.push(`- 页面：${page.size || "A4"}，${page.orientation === "landscape" ? "横向" : "纵向"}；页边距 上 ${page.margin_top_cm ?? "?"}cm、下 ${page.margin_bottom_cm ?? "?"}cm、左 ${page.margin_left_cm ?? "?"}cm、右 ${page.margin_right_cm ?? "?"}cm。`);
      lines.push(`- 字体与正文：中文 ${fonts.cn_font || "?"}，西文 ${fonts.en_font || "?"}，等宽 ${fonts.mono_font || "?"}；正文 ${body.font_size_pt ?? "?"}pt、${body.line_spacing ?? "?"} 倍行距、首行缩进 ${body.first_line_indent_chars ?? 0} 字符、${alignName(body.align)}。`);
      if (headings.length) {
        const headingSummary = headings
          .slice()
          .sort((a, b) => Number(a.level || 0) - Number(b.level || 0))
          .map((item) => `H${item.level} ${item.size_pt ?? "?"}pt${item.page_break_before ? "（段前分页）" : ""}`)
          .join("、");
        lines.push(`- 标题：自动多级编号${rules.heading_auto_number ? "开启" : "关闭"}；${headingSummary}。`);
      }
      lines.push(`- 表格：${table.style === "grid" ? "全框线" : "三线表"}，${table.full_width ? "表宽占满正文宽度" : "按内容宽度"}，表内文字 ${table.font_size_pt ?? "?"}pt、${alignName(table.align)}；表题 ${tableCaption.font_size_pt ?? "?"}pt、${alignName(tableCaption.align)}，图题 ${figureCaption.font_size_pt ?? "?"}pt、${alignName(figureCaption.align)}。`);
      lines.push(`- 图片：${alignName(image.align)}，最大宽度 ${image.max_width_pct ?? "?"}% 正文宽，${image.show_caption !== false ? "显示题注" : "不显示题注"}。`);
      lines.push(`- 引用块：${rules.blockquote && rules.blockquote.italic ? "斜体" : "常规"}、带左侧强调线；页眉${headerFooter.show_header ? "开启" : "关闭"}、页脚${headerFooter.show_footer ? "开启" : "关闭"}、页码${headerFooter.show_page_number ? "开启" : "关闭"}。公式：行内${math.inline_enabled === false ? "关闭" : "启用"}、块级${math.block_enabled === false ? "关闭" : "启用"}。`);
    }

    if (recognition && typeof recognition === "object") {
      const list = (value, max = 6) => (Array.isArray(value) ? value : []).slice(0, max).map((item) => `\`${item}\``).join(" 或 ") || "（未配置）";
      lines.push("题注与交叉引用规则（由当前识别配置动态提供，必须按此书写）：");
      lines.push(`- 标签：图 ${recognition.figures || "图"}；表 ${recognition.tables || "表"}；公式 ${recognition.equations || "式"}；编号分隔符 ${recognition.separators || "-"}。`);
      lines.push(`- 图题模板：${list(recognition.figureCaptions)}；表题模板（位于图片 alt 语法中）：${list(recognition.tableCaptions)}。`);
      lines.push(`- 正文题注/图表公式引用模板：${list(recognition.references)}；参考文献上标引用：\`${recognition.bibliographyReference || "[^{参考文献序号}]"}\`；参考文献定义：\`${recognition.bibliographyDefinition || "[^{序号}]: {引用内容}"}\`。`);
    }
    const agentDocs = Array.isArray(latestSettings.agentDocs) ? latestSettings.agentDocs : [];
    const activeAgent = agentDocs.find((doc) => doc.id === latestSettings.activeAgentId)
      || agentDocs.find((doc) => doc.id === DEFAULT_AGENT_ID)
      || agentDocs[0];
    if (activeAgent && String(activeAgent.content || "").trim()) {
      lines.push(
        "",
        `【用户自定义 agent.md：${activeAgent.name || "agent.md"}（仅作个人偏好补充，不替代宿主程序与母版规则）】`,
        String(activeAgent.content).trim(),
      );
    }
    return lines.join("\n");
  }

  function buildChatPromptWithMeta(api, session, userText, prefix = "", contexts = [], files = [], images = [], options = {}) {
    const ctx = resolveWorkspaceContext(api);
    const snapshot = ctx.snapshot;
    const attachedContexts = normalizeChatContexts(contexts);
    const attachedFiles = normalizeChatFiles(files);
    const attachedImages = normalizeChatImages(images);
    const nativeQuestions = session?.provider === "antigravity";
    const rulesBlock = buildProgramRulesContext(api, { nativeQuestions });
    const rulesFingerprint = hashTextFingerprint(rulesBlock);
    const rulesOmitted = Boolean(
      !options?.forceFullRules
      && session?.conversationId
      && !session?.replayHistory
      && session?.rulesFingerprint
      && session.rulesFingerprint === rulesFingerprint,
    );
    const lines = [rulesOmitted ? RULES_UNCHANGED_NOTE : rulesBlock, "", "【Columbia 工作区上下文】"];
    lines.push(`当前工作区：${ctx.cwd || "未指定"}`);
    lines.push(`CLI 执行目录：${ctx.cwd || "未指定（继承应用工作目录）"}`);
    let unsavedCount = 0;
    if (snapshot) {
      const isUnsaved = Boolean(snapshot.isVirtual || !snapshot.path);
      const dirty = Boolean(snapshot.dirty || isUnsaved);
      const state = isUnsaved ? "（新文件，仅存在于编辑器缓冲区，尚未保存到磁盘）" : dirty ? "（有未保存修改，磁盘文件可能落后）" : "";
      lines.push(`当前文档：${snapshot.path || snapshot.name}${state}`);
      lines.push(`光标所在行：${snapshot.cursorLine}`);
      const selectionAlreadyAttached = Boolean(snapshot.selection && snapshot.selection.text &&
        attachedContexts.some((context) =>
          context.docId === String(snapshot.docId || "") &&
          context.from === snapshot.selection.from &&
          context.to === snapshot.selection.to
        ));
      if (snapshot.selection && snapshot.selection.text && !selectionAlreadyAttached) {
        const selected = snapshot.selection.text;
        lines.push(`当前选区（${selected.length} 字符）：`);
        lines.push(clipText(selected, MAX_PROMPT_SELECTION_CHARS));
      } else if (!selectionAlreadyAttached) {
        lines.push("当前选区：无");
      }
      if (dirty) {
        unsavedCount++;
        lines.push("当前编辑器缓冲区（未保存内容，以这段文字为准）：");
        lines.push("<<<COLUMBIA_ACTIVE_BUFFER");
        lines.push(clipText(snapshot.markdown, 24000));
        lines.push("COLUMBIA_ACTIVE_BUFFER>>>");
      } else if (snapshot.path && !isUnsaved) {
        lines.push("当前文档已保存到磁盘，可直接使用工作区文件工具读取和修改它；修改完成后宿主会把磁盘变化同步到编辑器。");
      }
    } else {
      lines.push("当前文档：未打开");
    }
    if (unsavedCount > 0) {
      lines.push("注意：上面标记为未保存缓冲区的内容不在磁盘上，CLI 无法通过文件路径直接读取或修改它们。对已保存且干净的文件可以使用工作区工具；对未保存缓冲区，请基于所提供的文本工作，不要假设磁盘上的旧内容就是用户当前内容。");
    }
    if (attachedContexts.length) {
      lines.push("", `【用户通过“Ask Columbia”附带的上下文（${attachedContexts.length} 项）】`);
      attachedContexts.forEach((context, index) => {
        if (context.kind === "folder" || context.kind === "file") {
          const kindLabel = context.kind === "folder" ? "文件夹" : "文件";
          lines.push(`--- 上下文 ${index + 1}（${kindLabel}）：${context.path || context.name} ---`);
          lines.push(`（请直接使用工作区文件工具查阅该${kindLabel}）`);
          return;
        }
        const state = context.isVirtual ? "，新文件未保存到磁盘" : context.dirty ? "，添加时有未保存修改" : "";
        lines.push(`--- 上下文 ${index + 1}：${context.path || context.name}（${contextRangeText(context)}${state}）---`);
        if (context.chars > context.text.length || context.truncated) {
          lines.push(`（原选区 ${context.chars} 字符，以下为前 ${context.text.length} 字符）`);
        }
        lines.push("<<<COLUMBIA_ATTACHED_CONTEXT");
        lines.push(context.text);
        lines.push("COLUMBIA_ATTACHED_CONTEXT>>>");
      });
      lines.push("", "请将上述附带上下文视为用户显式提供的参考；如用户要求修改文稿，请先核对文件路径与内容，不要擅自覆盖无关部分。");
    }
    const imagePathsForPrompt = attachedImages.filter((img) => Boolean(img.path));
    if (attachedFiles.length || (session?.provider === "codex" && imagePathsForPrompt.length)) {
      const totalFiles = attachedFiles.length + (session?.provider === "codex" ? imagePathsForPrompt.length : 0);
      lines.push("", `【用户附带的文件（${totalFiles} 项）】`);
      let hasDiskPath = false;
      for (const file of attachedFiles) {
        const sizeNote = file.size ? `，${formatByteSize(file.size)}` : "";
        if (file.path) {
          hasDiskPath = true;
          lines.push(`- ${file.name}（路径：${file.path}${sizeNote}）`);
        } else if (file.inlineText) {
          lines.push(`--- 附带文件：${file.name}${sizeNote}${file.truncated ? `（已截断，仅含前 ${file.inlineText.length} 字符）` : ""} ---`);
          lines.push("<<<COLUMBIA_ATTACHED_FILE");
          lines.push(file.inlineText);
          lines.push("COLUMBIA_ATTACHED_FILE>>>");
        }
      }
      if (session?.provider === "codex") {
        for (const img of imagePathsForPrompt) {
          hasDiskPath = true;
          const sizeNote = img.size ? `，${formatByteSize(img.size)}` : "";
          lines.push(`- ${img.name}（图片路径：${img.path}${sizeNote}）`);
        }
      }
      if (hasDiskPath) {
        lines.push("请直接使用文件工具读取或分析上述路径的文件内容。");
      }
    }
    if (session && session.replayHistory) {
      const replay = buildHistoryReplay(session);
      if (replay) lines.push("", "【此前对话（已保留的上下文）】", replay);
    }
    lines.push("", "【用户请求】", userText);
    return {
      prompt: (prefix ? prefix + "\n" : "") + lines.join("\n"),
      rulesFingerprint,
      rulesOmitted,
    };
  }

  function buildChatPrompt(api, session, userText, prefix = "", contexts = [], files = [], images = [], options = {}) {
    return buildChatPromptWithMeta(api, session, userText, prefix, contexts, files, images, options).prompt;
  }

  const pendingOneShot = new Set();

  async function runOneShotTask(api, provider, cwd, prompt, onDelta, registerCancel) {
    const cfg = latestSettings.providers[provider];
    return new Promise((resolve, reject) => {
      let handle = null;
      let finished = false;
      let text = "";
      const cancel = () => done(null, "已停止生成");
      const scope = scopeOf(resolveWorkspaceContext(api));
      const cancelIfChanged = () => {
        if (scope !== scopeOf(resolveWorkspaceContext(api))) cancel();
      };
      const unsubscribe = api.on?.("workspace:change", cancelIfChanged);
      pendingOneShot.add(cancel);
      const cleanup = () => {
        if (pendingOneShot.delete(cancel)) unsubscribe?.();
        if (handle) {
          const target = handle;
          handle = null;
          void target.kill().catch(() => {});
        }
      };
      const done = (value, error) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (registerCancel) registerCancel(null);
        if (error) reject(new Error(error)); else resolve(value);
      };
      if (registerCancel) registerCancel(cancel);
      let stderr = [];
      let settled = false;
      const finishOk = (finalText) => {
        if (settled) return;
        settled = true;
        done(String(finalText || text || ""), null);
      };
      const finishError = (message) => {
        if (settled) return;
        settled = true;
        done(null, message);
      };
      const onEvent = (event) => {
        if (finished) return;
        if (event.type === "stderr") {
          if (event.line) { stderr.push(stripAnsi(event.line)); if (stderr.length > 10) stderr.shift(); }
          return;
        }
        if (event.type === "error") { finishError(event.message || "进程错误"); return; }
        if (event.type === "exit") {
          if (!settled) finishError(stderr.slice(-4).join("\n") || `CLI 已退出（${event.code}）`);
          return;
        }
        if (event.type !== "stdout") return;
        let data;
        try { data = JSON.parse(event.line || ""); } catch { return; }
        if (provider === "antigravity") {
          if (data.event === "step_update") {
            const step = data.step_update || {};
            if (step.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta) {
              text += step.text_delta;
              onDelta && onDelta(step.text_delta);
            }
          } else if (data.event === "result") {
            const res = data.result || {};
            if (res.status !== "SUCCESS") finishError(res.error || `Antigravity 返回 ${res.status || "ERROR"}`);
            else finishOk(res.response || text);
          }
          return;
        }
        if (provider === "codex") {
          if (data.type === "item.completed" && data.item && data.item.type === "agent_message") {
            // Inline edits and titles must not include intermediate commentary.
            text = data.item.text || "";
            onDelta && onDelta(data.item.text || "");
          } else if (data.type === "turn.completed") finishOk(text);
          else if (data.type === "turn.failed") finishError(data.error && data.error.message || "Codex 运行失败");
          else if (data.type === "error") finishError(data.message || "Codex 错误");
          return;
        }
        if (data.type === "text" && typeof data.text === "string") {
          text += data.text;
          onDelta && onDelta(data.text);
        } else if (data.type === "final") {
          const reason = data.reason;
          if (reason && reason.kind === "error") finishError(reason.error && reason.error.message || "DeepSeek Harness 运行失败");
          else finishOk(data.text || text);
        } else if (data.type === "error") finishError(data.message || "DeepSeek Harness 错误");
      };
      (async () => {
        try {
          const file = await resolveProviderExecutable(api, provider, cfg.executable);
          cancelIfChanged();
          if (finished) return;
          if (provider === "antigravity") {
            handle = await spawnCli(api, { file, args: agyRuntimeArgs(cfg, true), cwd, onEvent });
          } else if (provider === "codex") {
            handle = await spawnCli(api, { file, args: codexArgs(cfg, cwd, "", true), cwd, onEvent });
          } else {
            handle = await spawnCli(api, { file, args: deepseekArgs(cfg, "", true, dshCredentialOverlayPath(api)), cwd, onEvent });
          }
          cancelIfChanged();
          if (finished) { cleanup(); return; }
          if (provider === "antigravity") {
            await handle.writeLine(JSON.stringify({ event: "user", message: { content: prompt } }));
          } else {
            await handle.write(prompt);
            await handle.closeStdin();
          }
        } catch (error) {
          finishError(`无法启动 ${providerLabel(provider)}：${errorMessage(error)}。${PROVIDERS[provider].startupHint}`);
        }
      })();
    });
  }

  function renderColumbiaSettingsPage(api, container) {
    let draft = normalizeSettings(latestSettings || cloneDefaults());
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
    void settingsWrites.then(() => api.storage.get("settings")).then(stored => {
      if (disposed) return;
      if (stored != null && (typeof stored !== "object" || Array.isArray(stored))) throw new Error("设置格式异常");
      draft = normalizeSettings(stored);
      latestSettings = draft;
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

  const COLUMBIA_QUESTION_FENCE_RE = /```columbia-question[ \t]*\r?\n([\s\S]*?)```/g;
  const COLUMBIA_APPLY_FENCE_RE = /```columbia-apply[ \t]*\r?\n([\s\S]*?)```/g;

  function extractColumbiaApplyRequests(source) {
    const text = String(source || "");
    if (!text.includes("```columbia-apply")) {
      return { content: text, requests: [], pending: false };
    }
    // Strip legacy columbia-apply fenced blocks from historical replies so raw JSON never shows.
    let stripped = text.replace(COLUMBIA_APPLY_FENCE_RE, "");
    let pending = false;
    const lastOpen = stripped.lastIndexOf("```columbia-apply");
    if (lastOpen >= 0 && stripped.indexOf("```", lastOpen + 17) === -1) {
      stripped = stripped.slice(0, lastOpen);
      pending = true;
    }
    return {
      content: stripped.replace(/\n{3,}/g, "\n\n").trim(),
      requests: [],
      pending,
    };
  }

  function findTextRangeInDoc(markdown, search, filter = null) {
    const doc = String(markdown ?? "");
    const needle = String(search ?? "");
    if (!needle) return { ok: false, reason: "待替换的原文片段为空" };
    // Check uniqueness across both newline styles and return original offsets.
    const normDoc = doc.replace(/\r\n/g, "\n");
    const normNeedle = needle.replace(/\r\n/g, "\n");
    const newlineOffsets = normDoc.length === doc.length ? [] : [...normNeedle.matchAll(/\n/g)].map((m) => m.index);
    let nIdx = 0;
    let oIdx = 0;
    const mapOffset = (targetNormOffset) => {
      while (oIdx < doc.length && nIdx < targetNormOffset) {
        if (doc[oIdx] === "\r" && doc[oIdx + 1] === "\n") oIdx += 2;
        else oIdx += 1;
        nIdx += 1;
      }
      return oIdx;
    };
    let match = null;
    for (let index = normDoc.indexOf(normNeedle); index >= 0; index = normDoc.indexOf(normNeedle, index + 1)) {
      const from = mapOffset(index);
      // The match can overlap the next candidate. Keep the mapper at its start.
      const extra = newlineOffsets.reduce((count, offset) => count + Number(doc[from + offset + count] === "\r"), 0);
      const to = from + normNeedle.length + extra;
      if (filter && !filter(from, to)) continue;
      if (match) return { ok: false, ambiguous: true, reason: "文档中存在多处相同原文，请选中目标内容后再应用" };
      match = { ok: true, from, to, expectedText: doc.slice(from, to) };
    }
    return match || { ok: false, reason: "未找到示例中的原文，可能已被修改。请基于当前原文重新生成示例" };
  }

  function expandSpanToFullLines(markdown, from, to, rawProposed) {
    const source = String(markdown ?? "");
    const eol = source.match(/\r?\n/)?.[0] ?? "\n";
    const proposedRaw = String(rawProposed ?? "").replace(/\r\n?|\n/g, eol);
    const lineFrom = from === 0 ? 0 : source.lastIndexOf("\n", from - 1) + 1;
    const lineEndIdx = source.indexOf("\n", to);
    let lineTo = lineEndIdx >= 0 ? lineEndIdx : source.length;
    if (lineTo > lineFrom && source[lineTo - 1] === "\r") lineTo -= 1;

    const prefix = source.slice(lineFrom, from);
    const suffix = source.slice(to, lineTo);
    const expectedText = source.slice(lineFrom, lineTo);

    const proposed = prefix + proposedRaw + suffix;
    const startLine = source.slice(0, lineFrom).split(/\r?\n/).length;
    return { ok: true, from: lineFrom, to: lineTo, expectedText, proposed, startLine };
  }

  function computeCombinedEditSpan(markdown, edits) {
    const doc = String(markdown ?? "");
    if (!Array.isArray(edits) || !edits.length) {
      return { ok: false, reason: "没有可应用的修改项" };
    }
    const located = [];
    for (const edit of edits) {
      const hit = findTextRangeInDoc(doc, edit.search);
      if (!hit.ok) return hit;
      located.push({ ...hit, replace: String(edit.replace ?? "") });
    }
    located.sort((a, b) => a.from - b.from);
    for (let i = 1; i < located.length; i++) {
      if (located[i - 1].to > located[i].from) {
        return { ok: false, reason: "多处修改范围重叠，无法合并应用" };
      }
    }
    const spanFrom = located[0].from;
    const spanTo = located.at(-1).to;
    let innerProposed = "";
    let cursor = spanFrom;
    for (const item of located) {
      innerProposed += doc.slice(cursor, item.from) + item.replace;
      cursor = item.to;
    }
    innerProposed += doc.slice(cursor, spanTo);
    return expandSpanToFullLines(doc, spanFrom, spanTo, innerProposed);
  }

  function matchesDocPath(actualPath, requestedPath) {
    if (!actualPath || !requestedPath) return false;
    const actual = normalizedPath(actualPath);
    const req = normalizedPath(requestedPath).replace(/^(?:\.\/)+/, "");
    const absolute = /^(?:[a-z]:\/|\/)/.test(req);
    return actual === req || (!absolute && actual.endsWith(`/${req}`));
  }

  function normalizeApplyDocument(value) {
    const path = typeof value?.path === "string" && !value.isVirtual ? value.path : "";
    const docId = typeof value?.docId === "string" ? value.docId : "";
    return path || docId ? { path, docId } : undefined;
  }

  function matchesApplyDocument(snapshot, target) {
    return target.path && !target.isVirtual ? matchesDocPath(snapshot.path, target.path) :
      !target.docId || snapshot.docId === target.docId;
  }

  function locateBoundSelection(doc, context, selection) {
    if (context.truncated) {
      return { ok: false, reason: "会话中的原文选区已截断，请选中较短的原文后重新生成示例" };
    }
    const located = findTextRangeInDoc(doc, context.text);
    if (!located.ambiguous && (!located.ok || !context.repeated)) return located;
    const explicit = findTextRangeInDoc(doc, context.text, (from, to) => from === selection?.from && to === selection?.to);
    if (explicit.ok) return explicit;
    const { before, after } = context;
    if (before || after) {
      const normalize = (text) => text.replace(/\r\n/g, "\n");
      const prefix = normalize(before || "");
      const suffix = normalize(after || "");
      const anchored = findTextRangeInDoc(doc, context.text, (from, to) =>
        normalize(doc.slice(Math.max(0, from - prefix.length * 2), from)).endsWith(prefix) &&
        normalize(doc.slice(to, to + suffix.length * 2)).startsWith(suffix)
      );
      if (anchored.ok) return anchored;
    }
    return located.ok
      ? { ok: false, reason: "原文曾出现在多处，请选中目标内容后再应用" }
      : located;
  }

  function extractLineHints(text) {
    const hints = new Set();
    const s = String(text || "");
    for (const match of s.matchAll(/第\s*(\d{1,5})(?:\s*[-–~至到]\s*(\d{1,5}))?\s*行/g)) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : start;
      if (Number.isInteger(start) && start >= 1 && start <= 50000) {
        const cap = Math.min(start + 12, Math.max(start, end));
        for (let ln = start; ln <= cap; ln++) hints.add(ln);
      }
    }
    for (const match of s.matchAll(/\bline\s+(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?\b/gi)) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : start;
      if (Number.isInteger(start) && start >= 1 && start <= 50000) {
        const cap = Math.min(start + 12, Math.max(start, end));
        for (let ln = start; ln <= cap; ln++) hints.add(ln);
      }
    }
    return hints;
  }

  function markdownTableCells(line) {
    const cells = String(line ?? "").trim().split(/(?<!\\)\|/);
    if (cells.length < 2) return [];
    if (cells[0] === "") cells.shift();
    if (cells.at(-1) === "") cells.pop();
    return cells.map((cell) => cell.trim());
  }

  function isMarkdownTableHeader(header, delimiter) {
    if (!header?.trim() || /^(?: {4}|\t| {0,3}(?:#{1,6}\s|>|[-+*]\s))/.test(header)) return false;
    const cells = markdownTableCells(header);
    const separators = markdownTableCells(delimiter);
    return cells.length > 0 && cells.length === separators.length &&
      separators.every((cell) => /^:?-+:?$/.test(cell));
  }

  function splitMarkdownBlocksForMatch(markdown) {
    const source = String(markdown ?? "");
    const blocks = [];
    let offset = 0;
    let lineNo = 1;
    let inFrontMatter = /^---\r?\n/.test(source);
    let fence = "";
    let cur = null;

    const flush = () => {
      if (!cur) return;
      let end = cur.to;
      while (end > cur.from && (source[end - 1] === "\r" || source[end - 1] === "\n")) end -= 1;
      if (end > cur.from) {
        const text = source.slice(cur.from, end);
        if (text.trim()) {
          blocks.push({
            from: cur.from,
            to: end,
            startLine: cur.startLine,
            endLine: cur.endLine,
            text,
            isHeading: /^ {0,3}#{1,6}\s+/.test(text),
          });
        }
      }
      cur = null;
    };

    const rawLines = source.split(/(\r?\n)/);
    for (let i = 0; i < rawLines.length; i += 2) {
      const line = rawLines[i];
      const eol = rawLines[i + 1] || "";
      const lineStart = offset;
      const lineEnd = offset + line.length;
      const trimmed = line.trim();

      if (inFrontMatter) {
        if (lineNo > 1 && /^(---|\.\.\.)$/.test(trimmed)) inFrontMatter = false;
        offset = lineEnd + eol.length;
        lineNo += 1;
        continue;
      }
      const delim = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if (fence) {
        if (delim && delim.startsWith(fence) && line.slice(line.indexOf(delim) + delim.length).trim() === "") fence = "";
        offset = lineEnd + eol.length;
        lineNo += 1;
        continue;
      }
      if (delim) {
        flush();
        fence = delim;
        offset = lineEnd + eol.length;
        lineNo += 1;
        continue;
      }
      if (isMarkdownTableHeader(line, rawLines[i + 2])) {
        flush();
        let last = i + 2;
        while (markdownTableCells(rawLines[last + 2]).length &&
               !isMarkdownTableHeader(rawLines[last + 2], rawLines[last + 4])) {
          last += 2;
        }
        const tableText = rawLines.slice(i, last + 1).join("");
        const endLine = lineNo + (last - i) / 2;
        const end = lineStart + tableText.length;
        blocks.push({ from: lineStart, to: end, startLine: lineNo, endLine, text: tableText, isTable: true });
        offset = end + (rawLines[last + 1] || "").length;
        lineNo = endLine + 1;
        i = last;
        continue;
      }
      if (!trimmed) {
        flush();
      } else if (/^ {0,3}#{1,6}\s+/.test(line)) {
        flush();
        blocks.push({
          from: lineStart,
          to: lineEnd,
          startLine: lineNo,
          endLine: lineNo,
          text: line,
          isHeading: true,
        });
      } else {
        if (!cur) cur = { from: lineStart, to: lineEnd, startLine: lineNo, endLine: lineNo };
        else {
          cur.to = lineEnd;
          cur.endLine = lineNo;
        }
      }
      offset = lineEnd + eol.length;
      lineNo += 1;
    }
    flush();
    return blocks;
  }

  function isWholeMarkdownTable(text) {
    const example = text.trim();
    const blocks = example.includes("\n") ? splitMarkdownBlocksForMatch(example) : [];
    return blocks.length === 1 && blocks[0].isTable && blocks[0].text === example;
  }

  function expandExampleSelection(doc, from, to, proposedText, replaceLines, literal = false) {
    const end = to > from && doc[to - 1] === "\n"
      ? to - (doc[to - 2] === "\r" ? 2 : 1)
      : to;
    const lineFrom = from === 0 ? 0 : doc.lastIndexOf("\n", from - 1) + 1;
    const lineEnd = doc.indexOf("\n", end);
    const lineTo = lineEnd < 0 ? doc.length : lineEnd - (doc[lineEnd - 1] === "\r" ? 1 : 0);
    const line = doc.slice(lineFrom, lineTo);
    const proposed = proposedText.trim();
    const wholeTable = isWholeMarkdownTable(proposed);
    const inTable = doc.includes("|") && (wholeTable || markdownTableCells(line).length)
      ? splitMarkdownBlocksForMatch(doc).filter((block) => block.isTable && block.from < to && block.to >= from)
      : [];
    if (wholeTable && inTable.length && (!literal || (from === inTable[0].from && end === inTable[0].to))) {
      const [table] = inTable;
      if (inTable.length !== 1 || from < table.from || end > table.to) {
        return { ok: false, reason: "请选择一张表格内的内容后再应用整表修改" };
      }
      return expandSpanToFullLines(doc, table.from, table.to, proposed);
    }
    const oldHeading = /^ {0,3}#{1,6}\s+/.test(line);
    const newHeading = /^#{1,6}\s+/.test(proposed);
    const prefix = doc.slice(lineFrom, from);
    const suffix = doc.slice(end, lineTo);
    const retainsEdges = (prefix || suffix) && (!prefix || proposedText.startsWith(prefix)) &&
      (!suffix || proposedText.endsWith(suffix));
    const wholeLines = !literal && (replaceLines || (oldHeading && newHeading) || retainsEdges ||
      (wholeTable && !prefix && !suffix));
    if (!literal && wholeTable && !wholeLines) {
      return { ok: false, reason: "整表修改需要选中目标表格或完整的原文行" };
    }
    if (!literal && !wholeLines && !inTable.length && !line.includes("\n") && !proposed.includes("\n") &&
        !/^\s*(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|\|)/.test(line) &&
        /[。！？.!?][”’」』）)"']*$/.test(proposed)) {
      const segments = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(line);
      const sentence = segments.containing(from - lineFrom);
      if (sentence) {
        const text = sentence.segment.trim();
        const start = lineFrom + sentence.index + sentence.segment.indexOf(text);
        const stop = start + text.length;
        if (from >= start && end <= stop && (from > start || end < stop) &&
            /[。！？.!?][”’」』）)"']*$/.test(text) &&
            proposed.length >= Math.max(12, end - from, text.length / 2)) {
          return expandSpanToFullLines(doc, start, stop, proposed);
        }
      }
    }
    const result = wholeLines
      ? expandSpanToFullLines(doc, lineFrom, lineTo, proposedText)
      : expandSpanToFullLines(doc, from, to, proposedText);
    if (inTable.length) {
      const [table] = inTable;
      const next = doc.slice(table.from, result.from) + result.proposed + doc.slice(result.to, table.to);
      const columns = (text) => text.split(/\r?\n/).map((row) => markdownTableCells(row).length).join(",");
      if (inTable.length !== 1 || result.from < table.from || result.to > table.to ||
          !isWholeMarkdownTable(next) || columns(table.text) !== columns(next)) {
        return { ok: false, reason: "这项修改会改变表格结构，请返回完整表格后再应用" };
      }
    }
    return result;
  }

  function normalizeForMatch(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/^ {0,3}#{1,6}\s+/gm, "")
      .replace(/\*\*|__|[*`]/g, "")
      .replace(/[\s\u3000]+/g, "");
  }

  function buildCharBigrams(text) {
    const s = normalizeForMatch(text);
    const out = new Set();
    if (s.length < 2) {
      if (s) out.add(s);
      return out;
    }
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  }

  function extractMatchAnchors(text) {
    const out = new Set();
    const s = String(text || "");
    for (const m of s.matchAll(/\$\$?([^$]+?)\$\$?/g)) {
      const inner = m[1].replace(/\s+/g, "").toLowerCase();
      if (inner.length >= 2) out.add(`math:${inner}`);
    }
    for (const m of s.matchAll(/\b\d+(?:\.\d+)+\b/g)) out.add(`num:${m[0]}`);
    for (const m of s.matchAll(/(?:图|表|式|节)\s*[\d（(][\d.\-—–]*/g)) out.add(`ref:${m[0].replace(/\s+/g, "")}`);
    for (const m of s.matchAll(/[a-zA-Z_][a-zA-Z0-9_]{2,}/g)) out.add(`id:${m[0].toLowerCase()}`);
    return out;
  }

  function scoreBlockMatch(candidateText, exampleText, candidateMeta, exampleIsHeading, hintLines) {
    const candBi = buildCharBigrams(candidateText);
    const exBi = buildCharBigrams(exampleText);
    let biShared = 0;
    for (const g of exBi) if (candBi.has(g)) biShared += 1;
    const dice = (candBi.size + exBi.size) > 0 ? (2 * biShared) / (candBi.size + exBi.size) : 0;

    const exAnchors = extractMatchAnchors(exampleText);
    const candAnchors = extractMatchAnchors(candidateText);
    let anchorScore = 0;
    if (exAnchors.size > 0 && candAnchors.size > 0) {
      let aShared = 0;
      for (const a of exAnchors) if (candAnchors.has(a)) aShared += 1;
      anchorScore = aShared / exAnchors.size;
    }

    let score = exAnchors.size > 0 ? (0.58 * dice + 0.42 * anchorScore) : dice;
    if (exampleIsHeading && candidateMeta.isHeading) {
      const exNum = String(exampleText || "").trim().match(/^#{1,6}\s+(\d+(?:\.\d+)*)/)?.[1];
      const candNum = String(candidateText || "").trim().match(/^#{1,6}\s+(\d+(?:\.\d+)*)/)?.[1];
      if (exNum && candNum && exNum === candNum) score += 0.35;
      else score += 0.1;
    } else if (exampleIsHeading !== candidateMeta.isHeading) {
      score *= 0.65;
    }
    if (hintLines && hintLines.size > 0) {
      for (let ln = candidateMeta.startLine; ln <= candidateMeta.endLine; ln++) {
        if (hintLines.has(ln)) {
          score += 0.22;
          break;
        }
      }
    }
    return Math.min(1, score);
  }

  function autoLocateExampleTarget(markdown, exampleText, hintText = "") {
    const doc = String(markdown ?? "");
    const example = String(exampleText ?? "").trim();
    if (!doc.trim() || !example) {
      return { ok: false, reason: "未能定位目标位置，请先在编辑器中选中要替换的原文" };
    }
    const exampleIsTable = isWholeMarkdownTable(example);
    const exact = findTextRangeInDoc(doc, example);
    if (exact.ok && !exampleIsTable) {
      return expandSpanToFullLines(doc, exact.from, exact.to, exampleText);
    }
    const blocks = splitMarkdownBlocksForMatch(doc);
    if (!blocks.length) {
      return { ok: false, reason: "当前文档为空，无法定位替换位置" };
    }
    const exampleParagraphs = example.split(/\r?\n\s*\r?\n/).filter((p) => p.trim()).length;
    const windowSize = Math.max(1, Math.min(blocks.length, exampleParagraphs));
    const exampleIsHeading = windowSize === 1 && /^ {0,3}#{1,6}\s+/.test(example);
    const hintLines = extractLineHints(hintText);
    const scored = [];
    for (let i = 0; i <= blocks.length - windowSize; i++) {
      const first = blocks[i];
      const last = blocks[i + windowSize - 1];
      if (exampleIsTable ? first !== last || !first.isTable : blocks.slice(i, i + windowSize).some((block) => block.isTable)) continue;
      const text = doc.slice(first.from, last.to);
      const score = scoreBlockMatch(
        text,
        example,
        {
          startLine: first.startLine,
          endLine: last.endLine,
          isHeading: windowSize === 1 && first.isHeading,
        },
        exampleIsHeading,
        hintLines
      );
      scored.push({ from: first.from, to: last.to, startLine: first.startLine, endLine: last.endLine, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const second = scored[1];
    const minScore = 0.42;
    const minMargin = 0.08;
    if (best && best.score >= minScore && (!second || best.score - second.score >= minMargin)) {
      return expandSpanToFullLines(doc, best.from, best.to, exampleText);
    }
    return { ok: false, reason: "未能唯一定位目标段落，请先在编辑器中选中要替换的原文再点击「应用」" };
  }

  function resolveExampleApplyTarget(snapshot, priorContexts, proposedText, hintText = "", replaceLines = false, original = "", applyDocument = null) {
    if (!snapshot || typeof snapshot.markdown !== "string") {
      return { ok: false, reason: "请先打开要应用的 Markdown 文档" };
    }
    const doc = snapshot.markdown;
    const hasProposed = typeof proposedText === "string";
    const finalize = (from, to, expectedText) => {
      if (hasProposed) return expandExampleSelection(doc, from, to, proposedText, replaceLines);
      const startLine = doc.slice(0, from).split(/\r?\n/).length;
      return { ok: true, from, to, expectedText, startLine };
    };
    const contextSelections = (Array.isArray(priorContexts) ? priorContexts : [])
      .filter((item) => item?.kind === "selection" && item.text);
    const selections = contextSelections.filter((item) => matchesApplyDocument(snapshot, item));
    if (contextSelections.length && !selections.length) {
      return { ok: false, reason: "当前文档与会话中的选区不一致，请打开原文档" };
    }
    const sel = snapshot.selection;
    if (original) {
      if (!contextSelections.length && applyDocument && !matchesApplyDocument(snapshot, applyDocument)) {
        return { ok: false, reason: "请打开生成示例时的文档后再应用" };
      }
      const boundContext = selections.length === 1 ? selections[0] : null;
      if (boundContext?.repeated && !boundContext.truncated &&
          boundContext.text.replace(/\r\n/g, "\n").includes(original.replace(/\r\n/g, "\n"))) {
        const bound = locateBoundSelection(doc, boundContext, sel);
        if (!bound.ok) return bound;
        const located = findTextRangeInDoc(doc, original, (from, to) => from >= bound.from && to <= bound.to);
        return located.ok ? expandExampleSelection(doc, located.from, located.to, proposedText, false, true) : located;
      }
      let located = findTextRangeInDoc(doc, original);
      if (located.ambiguous && sel?.to > sel?.from) {
        const selected = findTextRangeInDoc(doc, original, (from, to) => from >= sel.from && to <= sel.to);
        if (selected.ok) located = selected;
      }
      if (located.ambiguous && selections.length === 1) {
        const bound = locateBoundSelection(doc, selections[0], sel);
        if (bound.ok) {
          const anchored = findTextRangeInDoc(doc, original, (from, to) => from >= bound.from && to <= bound.to);
          if (anchored.ok) located = anchored;
        }
      }
      return located.ok ? expandExampleSelection(doc, located.from, located.to, proposedText, false, true) : located;
    }
    if (selections.length === 1) {
      const located = locateBoundSelection(doc, selections[0], sel);
      if (located.ok) {
        return finalize(located.from, located.to, located.expectedText);
      }
      return located;
    }
    if (sel && Number.isInteger(sel.from) && Number.isInteger(sel.to) && sel.from >= 0 && sel.to > sel.from && sel.to <= doc.length) {
      const expectedText = doc.slice(sel.from, sel.to);
      return finalize(sel.from, sel.to, expectedText);
    }
    if (!contextSelections.length && hasProposed && proposedText.trim()) {
      return autoLocateExampleTarget(doc, proposedText, hintText);
    }
    return { ok: false, reason: "请先在编辑器中选中要替换的原文，再点击「应用」" };
  }

  function normalizeQuestionItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const question = String(raw.question || "").trim();
    const options = Array.isArray(raw.options)
      ? raw.options
          .map((item) => {
            if (item && typeof item === "object") {
              return String(item.label ?? item.text ?? item.title ?? "").trim();
            }
            return String(item ?? "").trim();
          })
          .filter(Boolean)
          .slice(0, 12)
      : [];
    if (!question || options.length === 0) return null;
    return {
      question,
      multi: Boolean(raw.multi ?? raw.is_multi_select),
      options,
    };
  }

  function extractColumbiaQuestions(source) {
    const text = String(source || "");
    if (!text.includes("```columbia-question")) {
      return { content: text, questions: [], pending: false };
    }
    const questions = [];
    let stripped = text.replace(COLUMBIA_QUESTION_FENCE_RE, (full, body) => {
      try {
        const parsed = JSON.parse(body.trim());
        const items = Array.isArray(parsed) ? parsed : [parsed];
        let matched = 0;
        for (const item of items) {
          if (questions.length >= 6) break;
          const normalized = normalizeQuestionItem(item);
          if (normalized) {
            questions.push(normalized);
            matched += 1;
          }
        }
        return matched > 0 ? "" : full;
      } catch {
        return full;
      }
    });
    let pending = false;
    const lastOpen = stripped.lastIndexOf("```columbia-question");
    if (lastOpen >= 0 && stripped.indexOf("```", lastOpen + 20) === -1) {
      stripped = stripped.slice(0, lastOpen);
      pending = true;
    }
    return {
      content: stripped.replace(/\n{3,}/g, "\n\n").trim(),
      questions,
      pending,
    };
  }

  function renderQuestionCardsHtml(messageId, questions, interactive, state, answers = null, pending = false) {
    if (!questions.length) return "";
    const msgState = (state && state[messageId]) || {};
    const disabledAttr = interactive ? "" : " disabled";
    const cards = questions.map((item, qIdx) => {
      const qState = (!interactive && Array.isArray(answers) && answers[qIdx])
        ? answers[qIdx]
        : (msgState[qIdx] || { selected: [], other: "" });
      const selectedSet = new Set(qState.selected || []);
      const optionsHtml = item.options.map((opt, oIdx) => {
        const active = selectedSet.has(oIdx);
        return `<button type="button" class="columbia-q-option${active ? " is-selected" : ""}" data-q-action="toggle-option" data-message-id="${escapeHtml(messageId)}" data-q-index="${qIdx}" data-o-index="${oIdx}" data-q-multi="${item.multi ? "1" : "0"}" aria-pressed="${active ? "true" : "false"}"${disabledAttr}><span class="columbia-q-check" aria-hidden="true">${active ? ICON_CHECK : ""}</span><span class="columbia-q-text">${escapeHtml(opt)}</span></button>`;
      }).join("");
      const otherVal = String(qState.other || "");
      const otherHtml = interactive
        ? `<input type="text" class="columbia-q-other" data-q-other data-message-id="${escapeHtml(messageId)}" data-q-index="${qIdx}" value="${escapeHtml(otherVal)}" placeholder="其他（自定义输入，可选）" />`
        : (otherVal.trim() ? `<div class="columbia-q-other-summary">自定义：${escapeHtml(otherVal.trim())}</div>` : "");
      return `<div class="columbia-q-item" data-q-index="${qIdx}">
        <div class="columbia-q-title">${escapeHtml(item.question)}${item.multi ? `<span class="columbia-q-tag">多选</span>` : ""}</div>
        <div class="columbia-q-options" role="group" aria-label="${escapeHtml(item.question)}">${optionsHtml}</div>
        ${otherHtml}
      </div>`;
    }).join("");
    const hasAnswer = questions.some((_, qIdx) => {
      const qState = msgState[qIdx];
      return Boolean(qState && ((qState.selected && qState.selected.length) || String(qState.other || "").trim()));
    });
    const answered = Array.isArray(answers) && answers.length > 0;
    if (!interactive && answered) {
      const summaryRows = questions.map((item, qIdx) => {
        const qState = answers[qIdx] || {};
        const picked = (qState.selected || []).map((idx) => item.options[idx]).filter(Boolean);
        const other = String(qState.other || "").trim();
        if (other) picked.push(other);
        const answerText = picked.join("、") || "（未选择）";
        return `<div class="columbia-q-summary-row"><span class="columbia-q-summary-q">${escapeHtml(item.question)}</span><span class="columbia-q-summary-a">${escapeHtml(answerText)}</span></div>`;
      }).join("");
      return `<details class="columbia-q-summary" data-q-message="${escapeHtml(messageId)}">
        <summary class="columbia-q-summary-list">${summaryRows}</summary>
        <div class="columbia-q-summary-body">${cards}</div>
      </details>`;
    }
    const footer = interactive
      ? `<div class="columbia-q-footer"><button type="button" class="columbia-q-submit" data-q-action="submit" data-message-id="${escapeHtml(messageId)}"${hasAnswer ? "" : " disabled"}>提交选择</button></div>`
      : `<div class="columbia-q-footer"><span class="columbia-q-done">${pending ? "生成中…" : "已结束"}</span></div>`;
    return `<div class="columbia-q-cards${interactive ? "" : " is-answered"}" data-q-message="${escapeHtml(messageId)}">${cards}${footer}</div>`;
  }

  function renderPermissionCardHtml(messageId, permission) {
    if (!permission || !Array.isArray(permission.options) || !permission.options.length) return "";
    const title = permission.toolCall?.title || permission.toolCall?.name || "请求操作权限";
    const loc = permission.toolCall?.locations?.[0]?.path || permission.toolCall?.rawInput?.Path || permission.toolCall?.rawInput?.path || "";
    const summary = loc || summarize(permission.toolCall?.rawInput || permission.toolCall?.args || "", 180);
    const disabled = permission.responding ? " disabled" : "";
    const buttons = permission.options.map((opt) => {
      const kind = String(opt.kind || "");
      const cls = kind.includes("allow") ? " is-primary" : "";
      return `<button type="button" class="columbia-perm-btn${cls}" data-perm-action="select" data-message-id="${escapeHtml(messageId)}" data-perm-id="${escapeHtml(permission.key)}" data-option-id="${escapeHtml(opt.optionId)}"${disabled}>${escapeHtml(opt.name || opt.optionId)}</button>`;
    }).join("");
    return `<div class="columbia-perm-card" role="region" aria-label="权限确认">
      <div class="columbia-perm-head"><strong>需要确认：${escapeHtml(title)}</strong></div>
      ${summary ? `<div class="columbia-perm-summary">${escapeHtml(summary)}</div>` : ""}
      <div class="columbia-perm-actions">${buttons}<button type="button" class="columbia-perm-btn" data-perm-action="cancel" data-message-id="${escapeHtml(messageId)}" data-perm-id="${escapeHtml(permission.key)}"${disabled}>取消</button></div>
    </div>`;
  }

  function bindMessagesDelegation(api, root, app) {
    const messagesNode = root.querySelector('[data-role="messages"]');
    messagesNode.addEventListener("input", (event) => {
      const input = event.target.closest("[data-q-other]");
      if (!input) return;
      app.setQuestionOther && app.setQuestionOther(input.dataset.messageId, Number(input.dataset.qIndex), input.value);
      const wrap = input.closest(".columbia-q-cards");
      const submitBtn = wrap && wrap.querySelector('[data-q-action="submit"]');
      if (submitBtn && app.hasQuestionAnswer) {
        submitBtn.disabled = !app.hasQuestionAnswer(input.dataset.messageId);
      }
    });
    messagesNode.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      const input = event.target.closest("[data-q-other]");
      if (!input) return;
      event.preventDefault();
      app.submitQuestions && app.submitQuestions(input.dataset.messageId);
    });
    messagesNode.addEventListener("click", (event) => {
      const permBtn = event.target.closest("[data-perm-action]");
      if (permBtn) {
        const msgId = permBtn.dataset.messageId;
        const permId = permBtn.dataset.permId;
        if (permBtn.dataset.permAction === "cancel") {
          app.respondPermission && app.respondPermission(msgId, permId, "");
        } else {
          app.respondPermission && app.respondPermission(msgId, permId, permBtn.dataset.optionId);
        }
        return;
      }
      const qBtn = event.target.closest("[data-q-action]");
      if (qBtn) {
        const qAction = qBtn.dataset.qAction;
        const msgId = qBtn.dataset.messageId;
        if (qAction === "toggle-option") {
          app.toggleQuestionOption && app.toggleQuestionOption(
            msgId,
            Number(qBtn.dataset.qIndex),
            Number(qBtn.dataset.oIndex),
            qBtn.dataset.qMulti === "1",
          );
        } else if (qAction === "submit") {
          app.submitQuestions && app.submitQuestions(msgId);
        }
        return;
      }
      const button = event.target.closest("[data-message-action]");
      if (!button) return;
      const action = button.dataset.messageAction;
      const messageId = button.dataset.messageId;
      const session = app.getActiveSession();
      const message = session && session.messages.find((item) => item.id === messageId);
      if (!message) return;
      if (action === "retry") {
        app.retryMessage(messageId);
      } else if (action === "rewind") {
        app.rewindMessage(messageId);
      } else if (action === "copy") {
        void copyTextToClipboard(message.content || "").then((copied) => {
          if (!copied) {
            api.notify("复制失败，请手动选择文本复制");
            return;
          }
          button.classList.add("is-copied");
          button.innerHTML = ICON_CHECK;
          setElementTitle(button, "已复制");
          button.setAttribute("aria-label", "已复制");
          setTimeout(() => {
            if (!button.isConnected) return;
            button.classList.remove("is-copied");
            button.innerHTML = ICON_COPY;
            setElementTitle(button, "复制");
            button.setAttribute("aria-label", "复制");
          }, 1200);
        });
      }
    });
  }

  function skillMentions(value) {
    // A closing math delimiter must touch the formula, so "$one $two" keeps both skills.
    const plain = value.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+(?<!\s)\$/g, " ");
    return [...plain.matchAll(/(?:^|\s)\$([\p{L}][\p{L}\p{N}_.-]*)(?=\s|$)/gu)].map(m => m[1]);
  }

  function createColumbiaApp(api, container) {
    container.innerHTML = "";
    const root = document.createElement("div");
    root.className = "columbia";
    root.innerHTML = `
      <div class="columbia-top-chrome" data-role="top-chrome">
        <div class="columbia-top-hotspot" aria-hidden="true"></div>
        <div class="columbia-top">
          <div class="columbia-top-controls">
            <button type="button" class="columbia-icon-btn columbia-recent-trigger" data-role="recent" aria-haspopup="listbox" aria-expanded="false" title="近期会话" aria-label="近期会话">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7"/><path d="M2.5 2.5v3.2h3.2"/><path d="M8 5.2V8l2 1.2"/></svg>
            </button>
            <button type="button" class="columbia-icon-btn" data-action="rename-session" title="重命名" aria-label="重命名">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.7l2.5 2.5M3 13l.5-2.8 7.4-7.4a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L5.8 12.5 3 13z"/></svg>
            </button>
            <button type="button" class="columbia-icon-btn" data-action="new-session" title="新会话" aria-label="新会话">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>
            </button>
          </div>
        </div>
      </div>
      <section class="columbia-main">
        <div class="columbia-messages" data-role="messages"></div>
        <div class="columbia-composer">
          <button type="button" class="columbia-scroll-bottom-btn" data-role="scroll-bottom" data-action="scroll-bottom" title="滚动到底部" aria-label="滚动到底部" hidden>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.2v9.2M4.2 8.8 8 12.6l3.8-3.8"/></svg>
          </button>
          <div class="columbia-composer-box" data-accept-native-drop="columbia">
            <div class="columbia-contexts" data-role="composer-contexts" role="list" aria-label="已添加到对话的选区上下文" hidden></div>
            <div class="columbia-images" data-role="composer-images" role="list" aria-label="已添加的附件" hidden></div>
            <div class="columbia-input" contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="消息" data-placeholder="询问 Columbia，输入 / 查看命令，$ 引用技能" data-empty="true" spellcheck="false"></div>
            <div class="columbia-composer-foot">
              <div class="columbia-composer-tools">
                <input type="file" data-role="file-attach-input" multiple hidden>
                <button type="button" class="columbia-attach-btn" data-action="attach-file" title="添加文件" aria-label="添加文件">
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>
                </button>
                <button type="button" class="columbia-foot-picker columbia-provider-trigger" data-role="provider" title="提供方" aria-label="提供方" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>DeepSeek Harness</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
                <div class="columbia-picker" data-role="model-picker">
                  <button type="button" class="columbia-foot-picker" data-action="toggle-model-menu" aria-haspopup="listbox" aria-expanded="false" title="模型">
                    <span class="columbia-foot-picker-label" data-role="model-label">默认模型</span>
                    <svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>
                  </button>
                  <div class="columbia-model-menu" data-role="model-menu" popover="manual" hidden>
                    <div class="columbia-model-list" data-role="model-options" role="listbox" aria-label="模型"></div>
                    <div class="columbia-model-custom">
                      <input data-role="model-custom" type="text" placeholder="自定义模型 ID" autocomplete="off" spellcheck="false" aria-label="自定义模型 ID">
                      <button type="button" data-action="apply-custom-model">使用</button>
                    </div>
                    <div class="columbia-model-foot">
                      <span class="columbia-model-status" data-role="model-status"></span>
                      <button type="button" class="columbia-link-btn" data-role="refresh-models">刷新</button>
                    </div>
                  </div>
                </div>
                <span class="columbia-dsh-note" data-role="dsh-note" hidden>模型由 DSH Profile 配置</span>
                <button type="button" class="columbia-foot-picker columbia-effort-trigger" data-role="effort" title="推理强度" aria-label="推理强度" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>推理 默认</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
                <button type="button" class="columbia-foot-picker columbia-mode-trigger" data-role="permission" title="权限模式" aria-label="权限模式" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>模式 接受编辑</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
                <button type="button" class="columbia-foot-picker columbia-approval-trigger" data-role="approval" title="审批策略" aria-label="审批策略" aria-haspopup="listbox" aria-expanded="false" hidden><span class="columbia-foot-picker-label" data-dropdown-label>审批 询问</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
                <button type="button" class="columbia-option-pill" data-role="sandbox" data-action="toggle-sandbox" aria-pressed="true" title="终端沙箱">沙箱</button>
                <span class="columbia-doc-context" data-role="context"></span>
              </div>
              <div class="columbia-input-actions">
                <span class="columbia-ctx-gauge" data-role="context-usage" role="status" hidden aria-label="上下文用量"></span>
                <button type="button" class="columbia-send-btn columbia-send-main" data-action="send" title="发送" aria-label="发送">
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                    <path d="M8 12.5V3.5M4.2 7.2 8 3.5l3.8 3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                    <rect x="4.5" y="4.5" width="7" height="7" rx="1.1" fill="currentColor"/>
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>`;
    container.append(root);

    const $ = (sel) => root.querySelector(sel);
    const providerTrigger = $('[data-role="provider"]');
    const providerTriggerLabel = providerTrigger.querySelector("[data-dropdown-label]");
    const modelPicker = $('[data-role="model-picker"]');
    const modelToggleBtn = modelPicker.querySelector('[data-action="toggle-model-menu"]');
    const modelLabel = $('[data-role="model-label"]');
    const modelMenu = $('[data-role="model-menu"]');
    const modelOptionsEl = $('[data-role="model-options"]');
    const modelCustomInput = $('[data-role="model-custom"]');
    const modelStatusEl = $('[data-role="model-status"]');
    const dshNote = $('[data-role="dsh-note"]');
    const effortTrigger = $('[data-role="effort"]');
    const effortTriggerLabel = effortTrigger.querySelector("[data-dropdown-label]");
    const permissionTrigger = $('[data-role="permission"]');
    const permissionTriggerLabel = permissionTrigger.querySelector("[data-dropdown-label]");
    const approvalTrigger = $('[data-role="approval"]');
    const approvalTriggerLabel = approvalTrigger.querySelector("[data-dropdown-label]");
    const sandboxBtn = $('[data-role="sandbox"]');
  const recentTrigger = $('[data-role="recent"]');
  const renameBtn = $('[data-action="rename-session"]');
    const messagesEl = $('[data-role="messages"]');
    const contextEl = $('[data-role="context"]');
    const composerBox = $('.columbia-composer-box');
    const composerContextsEl = $('[data-role="composer-contexts"]');
    const composerImagesEl = $('[data-role="composer-images"]');
    const fileAttachInput = $('[data-role="file-attach-input"]');
    const attachFileBtn = $('[data-action="attach-file"]');
    const inputEl = $(".columbia-input");
    const contextUsageBtn = $('[data-role="context-usage"]');
    const scrollBottomBtn = $('[data-role="scroll-bottom"]');
    const topChromeEl = $('[data-role="top-chrome"]');
    const sendBtn = $(".columbia-send-main");

  let settings = cloneDefaults();
  let sessions = [];
  let activeSessionId = null;
  const titleJobs = new Map();
    let disposed = false;
    let renderQueued = false;
    const runtimes = new Map();
    const activeRuns = new Map();
    const streamTypewriters = new Map();
    const thoughtTypewriters = new Map();
    let renderingMessages = false;
    messagesEl.addEventListener("click", (event) => {
      if (renderingMessages) return;
      const summary = event.target.closest?.("summary");
      const details = summary?.parentElement;
      if (!details || details.tagName !== "DETAILS" || !details.dataset?.tlNode) return;
      // Record user intent on the next microtask/frame after native <details> flips `open`.
      const win = getOwnerWin(details);
      win.setTimeout(() => {
        if (!details.isConnected) return;
        details.dataset.tlChoice = details.open ? "open" : "closed";
      }, 0);
    }, true);
    let workflowElapsedTimer = null;

    function syncWorkflowElapsedTimer() {
      const nodes = messagesEl.querySelectorAll("[data-wf-started-at], [data-tl-started-at]");
      if (!nodes.length || disposed) {
        if (workflowElapsedTimer) { clearInterval(workflowElapsedTimer); workflowElapsedTimer = null; }
        return;
      }
      if (workflowElapsedTimer) return;
      workflowElapsedTimer = setInterval(() => {
        if (disposed) { clearInterval(workflowElapsedTimer); workflowElapsedTimer = null; return; }
        const liveWf = messagesEl.querySelectorAll("[data-wf-started-at]");
        const liveTl = messagesEl.querySelectorAll("[data-tl-started-at]");
        if (!liveWf.length && !liveTl.length) { clearInterval(workflowElapsedTimer); workflowElapsedTimer = null; return; }
        const now = Date.now();
        for (const el of liveWf) {
          const start = Number(el.dataset.wfStartedAt);
          if (Number.isFinite(start) && start > 0) {
            el.textContent = formatWorkflowDuration(Math.max(100, now - start), true);
          }
        }
        for (const el of liveTl) {
          const start = Number(el.dataset.tlStartedAt);
          if (Number.isFinite(start) && start > 0) {
            el.textContent = String(Math.max(0, Math.floor((now - start) / 1000)));
          }
        }
      }, 200);
    }
    const TYPEWRITER_BASE_CPS = 46;
    const TYPEWRITER_CATCHUP_SECONDS = 1.05;
    const TYPEWRITER_MAX_CPS = 1600;
    let ready = false;
    let sendRevision = 0;
    let checkpointBusy = false;
    let rewindInFlight = false;
    let pendingComposerFocus = null;
    let focusRetryRaf = null;
    let stickToBottom = true;
    let lastMessagesScrollTop = 0;
    let programmaticMessagesScroll = false;
    const updateScrollBottomButton = () => {
      if (!scrollBottomBtn) return;
      const distance = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
      scrollBottomBtn.hidden = distance <= 48;
    };
    const scrollStreamToBottom = (force = false) => {
      if (force) stickToBottom = true;
      if (!stickToBottom) {
        updateScrollBottomButton();
        return;
      }
      programmaticMessagesScroll = true;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      lastMessagesScrollTop = messagesEl.scrollTop;
      programmaticMessagesScroll = false;
      updateScrollBottomButton();
    };
    if (scrollBottomBtn) {
      scrollBottomBtn.addEventListener("click", () => {
        scrollStreamToBottom(true);
      });
    }
    messagesEl.addEventListener("wheel", (event) => {
      if (event.deltaY < 0) stickToBottom = false;
    }, { passive: true });
    messagesEl.addEventListener("scroll", () => {
      if (programmaticMessagesScroll) return;
      const top = messagesEl.scrollTop;
      const distance = messagesEl.scrollHeight - top - messagesEl.clientHeight;
      if (distance <= 48) stickToBottom = true;
      else if (top < lastMessagesScrollTop) stickToBottom = false;
      lastMessagesScrollTop = top;
      updateScrollBottomButton();
    }, { passive: true });
    const modelCache = {};
    let acpCommands = [];
    const composerContexts = new Map();
    const composerImages = new Map();
    const composerFiles = new Map();
    const acceptedExamplesByMessage = new Map();
    const cleanups = [];
    if (topChromeEl) {
      let topHideTimer = null;
      const showTopChrome = () => {
        if (topHideTimer !== null) {
          getOwnerWin(root).clearTimeout(topHideTimer);
          topHideTimer = null;
        }
        topChromeEl.classList.add("is-visible");
      };
      const scheduleHideTopChrome = () => {
        if (topHideTimer !== null) getOwnerWin(root).clearTimeout(topHideTimer);
        topHideTimer = getOwnerWin(root).setTimeout(() => {
          topHideTimer = null;
          topChromeEl.classList.remove("is-visible");
        }, 300);
      };
      topChromeEl.addEventListener("pointerenter", showTopChrome);
      topChromeEl.addEventListener("pointerleave", scheduleHideTopChrome);
      cleanups.push(() => {
        if (topHideTimer !== null) getOwnerWin(root).clearTimeout(topHideTimer);
        topChromeEl.removeEventListener("pointerenter", showTopChrome);
        topChromeEl.removeEventListener("pointerleave", scheduleHideTopChrome);
      });
    }

    const PROVIDER_OPTIONS = Object.entries(PROVIDERS).map(([value, info]) => ({ value, label: info.label }));
    const EFFORT_OPTIONS = [
      { value: "", label: "推理 默认" },
      { value: "low", label: "推理 低" },
      { value: "medium", label: "推理 中" },
      { value: "high", label: "推理 高" },
      { value: "xhigh", label: "推理 极高" },
      { value: "max", label: "推理 最高" },
    ];
    const DSH_EFFORT_OPTIONS = [
      { value: "", label: "推理 默认" },
      { value: "off", label: "推理 关闭" },
      { value: "low", label: "推理 低" },
      { value: "high", label: "推理 高" },
      { value: "max", label: "推理 最高" },
    ];
    const AG_MODE_OPTIONS = [
      { value: "plan", label: "模式 仅规划", hint: "只读分析与规划" },
      { value: "default", label: "模式 默认", hint: "按你的权限设置询问编辑与命令" },
      { value: "accept-edits", label: "模式 接受编辑", hint: "自动批准工作区文件编辑" },
      { value: "auto", label: "模式 自动执行", hint: "接受编辑并自动批准沙箱内命令，其他操作仍需确认" },
    ];
    const PERMISSION_OPTIONS = [
      { value: "read-only", label: "权限 只读", hint: "只读取工作区" },
      { value: "workspace-write", label: "权限 工作区可写", hint: "可编辑当前工作区" },
      { value: "danger-full-access", label: "权限 完全访问", hint: "放开工作区外操作" },
    ];
    const APPROVAL_OPTIONS = [
      { value: "ask", label: "审批 询问", hint: "无人应答时，需要批准的调用会失败" },
      { value: "never", label: "审批 拒绝", hint: "需要人工批准的调用会被直接拒绝" },
    ];
    const optionLabel = (options, value) => (options.find((item) => item.value === value) || options[0]).label;
    const unsubscribeSettings = (() => {
      const listener = (next) => {
        settings = normalizeSettings(next);
        queueRender();
      };
      settingsSubscribers.add(listener);
      return () => settingsSubscribers.delete(listener);
    })();
    cleanups.push(unsubscribeSettings);

    function activeSession() {
      return sessions.find((item) => item.id === activeSessionId) || null;
    }

    function persistSettings() {
      return savePluginSettings(api, settings);
    }

    function persistSessions() {
      const snapshot = sessions.map((session) => ({
        ...session,
        messages: session.messages.map((message) => {
          const copy = { ...message };
          delete copy.thoughtStartedAt;
          delete copy.workflowStartedAt;
          return copy;
        }),
      }));
      if (!ready || disposed) return Promise.resolve(false);
      let payload;
      try { payload = structuredClone(snapshot); }
      catch (error) {
        api.notify("会话序列化失败：" + errorMessage(error));
        return Promise.resolve(false);
      }
      sessionWrites = sessionWrites.then(() => api.storage.set("sessions", payload)).then(() => true, error => {
        api.notify("会话未能保存，请重试：" + errorMessage(error));
        return false;
      });
      return sessionWrites;
    }

    function createSession(options = {}) {
      const provider = PROVIDERS[options.provider] ? options.provider : (PROVIDERS[settings.provider] ? settings.provider : "antigravity");
      const session = {
        id: uid("session"), title: "新会话", titleManuallyRenamed: false, titleStatus: "",
        provider, conversationId: "", boundCwd: "", replayHistory: false,
        rulesFingerprint: "", contextUsage: null,
        messages: [], createdAt: Date.now(), updatedAt: Date.now(),
      };
      sessions.unshift(session);
      activeSessionId = session.id;
      if (options.persist !== false) persistSessions();
      return session;
    }

    function ensureSession() {
      let session = activeSession();
      if (!session) session = createSession({ persist: false });
      return session;
    }

    function currentComposerContexts(session = activeSession()) {
      return session ? composerContexts.get(session.id) || [] : [];
    }

    function currentComposerImages(session = activeSession()) {
      return session ? composerImages.get(session.id) || [] : [];
    }

    function currentComposerFiles(session = activeSession()) {
      return session ? composerFiles.get(session.id) || [] : [];
    }

    function openImageLightbox(dataUrl, alt = "图片预览") {
      if (!dataUrl || typeof document === "undefined") return;
      const ownerDoc = getOwnerDoc(container);
      const overlay = ownerDoc.createElement("div");
      overlay.className = "columbia-lightbox";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-label", alt);
      const img = ownerDoc.createElement("img");
      img.src = dataUrl;
      img.alt = alt;
      overlay.append(img);
      const close = () => {
        ownerDoc.removeEventListener("keydown", onKey, true);
        overlay.remove();
      };
      const onKey = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      };
      overlay.addEventListener("click", close);
      ownerDoc.addEventListener("keydown", onKey, true);
      ownerDoc.body.append(overlay);
    }

    function fileChipHtml(file, removable = false) {
      const sizeText = formatByteSize(file.size);
      const meta = [file.ext || fileExtLabel(file.name), sizeText].filter(Boolean).join(" · ");
      const tip = file.path || file.name;
      const removeBtn = removable
        ? `<button type="button" class="columbia-file-remove" data-remove-file-id="${escapeHtml(file.id)}" title="移除" aria-label="移除">×</button>`
        : "";
      return `<div class="columbia-file-chip${removable ? "" : " is-sent"}" role="listitem" title="${escapeHtml(tip)}">
        <svg class="columbia-file-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/></svg>
        <span class="columbia-file-copy">
          <span class="columbia-file-name">${escapeHtml(file.name)}</span>
          ${meta ? `<span class="columbia-file-meta">${escapeHtml(meta)}</span>` : ""}
        </span>
        ${removeBtn}
      </div>`;
    }

    function renderComposerImages() {
      if (disposed || !composerImagesEl) return;
      const session = activeSession();
      const images = currentComposerImages(session);
      const files = currentComposerFiles(session);
      if (!images.length && !files.length) {
        composerImagesEl.hidden = true;
        composerImagesEl.innerHTML = "";
        composerBox.classList.remove("has-images");
        return;
      }
      composerImagesEl.hidden = false;
      composerBox.classList.add("has-images");
      const imageHtml = images.map((item) => `
        <div class="columbia-image-chip" role="listitem" title="${escapeHtml(item.path || item.name)}">
          <img src="${escapeHtml(item.dataUrl)}" alt="${escapeHtml(item.name)}" data-preview-image-id="${escapeHtml(item.id)}">
          <button type="button" class="columbia-image-remove" data-remove-image-id="${escapeHtml(item.id)}" title="移除" aria-label="移除">×</button>
        </div>
      `).join("");
      const filesHtml = files.map((file) => fileChipHtml(file, true)).join("");
      composerImagesEl.innerHTML = imageHtml + filesHtml;
    }

    function removeComposerImage(imageId) {
      const session = activeSession();
      if (!session) return;
      const existing = composerImages.get(session.id) || [];
      const next = existing.filter((item) => item.id !== imageId);
      if (next.length) composerImages.set(session.id, next);
      else composerImages.delete(session.id);
      renderComposerImages();
      updateComposerState();
    }

    function removeComposerFile(fileId) {
      const session = activeSession();
      if (!session) return;
      const existing = composerFiles.get(session.id) || [];
      const next = existing.filter((item) => item.id !== fileId);
      if (next.length) composerFiles.set(session.id, next);
      else composerFiles.delete(session.id);
      renderComposerImages();
      updateComposerState();
    }

    async function addNativeFilePaths(paths) {
      const session = ensureSession();
      if (!session) return;
      const list = Array.from(paths || []).map((p) => String(p || "").trim()).filter(Boolean);
      if (!list.length) return;
      for (const filePath of list) {
        if (disposed) return;
        const stat = typeof api.workspace.statFile === "function"
          ? await api.workspace.statFile(filePath).catch(() => ({ exists: true, isDir: false, size: 0 }))
          : { exists: true, isDir: false, size: 0 };
        if (stat.isDir) {
          attachContextToComposer({
            id: uid("ctx"),
            kind: "folder",
            path: filePath,
            name: basenameOf(filePath) || filePath,
            capturedAt: Date.now(),
          });
          continue;
        }
        const name = basenameOf(filePath) || filePath;
        if (IMAGE_FILE_EXT_RE.test(name) && typeof api.workspace.readImageDataUrl === "function") {
          const existingImgs = composerImages.get(session.id) || [];
          if (existingImgs.some((item) => item.path && item.path.toLowerCase() === filePath.toLowerCase())) continue;
          if (existingImgs.length >= MAX_CHAT_IMAGES) {
            api.notify(`每条消息最多添加 ${MAX_CHAT_IMAGES} 张图片`);
            continue;
          }
          if (stat.size > MAX_CHAT_IMAGE_BYTES) {
            api.notify(`图片过大（超过 10 MB）：${name}`);
            continue;
          }
          try {
            const dataUrl = await api.workspace.readImageDataUrl(filePath);
            if (disposed || !dataUrl) continue;
            const currentImgs = composerImages.get(session.id) || [];
            if (currentImgs.length >= MAX_CHAT_IMAGES) continue;
            const mimeMatch = dataUrl.match(/^data:([^;]+);/i);
            composerImages.set(session.id, [
              ...currentImgs,
              {
                id: uid("img"),
                name,
                path: filePath,
                mimeType: (mimeMatch?.[1] || "image/png").toLowerCase(),
                size: stat.size || 0,
                dataUrl,
              },
            ]);
          } catch (error) {
            api.notify(`读取图片失败：${errorMessage(error)}`);
          }
          continue;
        }
        const existingFiles = composerFiles.get(session.id) || [];
        if (existingFiles.some((item) => item.path && item.path.toLowerCase() === filePath.toLowerCase())) continue;
        if (existingFiles.length >= MAX_CHAT_FILES) {
          api.notify(`每条消息最多添加 ${MAX_CHAT_FILES} 个文件`);
          break;
        }
        composerFiles.set(session.id, [
          ...existingFiles,
          {
            id: uid("file"),
            name,
            path: filePath,
            ext: fileExtLabel(name),
            size: stat.size || 0,
          },
        ]);
      }
      renderComposerImages();
      updateComposerState();
      scheduleComposerFocus();
    }

    function addBrowserFiles(fileList) {
      const session = ensureSession();
      if (!session) return;
      const files = Array.from(fileList || []).filter(Boolean);
      if (!files.length) return;
      const nativePaths = [];
      let imgRemaining = MAX_CHAT_IMAGES - (composerImages.get(session.id) || []).length;
      let fileRemaining = MAX_CHAT_FILES - (composerFiles.get(session.id) || []).length;
      for (const file of files) {
        const diskPath = typeof file.path === "string" && file.path.trim() ? file.path.trim() : "";
        if (diskPath) {
          nativePaths.push(diskPath);
          continue;
        }
        const isImage = ALLOWED_IMAGE_MIME.test(file.type || "") || IMAGE_FILE_EXT_RE.test(file.name || "");
        if (isImage) {
          if (imgRemaining <= 0) {
            api.notify(`每条消息最多添加 ${MAX_CHAT_IMAGES} 张图片`);
            continue;
          }
          if (file.size > MAX_CHAT_IMAGE_BYTES) {
            api.notify(`图片过大（超过 10 MB）：${file.name || "未命名"}`);
            continue;
          }
          imgRemaining -= 1;
          const reader = new FileReader();
          reader.onload = () => {
            if (disposed) return;
            const dataUrl = typeof reader.result === "string" ? reader.result : "";
            if (!dataUrl) return;
            const current = composerImages.get(session.id) || [];
            if (current.length >= MAX_CHAT_IMAGES) return;
            composerImages.set(session.id, [
              ...current,
              {
                id: uid("img"),
                name: file.name || "image.png",
                mimeType: (file.type || "image/png").toLowerCase(),
                size: Number(file.size) || 0,
                dataUrl,
              },
            ]);
            renderComposerImages();
            updateComposerState();
          };
          reader.readAsDataURL(file);
          continue;
        }
        if (fileRemaining <= 0) {
          api.notify(`每条消息最多添加 ${MAX_CHAT_FILES} 个文件`);
          continue;
        }
        const isText = (file.type && (file.type.startsWith("text/") || /json|xml|javascript|yaml/.test(file.type)))
          || TEXT_FILE_EXT_RE.test(file.name || "");
        if (!isText) {
          api.notify(`请点击 + 按钮或从资源管理器直接拖入 ${file.name || "该文件"}`);
          continue;
        }
        if (file.size > MAX_INLINE_FILE_BYTES) {
          api.notify(`文件过大，请点击 + 按钮以路径方式添加：${file.name || "未命名"}`);
          continue;
        }
        fileRemaining -= 1;
        const reader = new FileReader();
        reader.onload = () => {
          if (disposed) return;
          const raw = typeof reader.result === "string" ? reader.result : "";
          const current = composerFiles.get(session.id) || [];
          if (current.length >= MAX_CHAT_FILES) return;
          composerFiles.set(session.id, [
            ...current,
            {
              id: uid("file"),
              name: file.name || "file.txt",
              ext: fileExtLabel(file.name || "file.txt"),
              size: Number(file.size) || raw.length,
              inlineText: raw.slice(0, MAX_INLINE_FILE_CHARS),
              truncated: raw.length > MAX_INLINE_FILE_CHARS,
            },
          ]);
          renderComposerImages();
          updateComposerState();
        };
        reader.readAsText(file);
      }
      if (nativePaths.length) void addNativeFilePaths(nativePaths);
    }

    function createInlineChipElement(context) {
      const value = normalizeChatContexts([context])[0];
      if (!value) return null;
      const chip = document.createElement("span");
      chip.className = "columbia-inline-chip";
      chip.setAttribute("contenteditable", "false");
      chip.dataset.contextId = value.id;
      chip.dataset.contextKind = value.kind || "selection";
      const name = value.name || basenameOf(value.path) || "未命名";
      const iconSvg = value.kind === "folder"
        ? `<svg class="columbia-inline-chip-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2h4l1.4 1.6h7v6.8a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/></svg>`
        : `<svg class="columbia-inline-chip-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/></svg>`;
      const rangeHtml = value.kind === "selection"
        ? `<span class="columbia-inline-chip-range">${escapeHtml(contextRangeText(value, true))}</span>`
        : "";
      chip.title = value.kind === "folder"
        ? `文件夹：${value.path}（按 Backspace 移除）`
        : value.kind === "file"
          ? `文件：${value.path}（按 Backspace 移除）`
          : `${value.path || name}（${contextRangeText(value)} · ${value.chars} 字符，按 Backspace 移除）`;
      chip.innerHTML = `${iconSvg}<span class="columbia-inline-chip-label">${escapeHtml(name)}</span>${rangeHtml}`;
      return chip;
    }

    function getComposerText() {
      const chunks = [];
      const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          chunks.push(node.nodeValue.replace(/\u00a0/g, " "));
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (node.classList.contains("columbia-inline-chip")) return;
        if (node.tagName === "BR") {
          chunks.push("\n");
          return;
        }
        const isBlock = node !== inputEl && (node.tagName === "DIV" || node.tagName === "P");
        if (isBlock && chunks.length && !chunks[chunks.length - 1].endsWith("\n")) chunks.push("\n");
        for (const child of node.childNodes) walk(child);
      };
      walk(inputEl);
      let text = chunks.join("");
      if (!inputEl.querySelector(".columbia-inline-chip") && text === "\n") text = "";
      return text;
    }

    function syncComposerEmpty() {
      const hasChip = Boolean(inputEl.querySelector(".columbia-inline-chip"));
      const hasText = getComposerText().length > 0;
      inputEl.dataset.empty = (!hasChip && !hasText) ? "true" : "false";
    }

    function placeCaretAtEnd(el) {
      try {
        const ownerDoc = getOwnerDoc(el);
        const ownerWin = getOwnerWin(el);
        const sel = ownerWin.getSelection();
        if (!sel) return;
        const range = ownerDoc.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
    }

    function setComposerText(text) {
      const ownerDoc = getOwnerDoc(inputEl);
      const chips = [...inputEl.querySelectorAll(".columbia-inline-chip")];
      inputEl.replaceChildren();
      for (const chip of chips) {
        inputEl.append(chip, ownerDoc.createTextNode(" "));
      }
      if (text) inputEl.append(ownerDoc.createTextNode(String(text)));
      syncComposerEmpty();
    }

    function clearComposer() {
      inputEl.replaceChildren();
      syncComposerEmpty();
    }

    function syncContextsFromDom() {
      const session = activeSession();
      if (!session) return;
      const aliveIds = new Set([...inputEl.querySelectorAll(".columbia-inline-chip")].map((el) => el.dataset.contextId));
      const existing = composerContexts.get(session.id) || [];
      if (!existing.length) return;
      const next = existing.filter((item) => aliveIds.has(item.id));
      if (next.length !== existing.length) {
        if (next.length) composerContexts.set(session.id, next);
        else composerContexts.delete(session.id);
      }
      syncComposerEmpty();
    }

    function insertInlineChip(context) {
      const chip = createInlineChipElement(context);
      if (!chip) return;
      const ownerDoc = getOwnerDoc(inputEl);
      const ownerWin = getOwnerWin(inputEl);
      const space = ownerDoc.createTextNode(" ");
      const sel = ownerWin.getSelection();
      if (sel && sel.rangeCount > 0 && inputEl.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(space);
        range.insertNode(chip);
        const nextRange = ownerDoc.createRange();
        nextRange.setStartAfter(space);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      } else {
        inputEl.append(chip, space);
        placeCaretAtEnd(inputEl);
      }
      syncComposerEmpty();
    }

    let lastRenderedContextSessionId = null;

    function renderComposerContexts() {
      if (disposed) return;
      composerContextsEl.hidden = true;
      composerContextsEl.innerHTML = "";
      composerBox.classList.remove("has-contexts");
      const session = activeSession();
      const sessionId = session ? session.id : null;
      const items = currentComposerContexts(session);
      if (lastRenderedContextSessionId !== sessionId) {
        lastRenderedContextSessionId = sessionId;
        const ownerDoc = getOwnerDoc(inputEl);
        const text = getComposerText();
        inputEl.replaceChildren();
        for (const item of items) {
          const chip = createInlineChipElement(item);
          if (chip) inputEl.append(chip, ownerDoc.createTextNode(" "));
        }
        if (text) inputEl.append(ownerDoc.createTextNode(text));
        syncComposerEmpty();
        return;
      }
      const present = new Set([...inputEl.querySelectorAll(".columbia-inline-chip")].map((el) => el.dataset.contextId));
      const wanted = new Set(items.map((item) => item.id));
      for (const node of [...inputEl.querySelectorAll(".columbia-inline-chip")]) {
        if (!wanted.has(node.dataset.contextId)) {
          const next = node.nextSibling;
          if (next && next.nodeType === Node.TEXT_NODE && next.nodeValue === " ") next.remove();
          node.remove();
        }
      }
      for (const item of items) {
        if (!present.has(item.id)) insertInlineChip(item);
      }
      syncComposerEmpty();
    }

    const isComposerFocusable = () => {
      if (disposed || !ready || !inputEl.isConnected) return false;
      const dockHostNode = inputEl.closest?.("[data-dock-host]");
      if (dockHostNode && (dockHostNode.inert || dockHostNode.classList?.contains("dock-host-inactive"))) return false;
      if (inputEl.closest?.("[inert], [data-dock-inactive-parking]")) return false;
      return true;
    };

    const clearPendingComposerFocus = () => {
      pendingComposerFocus = null;
      if (focusRetryRaf != null) {
        const ownerWin = getOwnerWin(inputEl);
        try { ownerWin.cancelAnimationFrame?.(focusRetryRaf); } catch {}
        focusRetryRaf = null;
      }
    };

    const flushPendingComposerFocus = () => {
      if (!pendingComposerFocus || disposed) return false;
      if (Date.now() > pendingComposerFocus.deadline) {
        clearPendingComposerFocus();
        return false;
      }
      if (!isComposerFocusable()) return false;
      const ownerWin = getOwnerWin(inputEl);
      const ownerDoc = getOwnerDoc(inputEl);
      const isDetached = ownerWin !== window;
      if (pendingComposerFocus.focusWindow && isDetached) {
        try {
          if (document.activeElement && document.activeElement !== document.body && !root.contains(document.activeElement)) {
            document.activeElement.blur?.();
          }
        } catch {}
        try { ownerWin.focus?.(); } catch {}
      }
      inputEl.focus({ preventScroll: true });
      const sel = ownerWin.getSelection?.();
      if (!sel?.rangeCount || !inputEl.contains(sel.anchorNode)) {
        placeCaretAtEnd(inputEl);
      }
      const winFocused = !isDetached || typeof ownerDoc.hasFocus !== "function" || ownerDoc.hasFocus();
      if (ownerDoc.activeElement === inputEl && winFocused) {
        clearPendingComposerFocus();
        return true;
      }
      return false;
    };

    const scheduleComposerFocusRetry = () => {
      if (!pendingComposerFocus || disposed || focusRetryRaf != null) return;
      const ownerWin = getOwnerWin(inputEl);
      const step = () => {
        focusRetryRaf = null;
        if (!pendingComposerFocus || disposed) return;
        if (flushPendingComposerFocus()) return;
        if (Date.now() <= pendingComposerFocus.deadline) {
          scheduleComposerFocusRetry();
        } else {
          clearPendingComposerFocus();
        }
      };
      if (typeof ownerWin.requestAnimationFrame === "function") {
        focusRetryRaf = ownerWin.requestAnimationFrame(step);
      } else {
        ownerWin.setTimeout(step, 16);
      }
    };

    function scheduleComposerFocus(options = {}) {
      syncDocListeners();
      pendingComposerFocus = {
        focusWindow: Boolean(options && options.focusWindow),
        deadline: Date.now() + 1500,
      };
      if (!flushPendingComposerFocus()) {
        scheduleComposerFocusRetry();
      }
    }

    function addContext(attachment) {
      if (disposed) return false;
      if (ready && (checkpointBusy || rewindInFlight)) {
        api.notify("正在发送或撤回消息，请稍候再添加选区");
        return false;
      }
      if (!ready) {
        pendingChatContexts.push(attachment);
        return true;
      }
      const context = normalizeChatContexts([attachment])[0];
      if (!context) {
        api.notify("选区内容为空，无法添加到对话");
        return false;
      }
      const scope = typeof attachment.scope === "string" && attachment.scope
        ? attachment.scope
        : scopeOf(resolveWorkspaceContext(api));
      let session = ensureSession();
      let switched = false;
      if (session.messages.length && session.scope && session.scope !== scope) {
        session = createSession({ provider: session.provider });
        switched = true;
      }
      const existing = composerContexts.get(session.id) || [];
      const duplicate = existing.some((item) => {
        if (context.kind === "file" || context.kind === "folder") {
          return item.kind === context.kind && normalizedPath(item.path) === normalizedPath(context.path);
        }
        return item.kind === "selection" && item.docId === context.docId && item.from === context.from && item.to === context.to && item.text === context.text;
      });
      if (duplicate) {
        api.notify("所选内容已在对话上下文中");
      } else if (existing.length >= MAX_CHAT_CONTEXTS) {
        api.notify(`每条消息最多添加 ${MAX_CHAT_CONTEXTS} 项上下文`);
      } else {
        const next = [...existing, context];
        composerContexts.set(session.id, next);
        if (context.chars > context.text.length) api.notify(`选区较长，已附加前 ${MAX_CHAT_CONTEXT_CHARS} 字符`);
        else if (switched) api.notify("已为当前工作区开启新会话并添加选区");
      }
      closeSuggestions();
      if (switched) renderAll();
      else renderComposerContexts();
      updateComposerState();
      scheduleComposerFocus();
      return true;
    }

    function removeContext(id) {
      const session = activeSession();
      if (!session || !id) return;
      const existing = composerContexts.get(session.id) || [];
      const next = existing.filter((item) => item.id !== id);
      if (next.length) composerContexts.set(session.id, next);
      else composerContexts.delete(session.id);
      renderComposerContexts();
      updateComposerState();
      scheduleComposerFocus();
    }

    function runningStatusLabel(message, roundsCount = 0) {
      const steps = normalizeWorkflowSteps(message);
      for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i];
        if (!step || step.type === "thought") continue;
        if (step.status === "running" || (step.status !== "done" && step.status !== "error")) {
          const kind = workflowToolKind(step);
          const paths = Array.isArray(step.paths) ? step.paths.filter((p) => typeof p === "string" && p) : [];
          const target = paths.length === 1 ? workflowShortPath(paths[0]) : String(step.detail || step.summary || "").slice(0, 48);
          const verb = workflowToolLabel(kind, "running", step.name);
          return target ? `${verb} ${target}` : verb;
        }
      }
      return roundsCount > 0 ? "已收到选择，Columbia 正在继续处理…" : "Columbia 正在处理…";
    }

    function thinkingMarkup(label = "Columbia 正在处理…", extraClass = "") {
      const cls = extraClass ? `columbia-thinking ${extraClass}` : "columbia-thinking";
      return `<div class="${cls}" role="status" aria-live="polite"><span></span><span></span><span></span><em>${escapeHtml(label)}</em></div>`;
    }

    function ensureTypewriter(run) {
      let typewriter = streamTypewriters.get(run.assistant.id);
      if (!typewriter) {
        typewriter = {
          sessionId: run.session.id,
          message: run.assistant,
          displayed: "",
          shownUnits: 0,
          targetChars: [],
          targetDirty: true,
          raf: null,
          lastTs: 0,
          budget: 0,
          pendingFinish: null,
          done: false,
        };
        streamTypewriters.set(run.assistant.id, typewriter);
      }
      return typewriter;
    }

    function updateStreamingMessageDom(typewriter) {
      if (disposed || activeSessionId !== typewriter.sessionId) return;
      const wrapper = Array.from(messagesEl.querySelectorAll(".columbia-msg-assistant"))
        .find((node) => node.dataset.messageId === typewriter.message.id);
      if (!wrapper) return;
      const hasTimeline = Array.isArray(typewriter.message.timelineBlocks) && typewriter.message.timelineBlocks.length > 0;
      const contentEl = hasTimeline
        ? wrapper.querySelector('.columbia-tl-text[data-tl-active-text="1"]')
        : wrapper.querySelector(".columbia-msg-content");
      if (!contentEl) {
        if (hasTimeline) queueRender();
        return;
      }
      contentEl.classList.add("is-streaming");
      const allKnownQuestions = [
        ...(Array.isArray(typewriter.message.questionRounds) ? typewriter.message.questionRounds.flatMap((r) => r.questions || []) : []),
        ...(Array.isArray(typewriter.message.questions) ? typewriter.message.questions : []),
      ];
      const streamTextRaw = allKnownQuestions.length
        ? stripAcpQuestionEcho(typewriter.displayed, allKnownQuestions)
        : typewriter.displayed;
      const streamText = extractColumbiaApplyRequests(streamTextRaw).content;
      contentEl.innerHTML = streamText
        ? renderMarkdown(streamText)
        : thinkingMarkup();
      if (streamText) {
        const caret = getOwnerDoc(contentEl).createElement("span");
        caret.className = "columbia-stream-caret";
        caret.setAttribute("aria-hidden", "true");
        let targetEl = contentEl.lastElementChild;
        while (targetEl && ["UL", "OL", "BLOCKQUOTE"].includes(targetEl.tagName) && targetEl.lastElementChild) {
          targetEl = targetEl.lastElementChild;
        }
        if (targetEl && ["P", "LI", "H2", "H3", "H4", "H5", "H6"].includes(targetEl.tagName)) {
          targetEl.appendChild(caret);
        } else {
          contentEl.appendChild(caret);
        }
      }
      scrollStreamToBottom();
    }

    function startTypewriter(typewriter) {
      if (disposed || typewriter.done) return;
      typewriter.targetDirty = true;
      if (typewriter.raf != null) return;
      typewriter.lastTs = 0;
      typewriter.raf = requestAnimationFrame(() => typewriterTick(typewriter));
    }

    function typewriterTick(typewriter) {
      typewriter.raf = null;
      if (disposed || typewriter.done) return;
      const now = performance.now();
      const dt = typewriter.lastTs ? Math.min(100, now - typewriter.lastTs) : 16;
      typewriter.lastTs = now;
      if (typewriter.targetDirty) {
        if (Array.isArray(typewriter.message.timelineBlocks) && typewriter.message.timelineBlocks.length > 0) {
          const lastText = [...typewriter.message.timelineBlocks].reverse().find((b) => b && b.type === "text");
          if (lastText && typewriter.activeBlockId !== lastText.id) {
            typewriter.activeBlockId = lastText.id;
            typewriter.shownUnits = 0;
            typewriter.displayed = "";
            typewriter.budget = 0;
          }
          typewriter.targetChars = Array.from(lastText ? (lastText.text || "") : "");
        } else {
          typewriter.targetChars = Array.from(typewriter.message.content || "");
        }
        typewriter.targetDirty = false;
        if (typewriter.shownUnits > typewriter.targetChars.length) {
          typewriter.shownUnits = typewriter.targetChars.length;
          typewriter.displayed = typewriter.targetChars.join("");
          updateStreamingMessageDom(typewriter);
        }
      }
      const remaining = typewriter.targetChars.length - typewriter.shownUnits;
      if (remaining > 0) {
        const cps = Math.min(
          TYPEWRITER_MAX_CPS,
          Math.max(TYPEWRITER_BASE_CPS, remaining / TYPEWRITER_CATCHUP_SECONDS),
        );
        typewriter.budget += (dt / 1000) * cps;
        const reveal = Math.floor(typewriter.budget);
        if (reveal > 0) {
          typewriter.budget -= reveal;
          typewriter.shownUnits = Math.min(typewriter.targetChars.length, typewriter.shownUnits + reveal);
          typewriter.displayed = typewriter.targetChars.slice(0, typewriter.shownUnits).join("");
          updateStreamingMessageDom(typewriter);
        }
      }
      if (typewriter.targetDirty || typewriter.targetChars.length > typewriter.shownUnits) {
        typewriter.raf = requestAnimationFrame(() => typewriterTick(typewriter));
        return;
      }
      typewriter.lastTs = 0;
      if (typewriter.pendingFinish) {
        const pending = typewriter.pendingFinish;
        typewriter.pendingFinish = null;
        typewriter.done = true;
        finalizeRun(pending.run, pending.result);
      }
    }

    function appendAssistantDelta(run, delta) {
      if (disposed || run.finished || !delta) return;
      run.assistant.content += delta;
      if (Array.isArray(run.assistant.timelineBlocks)) {
        const res = appendTimelineText(run.assistant, delta, "delta");
        if (res && res.created) queueRender();
      }
      const typewriter = ensureTypewriter(run);
      typewriter.targetDirty = true;
      startTypewriter(typewriter);
    }

    function setAssistantContent(run, fullText) {
      if (run.finished) return;
      const prev = run.assistant.content || "";
      run.assistant.content = fullText || "";
      if (Array.isArray(run.assistant.timelineBlocks) && fullText) {
        const piece = fullText.startsWith(prev) ? fullText.slice(prev.length).replace(/^\n/, "") : fullText;
        if (piece) {
          appendTimelineText(run.assistant, piece, "block");
          queueRender();
        }
      }
      const typewriter = ensureTypewriter(run);
      typewriter.targetDirty = true;
      startTypewriter(typewriter);
    }

    function formatThoughtLabel(message, isStreamingThought) {
      if (isStreamingThought) return "思考中…";
      const ms = Number(message?.thoughtDurationMs);
      if (Number.isFinite(ms) && ms > 0) {
        const sec = ms < 1000 ? 0.1 : Math.round(ms / 100) / 10;
        return `已思考 ${sec < 10 ? sec.toFixed(1).replace(/\.0$/, "") : Math.round(sec)} 秒`;
      }
      return "思考过程";
    }

    function resolveActiveThoughtTarget(message) {
      const tlBlocks = Array.isArray(message?.timelineBlocks) ? message.timelineBlocks : [];
      if (tlBlocks.length > 0) {
        const lastTl = tlBlocks.at(-1);
        if (lastTl && lastTl.type === "thought" && !lastTl.sealed) {
          return { id: String(lastTl.id || ""), text: String(lastTl.text || "") };
        }
        return { id: "", text: "" };
      }
      const wfSteps = Array.isArray(message?.workflowSteps) ? message.workflowSteps : [];
      if (wfSteps.length > 0) {
        const lastStep = wfSteps.at(-1);
        if (lastStep && lastStep.type === "thought") {
          return { id: String(lastStep.id || ""), text: String(lastStep.text || "") };
        }
      }
      return { id: "", text: String(message?.thought || "") };
    }

    function ensureThoughtTypewriter(run) {
      let tw = thoughtTypewriters.get(run.assistant.id);
      if (!tw) {
        tw = {
          sessionId: run.session.id,
          message: run.assistant,
          activeBlockId: "",
          displayed: "",
          shownUnits: 0,
          targetChars: [],
          targetDirty: true,
          raf: null,
          lastTs: 0,
          budget: 0,
          done: false,
        };
        thoughtTypewriters.set(run.assistant.id, tw);
      }
      return tw;
    }

    function hasActiveThought(assistant) {
      if (!assistant) return false;
      const blocks = Array.isArray(assistant.timelineBlocks) ? assistant.timelineBlocks : [];
      if (blocks.length > 0) {
        const last = blocks.at(-1);
        return Boolean(last && last.type === "thought" && !last.sealed);
      }
      return Boolean(assistant.thought && assistant.thoughtStartedAt && !assistant.thoughtDurationMs);
    }

    function extractAcpChunkText(content) {
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map((item) => extractAcpChunkText(item)).join("");
      }
      if (!content || typeof content !== "object") return "";
      if (content.type === "text" && typeof content.text === "string") return content.text;
      if (content.type === undefined && typeof content.text === "string") return content.text;
      return "";
    }

    function updateStreamingThoughtDom(tw) {
      if (disposed || activeSessionId !== tw.sessionId) return;
      const wrapper = Array.from(messagesEl.querySelectorAll(".columbia-msg-assistant"))
        .find((node) => node.dataset.messageId === tw.message.id);
      if (!wrapper) return;
      const hasStructuredThoughts = Boolean(
        wrapper.querySelector(".columbia-tl-thought, .columbia-wf-thought")
      );
      const node = wrapper.querySelector(".columbia-tl-thought.is-streaming .columbia-thought-body")
        || wrapper.querySelector(".columbia-wf-thought.is-streaming .columbia-thought-body")
        || (hasStructuredThoughts ? null : wrapper.querySelector(".columbia-thought-body"));
      if (!node) {
        queueRender();
        return;
      }
      const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
      node.classList.add("is-streaming");
      const rawText = tw.displayed;
      node.innerHTML = rawText ? `${renderMarkdown(rawText, { streaming: true })}<span class="columbia-stream-caret" aria-hidden="true"></span>` : "";
      if (nearBottom) node.scrollTop = node.scrollHeight;
      scrollStreamToBottom();
    }

    function thoughtTypewriterTick(tw) {
      tw.raf = null;
      if (disposed || tw.done) return;
      const now = performance.now();
      const dt = tw.lastTs ? Math.min(100, now - tw.lastTs) : 16;
      tw.lastTs = now;
      if (tw.targetDirty) {
        const target = resolveActiveThoughtTarget(tw.message);
        if (tw.activeBlockId !== target.id) {
          tw.activeBlockId = target.id;
          tw.shownUnits = 0;
          tw.displayed = "";
          tw.budget = 0;
        }
        tw.targetChars = Array.from(target.text);
        tw.targetDirty = false;
        if (tw.shownUnits > tw.targetChars.length) {
          tw.shownUnits = tw.targetChars.length;
          tw.displayed = tw.targetChars.join("");
          updateStreamingThoughtDom(tw);
        }
      }
      const remaining = tw.targetChars.length - tw.shownUnits;
      if (remaining > 0) {
        const cps = Math.min(
          TYPEWRITER_MAX_CPS,
          Math.max(TYPEWRITER_BASE_CPS * 1.4, remaining / 0.85),
        );
        tw.budget += (dt / 1000) * cps;
        const reveal = Math.floor(tw.budget);
        if (reveal > 0) {
          tw.budget -= reveal;
          tw.shownUnits = Math.min(tw.targetChars.length, tw.shownUnits + reveal);
          tw.displayed = tw.targetChars.slice(0, tw.shownUnits).join("");
          updateStreamingThoughtDom(tw);
        }
      }
      if (tw.targetDirty || tw.targetChars.length > tw.shownUnits) {
        tw.raf = requestAnimationFrame(() => thoughtTypewriterTick(tw));
        return;
      }
      tw.lastTs = 0;
    }

    function startThoughtTypewriter(tw) {
      if (disposed || tw.done) return;
      tw.targetDirty = true;
      if (tw.raf != null) return;
      tw.lastTs = 0;
      tw.raf = requestAnimationFrame(() => thoughtTypewriterTick(tw));
    }

    function appendAssistantThought(run, text, groupId = "") {
      if (disposed || !run || run.finished || !text) return;
      const assistant = run.assistant;
      const hadThought = Boolean(assistant.thought);
      if (!hadThought) assistant.thoughtStartedAt = Date.now();
      const prevGroup = run.lastThoughtGroup || "";
      if (hadThought && groupId && prevGroup && groupId !== prevGroup) {
        assistant.thought = (assistant.thought + "\n\n" + text).slice(0, 24000);
      } else {
        assistant.thought = ((assistant.thought || "") + text).slice(0, 24000);
      }
      if (groupId) run.lastThoughtGroup = groupId;
      const prevTlId = Array.isArray(assistant.timelineBlocks) ? assistant.timelineBlocks.at(-1)?.id : "";
      const prevTlWaiting = Array.isArray(assistant.timelineBlocks) ? Boolean(assistant.timelineBlocks.at(-1)?.waiting) : false;
      appendWorkflowThought(assistant, text, groupId);
      const nextTlId = Array.isArray(assistant.timelineBlocks) ? assistant.timelineBlocks.at(-1)?.id : "";
      const nextTlWaiting = Array.isArray(assistant.timelineBlocks) ? Boolean(assistant.timelineBlocks.at(-1)?.waiting) : false;
      const tw = ensureThoughtTypewriter(run);
      if (nextTlId && tw.activeBlockId !== nextTlId) {
        tw.activeBlockId = nextTlId;
        tw.shownUnits = 0;
        tw.displayed = "";
        tw.budget = 0;
        tw.targetDirty = true;
      }
      startThoughtTypewriter(tw);
      if (!hadThought || prevTlId !== nextTlId || prevTlWaiting !== nextTlWaiting) queueRender();
    }

    function finishThoughtTypewriter(message) {
      if (!message) return;
      const tw = thoughtTypewriters.get(message.id);
      if (tw) {
        if (tw.raf != null) cancelAnimationFrame(tw.raf);
        tw.raf = null;
        tw.done = true;
        thoughtTypewriters.delete(message.id);
      }
      const now = Date.now();
      if (message.thoughtStartedAt && !message.thoughtDurationMs) {
        message.thoughtDurationMs = Math.max(200, now - message.thoughtStartedAt);
      }
      finishWorkflowThoughts(message, now);
      if (Array.isArray(message.timelineBlocks)) {
        sealTimelineOpenBlocks(message, now, { removeEmptyWaiting: true });
      }
    }

    function flushTypewriter(typewriter) {
      if (!typewriter) return;
      if (typewriter.raf != null) {
        cancelAnimationFrame(typewriter.raf);
        typewriter.raf = null;
      }
      typewriter.targetChars = Array.from(typewriter.message.content || "");
      typewriter.shownUnits = typewriter.targetChars.length;
      typewriter.displayed = typewriter.message.content || "";
      typewriter.targetDirty = false;
      updateStreamingMessageDom(typewriter);
      if (typewriter.pendingFinish) {
        const pending = typewriter.pendingFinish;
        typewriter.pendingFinish = null;
        typewriter.done = true;
        finalizeRun(pending.run, pending.result);
      }
    }

    function queueRender() {
      if (!ready || disposed || renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => { renderQueued = false; if (!disposed) renderAll(); });
    }

    function renderTopControls() {
      const session = activeSession();
      const provider = session ? session.provider : settings.provider;
      providerTriggerLabel.textContent = PROVIDERS[provider].label;
      setElementTitle(providerTrigger, PROVIDERS[provider].label);
      renderRuntimeOptions(provider);
      renderModelPicker();
      if (provider === "antigravity") void loadModels(provider);
      const recent = recentSessions();
      setElementTitle(recentTrigger, session ? `近期会话：${session.title}` : "暂无近期会话");
      recentTrigger.disabled = !recent.length;
      renameBtn.disabled = !session;
      updateComposerState();
    }

    function recentSessions() {
      const recent = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 14);
      const session = activeSession();
      if (session && !recent.some((item) => item.id === session.id)) recent.unshift(session);
      return recent;
    }

    function renderRuntimeOptions(provider) {
      const cfg = settings.providers[provider];
      const isDsh = provider === "deepseek";
      const isAgy = provider === "antigravity";
      modelPicker.hidden = false;
      dshNote.hidden = true;
      effortTrigger.hidden = !(isDsh || (isAgy && !agyModelSetsEffort(cfg.model)));
      approvalTrigger.hidden = !isDsh;
      sandboxBtn.hidden = !isAgy;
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
      const provider = activeSession() ? activeSession().provider : settings.provider;
      const current = settings.providers[provider].model || "";
      const models = (modelCache[provider] && modelCache[provider].models) || [];
      const found = models.find((item) => item.value === current);
      const text = current ? (found ? found.label : formatModelFallbackLabel(provider, current)) : "默认模型";
      const modelTitle = found && found.group ? `${found.group} · ${found.label}` : (current || text);
      modelLabel.textContent = text;
      setElementTitle(modelLabel, modelTitle);
      modelLabel.classList.toggle("is-default", !current);
      if (!modelMenu.hidden) renderModelMenu();
    }

    function renderModelMenu() {
      const provider = activeSession() ? activeSession().provider : settings.provider;
      const current = settings.providers[provider].model || "";
      const cache = modelCache[provider];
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

    let boundModelDoc = null;
    let boundModelWin = null;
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

    const modelMenuResize = new ResizeObserver(positionModelMenu);
    modelMenuResize.observe(root);
    modelMenuResize.observe(modelToggleBtn);
    syncModelMenuListeners();
    cleanups.push(() => {
      modelMenuResize.disconnect();
      unbindModelMenuListeners();
    });

    function openModelMenu() {
      const provider = activeSession() ? activeSession().provider : settings.provider;
      syncModelMenuListeners();
      syncDocListeners();
      closeFloatingDropdown();
      renderModelMenu();
      modelMenu.hidden = false;
      modelMenu.showPopover();
      positionModelMenu();
      modelPicker.classList.add("open");
      modelToggleBtn.setAttribute("aria-expanded", "true");
      if (provider === "antigravity" || provider === "deepseek") {
        const cached = modelCache[provider];
        if (!cached || (!cached.loading && !cached.loaded && !cached.missing)) void loadModels(provider);
      }
    }

    function closeModelMenu() {
      if (modelMenu.matches(":popover-open")) modelMenu.hidePopover();
      modelMenu.hidden = true;
      modelPicker.classList.remove("open");
      modelToggleBtn.setAttribute("aria-expanded", "false");
    }

    function setModelValue(value) {
      const session = activeSession();
      const provider = session ? session.provider : settings.provider;
      if (!ready || checkpointBusy || rewindInFlight) return;
      if (session && activeRuns.has(session.id)) {
        closeModelMenu();
        api.notify("当前会话正在生成回复，请等待完成或停止后再切换模型");
        queueRender();
        return;
      }
      const nextModel = String(value || "").trim();
      if ((settings.providers[provider].model || "") === nextModel) {
        closeModelMenu();
        return;
      }
      settings.providers[provider].model = nextModel;
      persistSettings();
      if (session) {
        // A native CLI thread is bound to the model that created it. Keep the
        // visible conversation, but start a fresh native thread and replay the
        // retained messages with the newly selected model.
        killSessionRuntime(session.id);
        session.conversationId = "";
        session.boundCwd = "";
        session.rulesFingerprint = "";
        session.contextUsage = null;
        session.replayHistory = session.messages.length > 0;
        session.updatedAt = Date.now();
        persistSessions();
      }
      closeModelMenu();
      queueRender();
    }

    async function loadModels(provider, force = false) {
      if (provider !== "antigravity" && provider !== "deepseek") return;
      const cfg = settings.providers[provider];
      const before = modelCache[provider];
      if (!force && before && before.missing) return;
      const file = await findProviderExecutable(api, provider, cfg.executable);
      if (disposed) return;
      if (!file) {
        modelCache[provider] = { signature: "", loading: false, loaded: true, missing: true, models: [] };
        if (!disposed) renderModelPicker();
        return;
      }
      const cached = modelCache[provider];
      if (!force && cached && cached.signature === file && (cached.loading || cached.loaded)) return;
      const token = {};
      const entry = { signature: file, loading: true, loaded: false, models: [], token };
      modelCache[provider] = entry;
      if (!disposed) renderModelPicker();
      if (provider === "deepseek") {
        let client = null;
        let handle = null;
        const finishDsh = (models) => {
          if (modelCache[provider] && modelCache[provider].token === token) {
            modelCache[provider] = { signature: file, loading: false, loaded: true, models: models || [] };
            if (!disposed) renderModelPicker();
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
        if (modelCache[provider] && modelCache[provider].token === token) {
          modelCache[provider] = { signature: file, loading: false, loaded: true, models };
          if (!disposed) renderModelPicker();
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
        if (disposed || finished) void handle.kill().catch(() => {});
      } catch {
        finish();
      }
    }

    function updateComposerState() {
      const session = activeSession();
      const running = session ? activeRuns.has(session.id) : false;
      const text = getComposerText().trim();
      const hasAttachments = currentComposerImages(session).length > 0 || currentComposerFiles(session).length > 0;
      const sendTitle = running ? "停止" : "发送";
      sendBtn.dataset.action = running ? "stop" : "send";
      setElementTitle(sendBtn, sendTitle);
      sendBtn.setAttribute("aria-label", sendTitle);
      sendBtn.disabled = !ready || rewindInFlight || checkpointBusy || (!running && !text && !hasAttachments);
      syncComposerEmpty();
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
      const cfg = settings.providers[currentProvider()];
      setElementTitle(contextEl, [snapshot.path || snapshot.name,
        activeSession()?.conversationId && !activeSession()?.replayHistory && activeSession()?.rulesFingerprint
          ? "发送内容：当前文稿路径、选区（规则未变更时不重复注入）"
          : "发送内容：当前文稿路径、选区、母版和 agent.md",
        snapshot.dirty || snapshot.isVirtual ? (writable(currentProvider(),cfg) && !snapshot.isVirtual ? "发送前保存当前文稿" : "附带当前未保存正文（最多 24000 字符）") : "",
        activeSession()?.replayHistory ? "将重放本会话历史（上限 60k 字符）" : ""].filter(Boolean).join("\n"));
    }

    function renderContextUsage() {
      if (disposed || !contextUsageBtn) return;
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
      for (const [msgId, keys] of acceptedExamplesByMessage) {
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
      renderingMessages = true;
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
            ? `<div class="columbia-msg-images" role="list" aria-label="本条消息附带的附件">${attachedImages.map((img) => `<button type="button" class="columbia-msg-image" data-msg-image-preview="${escapeHtml(img.dataUrl)}" data-msg-image-alt="${escapeHtml(img.name)}" title="${escapeHtml(img.path || img.name)}"><img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}"></button>`).join("")}${attachedFiles.map((file) => fileChipHtml(file, false)).join("")}</div>`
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
        const typewriter = streamTypewriters.get(message.id);
        const displayContent = typewriter ? typewriter.displayed : message.content;
        const streaming = Boolean(typewriter && !typewriter.done);
        const rounds = Array.isArray(message.questionRounds) ? message.questionRounds : [];
        const allKnownQuestions = [
          ...rounds.flatMap((r) => r.questions || []),
          ...(Array.isArray(message.questions) ? message.questions : []),
        ];
        const hasNativeQuestions = Array.isArray(message.questions) && message.questions.length > 0;
        const parsedQuestions = allKnownQuestions.length > 0
          ? { content: stripAcpQuestionEcho(displayContent, allKnownQuestions), questions: hasNativeQuestions ? message.questions : [], pending: false }
          : extractColumbiaQuestions(displayContent);
        const parsedApply = extractColumbiaApplyRequests(parsedQuestions.content);
        const hasActiveToolAfterRounds =
          message.status === "running" &&
          rounds.length > 0 &&
          normalizeWorkflowSteps(message).some((s) => s.type !== "thought" && s.status !== "done" && s.status !== "error");
        const activeWorkingLabel = message.status === "running"
          ? runningStatusLabel(message, rounds.length)
          : "";
        const contentHtml = parsedApply.content
          ? renderMarkdown(parsedApply.content, {
            exampleViews: !streaming && message.status !== "running",
            rawExamples: rawExamplesByMessage.get(message.id),
            appliedExamples: appliedExamplesByMessage.get(message.id),
          })
          : (message.status === "running" || parsedQuestions.pending || parsedApply.pending ? thinkingMarkup(activeWorkingLabel || "Columbia 正在处理…") : "");
        const roundCardsHtml = rounds.map((round, rIdx) =>
          renderQuestionCardsHtml(`${message.id}-r${rIdx}`, round.questions || [], false, null, round.answers || [])
        ).join("");
        const canAnswerQuestions =
          parsedQuestions.questions.length > 0 &&
          message === session.messages.at(-1) &&
          message.status !== "running" &&
          !streaming &&
          !activeRuns.has(session.id);
        const questionCardsHtml = parsedQuestions.questions.length > 0 && (hasNativeQuestions ? message.status !== "running" : true)
          ? renderQuestionCardsHtml(
              message.id,
              parsedQuestions.questions,
              canAnswerQuestions,
              questionDrafts,
              message.questionAnswers || null,
              message.status === "running" || streaming
            )
          : "";
        const permissionHtml = message.status === "running"
          ? Array.from(runtimes.get(session.id)?.pendingPermissions?.values() || [])
            .filter((permission) => permission.assistant === message)
            .map((permission) => renderPermissionCardHtml(message.id, permission)).join("")
          : "";
        const actions = message.status === "error" && message === session.messages.at(-1)
          ? `<div class="columbia-msg-actions"><button type="button" class="columbia-msg-action" data-message-action="retry" data-message-id="${escapeHtml(message.id)}">重试</button></div>`
          : "";
        const thoughtTw = thoughtTypewriters.get(message.id);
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
          renderThoughtMarkdown: (raw) => renderMarkdown(raw, { streaming: thoughtStreaming }),
        });
        const showFollowWorking =
          message.status === "running" &&
          !streaming &&
          hasAnswer &&
          !hasNativeQuestions &&
          !permissionHtml &&
          parsedQuestions.questions.length === 0;
        const followWorkingHtml = showFollowWorking
          ? thinkingMarkup(activeWorkingLabel, "columbia-thinking-follow")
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
            !activeRuns.has(session.id);
          const canAnswerInlineTl =
            !hasNativeQuestions &&
            message === session.messages.at(-1) &&
            message.status !== "running" &&
            !streaming &&
            !activeRuns.has(session.id);
          const tlHtml = renderTimelineBlocksHtml(message, {
            openItems: openWorkflowItemsByMessage.get(message.id),
            tlChoices: tlChoicesByMessage.get(message.id),
            allKnownQuestions,
            activeTextBlockId: lastTextBlock ? lastTextBlock.id : "",
            activeTextStreaming: streaming && Boolean(lastTextBlock),
            activeThoughtDisplay,
            activeTextDisplay: typewriter && lastTextBlock && typewriter.activeBlockId === lastTextBlock.id ? typewriter.displayed : undefined,
            canAnswerQuestions: canAnswerInlineTl,
            questionDraftsState: questionDrafts,
            messageAnswers: message.questionAnswers || null,
            hasNativeQuestions,
            renderThoughtMarkdown: (raw, isLive) => renderMarkdown(raw, { streaming: isLive }),
            renderTextMarkdown: (raw, isLive, blockId) => renderMarkdown(raw, {
              streaming: isLive,
              exampleBlockId: blockId,
              exampleViews: !isLive && message.status !== "running",
              rawExamples: rawExamplesByMessage.get(message.id),
              appliedExamples: appliedExamplesByMessage.get(message.id),
            }),
          });
          const pendingNativeCardsHtml = hasNativeQuestions && message.status !== "running"
            ? renderQuestionCardsHtml(message.id, message.questions, canAnswerTl, questionDrafts, null, false)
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
      renderingMessages = false;
      syncWorkflowElapsedTimer();
      if (stickToBottom) {
        scrollStreamToBottom();
        for (const body of messagesEl.querySelectorAll(".columbia-workflow-body.is-streaming, .columbia-thought-body.is-streaming")) {
          body.scrollTop = body.scrollHeight;
        }
      }
    }

    function renderAll() {
      if (disposed) return;
      renderTopControls();
      renderContext();
      renderContextUsage();
      renderComposerContexts();
      renderComposerImages();
      renderMessages();
    }

    function makeTurn(run) {
      return {
        run,
        onDelta(delta) {
          appendAssistantDelta(run, delta);
        },
      };
    }

    function finishRun(run, result) {
      if (disposed || !run || run.finished) return;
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
        const typewriter = ensureTypewriter(run);
        typewriter.targetDirty = true;
        typewriter.pendingFinish = { run, result: outcome };
        startTypewriter(typewriter);
        return;
      }
      finalizeRun(run, outcome);
    }

    async function finalizeRun(run, result) {
      if (!run || run.finalizing) return;
      run.finalizing = true;
      await run.sealed;
      if (disposed) return;
      const assistant = run.assistant;
      const typewriter = streamTypewriters.get(assistant.id);
      if (typewriter) {
        if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
        typewriter.raf = null;
        typewriter.done = true;
        streamTypewriters.delete(assistant.id);
      }
      finishThoughtTypewriter(assistant);
      if (Array.isArray(assistant.timelineBlocks)) {
        sealTimelineOpenBlocks(assistant, Date.now(), { removeEmptyWaiting: true });
      }
      if (assistant.workflowStartedAt && !assistant.workflowDurationMs) {
        assistant.workflowDurationMs = Math.max(100, Date.now() - assistant.workflowStartedAt);
      }
      if (result && result.finalText !== undefined) assistant.content = result.finalText;
      assistant.status = result && result.status ? result.status : "done";
      assistant.error = result && result.error ? result.error : "";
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
      if (activeRuns.get(run.session.id) === run) activeRuns.delete(run.session.id);
      run.session.updatedAt = Date.now();
      const expired = run.session.messages.filter(m => m.role === "user").slice(0, -MAX_CHECKPOINTS_PER_SESSION)
        .filter(m => m.checkpoint === "ready").map(m => ({ ...m }));
      for (const m of expired) run.session.messages.find(item => item.id === m.id).checkpoint = "expired";
      queueRender();
      if (await persistSessions()) await clearCheckpoints(api, run.session.id, expired);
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
      queueRender();
    }

    function disposeRuntime(runtime) {
      if (!runtime) return;
      runtime.alive = false;
      runtime.turn = null;
      if (runtime.cancelTimer) { clearTimeout(runtime.cancelTimer); runtime.cancelTimer = null; }
      cancelPendingPermissions(runtime);
      if (runtimes.get(runtime.session.id) === runtime) runtimes.delete(runtime.session.id);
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
      modelCache[provider] = { signature: file, loading: false, loaded: true, models };
      if (!disposed) renderModelPicker();
    }

    function handleAcpNotification(runtime, msg) {
      if (disposed || !runtime.alive || msg.method !== "session/update") return;
      const update = msg.params?.update;
      if (!update || typeof update !== "object") return;
      if (update.sessionUpdate === "available_commands_update") {
        const nextCommands = normalizeAcpCommands(update.availableCommands);
        if (nextCommands.length) {
          acpCommands = nextCommands;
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
          queueRender();
        }
        return;
      }
      if (update.sessionUpdate === "agent_message_chunk") {
        const text = extractAcpChunkText(update.content);
        if (text) {
          if (hasActiveThought(turn.run.assistant)) {
            finishThoughtTypewriter(turn.run.assistant);
            queueRender();
          }
          if (turn.run.assistant.workflowStartedAt && !turn.run.assistant.workflowDurationMs) {
            turn.run.assistant.workflowDurationMs = Math.max(100, Date.now() - turn.run.assistant.workflowStartedAt);
            queueRender();
          }
          turn.onDelta(text);
        }
        return;
      }
      if (update.sessionUpdate === "agent_thought_chunk") {
        const text = extractAcpChunkText(update.content);
        if (text) appendAssistantThought(turn.run, text, update.messageId || "");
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
              renderContextUsage();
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
            renderContextUsage();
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
            queueRender();
          }
          if (hasActiveThought(turn.run.assistant)) {
            finishThoughtTypewriter(turn.run.assistant);
          }
          addOrUpdateTool(turn.run.assistant, key, {
            name: "提问确认",
            status: failed ? "error" : (done || statusRaw === "pending" ? "done" : "running"),
            summary: questions.map((item) => item.question).join(" · ") || summarize(params || "", 120),
          }, { skipTimeline: true });
          queueRender();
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
        if (hasActiveThought(turn.run.assistant)) {
          finishThoughtTypewriter(turn.run.assistant);
        }
        addOrUpdateTool(turn.run.assistant, key, {
          name, kind: toolKind, paths, detail,
          ...(inputSummary ? { inputSummary } : {}),
          ...(outputSummary ? { outputSummary } : {}),
          ...(errorText ? { error: errorText } : {}),
          status: failed ? "error" : (done ? "done" : "running"),
          summary: summarize(summaryTarget, 160),
        });
        queueRender();
      }
    }

    function handleAcpRequest(runtime, msg) {
      if (disposed || !runtime.alive) return;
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
        queueRender();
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
      let runtime = runtimes.get(session.id);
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
      runtimes.set(session.id, runtime);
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
            if (runtimes.get(runtime.session.id) === runtime) runtimes.delete(runtime.session.id);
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
          persistSessions();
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
          const rt = runtimes.get(session.id);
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
            persistSessions();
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
                if (data.type === "item.completed") appendAssistantThought(run, thoughtText, key);
              }
            } else if (item.type === "agent_message" && data.type === "item.completed") {
              if (hasActiveThought(run.assistant)) {
                finishThoughtTypewriter(run.assistant);
                queueRender();
              }
              const piece = item.text || "";
              text = text ? `${text}\n${piece}` : piece;
              setAssistantContent(run, text);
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
              queueRender();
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
      } else if (disposed || run.finished || activeRuns.get(run.session.id) !== run) {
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
          persistSessions();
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
                persistSessions();
              } else if (data.type === "thinking" || data.type === "reasoning" || data.type === "thought") {
                const thoughtText = typeof data.text === "string"
                  ? data.text
                  : (typeof data.content === "string" ? data.content : (typeof data.delta === "string" ? data.delta : ""));
                if (thoughtText) appendAssistantThought(run, thoughtText, data.stepId || data.id || "");
              } else if (data.type === "text" && typeof data.text === "string") {
                if (hasActiveThought(run.assistant)) {
                  finishThoughtTypewriter(run.assistant);
                  queueRender();
                }
                state.text += data.text;
                setAssistantContent(run, state.text);
              } else if (data.type === "tool_call") {
                if (data.callId) run.tools.set(data.callId, { name: data.tool, input: data.input });
                addOrUpdateTool(run.assistant, data.callId || uid("tool"), {
                  name: data.tool || "tool",
                  status: "running",
                  summary: summarize(data.input || "", 160),
                  ...(data.input != null ? { inputSummary: clipWorkflowText(data.input, WORKFLOW_DETAIL_MAX_LEN) } : {}),
                });
                queueRender();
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
                queueRender();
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
      activeRuns.set(session.id, run);
      queueRender();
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
      if (disposed || run.finished || activeRuns.get(run.session.id) !== run) return false;
      if (scopeOf(resolveWorkspaceContext(api)) === run.scope) return true;
      stopRun(run);
      return false;
    }

    function requestCodexStop(run, result) {
      if (run.stopResult) return;
      run.stopResult = result;
      void run.terminateCodex?.().catch(error => {
        if (run.finished || disposed) return;
        run.stopResult = null;
        api.notify("Codex 进程未确认停止：" + errorMessage(error));
      });
    }

    function stopRun(run) {
      if (!run) return;
      if (run.finished) {
        const typewriter = streamTypewriters.get(run.assistant.id);
        if (typewriter?.pendingFinish) flushTypewriter(typewriter);
        return;
      }
      if (run.provider === "codex") {
        requestCodexStop(run, { status: "canceled", error: "已停止" });
        return;
      }
      if (run.provider === "antigravity" || run.provider === "deepseek") {
        const runtime = runtimes.get(run.session.id);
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
      if (write && [...activeRuns.values()].some(run => !run.review && writable(run.provider, run.cfg) &&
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
      if (!ready || disposed || checkpointBusy || rewindInFlight) return;
      stickToBottom = true;
      let session = ensureSession();
      const rawValue = retry != null ? retry : getComposerText().trim();
      let attachedContexts = retry != null ? normalizeChatContexts(retryContexts) : normalizeChatContexts(currentComposerContexts(session));
      let attachedImages = retry != null ? normalizeChatImages(retryImages) : normalizeChatImages(currentComposerImages(session));
      let attachedFiles = retry != null ? normalizeChatFiles(retryFiles) : normalizeChatFiles(currentComposerFiles(session));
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
        closeSuggestions();
        clearComposer();
        if (activeRuns.has(session.id)) stopRun(activeRuns.get(session.id));
        else api.notify("当前没有运行中的任务");
        updateComposerState();
        return false;
      }
      const uiLocalMatch = retry == null && rawValue.match(/^\/([\p{L}\p{N}_.-]+)$/u);
      const uiLocalName = uiLocalMatch ? uiLocalMatch[1].toLowerCase() : "";
      const isUiLocalCommand = Boolean(
        uiLocalName &&
        ["help", "skills", "status", "new", "resume", "permissions", "settings", "model"].includes(uiLocalName)
      );
      if ((!rawValue && !attachedImages.length && !attachedFiles.length) || (!isUiLocalCommand && activeRuns.has(session.id))) return false;
      const ctx = resolveWorkspaceContext(api);
      const scope = scopeOf(ctx);
      const provider = session.provider;
      const cfg = { ...settings.providers[provider] };
      const revision = ++sendRevision;
      if (!isUiLocalCommand) {
        checkpointBusy = true;
        updateComposerState();
      }
      const valid = () => !disposed && revision === sendRevision && session === activeSession()
        && provider === session.provider && scopeOf(resolveWorkspaceContext(api)) === scope
        && JSON.stringify(cfg) === JSON.stringify(settings.providers[provider])
        && (retry != null || getComposerText().trim() === rawValue)
        && (retry != null || JSON.stringify(currentComposerContexts(session).map((context) => [context.id, context.text])) === attachmentSignature);
      try {
        const command = await prepareCommand(value, provider, ctx);
        if (!command || !valid()) return false;
        const write = !command.review && writable(provider, cfg);
        validateRunContext(ctx, write);
        if (session.messages.length && session.scope !== scope) {
          const droppedContexts = attachedContexts.length > 0;
          session = createSession({ provider, persist: false });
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
        const promptMeta = buildChatPromptWithMeta(
          api,
          { ...session, messages: [...session.messages, message] },
          command.text,
          command.prefix,
          attachedContexts,
          attachedFiles,
          attachedImages,
          { forceFullRules: isCompactCommand },
        );
        const prompt = promptMeta.prompt;
        const buildReplayPrompt = () => buildChatPromptWithMeta(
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
          composerContexts.delete(session.id);
          composerImages.delete(session.id);
          composerFiles.delete(session.id);
          clearComposer();
          renderComposerContexts();
          renderComposerImages();
        }
        closeSuggestions();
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
        persistSessions();
        if (shouldAutoName && !command.review) void generateSmartTitle(session.id, { content: value });
        return true;
      } catch (error) {
        if (!disposed) api.notify(errorMessage(error));
        return false;
      } finally {
        if (!isUiLocalCommand) checkpointBusy = false;
        if (!disposed) { updateComposerState(); queueRender(); }
      }
    }

    async function retryMessage(messageId) {
      const session = activeSession();
      if (!session || checkpointBusy || rewindInFlight || activeRuns.has(session.id)) return;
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
      if (disposed || session !== activeSession() || session.messages.at(-1) !== failed ||
          activeRuns.has(session.id) || user.scope !== scopeOf(resolveWorkspaceContext(api))) return;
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
      const session = sessions.find((item) => item.id === sessionId);
      if (!session) return "";
      const previous = titleJobs.get(sessionId);
      const token = { cancel: null, cancelled: false };
      titleJobs.set(sessionId, token);
      if (previous) {
        previous.cancelled = true;
        try { if (previous.cancel) previous.cancel(); } catch {}
      }
      if (apply && !regenerate) {
        session.titleStatus = "pending";
        persistSessions();
        if (activeSessionId === sessionId) renderTopControls();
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
        if (token.cancelled || titleJobs.get(sessionId) !== token) return "";
        const title = sanitizeGeneratedTitle(raw);
        if (!title) throw new Error("invalid generated title");
        const target = sessions.find((item) => item.id === sessionId);
        if (!target) return "";
        if (apply) {
          if (target.titleManuallyRenamed && !regenerate) {
            if (target.titleStatus === "pending") target.titleStatus = "failed";
            persistSessions();
            if (activeSessionId === sessionId) renderTopControls();
            return "";
          }
          target.title = title;
          target.titleStatus = "success";
          persistSessions();
          if (activeSessionId === sessionId) renderTopControls();
          return title;
        }
        return title;
      } catch {
        const target = sessions.find((item) => item.id === sessionId);
        if (apply && !regenerate && target && titleJobs.get(sessionId) === token) {
          target.titleStatus = "failed";
          persistSessions();
          if (activeSessionId === sessionId) renderTopControls();
        }
        return "";
      } finally {
        if (titleJobs.get(sessionId) === token) titleJobs.delete(sessionId);
      }
    }

    function openRenameDialog() {
      const session = activeSession();
      if (!session) return;
      const existing = root.querySelector(".columbia-rename-layer");
      if (existing) existing.remove();
      const layer = document.createElement("div");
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
        const target = sessions.find((item) => item.id === sessionId);
        if (!target) { close(); return; }
        const source = titleSourceForSession(target);
        if (!source.trim()) {
          status.textContent = "先发一条消息，我才能从对话里拟标题。";
          return;
        }
        smartBtn.disabled = true;
        status.textContent = "正在从这段对话里找一个合适的名字…";
        const suggestion = await generateSmartTitle(sessionId, { content: source, regenerate: true, apply: false });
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
        const target = sessions.find((item) => item.id === sessionId);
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
        queueRender();
        api.notify("已重命名会话");
      });
      requestAnimationFrame(() => {
        if (!layer.isConnected) return;
        input.focus();
        try { input.select(); } catch {}
      });
    }

    async function rewindMessage(messageId) {
      if (!ready || disposed || rewindInFlight || checkpointBusy) return;
      if (activeRuns.size) return api.notify("请先停止正在运行的任务，等待检查点保存完成");
      const session = activeSession();
      const index = session?.messages.findIndex(item => item.id === messageId && item.role === "user");
      if (!session || index < 0) return;
      rewindInFlight = true;
      updateComposerState();
      const removed = session.messages.slice(index);
      try {
        const plan = await planRewind(api, session, removed);
        if (disposed || session !== activeSession()) return;
        const choice = await chooseRewind(api, plan, removed.filter(m => m.role === "user").length);
        if (disposed || choice === "cancel" || session !== activeSession() || !sessions.includes(session)) return;
        let backup = "";
        if (choice === "both") {
          if (!plan.changes || plan.scope !== scopeOf(resolveWorkspaceContext(api))) throw new Error("工作区已变更");
          backup = await api.workspace.restoreFiles({ root: plan.root, changes: plan.changes });
        }
        killSessionRuntime(session.id);
        const job = titleJobs.get(session.id);
        if (job) { job.cancelled = true; job.cancel?.(); titleJobs.delete(session.id); }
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
        if (!await persistSessions()) {
          Object.assign(session, saved);
          if (backup) api.notify("文稿已恢复，对话未保存。操作前备份：" + backup);
          return;
        }
        setComposerText([removed[0].content, getComposerText()].filter(Boolean).join("\n\n"));
        placeCaretAtEnd(inputEl);
        inputEl.focus();
        api.notify(backup ? "已恢复文件并撤回对话。操作前备份：" + backup : "已仅撤回对话，文件未改动");
        await clearCheckpoints(api, session.id, removed);
      } catch (error) {
        api.notify("撤回中止，已保留对话和检查点：" + errorMessage(error));
      } finally {
        rewindInFlight = false;
        if (!disposed) { updateComposerState(); queueRender(); }
      }
    }


    function killSessionRuntime(sessionId) {
      const runtime = runtimes.get(sessionId);
      if (runtime) disposeRuntime(runtime);
      const run = activeRuns.get(sessionId);
      if (run) {
        if (run.handle) void run.handle.kill().catch(() => {});
      }
    }

    function currentProvider() {
      const session = activeSession();
      return session ? session.provider : settings.provider;
    }

    function handleEffortSelect(value) {
      const provider = currentProvider();
      if (provider !== "antigravity" && provider !== "deepseek") return;
      settings.providers[provider].effort = value;
      persistSettings();
      queueRender();
    }

    function handlePermissionSelect(value) {
      const provider = currentProvider();
      if (provider === "antigravity") {
        settings.providers.antigravity.mode = value;
        if (value === "auto" && !settings.providers.antigravity.sandbox) settings.providers.antigravity.sandbox = true;
      } else if (provider === "codex") {
        settings.providers.codex.permission = value;
      } else {
        settings.providers.deepseek.permission = value;
      }
      persistSettings();
      queueRender();
    }

    function handleApprovalSelect(value) {
      settings.providers.deepseek.approval = value;
      persistSettings();
    }

    async function selectProvider(provider) {
      if (!ready || rewindInFlight || checkpointBusy || !PROVIDERS[provider]) return;
      const session = activeSession();
      if (session && activeRuns.has(session.id)) {
        closeModelMenu();
        api.notify("当前会话正在生成回复，请等待完成或停止后再切换提供方");
        queueRender();
        return;
      }
      closeModelMenu();
      const scope = scopeOf(resolveWorkspaceContext(api));
      const changing = Boolean(session && session.provider !== provider && session.messages.length);
      let choice = "carry";
      if (changing) {
        choice = await chooseProviderSwitch(api, provider, session.scope === scope);
      }
      if (choice === "cancel") return;
      if (disposed || checkpointBusy || rewindInFlight || activeSession() !== session ||
          activeRuns.has(session?.id) || scope !== scopeOf(resolveWorkspaceContext(api))) return;
      settings.provider = provider;
      persistSettings();
      closeSuggestions();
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
        killSessionRuntime(session.id);
        session.conversationId = "";
        session.boundCwd = "";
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
      if (!checkpointBusy && !rewindInFlight && id && sessions.some((item) => item.id === id)) {
        activeSessionId = id;
        closeModelMenu();
        queueRender();
      }
    }

    async function deleteSessionById(id) {
      if (!ready || rewindInFlight || checkpointBusy || !id) return;
      if (activeRuns.has(id)) return api.notify("请先停止该会话的任务并等待保存完成");
      const deletedSession = sessions.find((item) => item.id === id);
      if (!deletedSession) return;
      const job = titleJobs.get(id);
      if (job) {
        job.cancelled = true;
        try { if (job.cancel) job.cancel(); } catch {}
        titleJobs.delete(id);
      }
      for (const [messageId, typewriter] of [...streamTypewriters]) {
        if (typewriter.sessionId !== id) continue;
        if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
        typewriter.done = true;
        streamTypewriters.delete(messageId);
      }
      for (const [messageId, tw] of [...thoughtTypewriters]) {
        if (tw.sessionId !== id) continue;
        if (tw.raf != null) cancelAnimationFrame(tw.raf);
        tw.done = true;
        thoughtTypewriters.delete(messageId);
      }
      killSessionRuntime(id);
      const original = sessions;
      const originalActiveId = activeSessionId;
      sessions = sessions.filter((item) => item.id !== id);
      if (activeSessionId === id) {
        activeSessionId = sessions[0] ? sessions[0].id : null;
        if (!sessions.length) createSession({ persist: false });
      }
      rewindInFlight = true;
      if (await persistSessions()) {
        composerContexts.delete(id);
        composerImages.delete(id);
        composerFiles.delete(id);
        await clearCheckpoints(api, id, deletedSession.messages);
      } else {
        sessions = original;
        activeSessionId = originalActiveId;
      }
      rewindInFlight = false;
      queueRender();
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

    bindDropdown(providerTrigger, () => ({
      options: PROVIDER_OPTIONS,
      value: currentProvider(),
      onSelect: selectProvider,
    }));
    bindDropdown(effortTrigger, () => {
      const provider = currentProvider();
      if (provider === "deepseek") {
        return { options: DSH_EFFORT_OPTIONS, value: settings.providers.deepseek.effort || "", onSelect: handleEffortSelect };
      }
      if (provider !== "antigravity" || agyModelSetsEffort(settings.providers.antigravity.model)) return null;
      return { options: EFFORT_OPTIONS, value: settings.providers.antigravity.effort || "", onSelect: handleEffortSelect };
    });
    bindDropdown(permissionTrigger, () => {
      const provider = currentProvider();
      if (provider === "antigravity") {
        return { options: AG_MODE_OPTIONS, value: settings.providers.antigravity.mode || "accept-edits", onSelect: handlePermissionSelect };
      }
      return { options: PERMISSION_OPTIONS, value: settings.providers[provider].permission || "workspace-write", onSelect: handlePermissionSelect };
    });
    bindDropdown(approvalTrigger, () => {
      if (currentProvider() !== "deepseek") return null;
      return { options: APPROVAL_OPTIONS, value: settings.providers.deepseek.approval || "ask", onSelect: handleApprovalSelect };
    });
    bindDropdown(recentTrigger, () => {
      const recent = recentSessions();
      return {
        options: recent.map((session) => ({
          value: session.id,
          label: session.title,
          hint: session.titleStatus === "pending" ? "正在拟定标题…" : formatTime(session.updatedAt),
        })),
        value: activeSessionId || "",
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

    function handleWorkspaceChanged() {
      sendRevision++;
      closeSuggestions();
      for (const job of titleJobs.values()) { job.cancelled = true; job.cancel?.(); }
      titleJobs.clear();
      for (const [sessionId, runtime] of [...runtimes.entries()]) {
        if (runtime.session.scope === scopeOf(resolveWorkspaceContext(api))) continue;
        const turn = runtime.turn;
        disposeRuntime(runtime);
        if (turn && !turn.run.finished) finishRun(turn.run, { status: "error", error: "工作区已变更，当前任务已停止" });
      }
      for (const run of [...activeRuns.values()]) {
        if (run.scope === scopeOf(resolveWorkspaceContext(api))) continue;
        const result = { status: "error", error: "工作区已变更，当前任务已停止" };
        if (run.provider === "codex") requestCodexStop(run, result);
        else {
          if (run.handle) void run.handle.kill().catch(() => {});
          finishRun(run, result);
        }
      }
      queueRender();
    }

    root.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-action]");
      if (!button || !ready || rewindInFlight || checkpointBusy) return;
      const action = button.dataset.action;
      if (action === "send") { handleSend(); return; }
      if (action === "remove-context") {
        removeContext(button.dataset.contextId || "");
        return;
      }
      if (action === "rename-session") { openRenameDialog(); return; }
      if (action === "toggle-model-menu") {
        if (modelMenu.hidden) openModelMenu(); else closeModelMenu();
        return;
      }
      if (action === "apply-custom-model") {
        setModelValue(modelCustomInput.value);
        return;
      }
      if (action === "refresh-models") {
        const provider = activeSession() ? activeSession().provider : settings.provider;
        if (provider === "antigravity" || provider === "deepseek") void loadModels(provider, true);
        return;
      }
      if (action === "toggle-sandbox") {
        const ag = settings.providers.antigravity;
        ag.sandbox = !ag.sandbox;
        if (!ag.sandbox && ag.mode === "auto") ag.mode = "accept-edits";
        persistSettings();
        queueRender();
        return;
      }
      if (action === "new-session") {
        const current = activeSession();
        if (current && !current.messages.length && !activeRuns.has(current.id)) {
          inputEl.focus();
          return;
        }
        createSession({ provider: current ? current.provider : settings.provider });
        renderAll();
        inputEl.focus();
        return;
      }
      if (action === "settings") {
        api.ui.openSettings("settings");
        return;
      }
      if (action === "stop") {
        const session = activeSession();
        if (session) stopRun(activeRuns.get(session.id));
        return;
      }
    });

    const suggestions = document.createElement("div");
    suggestions.className = "columbia-commands";
    suggestions.id = uid("commands");
    suggestions.setAttribute("role", "listbox");
    suggestions.setAttribute("aria-label", "命令与技能");
    suggestions.hidden = true;
    inputEl.before(suggestions);
    inputEl.setAttribute("aria-autocomplete", "list");
    inputEl.setAttribute("aria-controls", suggestions.id);
    let choices = [], highlighted = 0, menuRevision = 0, menuToken = null;
    const catalogs = new Map();

    function localCommands(provider) {
      const commands = [
        ["help", "显示命令与技能"], ["skills", "浏览可用技能"], ["status", "查看提供方、权限和工作目录"],
        ["new", "开启新会话"], ["stop", "停止当前任务"], ["resume", "打开近期会话"], ["permissions", "选择本次后端权限"],
        ["settings", "打开 Columbia 设置"],
        ["model", "选择模型"],
      ];
      if (provider === "codex") commands.push(["review", "Codex 原生只读审查 · 未提交的更改"]);
      return commands.map(([name, description]) => ({ name, description, source: name === "review" ? "Codex CLI" : "Columbia", kind: "local" }));
    }

    const ANTIGRAVITY_BUILTIN_SLASH_COMMANDS = [
      ["grill-me", "逐项提问，梳理并确认设计方案"],
      ["plan", "执行前先制定分步计划"],
      ["goal", "长程深度任务，持续推进直到达成目标"],
      ["compact", "压缩当前对话上下文"],
      ["schedule", "创建定时或周期任务"],
      ["browser", "浏览网页或操作 Web 应用"],
      ["teamwork", "多智能体协作完成大型任务"],
      ["learn", "将经验与偏好持久化为规则"],
      ["boost", "复杂任务的深度思考与多视角验证"],
    ];

    async function listCommands(provider, ctx) {
      const key = provider + ":" + scopeOf(ctx);
      const cached = catalogs.get(key);
      if (cached && Date.now() - cached.time < 5000) return cached.entries;
      if (provider === "antigravity" && acpCommands.length) {
        catalogs.set(key, { entries: acpCommands, time: Date.now() });
        return acpCommands;
      }
      const diskEntries = await api.process.agentCatalog?.(provider, ctx.cwd) || [];
      const builtins = provider === "antigravity"
        ? ANTIGRAVITY_BUILTIN_SLASH_COMMANDS
            .filter(([name]) => !diskEntries.some((entry) => entry.name?.toLowerCase() === name))
            .map(([name, description]) => ({ name, description, source: "Antigravity CLI", kind: "command" }))
        : [];
      const entries = [...builtins, ...diskEntries];
      catalogs.set(key, { entries, time: Date.now() });
      return entries;
    }

    function closeSuggestions() {
      menuRevision++;
      suggestions.hidden = true;
      suggestions.replaceChildren();
      inputEl.setAttribute("aria-expanded", "false");
      inputEl.removeAttribute("aria-activedescendant");
      choices = [];
      menuToken = null;
    }

    function highlight(index) {
      if (!choices.length) return;
      highlighted = (index + choices.length) % choices.length;
      [...suggestions.querySelectorAll("[role=option]")].forEach((el,i) => {
        el.setAttribute("aria-selected", String(i === highlighted));
        if (i === highlighted) {
          inputEl.setAttribute("aria-activedescendant", el.id);
          el.scrollIntoView({ block: "nearest" });
        }
      });
    }

    function getCaretTextInfo() {
      const sel = getOwnerWin(inputEl).getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
      const range = sel.getRangeAt(0);
      if (!inputEl.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
      const node = range.startContainer;
      const offset = range.startOffset;
      const text = node.nodeValue || "";
      return {
        node,
        offset,
        before: text.slice(0, offset),
        after: text.slice(offset),
      };
    }

    function pickCommand(index) {
      if (!menuToken || !choices[index]) return;
      const { marker, node, from, to } = menuToken;
      if (node && node.nodeType === Node.TEXT_NODE && node.isConnected) {
        const text = node.nodeValue || "";
        const inserted = marker + choices[index].name + " ";
        node.nodeValue = text.slice(0, from) + inserted + text.slice(to);
        const sel = getOwnerWin(inputEl).getSelection();
        if (sel) {
          const range = getOwnerDoc(inputEl).createRange();
          range.setStart(node, from + inserted.length);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      closeSuggestions();
      updateComposerState();
      inputEl.focus();
    }

    function isCaretAtComposerStart(node, tokenFrom) {
      if ((node.nodeValue || "").slice(0, tokenFrom).trim()) return false;
      const walker = getOwnerDoc(inputEl).createTreeWalker(inputEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let cur = walker.nextNode();
      while (cur && cur !== node) {
        if (cur.nodeType === Node.ELEMENT_NODE && cur.classList.contains("columbia-inline-chip")) return false;
        if (cur.nodeType === Node.TEXT_NODE && (cur.nodeValue || "").trim()) return false;
        cur = walker.nextNode();
      }
      return true;
    }

    function existingSlashNamesOutside(activeNode, from, to) {
      const used = new Set();
      const parts = [];
      const walk = (n) => {
        if (n.nodeType === Node.TEXT_NODE) {
          const val = n.nodeValue || "";
          if (n === activeNode) parts.push(val.slice(0, from) + " " + val.slice(to));
          else parts.push(val);
          return;
        }
        if (n.nodeType !== Node.ELEMENT_NODE || n.classList.contains("columbia-inline-chip")) return;
        if (n.tagName === "BR") { parts.push("\n"); return; }
        for (const child of n.childNodes) walk(child);
      };
      walk(inputEl);
      const plain = parts.join("").replace(/```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+(?<!\s)\$/g, " ");
      for (const m of plain.matchAll(/(?:^|\s)\/([\p{L}\p{N}_.-]+)(?=\s|$)/gu)) {
        used.add(m[1].toLowerCase());
      }
      return used;
    }

    async function suggest() {
      closeSuggestions();
      if (!ready || disposed) return;
      const caret = getCaretTextInfo();
      if (!caret) return;
      const { node, offset: to, before, after } = caret;
      const token = before.match(/(?:^|\s)([$/])([\p{L}\p{N}_.-]*)$/u);
      if (!token ||
          (token[1] === "/" && after[0] === "/") ||
          (token[1] === "$" && after[0] === "$")) return;
      const provider = currentProvider(), ctx = resolveWorkspaceContext(api), revision = menuRevision;
      const marker = token[1], query = token[2].toLowerCase();
      const from = to - token[2].length - 1;
      const atStart = isCaretAtComposerStart(node, from);
      const usedSlashes = marker === "/" ? existingSlashNamesOutside(node, from, to) : new Set();
      let entries = [];
      try { entries = await listCommands(provider, ctx); }
      catch (error) { if (revision === menuRevision) api.notify("无法读取技能目录：" + errorMessage(error)); }
      if (revision !== menuRevision || provider !== currentProvider() || disposed || scopeOf(ctx) !== scopeOf(resolveWorkspaceContext(api))) return;
      const locals = marker === "/" && atStart ? localCommands(provider) : [];
      choices = [...locals, ...entries.filter(x => (marker === "/" || x.kind === "skill") && !locals.some(l => l.name === x.name) && !usedSlashes.has(x.name.toLowerCase()))]
        .filter(x => x.name.toLowerCase().includes(query) || x.description?.toLowerCase().includes(query))
        .sort((a,b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)));
      if (!choices.length && query) return;
      menuToken = { marker, node, from, to };
      const ownerDoc = getOwnerDoc(suggestions);
      const label = ownerDoc.createElement("div");
      label.className = "columbia-commands-heading";
      label.textContent = providerLabel(provider) + (choices.length ? "  ·  ↑↓ 选择，Tab 补全，Esc 关闭" : "  ·  未发现本地技能");
      suggestions.append(label);
      choices.forEach((choice, index) => {
        const row = ownerDoc.createElement("button");
        row.type = "button";
        row.id = suggestions.id + "-" + index;
        row.setAttribute("role", "option");
        row.tabIndex = -1;
        row.title = [choice.description, choice.path].filter(Boolean).join("\n");
        for (const text of [marker + choice.name, choice.description, choice.source]) {
          const span = ownerDoc.createElement("span");
          span.textContent = text;
          row.appendChild(span);
        }
        row.onmousedown = e => e.preventDefault();
        row.onclick = () => pickCommand(index);
        suggestions.appendChild(row);
      });
      suggestions.hidden = false;
      inputEl.setAttribute("aria-expanded", "true");
      highlight(0);
    }

    function commandKey(event) {
      if (suggestions.hidden || event.isComposing) return false;
      if (event.key === "Escape") closeSuggestions();
      else if (choices.length && event.key === "ArrowDown") highlight(highlighted + 1);
      else if (choices.length && event.key === "ArrowUp") highlight(highlighted - 1);
      else if (choices.length && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey &&
        (menuToken.node?.nodeValue || "").slice(menuToken.from + 1, menuToken.to) !== choices[highlighted].name))) pickCommand(highlighted);
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    function extractInlineSlashCandidates(text) {
      const masked = String(text || "").replace(/```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+(?<!\s)\$/g, " ");
      const names = [];
      for (const m of masked.matchAll(/(?:^|\s)\/([\p{L}\p{N}_.-]+)(?=\s|$)/gu)) {
        names.push(m[1]);
      }
      return names;
    }

    function stripMatchedInlineSlashes(text, matchedLowerSet) {
      if (!matchedLowerSet.size) return text;
      const chunks = String(text || "").split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+(?<!\s)\$)/g);
      return chunks.map((part, idx) => {
        if (idx % 2 === 1) return part;
        return part.replace(/(^|\s)\/([\p{L}\p{N}_.-]+)(?=\s|$)/gu, (full, pre, name) =>
          matchedLowerSet.has(name.toLowerCase()) ? pre : full
        );
      }).join("").replace(/[ \t]{2,}/g, " ").trim();
    }

    async function prepareCommand(value, provider, ctx) {
      const trimmed = value.trim();
      const firstSlash = trimmed.match(/^\/([\p{L}\p{N}_.-]+)(?=\s|$)/u);
      const firstName = firstSlash?.[1]?.toLowerCase();
      const matchedLocal = firstName ? localCommands(provider).find(c => c.name.toLowerCase() === firstName) : null;
      if (matchedLocal) {
        if (trimmed.toLowerCase() !== "/" + matchedLocal.name.toLowerCase()) throw new Error("此快捷命令不接受参数，请单独发送 /" + matchedLocal.name);
        if (matchedLocal.name === "review") return { review: true, text: "" };
        closeSuggestions();
        clearComposer();
        if (matchedLocal.name === "help" || matchedLocal.name === "skills") {
          setComposerText(matchedLocal.name === "skills" ? "$" : "/");
          placeCaretAtEnd(inputEl);
          inputEl.focus();
          void suggest();
        } else if (matchedLocal.name === "new") {
          if (activeSession()?.messages.length) {
            createSession({ provider });
            renderAll();
          }
          inputEl.focus();
        } else if (matchedLocal.name === "model") openModelMenu();
        else if (matchedLocal.name === "resume") {
          if (recentTrigger.disabled) api.notify("暂无近期会话");
          else recentTrigger.click();
        } else if (matchedLocal.name === "permissions") permissionTrigger.click();
        else if (matchedLocal.name === "settings") api.ui.openSettings("settings");
        else if (matchedLocal.name === "status") {
          const cfg = settings.providers[provider];
          api.notify([providerLabel(provider), cfg.model, cfg.permission || cfg.mode, ctx.cwd || "未打开目录"].filter(Boolean).join(" · "));
        }
        return null;
      }
      if (trimmed === "/" || trimmed === "$") {
        inputEl.focus();
        void suggest();
        return null;
      }
      const leadingNames = [];
      let restAfterLeading = value.trimStart();
      while (true) {
        const m = restAfterLeading.match(/^\/([\p{L}\p{N}_.-]+)(?=\s|$)/u);
        if (!m) break;
        leadingNames.push(m[1]);
        restAfterLeading = restAfterLeading.slice(m[0].length).replace(/^[ \t]+/, "");
      }
      const inlineCandidates = extractInlineSlashCandidates(restAfterLeading);
      const mentions = skillMentions(value);
      if (!leadingNames.length && !inlineCandidates.length && !mentions.length) return { text: value };
      const entries = await listCommands(provider, ctx);
      if (disposed || scopeOf(ctx) !== scopeOf(resolveWorkspaceContext(api))) return null;
      const localSet = new Set(localCommands(provider).map((c) => c.name.toLowerCase()));
      const findEntry = (id, allowCommand) => {
        const low = id.toLowerCase();
        return entries.find((e) => e.name.toLowerCase() === low && (allowCommand || e.kind === "skill"));
      };
      const matchedInlineLower = new Set();
      const slashNames = [];
      const seenSlash = new Set();
      for (const id of leadingNames) {
        const low = id.toLowerCase();
        if (localSet.has(low)) throw new Error("此快捷命令不接受参数，请单独发送 /" + id);
        if (!seenSlash.has(low)) {
          seenSlash.add(low);
          const item = findEntry(id, true);
          slashNames.push(item ? item.name : id);
        }
      }
      for (const id of inlineCandidates) {
        const low = id.toLowerCase();
        if (localSet.has(low)) continue;
        const item = findEntry(id, true);
        if (!item) continue;
        matchedInlineLower.add(low);
        if (!seenSlash.has(low)) {
          seenSlash.add(low);
          slashNames.push(item.name);
        }
      }
      if (!slashNames.length && !mentions.length) return { text: value };
      const cleanText = stripMatchedInlineSlashes(restAfterLeading, matchedInlineLower);
      const leadingLowerSet = new Set(leadingNames.map((n) => n.toLowerCase()));
      const orderedIds = [];
      const seenAll = new Set();
      for (const id of [...slashNames, ...mentions]) {
        const low = id.toLowerCase();
        if (!seenAll.has(low)) {
          seenAll.add(low);
          orderedIds.push(id);
        }
      }
      const agySlashes = [];
      const prefixes = [];
      for (const id of orderedIds) {
        const isSlash = seenSlash.has(id.toLowerCase());
        const item = findEntry(id, isSlash);
        if (provider === "antigravity" && (isSlash || item)) {
          agySlashes.push("/" + (item ? item.name : id));
        } else if (provider === "codex" && (!item || item.kind === "skill")) {
          if (!item && leadingLowerSet.has(id.toLowerCase())) throw new Error("Codex exec 不支持此交互命令。输入 / 查看可用命令，或用 $技能名 调用技能。");
          prefixes.push("$" + (item ? item.name : id) + (item ? " (" + item.path + ")" : ""));
        } else if (item) {
          // Headless profiles have no interactive command dispatcher. Expand only the named file.
          const body = await api.workspace.readFile(item.path);
          if (!body.trim() || body.length > 100000) throw new Error("指令为空或超过 100000 字符：" + id);
          prefixes.push("【用户指定的" + (item.kind === "skill" ? "技能" : "命令") + " " + item.name + " · " + item.path + "】\n" +
            body.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replaceAll("$ARGUMENTS", () => cleanText));
        } else if (leadingLowerSet.has(id.toLowerCase()) || (value.startsWith("$" + id) && id.length > 1)) {
          throw new Error("当前后端未发现该命令或技能：" + id + "。输入 / 或 $ 查看可用项。");
        }
      }
      if (agySlashes.length) prefixes.unshift(agySlashes.join(" "));
      return { prefix: prefixes.join("\n\n"), text: slashNames.length ? cleanText : value };
    }

    function handleInlineChipDeletion(event) {
      if (event.isComposing || (event.key !== "Backspace" && event.key !== "Delete")) return false;
      const sel = getOwnerWin(inputEl).getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
      const range = sel.getRangeAt(0);
      if (!inputEl.contains(range.startContainer)) return false;
      const container = range.startContainer;
      const offset = range.startOffset;
      let target = null;
      if (event.key === "Backspace") {
        if (container.nodeType === Node.TEXT_NODE) {
          if (offset === 0) target = container.previousSibling;
          else if (offset === 1 && container.nodeValue === " " && container.previousSibling?.classList?.contains("columbia-inline-chip")) {
            target = container.previousSibling;
            container.remove();
          }
        } else if (container.nodeType === Node.ELEMENT_NODE && offset > 0) {
          target = container.childNodes[offset - 1];
        }
      } else {
        if (container.nodeType === Node.TEXT_NODE && offset === (container.nodeValue || "").length) {
          target = container.nextSibling;
        } else if (container.nodeType === Node.ELEMENT_NODE && offset < container.childNodes.length) {
          target = container.childNodes[offset];
        }
      }
      if (target && target.nodeType === Node.ELEMENT_NODE && target.classList.contains("columbia-inline-chip")) {
        event.preventDefault();
        const nextSpace = target.nextSibling;
        target.remove();
        if (nextSpace && nextSpace.nodeType === Node.TEXT_NODE && nextSpace.nodeValue === " ") nextSpace.remove();
        syncContextsFromDom();
        updateComposerState();
        return true;
      }
      return false;
    }

    inputEl.addEventListener("input", event => {
      syncContextsFromDom();
      if (!event.isComposing) void suggest();
    });
    inputEl.addEventListener("compositionend", () => {
      syncContextsFromDom();
      void suggest();
    });
    inputEl.addEventListener("paste", (event) => {
      const items = Array.from(event.clipboardData?.items || []);
      const pastedFiles = items
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter(Boolean);
      const fallbackFiles = pastedFiles.length
        ? pastedFiles
        : Array.from(event.clipboardData?.files || []).filter(Boolean);
      if (fallbackFiles.length) {
        event.preventDefault();
        event.stopPropagation();
        addBrowserFiles(fallbackFiles);
        return;
      }
      const text = event.clipboardData?.getData("text/plain");
      if (typeof text !== "string") return;
      event.preventDefault();
      event.stopPropagation();
      insertPlainTextInto(inputEl, text);
      syncContextsFromDom();
      updateComposerState();
      void suggest();
    });

    if (attachFileBtn) {
      attachFileBtn.addEventListener("click", async () => {
        if (typeof api.workspace.pickFiles === "function") {
          try {
            const ctx = resolveWorkspaceContext(api);
            const paths = await api.workspace.pickFiles({
              multiple: true,
              title: "添加文件",
              defaultPath: ctx.cwd || undefined,
            });
            if (paths && paths.length) await addNativeFilePaths(paths);
          } catch (error) {
            api.notify(`选择文件失败：${errorMessage(error)}`);
          }
          return;
        }
        if (fileAttachInput) {
          fileAttachInput.value = "";
          fileAttachInput.click();
        }
      });
    }
    if (fileAttachInput) {
      fileAttachInput.addEventListener("change", () => {
        if (fileAttachInput.files?.length) addBrowserFiles(fileAttachInput.files);
        fileAttachInput.value = "";
      });
    }

    if (composerImagesEl) {
      composerImagesEl.addEventListener("click", (event) => {
        const removeImgBtn = event.target.closest("[data-remove-image-id]");
        if (removeImgBtn) {
          event.stopPropagation();
          removeComposerImage(removeImgBtn.dataset.removeImageId);
          return;
        }
        const removeFileBtn = event.target.closest("[data-remove-file-id]");
        if (removeFileBtn) {
          event.stopPropagation();
          removeComposerFile(removeFileBtn.dataset.removeFileId);
          return;
        }
        const imgEl = event.target.closest("[data-preview-image-id]");
        if (imgEl) {
          const item = currentComposerImages().find((entry) => entry.id === imgEl.dataset.previewImageId);
          if (item) openImageLightbox(item.dataUrl, item.name);
        }
      });
    }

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
          void applyExampleToEditor(msgId, applyExampleBtn, rawText, replaceLines, example.dataset.exampleOriginal || "");
        }
        return;
      }
      const previewBtn = event.target.closest("[data-msg-image-preview]");
      if (previewBtn) {
        openImageLightbox(previewBtn.dataset.msgImagePreview, previewBtn.dataset.msgImageAlt || "图片预览");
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
            window.open(target.href, "_blank", "noopener,noreferrer");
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

    composerBox.addEventListener("md-native-file-drop", (event) => {
      const paths = event.detail?.paths;
      if (!Array.isArray(paths) || !paths.length) return;
      event.preventDefault();
      void addNativeFilePaths(paths);
    });

    let dragDepth = 0;
    const hasFileDrag = (event) => {
      const types = event.dataTransfer?.types ? Array.from(event.dataTransfer.types) : [];
      return types.includes("Files");
    };
    composerBox.addEventListener("dragenter", (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      dragDepth += 1;
      composerBox.classList.add("is-dragover");
    });
    composerBox.addEventListener("dragover", (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      composerBox.classList.add("is-dragover");
    });
    composerBox.addEventListener("dragleave", () => {
      if (dragDepth > 0) dragDepth -= 1;
      if (dragDepth === 0) composerBox.classList.remove("is-dragover");
    });
    composerBox.addEventListener("drop", (event) => {
      dragDepth = 0;
      composerBox.classList.remove("is-dragover");
      const files = Array.from(event.dataTransfer?.files || []).filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      addBrowserFiles(files);
    });
    inputEl.addEventListener("blur", closeSuggestions);
    inputEl.addEventListener("click", () => void suggest());
    inputEl.addEventListener("keyup", event => {
      if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) void suggest();
    });

    inputEl.addEventListener("keydown", (event) => {
      if (commandKey(event)) return;
      if (handleInlineChipDeletion(event)) return;
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        handleSend();
      }
    });
    inputEl.addEventListener("input", updateComposerState);
    inputEl.addEventListener("focus", renderContext);
    root.addEventListener("pointerdown", renderContext, true);
    const questionDrafts = Object.create(null);
    const getQuestionList = (messageId) => {
      const session = activeSession();
      const message = session && session.messages.find((item) => item.id === messageId);
      if (!message) return [];
      if (Array.isArray(message.questions) && message.questions.length > 0) return message.questions;
      return extractColumbiaQuestions(message.content).questions;
    };
    const respondPermission = async (messageId, permId, optionId) => {
      const session = activeSession();
      const runtime = session ? runtimes.get(session.id) : null;
      if (!runtime || !runtime.alive || !runtime.client || runtime.client.isClosed() || runtime.turn?.run.finished) return;
      const key = String(permId || "");
      const entry = runtime.pendingPermissions.get(key);
      if (!entry || entry.responding || entry.assistant.id !== messageId ||
          runtime.turn?.run.assistant !== entry.assistant) return;
      if (optionId !== "" && (typeof optionId !== "string" || !entry.options.some((option) => option.optionId === optionId))) return;
      entry.responding = true;
      queueRender();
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
      queueRender();
    };
    const ensureQuestionState = (messageId, qIndex) => {
      if (!questionDrafts[messageId]) questionDrafts[messageId] = Object.create(null);
      if (!questionDrafts[messageId][qIndex]) questionDrafts[messageId][qIndex] = { selected: [], other: "" };
      return questionDrafts[messageId][qIndex];
    };
    const hasQuestionAnswer = (messageId) => {
      const questions = getQuestionList(messageId);
      const state = questionDrafts[messageId] || {};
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
      renderMessages();
    };
    const setQuestionOther = (messageId, qIndex, value) => {
      const qState = ensureQuestionState(messageId, qIndex);
      qState.other = String(value || "");
    };
    const submitQuestions = async (messageId) => {
      const session = activeSession();
      if (!ready || disposed || checkpointBusy || rewindInFlight || !session || activeRuns.has(session.id)) return;
      const message = session.messages.find((item) => item.id === messageId);
      const questions = getQuestionList(messageId);
      if (!message || message !== session.messages.at(-1) || message.status === "running" || !questions.length) return;
      const state = questionDrafts[messageId] || {};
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
      const savedDraft = questionDrafts[messageId];
      const answerText = lines.join("\n");
      const hasNative = Array.isArray(message.questions) && message.questions.length > 0;
      if (session.provider === "antigravity" && hasNative) {
        const ctx = resolveWorkspaceContext(api);
        const scope = scopeOf(ctx);
        const cfg = { ...settings.providers.antigravity };
        const write = writable("antigravity", cfg);
        const userMsg = [...session.messages].reverse().find((item) => item.role === "user");
        const binding = JSON.stringify(["antigravity", cfg, scope]);
        const revision = ++sendRevision;
        const draftSignature = JSON.stringify(state);
        const valid = () => !disposed && revision === sendRevision && session === activeSession()
          && session.provider === "antigravity" && scopeOf(resolveWorkspaceContext(api)) === scope
          && JSON.stringify(cfg) === JSON.stringify(settings.providers.antigravity)
          && message === session.messages.at(-1) && Boolean(message.questions?.length)
          && !activeRuns.has(session.id)
          && JSON.stringify(questionDrafts[messageId] || {}) === draftSignature;
        checkpointBusy = true;
        updateComposerState();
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
            if (!await persistSessions() || !valid()) {
              userMsg.checkpoint = previousStatus;
              await persistSessions();
              return;
            }
            try { validateRunDocument(ctx); }
            catch (error) {
              userMsg.checkpoint = previousStatus;
              await persistSessions();
              throw error;
            }
          }
          delete questionDrafts[messageId];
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
          const oldTw = streamTypewriters.get(message.id);
          if (oldTw) {
            if (oldTw.raf != null) cancelAnimationFrame(oldTw.raf);
            oldTw.done = true;
            streamTypewriters.delete(message.id);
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
          activeRuns.set(session.id, run);
          session.updatedAt = Date.now();
          persistSessions();
          queueRender();
          const buildReplayPrompt = () => buildChatPromptWithMeta(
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
          if (!disposed) api.notify(errorMessage(error));
        } finally {
          checkpointBusy = false;
          if (!disposed) { updateComposerState(); queueRender(); }
        }
        return;
      }
      delete questionDrafts[messageId];
      message.questionAnswers = answers;
      persistSessions();
      void handleSend(answerText).then((started) => {
        if (started || disposed) return;
        if (message.questionAnswers === answers) delete message.questionAnswers;
        if (savedDraft) questionDrafts[messageId] = savedDraft;
        persistSessions();
        queueRender();
      });
    };

    const resolveSnapshotForPath = async (requestedPath) => {
      let snapshot = null;
      try { snapshot = api.editor.getSnapshot(); } catch {}
      if (!requestedPath) return snapshot;
      if (!api.workspace || typeof api.workspace.openFile !== "function") return null;
      let fullPath = requestedPath;
      if (!/^(?:[a-z]:\/|\/)/.test(normalizedPath(requestedPath))) {
        const relative = requestedPath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
        if (relative.split("/").some((part) => !part || part === "..")) return null;
        const tabs = api.workspace.getOpenTabs?.() || [];
        const matching = [...new Map(tabs.filter((tab) => matchesDocPath(tab?.path, relative))
          .map((tab) => [normalizedPath(tab.path), tab.path])).values()];
        if (matching.length > 1) return null;
        if (matching.length === 1) {
          fullPath = matching[0];
        } else {
          const folders = api.workspace.getFolders?.() || [];
          if (folders.length !== 1) return null;
          const sep = folders[0].includes("\\") ? "\\" : "/";
          fullPath = `${folders[0].replace(/[\\/]+$/, "")}${sep}${relative.replaceAll("/", sep)}`;
        }
      }
      if (snapshot && matchesDocPath(snapshot.path, fullPath)) return snapshot;
      try {
        await api.workspace.openFile(fullPath);
      } catch {
        return null;
      }
      for (let i = 0; i < 40 && !disposed; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        try { snapshot = api.editor.getSnapshot(); } catch {}
        if (snapshot && matchesDocPath(snapshot.path, fullPath)) return snapshot;
      }
      return null;
    };

    let applyAttempt = 0;
    const applyExampleToEditor = async (messageId, btnEl, rawText, replaceLines, original) => {
      const session = activeSession();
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
      const snapshot = await resolveSnapshotForPath(targetPath);
      if (disposed || attempt !== applyAttempt || activeSession() !== session || folders() !== initialFolders) return;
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
              if (!acceptedExamplesByMessage.has(messageId)) acceptedExamplesByMessage.set(messageId, new Set());
              acceptedExamplesByMessage.get(messageId).add(exampleKey);
            }
            if (btnEl && btnEl.isConnected) {
              btnEl.classList.add("is-applied");
              btnEl.textContent = "已应用";
              setElementTitle(btnEl, "已应用到编辑器");
            } else {
              queueRender();
            }
          }
        },
      });
      if (!res || res.started === false) {
        api.notify((res && res.reason) || "未能打开改写审查");
      }
    };

    bindMessagesDelegation(api, root, {
      getActiveSession: activeSession,
      retryMessage,
      rewindMessage,
      toggleQuestionOption,
      setQuestionOther,
      hasQuestionAnswer,
      submitQuestions,
      respondPermission,
    });
    const refreshMessageTimes = () => {
      messagesEl.querySelectorAll("[data-message-time]").forEach((node) => {
        const timestamp = Number(node.dataset.timestamp);
        const label = formatRelativeTime(timestamp);
        if (label) node.textContent = label;
      });
    };
    const messageTimeTimer = setInterval(refreshMessageTimes, 60_000);
    cleanups.push(() => clearInterval(messageTimeTimer));
    const bindEvent = (name, listener) => {
      try {
        const off = api.on(name, listener);
        if (typeof off === "function") cleanups.push(off);
      } catch {}
    };
    bindEvent("workspace:change", handleWorkspaceChanged);
    bindEvent("workspace:refresh", queueRender);
    bindEvent("tab:change", () => {
      const scope = scopeOf(resolveWorkspaceContext(api));
      if ([...activeRuns.values()].some(run => run.scope !== scope) ||
          [...runtimes.values()].some(runtime => runtime.session.scope !== scope)) handleWorkspaceChanged();
      else queueRender();
    });
    bindEvent("doc:open", queueRender);
    bindEvent("doc:save", queueRender);
    const onDocPointerDown = (event) => {
      if (pendingComposerFocus && !composerBox.contains(event.target)) {
        clearPendingComposerFocus();
      }
      if (!modelMenu.hidden && !modelPicker.contains(event.target)) closeModelMenu();
    };
    const onDocKeyDown = (event) => {
      if (event.key === "Escape" && !modelMenu.hidden) {
        closeModelMenu();
        modelToggleBtn.focus();
      }
    };
    const onWinFocus = () => {
      if (pendingComposerFocus) {
        if (!flushPendingComposerFocus()) scheduleComposerFocusRetry();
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
    const dockHost = root.closest("[data-dock-host]");
    const onDockReparent = () => {
      closeFloatingDropdown();
      if (!modelMenu.hidden) closeModelMenu();
      syncModelMenuListeners();
      syncDocListeners();
      if (pendingComposerFocus) {
        if (!flushPendingComposerFocus()) scheduleComposerFocusRetry();
      }
    };
    syncDocListeners();
    if (dockHost) dockHost.addEventListener("md-dock-reparent", onDockReparent);
    cleanups.push(() => {
      clearPendingComposerFocus();
      closeFloatingDropdown();
      unbindDocListeners();
      if (dockHost) dockHost.removeEventListener("md-dock-reparent", onDockReparent);
    });

    async function init() {
      messagesEl.innerHTML = `<div class="columbia-loading">正在加载 Columbia…</div>`;
      try {
        await Promise.all([sessionWrites, settingsWrites]);
        const [storedSettings, storedSessions] = await Promise.all([
          api.storage.get("settings"),
          api.storage.get("sessions"),
        ]);
        if (disposed) return;
        if (storedSessions != null && (!Array.isArray(storedSessions) ||
          new Set(storedSessions.map(s => s?.id)).size !== storedSessions.length || storedSessions.some(s =>
          !s || typeof s.id !== "string" || !Array.isArray(s.messages) ||
          new Set(s.messages.map(m => m?.id)).size !== s.messages.length ||
          s.messages.some(m => !m || typeof m.id !== "string" || typeof m.content !== "string" || !["assistant", "user"].includes(m.role))))) {
          throw new Error("会话结构异常，已停止写入，请检查存储备份");
        }
        if (storedSettings != null && (Array.isArray(storedSettings) || typeof storedSettings !== "object")) throw new Error("设置格式异常");
        settings = normalizeSettings(storedSettings);
        latestSettings = settings;
        sessions = normalizeSessions(storedSessions);
        if (!sessions.length) createSession({ persist: false });
        activeSessionId = sessions[0].id;
        ready = true;
        renderAll();
        const queuedContexts = pendingChatContexts.splice(0);
        for (const attachment of queuedContexts) addContext(attachment);
        if (queuedContexts.length || pendingFocusAfterMount) {
          pendingFocusAfterMount = false;
          scheduleComposerFocus({ focusWindow: true });
        }
      } catch (error) {
        if (!disposed) {
          messagesEl.innerHTML = `<div class="columbia-msg-error">Columbia 初始化失败：${escapeHtml(errorMessage(error))}</div>`;
        }
      }
    }

    updateComposerState();
    void init();

    return {
      dispose() {
        disposed = true;
        sendRevision++;
        if (workflowElapsedTimer) { clearInterval(workflowElapsedTimer); workflowElapsedTimer = null; }
        closeSuggestions();
        closeFloatingDropdown();
        for (const cleanup of cleanups.splice(0)) {
          try { cleanup(); } catch {}
        }
        for (const runtime of [...runtimes.values()]) {
          disposeRuntime(runtime);
        }
        runtimes.clear();
        for (const run of activeRuns.values()) {
          run.finished = true;
          if (run.handle) void run.handle.kill().catch(() => {});
        }
        activeRuns.clear();
        for (const typewriter of streamTypewriters.values()) {
          if (typewriter.raf != null) cancelAnimationFrame(typewriter.raf);
          typewriter.done = true;
        }
        streamTypewriters.clear();
        for (const tw of thoughtTypewriters.values()) {
          if (tw.raf != null) cancelAnimationFrame(tw.raf);
          tw.done = true;
        }
        thoughtTypewriters.clear();
        for (const job of titleJobs.values()) {
          job.cancelled = true;
          try { if (job.cancel) job.cancel(); } catch {}
        }
        titleJobs.clear();
        container.innerHTML = "";
      },
      addContext,
      focusComposer() {
        scheduleComposerFocus({ focusWindow: true });
      },
      getActiveSession: activeSession,
      rewindMessage,
    };
  }

  let unloaded = false;
  let pendingFocusAfterMount = false;
  exports.activate = function (api) {
    unloaded = false;
    pendingFocusAfterMount = false;
    hostMathRenderer = api && api.ui && typeof api.ui.renderMath === "function"
      ? (expr, displayMode) => api.ui.renderMath(expr, Boolean(displayMode))
      : null;
    let app = null;
    let settingsReady = false;
    let settingsOk = false;
    const loadedSettings = api.storage.get("settings").then(raw => {
      if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) throw new Error("设置格式异常");
      latestSettings = normalizeSettings(raw);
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
        if (app) app.dispose();
        const mounted = createColumbiaApp(api, container);
        app = mounted;
        return () => {
          if (app === mounted) { app.dispose(); app = null; }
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
      else pendingChatContexts.push(payload);
      pendingFocusAfterMount = true;
      api.ui.openWorkspaceTab("assistant");
      if (!unloaded && app?.focusComposer) {
        pendingFocusAfterMount = false;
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
      else pendingChatContexts.push(payload);
      pendingFocusAfterMount = true;
      api.ui.openWorkspaceTab("assistant");
      if (!unloaded && app?.focusComposer) {
        pendingFocusAfterMount = false;
        app.focusComposer();
      }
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
        await settingsWrites;
        if (!unloaded) addSelectionToChat();
      },
      runOnPreviewSelection: async (snapshot) => {
        if (settingsReady) {
          if (settingsOk && !unloaded) addSelectionToChat(snapshot);
          return;
        }
        const scope = scopeOf(resolveWorkspaceContext(api));
        if (!await loadedSettings || unloaded) return;
        await settingsWrites;
        if (!unloaded && scope === scopeOf(resolveWorkspaceContext(api))) addSelectionToChat(snapshot);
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
        await settingsWrites;
        if (!unloaded) addPathToChat(node);
      },
    });
    api.onUnload(() => {
      unloaded = true;
      hostMathRenderer = null;
      for (const cancel of pendingOneShot) cancel();
      if (app) { app.dispose(); app = null; }
    });
  };
})();
