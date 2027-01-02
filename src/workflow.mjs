import { WORKFLOW_DETAIL_MAX_LEN, WORKFLOW_MAX_STEPS } from "./constants.mjs";
import { escapeHtml } from "./dom.mjs";
import { summarize, uid } from "./utils.mjs";

export function clipWorkflowText(value, maxLen = WORKFLOW_DETAIL_MAX_LEN) {
  if (value == null) return "";
  const text = typeof value === "string" ? value : summarize(value, maxLen);
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function formatWorkflowDuration(ms, compact = false) {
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

export function normalizeWorkflowPlan(raw) {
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

export function normalizePersistedWorkflowSteps(raw) {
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

export function workflowToolKind(tool) {
  if (tool.kind === "edit" || tool.kind === "execute" || tool.kind === "read" || tool.kind === "search") return tool.kind;
  const name = String(tool.name || "").toLowerCase();
  if (["执行命令", "shell", "bash", "run_command", "terminal", "execute_command", "command_execution"].includes(name)) return "execute";
  if (["修改文件", "edit", "write_file", "edit_file", "apply_patch", "replace_file_content", "multi_replace_file_content", "file_change"].includes(name)) return "edit";
  if (["读取文件", "read", "read_file", "view_file", "view_file_outline", "list_dir", "list_files", "find_by_name", "stat"].includes(name)) return "read";
  if (["网络搜索", "搜索", "search", "grep", "grep_search", "find", "web_search", "search_web", "locate"].includes(name)) return "search";
  return "other";
}

export function normalizeWorkflowSteps(message) {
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

export function workflowToolLabel(kind, status, name) {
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

export function workflowShortPath(p) {
  const s = String(p || "");
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts.at(-1) : s;
}

export function renderWorkflowPlanHtml(plan) {
  const entries = plan && Array.isArray(plan.entries) ? plan.entries : [];
  if (!entries.length) return "";
  const doneCount = entries.filter((e) => e.status === "completed").length;
  const rows = entries.map((entry) => {
    const icon = entry.status === "completed" ? "✓" : entry.status === "in_progress" ? "●" : "○";
    return `<li class="columbia-wf-plan-item is-${entry.status}"><span class="columbia-wf-plan-glyph" aria-hidden="true">${icon}</span><span class="columbia-wf-plan-text">${escapeHtml(entry.content)}</span></li>`;
  }).join("");
  return `<div class="columbia-wf-plan"><div class="columbia-wf-plan-head"><span>计划</span><span class="columbia-wf-plan-count">${doneCount}/${entries.length}</span></div><ul class="columbia-wf-plan-list">${rows}</ul></div>`;
}

export function renderWorkflowToolRow(tool, running, openItems, isChild = false) {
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

export function renderWorkflowHtml(message, opts = {}) {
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
