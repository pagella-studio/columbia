import { TUTOR_MAX_NODES } from "../constants.mjs";
import { layoutTutorGraph } from "./layout.mjs";
import {
  deriveTutorBranchGroupId,
  normalizeTutorBranchGroupId,
  normalizeTutorBranchGroupRecord,
  normalizeTutorChatPanelRect,
  normalizeTutorNodePositions,
  normalizeTutorSourceDocId,
} from "./model.mjs";
import { hashTextFingerprint, uid } from "../utils.mjs";

function tutorTextError(value, label, max, required = true) {
  if (typeof value !== "string") return `${label}必须是字符串`;
  if (required && !value.trim()) return `${label}不能为空`;
  if (value.length > max) return `${label}过长（最多 ${max} 字符）`;
  return "";
}

function validateTutorPlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "学习路径必须是 JSON 对象" };
  }
  const titleError = tutorTextError(raw.title, "方案标题", 120);
  if (titleError) return { ok: false, error: titleError };
  const summaryError = tutorTextError(raw.summary, "方案说明", 3000);
  if (summaryError) return { ok: false, error: summaryError };
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    return { ok: false, error: "学习路径至少需要一个节点" };
  }
  if (raw.nodes.length > TUTOR_MAX_NODES) {
    return { ok: false, error: `学习路径最多允许 ${TUTOR_MAX_NODES} 个节点` };
  }
  const nodes = [];
  const keys = new Set();
  for (let index = 0; index < raw.nodes.length; index++) {
    const item = raw.nodes[index];
    const label = `节点 ${index + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `${label}格式无效` };
    }
    const keyError = tutorTextError(item.key, `${label} key`, 64);
    if (keyError) return { ok: false, error: keyError };
    const key = item.key.trim();
    if (keys.has(key)) return { ok: false, error: `节点 key 重复：${key}` };
    keys.add(key);
    const titleIssue = tutorTextError(item.title, `${label}标题`, 120);
    if (titleIssue) return { ok: false, error: titleIssue };
    const goalIssue = tutorTextError(item.goal, `${label}目标`, 600);
    if (goalIssue) return { ok: false, error: goalIssue };
    const summaryIssue = tutorTextError(item.summary, `${label}说明`, 1200, false);
    if (summaryIssue) return { ok: false, error: summaryIssue };
    const sourceRefsRaw = item.sourceRefs === undefined ? [] : item.sourceRefs;
    if (!Array.isArray(sourceRefsRaw)) return { ok: false, error: `${label} sourceRefs 必须是数组` };
    if (sourceRefsRaw.length > 8) return { ok: false, error: `${label} sourceRefs 最多 8 项` };
    const sourceRefs = [];
    for (const rawRef of sourceRefsRaw) {
      const refIssue = tutorTextError(rawRef, `${label}原文引用`, 300);
      if (refIssue) return { ok: false, error: refIssue };
      sourceRefs.push(rawRef.trim());
    }
    const prerequisitesRaw = item.prerequisites === undefined ? [] : item.prerequisites;
    if (!Array.isArray(prerequisitesRaw)) return { ok: false, error: `${label} prerequisites 必须是数组` };
    const prerequisites = [];
    const seenPrerequisites = new Set();
    for (const rawPrerequisite of prerequisitesRaw) {
      const prerequisiteIssue = tutorTextError(rawPrerequisite, `${label}先修 key`, 64);
      if (prerequisiteIssue) return { ok: false, error: prerequisiteIssue };
      const prerequisite = rawPrerequisite.trim();
      if (!seenPrerequisites.has(prerequisite)) {
        seenPrerequisites.add(prerequisite);
        prerequisites.push(prerequisite);
      }
    }
    nodes.push({
      key,
      title: item.title.trim(),
      goal: item.goal.trim(),
      summary: item.summary.trim(),
      sourceRefs,
      prerequisites,
    });
  }
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  for (const node of nodes) {
    for (const prerequisite of node.prerequisites) {
      if (!byKey.has(prerequisite)) {
        return { ok: false, error: `节点 ${node.key} 的先修节点不存在：${prerequisite}` };
      }
    }
  }
  const state = new Map();
  const visit = (key) => {
    const current = state.get(key) || 0;
    if (current === 1) return true;
    if (current === 2) return false;
    state.set(key, 1);
    for (const prerequisite of byKey.get(key).prerequisites) {
      if (visit(prerequisite)) return true;
    }
    state.set(key, 2);
    return false;
  };
  for (const node of nodes) {
    if (visit(node.key)) return { ok: false, error: "先修关系存在循环" };
  }
  return {
    ok: true,
    plan: {
      title: raw.title.trim(),
      summary: raw.summary.trim(),
      nodes,
    },
  };
}

function parseTutorPlanProposal(raw) {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw.trim());
    } catch {
      return { ok: false, error: "方案 JSON 无法解析" };
    }
  }
  return validateTutorPlan(value);
}

function scanTutorPlanFences(source) {
  const text = String(source ?? "");
  const lines = text.split(/\r?\n/);
  const ranges = [];
  const plans = [];
  let regularFence = null;
  let plan = null;
  let offset = 0;
  for (const line of lines) {
    const lineStart = offset;
    const lineEnd = lineStart + line.length;
    let next = lineEnd;
    if (text.startsWith("\r\n", next)) next += 2;
    else if (text[next] === "\n" || text[next] === "\r") next += 1;
    offset = next;
    if (plan) {
      const close = line.match(/^ {0,3}(`{3,})[ \t]*$/);
      if (close && close[1].length >= plan.length) {
        const range = { start: plan.start, end: next, body: plan.bodyLines.join("\n") };
        ranges.push(range);
        plans.push(range);
        plan = null;
      } else {
        plan.bodyLines.push(line);
      }
      continue;
    }
    if (regularFence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === regularFence.char && close[1].length >= regularFence.length) {
        regularFence = null;
      }
      continue;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/);
    if (!open) continue;
    if (open[1][0] === "`" && open[2].toLowerCase() === "columbia-tutor-plan") {
      plan = { start: lineStart, length: open[1].length, bodyLines: [] };
    } else {
      regularFence = { char: open[1][0], length: open[1].length };
    }
  }
  if (plan) {
    ranges.push({ start: plan.start, end: text.length, body: plan.bodyLines.join("\n") });
  }
  return { ranges, plans, pending: Boolean(plan) };
}

