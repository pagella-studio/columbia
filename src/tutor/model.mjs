import { escapeHtml } from "../dom.mjs";
import { hashTextFingerprint, normalizedPath } from "../utils.mjs";
import { scopeOf } from "../workspace.mjs";

export function normalizeTutorSessionMeta(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (!projectId || !["onboarding", "node", "branch"].includes(raw.role)) return undefined;
  if (raw.role === "node" || raw.role === "branch") {
    const nodeId = typeof raw.nodeId === "string" ? raw.nodeId.trim() : "";
    if (!nodeId) return undefined;
    return { projectId, role: raw.role, nodeId };
  }
  return { projectId, role: "onboarding" };
}

export function normalizeTutorSourceDocId(raw) {
  return typeof raw === "string" ? raw.trim().slice(0, 200) : "";
}

export function normalizeTutorChatPanelRect(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { x, y, width, height } = raw;
  if (![x, y, width, height].every((value) => typeof value === "number" && Number.isFinite(value))) return undefined;
  if (!(width > 0) || !(height > 0)) return undefined;
  return { x, y, width, height };
}

export function normalizeTutorNodePositions(raw, validIds = null) {
  const result = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  const ids = validIds instanceof Set ? validIds : null;
  for (const [id, position] of Object.entries(raw)) {
    if (!id || (ids && !ids.has(id))) continue;
    if (!position || typeof position !== "object" || Array.isArray(position)) continue;
    const { x, y } = position;
    if (typeof x !== "number" || !Number.isFinite(x)) continue;
    if (typeof y !== "number" || !Number.isFinite(y)) continue;
    result[id] = { x, y };
  }
  return result;
}

export function normalizeTutorBranchGroupId(raw) {
  return typeof raw === "string" ? raw.trim().slice(0, 200) : "";
}

export function deriveTutorBranchGroupId(nodeId) {
  const match = /^node-br-(.+)-(\d+)$/.exec(String(nodeId ?? ""));
  return match ? `branch-${match[1]}`.slice(0, 200) : "";
}

export function tutorNodeBranchGroupId(node) {
  if (node && typeof node === "object"
      && Object.prototype.hasOwnProperty.call(node, "branchGroupId")) {
    const raw = node.branchGroupId;
    if (raw === null || typeof raw === "string") return normalizeTutorBranchGroupId(raw);
  }
  return deriveTutorBranchGroupId(node?.id);
}

export function tutorLocateNodeId(project, activeSession) {
  const nodes = Array.isArray(project?.nodes) ? project.nodes : [];
  const meta = normalizeTutorSessionMeta(activeSession?.tutor);
  if (meta && meta.projectId === project?.id && meta.role === "node"
      && nodes.some((node) => node.id === meta.nodeId)) {
    return meta.nodeId;
  }
  const activeId = typeof project?.activeNodeId === "string" ? project.activeNodeId : "";
  return activeId && nodes.some((node) => node.id === activeId) ? activeId : "";
}

export function tutorSourceRefSelection(docText, lineNumber, refText) {
  const text = String(docText ?? "");
  const ref = String(refText ?? "").trim();
  const lineNo = Math.trunc(Number(lineNumber));
  if (!ref || !Number.isFinite(lineNo) || lineNo < 1) return null;
  const spans = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char !== "\n" && char !== "\r") continue;
    spans.push({ from: start, to: index });
    if (char === "\r" && text[index + 1] === "\n") index++;
    start = index + 1;
  }
  spans.push({ from: start, to: text.length });
  if (lineNo > spans.length) return null;
  const span = spans[lineNo - 1];
  const lineText = text.slice(span.from, span.to);
  const inLine = lineText.indexOf(ref);
  if (inLine >= 0) {
    return { from: span.from + inLine, to: span.from + inLine + ref.length };
  }
  if (/[\r\n]/.test(ref)) {
    const across = text.indexOf(ref, span.from);
    if (across >= 0 && across <= span.to) return { from: across, to: across + ref.length };
  }
  let from = span.from;
  let to = span.to;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return { from, to };
}

export function normalizeTutorBranchGroupRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const name = typeof raw.name === "string"
    ? raw.name.replace(/\s+/g, " ").trim()
    : "";
  if (!name || Array.from(name).length > 120) return undefined;
  const { x, y, width, height } = raw;
  if (![x, y, width, height].every((value) => typeof value === "number" && Number.isFinite(value))) return undefined;
  if (!(width > 0) || !(height > 0)) return undefined;
  const orientation = raw.orientation === "vertical"
    ? "vertical"
    : (raw.orientation === "horizontal" ? "horizontal" : undefined);
  return {
    name,
    kind: raw.kind === "group" ? "group" : "branch",
    ...(orientation ? { orientation } : {}),
    x,
    y,
    width,
    height,
  };
}

export function tutorSnapshotIdentity(ctx, snapshot) {
  const path = String(snapshot?.path || "");
  const isVirtual = Boolean(snapshot?.isVirtual || !path.trim());
  const sourceText = String(snapshot?.markdown ?? "");
  return {
    scope: scopeOf(ctx),
    isVirtual,
    path: isVirtual ? "" : path,
    docId: normalizeTutorSourceDocId(snapshot?.docId),
    hash: hashTextFingerprint(sourceText),
  };
}

