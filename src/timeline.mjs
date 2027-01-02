import { stripAcpQuestionEcho } from "./acp.mjs";
import { extractColumbiaApplyRequests } from "./apply.mjs";
import {
  ICON_CHECK,
  TIMELINE_MAX_BLOCKS,
  WORKFLOW_DETAIL_MAX_LEN,
  WORKFLOW_MAX_STEPS,
  WORKFLOW_MAX_TOOL_EVENTS,
} from "./constants.mjs";
import { escapeHtml } from "./dom.mjs";
import { extractColumbiaQuestions, normalizeQuestionAnswers, normalizeQuestionItem, renderQuestionCardsHtml } from "./questions.mjs";
import { uid } from "./utils.mjs";
import {
  clipWorkflowText,
  formatWorkflowDuration,
  normalizePersistedWorkflowSteps,
  renderWorkflowPlanHtml,
  renderWorkflowToolRow,
  workflowShortPath,
  workflowToolKind,
  workflowToolLabel,
} from "./workflow.mjs";

export function addOrUpdateTool(assistant, key, patch, options = {}) {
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

export function appendWorkflowThought(assistant, text, groupId = "") {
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

export function finishWorkflowThoughts(assistant, now = Date.now()) {
  if (!assistant || !Array.isArray(assistant.workflowSteps)) return;
  for (const step of assistant.workflowSteps) {
    if (step.type === "thought" && step.startedAt && !step.durationMs) {
      step.durationMs = Math.max(100, now - step.startedAt);
    }
  }
}

function ensureTimelineBlocks(assistant) {
  if (!Array.isArray(assistant.timelineBlocks)) assistant.timelineBlocks = [];
  return assistant.timelineBlocks;
}

export function sealTimelineOpenBlocks(assistant, now = Date.now(), options = {}) {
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

export function appendTimelineWaitingThought(assistant, now = Date.now()) {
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

export function appendTimelineText(assistant, delta, mode = "delta", now = Date.now()) {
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

export function appendTimelineQuestion(assistant, questions, answers, toolCallIds = [], now = Date.now()) {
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

export function normalizeTimelineBlocks(raw) {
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

export function renderTimelineBlocksHtml(message, opts = {}) {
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
