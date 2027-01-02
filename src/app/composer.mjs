import {
  ALLOWED_IMAGE_MIME,
  IMAGE_FILE_EXT_RE,
  MAX_CHAT_CONTEXT_CHARS,
  MAX_CHAT_CONTEXTS,
  MAX_CHAT_FILES,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES,
  MAX_INLINE_FILE_BYTES,
  MAX_INLINE_FILE_CHARS,
  TEXT_FILE_EXT_RE,
} from "../constants.mjs";
import { escapeHtml, getOwnerDoc, getOwnerWin, insertPlainTextInto } from "../dom.mjs";
import { contextRangeText, normalizeChatContexts } from "../session.mjs";
import { providerLabel } from "../settings.mjs";
import { runtimeStore } from "../state.mjs";
import {
  basenameOf,
  errorMessage,
  fileExtLabel,
  formatByteSize,
  normalizedPath,
  skillMentions,
  uid,
} from "../utils.mjs";
import { resolveWorkspaceContext, scopeOf } from "../workspace.mjs";
import { ANTIGRAVITY_BUILTIN_SLASH_COMMANDS } from "./domScaffold.mjs";

export function createComposerController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    root,
    permissionTrigger,
    recentTrigger,
    composerBox,
    composerContextsEl,
    composerImagesEl,
    fileAttachInput,
    attachFileBtn,
    inputEl,
    suggestions,
  } = ctx.dom;

  let lastRenderedContextSessionId = null;
  let choices = [], highlighted = 0, menuRevision = 0, menuToken = null;
  const catalogs = new Map();
  let dragDepth = 0;

  function currentComposerContexts(session = appActions.activeSession()) {
    return session ? appState.composerContexts.get(session.id) || [] : [];
  }

  function currentComposerImages(session = appActions.activeSession()) {
    return session ? appState.composerImages.get(session.id) || [] : [];
  }

  function currentComposerFiles(session = appActions.activeSession()) {
    return session ? appState.composerFiles.get(session.id) || [] : [];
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
    if (appState.disposed || !composerImagesEl) return;
    const session = appActions.activeSession();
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
    const session = appActions.activeSession();
    if (!session) return;
    const existing = appState.composerImages.get(session.id) || [];
    const next = existing.filter((item) => item.id !== imageId);
    if (next.length) appState.composerImages.set(session.id, next);
    else appState.composerImages.delete(session.id);
    renderComposerImages();
    appActions.updateComposerState();
  }

  function removeComposerFile(fileId) {
    const session = appActions.activeSession();
    if (!session) return;
    const existing = appState.composerFiles.get(session.id) || [];
    const next = existing.filter((item) => item.id !== fileId);
    if (next.length) appState.composerFiles.set(session.id, next);
    else appState.composerFiles.delete(session.id);
    renderComposerImages();
    appActions.updateComposerState();
  }

  async function addNativeFilePaths(paths) {
    const session = appActions.ensureSession();
    if (!session) return;
    const list = Array.from(paths || []).map((p) => String(p || "").trim()).filter(Boolean);
    if (!list.length) return;
    for (const filePath of list) {
      if (appState.disposed) return;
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
        const existingImgs = appState.composerImages.get(session.id) || [];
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
          if (appState.disposed || !dataUrl) continue;
          const currentImgs = appState.composerImages.get(session.id) || [];
          if (currentImgs.length >= MAX_CHAT_IMAGES) continue;
          const mimeMatch = dataUrl.match(/^data:([^;]+);/i);
          appState.composerImages.set(session.id, [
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
      const existingFiles = appState.composerFiles.get(session.id) || [];
      if (existingFiles.some((item) => item.path && item.path.toLowerCase() === filePath.toLowerCase())) continue;
      if (existingFiles.length >= MAX_CHAT_FILES) {
        api.notify(`每条消息最多添加 ${MAX_CHAT_FILES} 个文件`);
        break;
      }
      appState.composerFiles.set(session.id, [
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
    appActions.updateComposerState();
    scheduleComposerFocus();
  }

  function addBrowserFiles(fileList) {
    const session = appActions.ensureSession();
    if (!session) return;
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const nativePaths = [];
    let imgRemaining = MAX_CHAT_IMAGES - (appState.composerImages.get(session.id) || []).length;
    let fileRemaining = MAX_CHAT_FILES - (appState.composerFiles.get(session.id) || []).length;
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
          if (appState.disposed) return;
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          const current = appState.composerImages.get(session.id) || [];
          if (current.length >= MAX_CHAT_IMAGES) return;
          appState.composerImages.set(session.id, [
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
          appActions.updateComposerState();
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
        if (appState.disposed) return;
        const raw = typeof reader.result === "string" ? reader.result : "";
        const current = appState.composerFiles.get(session.id) || [];
        if (current.length >= MAX_CHAT_FILES) return;
        appState.composerFiles.set(session.id, [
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
        appActions.updateComposerState();
      };
      reader.readAsText(file);
    }
    if (nativePaths.length) void addNativeFilePaths(nativePaths);
  }

  function createInlineChipElement(context) {
    const value = normalizeChatContexts([context])[0];
    if (!value) return null;
    const chip = getOwnerDoc(root).createElement("span");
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
    const session = appActions.activeSession();
    if (!session) return;
    const aliveIds = new Set([...inputEl.querySelectorAll(".columbia-inline-chip")].map((el) => el.dataset.contextId));
    const existing = appState.composerContexts.get(session.id) || [];
    if (!existing.length) return;
    const next = existing.filter((item) => aliveIds.has(item.id));
    if (next.length !== existing.length) {
      if (next.length) appState.composerContexts.set(session.id, next);
      else appState.composerContexts.delete(session.id);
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

  function renderComposerContexts() {
    if (appState.disposed) return;
    composerContextsEl.hidden = true;
    composerContextsEl.innerHTML = "";
    composerBox.classList.remove("has-contexts");
    const session = appActions.activeSession();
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
    if (appState.disposed || !appState.ready || !inputEl.isConnected) return false;
    const dockHostNode = inputEl.closest?.("[data-dock-host]");
    if (dockHostNode && (dockHostNode.inert || dockHostNode.classList?.contains("dock-host-inactive"))) return false;
    if (inputEl.closest?.("[inert], [data-dock-inactive-parking]")) return false;
    return true;
  };

  const clearPendingComposerFocus = () => {
    appState.pendingComposerFocus = null;
    if (appState.focusRetryRaf != null) {
      const ownerWin = getOwnerWin(inputEl);
      try { ownerWin.cancelAnimationFrame?.(appState.focusRetryRaf); } catch {}
      appState.focusRetryRaf = null;
    }
  };

  const flushPendingComposerFocus = () => {
    if (!appState.pendingComposerFocus || appState.disposed) return false;
    if (Date.now() > appState.pendingComposerFocus.deadline) {
      clearPendingComposerFocus();
      return false;
    }
    if (!isComposerFocusable()) return false;
    const ownerWin = getOwnerWin(inputEl);
    const ownerDoc = getOwnerDoc(inputEl);
    const isDetached = ownerWin !== window;
    if (appState.pendingComposerFocus.focusWindow && isDetached) {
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
    if (!appState.pendingComposerFocus || appState.disposed || appState.focusRetryRaf != null) return;
    const ownerWin = getOwnerWin(inputEl);
    const step = () => {
      appState.focusRetryRaf = null;
      if (!appState.pendingComposerFocus || appState.disposed) return;
      if (flushPendingComposerFocus()) return;
      if (Date.now() <= appState.pendingComposerFocus.deadline) {
        scheduleComposerFocusRetry();
      } else {
        clearPendingComposerFocus();
      }
    };
    if (typeof ownerWin.requestAnimationFrame === "function") {
      appState.focusRetryRaf = ownerWin.requestAnimationFrame(step);
    } else {
      ownerWin.setTimeout(step, 16);
    }
  };

  function scheduleComposerFocus(options = {}) {
    appActions.syncDocListeners();
    appState.pendingComposerFocus = {
      focusWindow: Boolean(options && options.focusWindow),
      deadline: Date.now() + 1500,
    };
    if (!flushPendingComposerFocus()) {
      scheduleComposerFocusRetry();
    }
  }

  function addContext(attachment) {
    if (appState.disposed) return false;
    if (appState.ready && (appState.checkpointBusy || appState.rewindInFlight)) {
      api.notify("正在发送或撤回消息，请稍候再添加选区");
      return false;
    }
    if (!appState.ready) {
      runtimeStore.pendingChatContexts.push(attachment);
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
    let session = appActions.ensureSession();
    if (!session) {
      api.notify(appActions.isTutorMode() ? "请先进入学习项目并选择学习路径" : "请先打开工作区");
      return false;
    }
    let switched = false;
    if (appActions.isTutorMode() && session.scope && session.scope !== scope) {
      api.notify("请回到学习项目所属的工作区后再添加内容");
      return false;
    }
    if (!appActions.isTutorMode() && session.messages.length && session.scope && session.scope !== scope) {
      session = appActions.createSession({ provider: session.provider });
      switched = true;
    }
    const existing = appState.composerContexts.get(session.id) || [];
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
      appState.composerContexts.set(session.id, next);
      if (context.chars > context.text.length) api.notify(`选区较长，已附加前 ${MAX_CHAT_CONTEXT_CHARS} 字符`);
      else if (switched) api.notify("已为当前工作区开启新会话并添加选区");
    }
    closeSuggestions();
    if (switched) appActions.renderAll();
    else renderComposerContexts();
    appActions.updateComposerState();
    scheduleComposerFocus();
    return true;
  }

  function removeContext(id) {
    const session = appActions.activeSession();
    if (!session || !id) return;
    const existing = appState.composerContexts.get(session.id) || [];
    const next = existing.filter((item) => item.id !== id);
    if (next.length) appState.composerContexts.set(session.id, next);
    else appState.composerContexts.delete(session.id);
    renderComposerContexts();
    appActions.updateComposerState();
    scheduleComposerFocus();
  }

  function localCommands(provider) {
    let commands = [
      ["help", "显示命令与技能"], ["skills", "浏览可用技能"], ["status", "查看提供方、权限和工作目录"],
      ["new", "开启新会话"], ["stop", "停止当前任务"], ["resume", "打开近期会话"], ["permissions", "选择本次后端权限"],
      ["settings", "打开 Columbia 设置"],
      ["model", "选择模型"],
    ];
    if (appActions.isTutorMode()) {
      commands = commands.filter(([name]) => !["new", "resume", "permissions"].includes(name));
    }
    if (provider === "codex" && !appActions.isTutorMode()) commands.push(["review", "Codex 原生只读审查 · 未提交的更改"]);
    return commands.map(([name, description]) => ({ name, description, source: name === "review" ? "Codex CLI" : "Columbia", kind: "local" }));
  }

  async function listCommands(provider, ctx) {
    const key = provider + ":" + scopeOf(ctx);
    const cached = catalogs.get(key);
    if (cached && Date.now() - cached.time < 5000) return cached.entries;
    if (provider === "antigravity" && appState.acpCommands.length) {
      catalogs.set(key, { entries: appState.acpCommands, time: Date.now() });
      return appState.acpCommands;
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
    appActions.updateComposerState();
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
    if (!appState.ready || appState.disposed) return;
    const caret = getCaretTextInfo();
    if (!caret) return;
    const { node, offset: to, before, after } = caret;
    const token = before.match(/(?:^|\s)([$/])([\p{L}\p{N}_.-]*)$/u);
    if (!token ||
        (token[1] === "/" && after[0] === "/") ||
        (token[1] === "$" && after[0] === "$")) return;
    const provider = appActions.currentProvider(), ctx = resolveWorkspaceContext(api), revision = menuRevision;
    const marker = token[1], query = token[2].toLowerCase();
    const from = to - token[2].length - 1;
    const atStart = isCaretAtComposerStart(node, from);
    const usedSlashes = marker === "/" ? existingSlashNamesOutside(node, from, to) : new Set();
    let entries = [];
    try { entries = await listCommands(provider, ctx); }
    catch (error) { if (revision === menuRevision) api.notify("无法读取技能目录：" + errorMessage(error)); }
    if (revision !== menuRevision || provider !== appActions.currentProvider() || appState.disposed || scopeOf(ctx) !== scopeOf(resolveWorkspaceContext(api))) return;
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
    if (appActions.isTutorMode() && firstName && ["new", "resume", "permissions", "review"].includes(firstName)) {
      throw new Error(firstName === "permissions"
        ? "学习模式始终使用只读配置，不能在这里更改权限"
        : "学习模式请在路径中选择节点，不能新建或切换通用会话");
    }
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
        if (appActions.activeSession()?.messages.length) {
          appActions.createSession({ provider });
          appActions.renderAll();
        }
        inputEl.focus();
      } else if (matchedLocal.name === "model") appActions.openModelMenu();
      else if (matchedLocal.name === "resume") {
        if (recentTrigger.disabled) api.notify("暂无近期会话");
        else recentTrigger.click();
      } else if (matchedLocal.name === "permissions") permissionTrigger.click();
      else if (matchedLocal.name === "settings") api.ui.openSettings("settings");
      else if (matchedLocal.name === "status") {
        const cfg = appState.settings.providers[provider];
        api.notify([
          providerLabel(provider),
          cfg.model,
          appActions.isTutorMode() ? "只读" : (cfg.permission || cfg.mode),
          ctx.cwd || "未打开目录",
        ].filter(Boolean).join(" · "));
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
    if (appState.disposed || scopeOf(ctx) !== scopeOf(resolveWorkspaceContext(api))) return null;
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
      appActions.updateComposerState();
      return true;
    }
    return false;
  }

  const hasFileDrag = (event) => {
    const types = event.dataTransfer?.types ? Array.from(event.dataTransfer.types) : [];
    return types.includes("Files");
  };

  function bindComposerEvents() {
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
      appActions.updateComposerState();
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
    composerBox.addEventListener("md-native-file-drop", (event) => {
      const paths = event.detail?.paths;
      if (!Array.isArray(paths) || !paths.length) return;
      event.preventDefault();
      void addNativeFilePaths(paths);
    });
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
        appActions.handleSend();
      }
    });
    inputEl.addEventListener("input", appActions.updateComposerState);
    inputEl.addEventListener("focus", appActions.renderContext);
    root.addEventListener("pointerdown", appActions.renderContext, true);
  }

  return {
    currentComposerContexts,
    currentComposerImages,
    currentComposerFiles,
    openImageLightbox,
    fileChipHtml,
    renderComposerImages,
    removeComposerImage,
    removeComposerFile,
    addNativeFilePaths,
    addBrowserFiles,
    createInlineChipElement,
    getComposerText,
    syncComposerEmpty,
    placeCaretAtEnd,
    setComposerText,
    clearComposer,
    syncContextsFromDom,
    insertInlineChip,
    renderComposerContexts,
    isComposerFocusable,
    clearPendingComposerFocus,
    flushPendingComposerFocus,
    scheduleComposerFocusRetry,
    scheduleComposerFocus,
    addContext,
    removeContext,
    localCommands,
    listCommands,
    closeSuggestions,
    highlight,
    getCaretTextInfo,
    pickCommand,
    isCaretAtComposerStart,
    existingSlashNamesOutside,
    suggest,
    commandKey,
    extractInlineSlashCandidates,
    stripMatchedInlineSlashes,
    prepareCommand,
    handleInlineChipDeletion,
    hasFileDrag,
    bindComposerEvents,
  };
}