export function tutorProjectMatchesSnapshot(project, ctx, snapshot) {
  if (!project || !ctx) return false;
  const current = tutorSnapshotIdentity(ctx, snapshot);
  if (project.scope !== current.scope || project.sourceHash !== current.hash) return false;
  if (current.isVirtual) {
    return Boolean(current.docId) && normalizeTutorSourceDocId(project.sourceDocId) === current.docId;
  }
  return normalizedPath(project.sourcePath) === normalizedPath(current.path);
}

export function tutorIndexEntryMatchesSnapshot(entry, ctx, snapshot) {
  if (!entry || !ctx) return false;
  const current = tutorSnapshotIdentity(ctx, snapshot);
  if (entry.scope !== current.scope) return false;
  if (current.isVirtual) {
    return Boolean(current.docId) && normalizeTutorSourceDocId(entry.sourceDocId) === current.docId;
  }
  return normalizedPath(entry.sourcePath) === normalizedPath(current.path);
}

export function tutorRuntimeConfig(provider, cfg) {
  const base = cfg && typeof cfg === "object" ? { ...cfg } : {};
  if (provider === "antigravity") return { ...base, mode: "plan", sandbox: true };
  if (provider === "codex") return { ...base, permission: "read-only" };
  if (provider === "deepseek") return { ...base, permission: "read-only", approval: "never" };
  return base;
}

export function tutorPrimaryParentId(node, nodes) {
  const ids = new Set();
  for (const item of Array.isArray(nodes) ? nodes : []) {
    if (!item || typeof item !== "object") continue;
    const value = item.id ?? item.key;
    if (value !== undefined && value !== null && String(value)) ids.add(String(value));
  }
  const ownValue = node?.id ?? node?.key;
  const ownId = ownValue === undefined || ownValue === null ? "" : String(ownValue);
  const raw = Array.isArray(node?.prerequisiteIds)
    ? node.prerequisiteIds
    : (Array.isArray(node?.prerequisites) ? node.prerequisites : []);
  for (const value of raw) {
    if (value === undefined || value === null) continue;
    const id = String(value);
    if (id && id !== ownId && ids.has(id)) return id;
  }
  return "";
}

export function tutorSourceRefsForDisplay(sourceText, sourceRefs) {
  const text = String(sourceText ?? "");
  const refs = Array.isArray(sourceRefs) ? sourceRefs : [];
  const result = [];
  for (const raw of refs) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let index = -1;
    for (const candidate of [raw, trimmed]) {
      if (!candidate) continue;
      const found = text.indexOf(candidate);
      if (found >= 0) {
        index = found;
        break;
      }
    }
    result.push({
      ref: trimmed,
      line: index >= 0 ? text.slice(0, index).split("\n").length : null,
    });
  }
  return result;
}

export function renderTutorNodeSourceHtml(node, sourceText) {
  const refs = tutorSourceRefsForDisplay(sourceText, node?.sourceRefs);
  if (!refs.length) return "";
  return `<span class="columbia-tutor-node-sources">${refs.map((item) => `<span class="columbia-tutor-node-source" data-md-tooltip-ignore="true" data-tutor-source="${escapeHtml(item.ref)}" data-tutor-source-line="${item.line || ""}">
    <span class="columbia-tutor-node-source-tag">原文</span>
    <span class="columbia-tutor-node-source-ref">${escapeHtml(item.ref)}</span>
    ${item.line ? `<span class="columbia-tutor-node-source-line">L${item.line}</span>` : ""}
  </span>`).join("")}</span>`;
}

export function normalizeTutorIndex(raw) {
  const empty = () => ({ schemaVersion: 1, mode: "agent", projects: [] });
  if (raw == null) return { valid: true, value: empty(), warnings: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schemaVersion !== 1 ||
      (raw.mode !== "agent" && raw.mode !== "tutor") || !Array.isArray(raw.projects)) {
    return { valid: false, value: empty(), warnings: ["学习索引格式无效，已忽略"] };
  }
  const projects = [];
  const seen = new Set();
  let ignored = 0;
  for (const entry of raw.projects) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        typeof entry.id !== "string" || !entry.id.trim() || seen.has(entry.id.trim()) ||
        typeof entry.scope !== "string" || typeof entry.sourcePath !== "string" ||
        typeof entry.sourceName !== "string" || !entry.sourceName.trim() ||
        (entry.sourceDocId !== undefined && typeof entry.sourceDocId !== "string") ||
        !Number.isFinite(Number(entry.updatedAt)) || Number(entry.updatedAt) <= 0) {
      ignored += 1;
      continue;
    }
    const id = entry.id.trim();
    seen.add(id);
    projects.push({
      id,
      title: typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : entry.sourceName.trim(),
      scope: entry.scope,
      sourcePath: entry.sourcePath,
      sourceDocId: normalizeTutorSourceDocId(entry.sourceDocId),
      sourceName: entry.sourceName.trim(),
      updatedAt: Number(entry.updatedAt),
    });
  }
  return {
    valid: true,
    value: { schemaVersion: 1, mode: raw.mode, projects },
    warnings: ignored > 0 ? [`已忽略 ${ignored} 个格式异常的学习项目索引`] : [],
  };
}
