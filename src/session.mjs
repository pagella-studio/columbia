import { findTextRangeInDoc, normalizeApplyDocument } from "./apply.mjs";
import {
  ALLOWED_IMAGE_MIME,
  MAX_CHAT_CONTEXT_CHARS,
  MAX_CHAT_CONTEXTS,
  MAX_CHAT_FILES,
  MAX_CHAT_IMAGES,
  MAX_INLINE_FILE_CHARS,
  PROVIDERS,
  WORKFLOW_MAX_TOOL_EVENTS,
} from "./constants.mjs";
import { escapeHtml } from "./dom.mjs";
import { normalizeQuestionAnswers, normalizeQuestionItem, normalizeQuestionRounds } from "./questions.mjs";
import { normalizeTimelineBlocks } from "./timeline.mjs";
import { normalizeTutorSessionMeta } from "./tutor/model.mjs";
import { normalizeContextUsage } from "./usage.mjs";
import { basenameOf, clipText, fileExtLabel, uid } from "./utils.mjs";
import { normalizePersistedWorkflowSteps, normalizeWorkflowPlan } from "./workflow.mjs";

function contextLineAt(text, offset) {
  const value = String(text || "");
  const limit = Math.max(0, Math.min(value.length, Math.round(Number(offset) || 0)));
  let line = 1;
  for (let index = 0; index < limit; index++) {
    if (value.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

export function contextRangeText(context, short = false) {
  const start = Math.max(1, Math.round(Number(context?.startLine) || 1));
  const end = Math.max(start, Math.round(Number(context?.endLine) || start));
  if (short) return start === end ? `:${start}` : `:${start}–${end}`;
  return start === end ? `第 ${start} 行` : `第 ${start}–${end} 行`;
}

export function normalizeChatContexts(raw) {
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

export function buildChatContextAttachment(snapshot) {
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

export function contextChipHtml(context, removable = false) {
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

export function normalizeChatImages(raw) {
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

export function normalizeChatFiles(raw) {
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

export function buildAcpPromptBlocks(text, images) {
  const blocks = [{ type: "text", text: String(text || "") }];
  for (const img of normalizeChatImages(images)) {
    const match = img.dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
    if (match) {
      blocks.push({ type: "image", mimeType: match[1] || img.mimeType, data: match[2] });
    }
  }
  return blocks;
}

export function normalizeSessions(raw) {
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
    const tutor = normalizeTutorSessionMeta(item.tutor);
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
      ...(tutor ? { tutor } : {}),
      createdAt: item.createdAt || Date.now(),
      updatedAt: item.updatedAt || item.createdAt || Date.now(),
    });
  }
  return result;
}

export function fallbackSessionTitle(text) {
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

export function sanitizeGeneratedTitle(raw) {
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

export function buildTitlePrompt(content, options = {}) {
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

export function welcomeGreeting(workspaceLabel) {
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