export function stripTutorPlanFences(source) {
  const text = String(source ?? "");
  const scan = scanTutorPlanFences(text);
  if (!scan.ranges.length) return text;
  let out = "";
  let cursor = 0;
  for (const range of scan.ranges) {
    out += text.slice(cursor, range.start);
    cursor = range.end;
  }
  out += text.slice(cursor);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function tutorPlanHash(plan) {
  const canonical = {
    title: plan.title,
    summary: plan.summary,
    nodes: plan.nodes.map((node) => ({
      key: node.key,
      title: node.title,
      goal: node.goal,
      summary: node.summary,
      sourceRefs: node.sourceRefs,
      prerequisites: node.prerequisites,
    })),
  };
  return hashTextFingerprint(JSON.stringify(canonical));
}

export function extractTutorPlanProposal(source) {
  const text = String(source ?? "");
  const scan = scanTutorPlanFences(text);
  const content = stripTutorPlanFences(text);
  if (scan.pending) {
    return { status: "pending", pending: true, proposal: null, hash: "", error: "", content };
  }
  const last = scan.plans.at(-1);
  if (!last) {
    return { status: "none", pending: false, proposal: null, hash: "", error: "", content };
  }
  const parsed = parseTutorPlanProposal(last.body);
  if (!parsed.ok) {
    return { status: "invalid", pending: false, proposal: null, hash: "", error: parsed.error, content };
  }
  return {
    status: "ready",
    pending: false,
    proposal: parsed.plan,
    hash: tutorPlanHash(parsed.plan),
    error: "",
    content,
  };
}

export function appendTutorBranchPlan(project, parentId, plan, options = {}) {
  if (!project || !Array.isArray(project.nodes)) return { ok: false, error: "学习项目不可用" };
  const parent = project.nodes.find((item) => item.id === parentId);
  if (!parent) return { ok: false, error: "父节点不存在" };
  const validated = validateTutorPlan(plan);
  if (!validated.ok) return { ok: false, error: validated.error || "分支方案无效" };
  const value = validated.plan;
  const idPrefix = typeof options.idPrefix === "string" && options.idPrefix.trim()
    ? options.idPrefix.trim()
    : uid("node-br");
  const keyPrefix = typeof options.keyPrefix === "string" && options.keyPrefix.trim()
    ? options.keyPrefix.trim()
    : uid("branch");
  const branchGroupId = normalizeTutorBranchGroupId(options.branchGroupId)
    || normalizeTutorBranchGroupId(`branch-${idPrefix.replace(/^node-br-/, "")}`)
    || uid("branch");
  const planName = String(value.title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const groupName = planName || Array.from(`分支 · ${parent.title}`).slice(0, 120).join("");
  const usedIds = new Set(project.nodes.map((item) => item.id));
  const usedKeys = new Set(project.nodes.map((item) => item.key));
  const planned = value.nodes.map((node, index) => ({
    node,
    id: `${idPrefix}-${index + 1}`.slice(0, 200),
    key: `${keyPrefix}-${index + 1}`.slice(0, 64),
  }));
  const rootIdsFor = () => planned
    .filter((item) => item.node.prerequisites.length === 0)
    .map((item) => item.id);
  if (planned.length && planned.every((item) => usedIds.has(item.id))) {
    return {
      ok: true,
      project,
      parent,
      newNodes: [],
      appendedNodeIds: [],
      rootIds: rootIdsFor().filter((id) => usedIds.has(id)),
      branchGroupId,
      groupName,
      alreadyApplied: true,
    };
  }
  if (planned.some((item) => usedIds.has(item.id) || usedKeys.has(item.key))) {
    return { ok: false, error: "分支节点标识与已有节点冲突" };
  }
  if (project.nodes.length + value.nodes.length > TUTOR_MAX_NODES) {
    return { ok: false, error: `学习路径最多 ${TUTOR_MAX_NODES} 个节点，无法继续追加分支` };
  }
  const idByPlanKey = new Map(value.nodes.map((node, index) => [node.key, planned[index].id]));
  const newNodes = planned.map(({ node, id, key }) => {
    const prerequisiteIds = node.prerequisites.map((planKey) => idByPlanKey.get(planKey));
    if (!prerequisiteIds.length) prerequisiteIds.push(parent.id);
    return {
      id,
      key,
      title: node.title,
      goal: node.goal,
      summary: node.summary,
      sourceRefs: [...node.sourceRefs],
      prerequisiteIds,
      branchGroupId,
      sessionId: "",
    };
  });
  const nextProject = {
    ...project,
    nodes: [...project.nodes, ...newNodes],
    revision: Math.max(0, Number(project.revision) || 0) + 1,
    updatedAt: Number.isFinite(options.now) ? options.now : Date.now(),
  };
  const positions = options.nodePositions && typeof options.nodePositions === "object"
    && !Array.isArray(options.nodePositions) ? options.nodePositions : project.nodePositions;
  if (positions && typeof positions === "object" && !Array.isArray(positions)) {
    nextProject.nodePositions = { ...positions };
  }
  const newGroupLayout = layoutTutorGraph(newNodes, { orientation: "vertical" });
  const newGroupRect = newGroupLayout.groups.find((group) => group.id === branchGroupId);
  if (newGroupRect) {
    nextProject.branchGroups = {
      ...(project.branchGroups && typeof project.branchGroups === "object" && !Array.isArray(project.branchGroups)
        ? project.branchGroups : {}),
      [branchGroupId]: {
        name: groupName,
        kind: "branch",
        orientation: "vertical",
        x: newGroupRect.x,
        y: newGroupRect.y,
        width: newGroupRect.width,
        height: newGroupRect.height,
      },
    };
  }
  return {
    ok: true,
    project: nextProject,
    parent,
    newNodes,
    appendedNodeIds: newNodes.map((node) => node.id),
    rootIds: rootIdsFor(),
    branchGroupId,
    groupName,
    alreadyApplied: false,
  };
}

export function mapTutorPlanToProject(project, plan, options = {}) {
  const validated = validateTutorPlan(plan);
  if (!validated.ok) return null;
  const value = validated.plan;
  const newId = typeof options.newId === "function" ? options.newId : (prefix) => uid(prefix);
  const nodes = value.nodes.map((node) => ({
    id: newId("node"),
    key: node.key,
    title: node.title,
    goal: node.goal,
    summary: node.summary,
    sourceRefs: [...node.sourceRefs],
    prerequisiteIds: [],
    sessionId: "",
  }));
  const idByKey = new Map(nodes.map((node) => [node.key, node.id]));
  nodes.forEach((node, index) => {
    node.prerequisiteIds = value.nodes[index].prerequisites.map((key) => idByKey.get(key));
  });
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  return {
    ...project,
    schemaVersion: 1,
    title: project.title,
    planTitle: value.title,
    planSummary: value.summary,
    acceptedPlanHash: tutorPlanHash(value),
    nodes,
    nodePositions: {},
    branchGroups: {},
    activeNodeId: "",
    revision: Math.max(0, Number(project.revision) || 0) + 1,
    updatedAt: now,
  };
}

export function normalizeTutorProjectRecord(raw, expectedId = "") {
  const fail = (error) => ({ valid: false, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schemaVersion !== 1) {
    return fail("学习项目格式无效");
  }
  if (typeof raw.id !== "string" || !raw.id.trim() || (expectedId && raw.id.trim() !== expectedId)) {
    return fail("学习项目 ID 无效");
  }
  if (raw.sourceDocId !== undefined && typeof raw.sourceDocId !== "string") {
    return fail("原文文档 ID 格式无效");
  }
  for (const [field, label, max, required] of [
    ["scope", "工作区", 20000, true],
    ["sourcePath", "原文路径", 4096, false],
    ["sourceName", "原文文件名", 260, true],
    ["sourceRoot", "原文根目录", 4096, false],
    ["sourceText", "原文", Number.MAX_SAFE_INTEGER, true],
    ["title", "项目标题", 160, true],
    ["planTitle", "方案标题", 120, false],
    ["planSummary", "方案说明", 3000, false],
  ]) {
    const issue = tutorTextError(raw[field], label, max, required);
    if (issue) return fail(issue);
  }
  if (typeof raw.sourceHash !== "string" || raw.sourceHash !== hashTextFingerprint(raw.sourceText)) {
    return fail("学习原文校验不一致");
  }
  if (raw.acceptedPlanHash !== undefined && typeof raw.acceptedPlanHash !== "string") {
    return fail("方案校验值格式无效");
  }
  if (typeof raw.onboardingSessionId !== "string" || !raw.onboardingSessionId.trim()) {
    return fail("学习项目缺少入门会话");
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length > TUTOR_MAX_NODES) {
    return fail("学习节点格式无效");
  }
  const nodes = [];
  const nodeIds = new Set();
  const nodeKeys = new Set();
  for (const item of raw.nodes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("学习节点格式无效");
    for (const [field, label, max, required] of [
      ["id", "节点 ID", 200, true],
      ["key", "节点 key", 64, true],
      ["title", "节点标题", 120, true],
      ["goal", "节点目标", 600, true],
      ["summary", "节点说明", 1200, false],
    ]) {
      const issue = tutorTextError(item[field], label, max, required);
      if (issue) return fail(issue);
    }
    if (nodeIds.has(item.id.trim())) return fail("学习节点 ID 重复");
    if (nodeKeys.has(item.key.trim())) return fail("学习节点 key 重复");
    nodeIds.add(item.id.trim());
    nodeKeys.add(item.key.trim());
    if (!Array.isArray(item.sourceRefs) || item.sourceRefs.length > 8 ||
        item.sourceRefs.some((ref) => typeof ref !== "string" || !ref.trim() || ref.length > 300)) {
      return fail("节点原文引用格式无效");
    }
    if (!Array.isArray(item.prerequisiteIds) || item.prerequisiteIds.some((id) => typeof id !== "string" || !id.trim())) {
      return fail("节点先修关系格式无效");
    }
    if (item.sessionId !== undefined && typeof item.sessionId !== "string") {
      return fail("节点会话字段格式无效");
    }
    const nodeId = item.id.trim();
    const hasBranchGroupId = Object.prototype.hasOwnProperty.call(item, "branchGroupId");
    const explicitBranchGroup = hasBranchGroupId
      && (item.branchGroupId === null || typeof item.branchGroupId === "string");
    const branchGroupId = explicitBranchGroup
      ? (normalizeTutorBranchGroupId(item.branchGroupId) || null)
      : (deriveTutorBranchGroupId(nodeId) || undefined);
    nodes.push({
      id: nodeId,
      key: item.key.trim(),
      title: item.title.trim(),
      goal: item.goal.trim(),
      summary: item.summary.trim(),
      sourceRefs: item.sourceRefs.map((ref) => ref.trim()),
      prerequisiteIds: [...new Set(item.prerequisiteIds.map((id) => id.trim()))],
      ...(branchGroupId !== undefined ? { branchGroupId } : {}),
      sessionId: typeof item.sessionId === "string" ? item.sessionId : "",
    });
  }
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    if (node.prerequisiteIds.some((id) => !ids.has(id))) return fail("节点先修关系指向不存在的节点");
  }
  const state = new Map();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visit = (id) => {
    const current = state.get(id) || 0;
    if (current === 1) return true;
    if (current === 2) return false;
    state.set(id, 1);
    for (const prerequisite of byId.get(id).prerequisiteIds) {
      if (visit(prerequisite)) return true;
    }
    state.set(id, 2);
    return false;
  };
  for (const node of nodes) {
    if (visit(node.id)) return fail("节点先修关系存在循环");
  }
  if (typeof raw.activeNodeId !== "string") return fail("当前节点格式无效");
  if (raw.activeNodeId && !ids.has(raw.activeNodeId)) return fail("当前节点不存在");
  if (!Number.isFinite(Number(raw.revision)) || Number(raw.revision) < 1) return fail("学习项目修订号无效");
  if (!Number.isFinite(Number(raw.createdAt)) || Number(raw.createdAt) <= 0 ||
      !Number.isFinite(Number(raw.updatedAt)) || Number(raw.updatedAt) <= 0) {
    return fail("学习项目时间无效");
  }
  const chatPanelRect = normalizeTutorChatPanelRect(raw.chatPanelRect);
  const nodePositions = normalizeTutorNodePositions(raw.nodePositions, ids);
  const branchGroupIds = new Set(nodes.map((node) => node.branchGroupId).filter(Boolean));
  const branchGroups = {};
  if (raw.branchGroups && typeof raw.branchGroups === "object" && !Array.isArray(raw.branchGroups)) {
    for (const [groupId, value] of Object.entries(raw.branchGroups)) {
      if (!branchGroupIds.has(groupId)) continue;
      const record = normalizeTutorBranchGroupRecord(value);
      if (record) branchGroups[groupId] = record;
    }
  }
  return {
    valid: true,
    value: {
      schemaVersion: 1,
      id: raw.id.trim(),
      title: raw.title.trim(),
      scope: raw.scope,
      sourcePath: raw.sourcePath,
      sourceDocId: normalizeTutorSourceDocId(raw.sourceDocId),
      sourceName: raw.sourceName.trim(),
      sourceRoot: raw.sourceRoot,
      sourceText: raw.sourceText,
      sourceHash: raw.sourceHash,
      planTitle: raw.planTitle.trim(),
      planSummary: raw.planSummary.trim(),
      ...(typeof raw.acceptedPlanHash === "string" ? { acceptedPlanHash: raw.acceptedPlanHash } : {}),
      ...(chatPanelRect ? { chatPanelRect } : {}),
      ...(Object.keys(nodePositions).length ? { nodePositions } : {}),
      ...(Object.keys(branchGroups).length ? { branchGroups } : {}),
      nodes,
      onboardingSessionId: raw.onboardingSessionId.trim(),
      activeNodeId: raw.activeNodeId,
      revision: Math.round(Number(raw.revision)),
      createdAt: Number(raw.createdAt),
      updatedAt: Number(raw.updatedAt),
    },
  };
}
