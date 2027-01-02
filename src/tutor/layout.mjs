import {
  TUTOR_BRANCH_GROUP_PADDING,
  TUTOR_LAYOUT,
  TUTOR_PANEL_MARGIN,
  TUTOR_PANEL_MIN_HEIGHT,
  TUTOR_PANEL_MIN_WIDTH,
} from "../constants.mjs";
import { normalizeTutorBranchGroupId, normalizeTutorBranchGroupRecord, tutorNodeBranchGroupId, tutorPrimaryParentId } from "./model.mjs";
import { uid } from "../utils.mjs";

function clampTutorNodeToBranchGroup(x, y, nodeWidth, nodeHeight, group, padding = 12) {
  const nodeW = Number(nodeWidth);
  const nodeH = Number(nodeHeight);
  if (!Number.isFinite(nodeW) || !Number.isFinite(nodeH) || nodeW <= 0 || nodeH <= 0) return null;
  if (!group || !["x", "y", "width", "height"].every((key) =>
    Number.isFinite(Number(group[key])))) return null;
  const inset = Number.isFinite(padding) ? Math.max(0, padding) : 12;
  const groupX = Number(group.x);
  const groupY = Number(group.y);
  const groupW = Number(group.width);
  const groupH = Number(group.height);
  let minX = groupX + inset;
  let maxX = groupX + groupW - inset - nodeW;
  if (maxX < minX) {
    minX = groupX;
    maxX = Math.max(groupX, groupX + groupW - nodeW);
  }
  let minY = groupY + inset;
  let maxY = groupY + groupH - inset - nodeH;
  if (maxY < minY) {
    minY = groupY;
    maxY = Math.max(groupY, groupY + groupH - nodeH);
  }
  const inputX = Number.isFinite(Number(x)) ? Number(x) : minX;
  const inputY = Number.isFinite(Number(y)) ? Number(y) : minY;
  return {
    x: Math.max(minX, Math.min(maxX, inputX)),
    y: Math.max(minY, Math.min(maxY, inputY)),
  };
}

export function clampTutorPanelRect(rect, bodyWidth, bodyHeight) {
  const bw = Number(bodyWidth);
  const bh = Number(bodyHeight);
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return null;
  const rounded = (value) => Math.round(value * 100) / 100;
  const maxWidth = Math.max(1, bw - TUTOR_PANEL_MARGIN * 2);
  const maxHeight = Math.max(1, bh - TUTOR_PANEL_MARGIN * 2);
  const minWidth = Math.min(TUTOR_PANEL_MIN_WIDTH, maxWidth);
  const minHeight = Math.min(TUTOR_PANEL_MIN_HEIGHT, maxHeight);
  let width = typeof rect?.width === "number" && Number.isFinite(rect.width) ? rect.width : minWidth;
  let height = typeof rect?.height === "number" && Number.isFinite(rect.height) ? rect.height : minHeight;
  width = Math.max(minWidth, Math.min(maxWidth, width));
  height = Math.max(minHeight, Math.min(maxHeight, height));
  let x = typeof rect?.x === "number" && Number.isFinite(rect.x) ? rect.x : TUTOR_PANEL_MARGIN;
  let y = typeof rect?.y === "number" && Number.isFinite(rect.y) ? rect.y : TUTOR_PANEL_MARGIN;
  x = Math.max(TUTOR_PANEL_MARGIN, Math.min(bw - TUTOR_PANEL_MARGIN - width, x));
  y = Math.max(TUTOR_PANEL_MARGIN, Math.min(bh - TUTOR_PANEL_MARGIN - height, y));
  return { x: rounded(x), y: rounded(y), width: rounded(width), height: rounded(height) };
}

export function defaultTutorPanelRect(bodyWidth, bodyHeight) {
  const bw = Number(bodyWidth);
  const bh = Number(bodyHeight);
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return null;
  const width = Math.min(460, Math.max(320, bw * 0.38));
  const height = bh - 32;
  return clampTutorPanelRect({
    x: bw - 16 - width,
    y: 16,
    width,
    height,
  }, bw, bh);
}

export function computeTutorSafeRegion(width, height, panelRect = null, safeMargin = null) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!(w > 0) || !(h > 0)) return null;
  const safe = safeMargin !== null && safeMargin !== undefined && Number.isFinite(Number(safeMargin))
    ? Math.max(0, Number(safeMargin))
    : Math.min(28, Math.max(8, h * 0.08));
  let regionLeft = safe;
  let regionRight = w - safe;
  let regionTop = safe;
  let regionBottom = h - safe;
  const panel = panelRect && ["left", "top", "width", "height"].every((key) =>
    typeof panelRect[key] === "number" && Number.isFinite(panelRect[key]))
    ? panelRect : null;
  if (panel && panel.width > 0 && panel.height > 0) {
    const pl = panel.left;
    const pt = panel.top;
    const pr = pl + panel.width;
    const pb = pt + panel.height;
    const cx = w / 2;
    const cy = h / 2;
    const pcx = pl + panel.width / 2;
    const pcy = pt + panel.height / 2;
    const spansX = pl < cx && pr > cx;
    const spansY = pt < cy && pb > cy;
    const verticalPanel = spansY && (!spansX || panel.height / h >= panel.width / w);
    if (verticalPanel) {
      if (pcx >= cx) regionRight = Math.min(regionRight, pl - safe);
      else regionLeft = Math.max(regionLeft, pr + safe);
    } else if (spansX) {
      if (pcy >= cy) regionBottom = Math.min(regionBottom, pt - safe);
      else regionTop = Math.max(regionTop, pb + safe);
    } else if (!spansY) {
      if (pcx >= cx) regionRight = Math.min(regionRight, pl - safe);
      else regionLeft = Math.max(regionLeft, pr + safe);
      if (pcy >= cy) regionBottom = Math.min(regionBottom, pt - safe);
      else regionTop = Math.max(regionTop, pb + safe);
    }
  }
  regionLeft = Math.max(0, Math.min(w, regionLeft));
  regionRight = Math.max(regionLeft + 32, Math.min(w, regionRight));
  regionTop = Math.max(0, Math.min(h, regionTop));
  regionBottom = Math.max(regionTop + 32, Math.min(h, regionBottom));
  return {
    width: w,
    height: h,
    safe,
    regionLeft,
    regionRight,
    regionTop,
    regionBottom,
    availW: Math.max(32, regionRight - regionLeft),
    availH: Math.max(32, regionBottom - regionTop),
  };
}

function clampTutorPanelResizeRect(rect, base, bodyWidth, bodyHeight) {
  if (!base) return null;
  const dx = typeof rect?.width === "number" && Number.isFinite(rect.width)
    ? rect.width - base.width
    : 0;
  const dy = typeof rect?.height === "number" && Number.isFinite(rect.height)
    ? rect.height - base.height
    : 0;
  return resizeTutorPanelRect(base, dx, dy, "corner", bodyWidth, bodyHeight);
}

export function resizeTutorPanelRect(base, dx, dy, edge, bodyWidth, bodyHeight) {
  const bw = Number(bodyWidth);
  const bh = Number(bodyHeight);
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return null;
  if (!base || ![base.x, base.y, base.width, base.height].every((value) =>
    typeof value === "number" && Number.isFinite(value))) return null;
  if (!(base.width > 0) || !(base.height > 0)) return null;
  if (!["left", "right", "top", "bottom", "corner"].includes(edge)) return null;
  const rounded = (value) => Math.round(value * 100) / 100;
  const deltaX = Number.isFinite(dx) ? dx : 0;
  const deltaY = Number.isFinite(dy) ? dy : 0;
  let x = base.x;
  let y = base.y;
  let width = base.width;
  let height = base.height;
  if (edge === "left") {
    const right = base.x + base.width;
    const minWidth = Math.min(TUTOR_PANEL_MIN_WIDTH, Math.max(1, right - TUTOR_PANEL_MARGIN));
    const nextX = Math.max(TUTOR_PANEL_MARGIN, Math.min(right - minWidth, base.x + deltaX));
    x = rounded(nextX);
    width = rounded(right - x);
  } else if (edge === "right" || edge === "corner") {
    const maxWidth = Math.max(1, bw - TUTOR_PANEL_MARGIN - base.x);
    const minWidth = Math.min(TUTOR_PANEL_MIN_WIDTH, maxWidth);
    width = rounded(Math.max(minWidth, Math.min(maxWidth, base.width + deltaX)));
  }
  if (edge === "top") {
    const bottom = base.y + base.height;
    const maxHeight = Math.max(1, bottom - TUTOR_PANEL_MARGIN);
    const minHeight = Math.min(TUTOR_PANEL_MIN_HEIGHT, maxHeight);
    const nextY = Math.max(TUTOR_PANEL_MARGIN, Math.min(bottom - minHeight, base.y + deltaY));
    y = rounded(nextY);
    height = rounded(bottom - y);
  } else if (edge === "bottom" || edge === "corner") {
    const maxHeight = Math.max(1, bh - TUTOR_PANEL_MARGIN - base.y);
    const minHeight = Math.min(TUTOR_PANEL_MIN_HEIGHT, maxHeight);
    height = rounded(Math.max(minHeight, Math.min(maxHeight, base.height + deltaY)));
  }
  return { x, y, width, height };
}

export function computeTutorTooltipPosition(targetRect, tooltipSize, rootSize, options = {}) {
  const margin = Number.isFinite(options.margin) ? Math.max(0, options.margin) : 6;
  const gap = Number.isFinite(options.gap) ? Math.max(0, options.gap) : 7;
  const rootWidth = Number(rootSize?.width) || 0;
  const rootHeight = Number(rootSize?.height) || 0;
  const width = Number(tooltipSize?.width) || 0;
  const height = Number(tooltipSize?.height) || 0;
  const targetX = Number(targetRect?.x) || 0;
  const targetY = Number(targetRect?.y) || 0;
  const targetWidth = Number(targetRect?.width) || 0;
  const targetHeight = Number(targetRect?.height) || 0;
  const maxLeft = Math.max(margin, rootWidth - width - margin);
  const maxTop = Math.max(margin, rootHeight - height - margin);
  let left = Math.max(margin, Math.min(maxLeft, targetX + targetWidth / 2 - width / 2));
  let top = targetY + targetHeight + gap;
  if (top + height > rootHeight - margin) top = targetY - height - gap;
  top = Math.max(margin, Math.min(maxTop, top));
  return { left, top };
}

export function placeTutorBranchGroup(groupBounds, parentRect, occupiedRects, options = {}) {
  const width = Number(groupBounds?.width);
  const height = Number(groupBounds?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!parentRect || !["x", "y", "width", "height"].every((key) =>
    Number.isFinite(Number(parentRect[key])))) return null;
  const parent = {
    x: Number(parentRect.x),
    y: Number(parentRect.y),
    width: Number(parentRect.width),
    height: Number(parentRect.height),
  };
  const gap = Number.isFinite(options.gap) ? Math.max(0, options.gap) : 64;
  const clearance = Number.isFinite(options.clearance) ? Math.max(0, options.clearance) : 24;
  const occupied = (Array.isArray(occupiedRects) ? occupiedRects : [])
    .filter((rect) => rect && ["x", "y", "width", "height"].every((key) =>
      Number.isFinite(Number(rect[key])) && (key === "x" || key === "y" || Number(rect[key]) > 0)))
    .map((rect) => ({
      x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height),
  }));
  const blockers = [...occupied, parent];
  const fits = (candidate) => {
    return blockers.every((rect) =>
      candidate.x + width + clearance <= rect.x
      || rect.x + rect.width + clearance <= candidate.x
      || candidate.y + height + clearance <= rect.y
      || rect.y + rect.height + clearance <= candidate.y);
  };
  const centerX = parent.x + parent.width / 2 - width / 2;
  const centerY = parent.y + parent.height / 2 - height / 2;
  const minX = Math.min(...blockers.map((rect) => rect.x));
  const maxX = Math.max(...blockers.map((rect) => rect.x + rect.width));
  const maxBottom = Math.max(...blockers.map((rect) => rect.y + rect.height));
  const candidates = [
    { x: centerX, y: parent.y + parent.height + gap },
    { x: parent.x + parent.width + gap, y: centerY },
    { x: parent.x - gap - width, y: centerY },
    { x: (minX + maxX) / 2 - width / 2, y: maxBottom + gap },
    { x: minX, y: maxBottom + gap },
  ];
  for (const candidate of candidates) {
    const normalized = {
      x: candidate.x,
      y: candidate.y,
      width,
      height,
    };
    if (fits(normalized)) return normalized;
  }
  return { x: minX, y: maxBottom + gap, width, height };
}

function tutorRectIntersects(a, b) {
  if (!a || !b) return false;
  const values = [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height].map(Number);
  if (!values.every(Number.isFinite)) return false;
  if (!(values[2] > 0) || !(values[3] > 0) || !(values[6] > 0) || !(values[7] > 0)) return false;
  return values[0] < values[4] + values[6]
    && values[4] < values[0] + values[2]
    && values[1] < values[5] + values[7]
    && values[5] < values[1] + values[3];
}

export function tutorViewportRectToWorld(rect, camera) {
  const zoom = Number(camera?.zoom) > 0 ? Number(camera.zoom) : 1;
  const left = Number(rect?.x) || 0;
  const top = Number(rect?.y) || 0;
  const width = Number(rect?.width) || 0;
  const height = Number(rect?.height) || 0;
  const originX = (Number(camera?.x) || 0) / zoom;
  const originY = (Number(camera?.y) || 0) / zoom;
  const x1 = left / zoom - originX;
  const y1 = top / zoom - originY;
  const x2 = (left + width) / zoom - originX;
  const y2 = (top + height) / zoom - originY;
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function tutorNodeIdsInRect(layout, worldRect) {
  if (!layout || !Array.isArray(layout.positioned)) return [];
  return layout.positioned
    .filter((item) => tutorRectIntersects(
      { x: item.x, y: item.y, width: item.width, height: item.height },
      worldRect,
    ))
    .map((item) => item.id);
}

export function mergeTutorMarqueeSelection(layout, worldRect, selectedIds, toggle = false) {
  const hits = tutorNodeIdsInRect(layout, worldRect);
  if (!toggle) return hits;
  const result = new Set(Array.isArray(selectedIds) ? selectedIds : []);
  for (const id of hits) {
    if (result.has(id)) result.delete(id);
    else result.add(id);
  }
  return [...result];
}

function placeTutorSelectionGroup(groupBounds, anchorRect, occupiedRects, options = {}) {
  const width = Number(groupBounds?.width);
  const height = Number(groupBounds?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!anchorRect || !["x", "y", "width", "height"].every((key) =>
    Number.isFinite(Number(anchorRect[key])))) return null;
  const anchor = {
    x: Number(anchorRect.x),
    y: Number(anchorRect.y),
    width: Number(anchorRect.width),
    height: Number(anchorRect.height),
  };
  const gap = Number.isFinite(options.gap) ? Math.max(0, options.gap) : 40;
  const clearance = Number.isFinite(options.clearance) ? Math.max(0, options.clearance) : 24;
  const blockers = (Array.isArray(occupiedRects) ? occupiedRects : [])
    .filter((rect) => rect && ["x", "y", "width", "height"].every((key) =>
      Number.isFinite(Number(rect[key])) && (key === "x" || key === "y" || Number(rect[key]) > 0)))
    .map((rect) => ({
      x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height),
    }));
  const fits = (candidate) => blockers.every((rect) =>
    candidate.x + width + clearance <= rect.x
    || rect.x + rect.width + clearance <= candidate.x
    || candidate.y + height + clearance <= rect.y
    || rect.y + rect.height + clearance <= candidate.y);
  const candidates = [
    { x: anchor.x - gap - width, y: anchor.y - gap - height },
    { x: anchor.x + anchor.width + gap, y: anchor.y },
    { x: anchor.x, y: anchor.y + anchor.height + gap },
    { x: anchor.x - gap - width, y: anchor.y },
    { x: anchor.x, y: anchor.y - gap - height },
    { x: anchor.x + anchor.width / 2 - width / 2, y: anchor.y - gap - height },
  ];
  for (const candidate of candidates) {
    const placed = { x: candidate.x, y: candidate.y, width, height };
    if (fits(placed)) return placed;
  }
  const minX = blockers.length ? Math.min(...blockers.map((rect) => rect.x)) : anchor.x;
  const maxBottom = blockers.length
    ? Math.max(...blockers.map((rect) => rect.y + rect.height))
    : anchor.y + anchor.height;
  return { x: minX, y: maxBottom + gap, width, height };
}

export function groupTutorSelection(project, selectedIds, options = {}) {
  if (!project || !Array.isArray(project.nodes)) {
    return { ok: false, code: "invalid", error: "学习项目不可用" };
  }
  const existingIds = new Set(project.nodes.map((node) => node.id));
  const ids = [];
  const seen = new Set();
  for (const raw of Array.isArray(selectedIds) || selectedIds instanceof Set ? selectedIds : []) {
    const id = typeof raw === "string" ? raw : "";
    if (!id || seen.has(id) || !existingIds.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length < 2) {
    return { ok: false, code: "too_few", error: "至少选择两个节点才能组合到容器" };
  }
  const byId = new Map(project.nodes.map((node) => [node.id, node]));
  const selectedGroups = ids.map((id) => tutorNodeBranchGroupId(byId.get(id)));
  if (selectedGroups[0] && selectedGroups.every((groupId) => groupId === selectedGroups[0])) {
    return { ok: false, code: "same_group", error: "所选节点已在同一容器中" };
  }
  const currentLayout = layoutTutorGraph(project.nodes, {
    positions: project.nodePositions,
    branchGroups: project.branchGroups,
  });
  const selectedSet = new Set(ids);
  const selectedItems = currentLayout.positioned.filter((item) => selectedSet.has(item.id));
  if (selectedItems.length !== ids.length) {
    return { ok: false, code: "invalid", error: "所选节点不存在" };
  }
  const existingGroups = project.branchGroups && typeof project.branchGroups === "object"
    && !Array.isArray(project.branchGroups) ? project.branchGroups : {};
  const allGroupIds = new Set([
    ...Object.keys(existingGroups),
    ...project.nodes.map(tutorNodeBranchGroupId).filter(Boolean),
  ]);
  let groupId = normalizeTutorBranchGroupId(options.id);
  if (groupId && allGroupIds.has(groupId)) {
    return { ok: false, code: "id_conflict", error: "容器标识与已有容器冲突" };
  }
  if (!groupId) {
    do { groupId = uid("group"); } while (allGroupIds.has(groupId));
  }
  const rawName = String(options.name ?? `组合 · ${ids.length} 个节点`).replace(/\s+/g, " ").trim();
  const name = Array.from(rawName || `组合 · ${ids.length} 个节点`).slice(0, 120).join("");
  const padding = TUTOR_BRANCH_GROUP_PADDING;
  const gap = 24;
  const columns = Math.min(3, selectedItems.length);
  const rows = Math.ceil(selectedItems.length / columns);
  const cardWidth = Number(currentLayout.cardWidth) || TUTOR_LAYOUT.cardWidth;
  const cardHeight = Number(currentLayout.cardHeight) || TUTOR_LAYOUT.cardHeight;
  const groupBounds = {
    width: padding * 2 + columns * cardWidth + Math.max(0, columns - 1) * gap,
    height: padding * 2 + rows * cardHeight + Math.max(0, rows - 1) * gap,
  };
  const anchorRect = {
    x: Math.min(...selectedItems.map((item) => item.x)),
    y: Math.min(...selectedItems.map((item) => item.y)),
    width: 0,
    height: 0,
  };
  anchorRect.width = Math.max(...selectedItems.map((item) => item.x + item.width)) - anchorRect.x;
  anchorRect.height = Math.max(...selectedItems.map((item) => item.y + item.height)) - anchorRect.y;
  const remainingGroups = currentLayout.groups.filter((group) =>
    group.nodeIds.some((id) => !selectedSet.has(id)));
  const occupiedRects = [
    ...currentLayout.positioned
      .filter((item) => !selectedSet.has(item.id))
      .map((item) => ({ x: item.x, y: item.y, width: item.width, height: item.height })),
    ...remainingGroups.map((group) => ({
      x: group.x, y: group.y, width: group.width, height: group.height,
    })),
  ];
  const placed = placeTutorSelectionGroup(groupBounds, anchorRect, occupiedRects, { gap: 40, clearance: 24 });
  if (!placed) return { ok: false, code: "placement", error: "无法为组合容器找到合适位置" };
  const positions = {};
  for (const item of currentLayout.positioned) {
    positions[item.id] = { x: item.x, y: item.y };
  }
  selectedItems.forEach((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    positions[item.id] = {
      x: placed.x + padding + column * (cardWidth + gap),
      y: placed.y + padding + row * (cardHeight + gap),
    };
  });
  const nodes = project.nodes.map((node) =>
    selectedSet.has(node.id) ? { ...node, branchGroupId: groupId } : node);
  const remainingGroupIds = new Set(nodes.map(tutorNodeBranchGroupId).filter(Boolean));
  const branchGroups = {};
  for (const [id, record] of Object.entries(existingGroups)) {
    if (remainingGroupIds.has(id)) branchGroups[id] = record;
  }
  branchGroups[groupId] = {
    name,
    kind: "group",
    x: placed.x,
    y: placed.y,
    width: placed.width,
    height: placed.height,
  };
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  return {
    ok: true,
    project: {
      ...project,
      nodes,
      nodePositions: positions,
      branchGroups,
      revision: Math.max(0, Number(project.revision) || 0) + 1,
      updatedAt: now,
    },
    groupId,
    group: branchGroups[groupId],
    nodeIds: ids,
  };
}

export function ungroupTutorSelectionGroup(project, groupId, options = {}) {
  if (!project || !Array.isArray(project.nodes)) {
    return { ok: false, code: "invalid", error: "学习项目不可用" };
  }
  const id = normalizeTutorBranchGroupId(groupId);
  const groups = project.branchGroups && typeof project.branchGroups === "object"
    && !Array.isArray(project.branchGroups) ? project.branchGroups : {};
  const record = id ? normalizeTutorBranchGroupRecord(groups[id]) : undefined;
  if (!id || !record) {
    return { ok: false, code: "missing", error: "组合容器不存在" };
  }
  if (record.kind !== "group") {
    return { ok: false, code: "not_group", error: "分支容器不能解除组合" };
  }
  const nodeIds = [];
  const nodes = project.nodes.map((node) => {
    if (tutorNodeBranchGroupId(node) !== id) return node;
    nodeIds.push(node.id);
    return { ...node, branchGroupId: null };
  });
  const branchGroups = { ...groups };
  delete branchGroups[id];
  const next = {
    ...project,
    nodes,
    revision: Math.max(0, Number(project.revision) || 0) + 1,
    updatedAt: Number.isFinite(options.now) ? options.now : Date.now(),
  };
  if (Object.keys(branchGroups).length) next.branchGroups = branchGroups;
  else delete next.branchGroups;
  return { ok: true, project: next, groupId: id, nodeIds, group: record };
}

function estimateTutorCharWidth(char, fontSize) {
  const size = Math.max(1, Number(fontSize) || 1);
  const code = char.codePointAt(0) || 0;
  if (char === "\t") return size * 2;
  if (code >= 0x1100 && (
    code <= 0x115f
    || code === 0x2329 || code === 0x232a
    || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe30 && code <= 0xfe6f)
    || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6)
    || (code >= 0x20000 && code <= 0x3fffd)
  )) return size;
  if (char === " ") return size * 0.33;
  if (/[A-Z]/.test(char)) return size * 0.66;
  if (/[a-z0-9]/.test(char)) return size * 0.56;
  return size * 0.5;
}

function estimateTutorTextLines(value, maxWidth, fontSize) {
  const text = String(value ?? "");
  if (!text) return 0;
  const limit = Math.max(1, Number(maxWidth) || 1);
  const size = Math.max(1, Number(fontSize) || 1);
  let total = 0;
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let width = 0;
    let lines = 1;
    for (const char of paragraph) {
      const charWidth = estimateTutorCharWidth(char, size);
      if (width > 0 && width + charWidth > limit) {
        lines += 1;
        width = 0;
      }
      width += charWidth;
    }
    total += lines;
  }
  return total;
}

export function layoutTutorGraph(nodes, options = {}) {
  const list = Array.isArray(nodes) ? nodes.filter((node) => node && typeof node === "object") : [];
  const maxSourceRefs = list.reduce((max, node) =>
    Math.max(max, Array.isArray(node.sourceRefs) ? node.sourceRefs.length : 0), 0);
  const textWidth = TUTOR_LAYOUT.cardWidth - 24 - 2;
  let maxExtraTextHeight = 0;
  for (const node of list) {
    const titleLines = estimateTutorTextLines(node.title, textWidth, 13);
    const goalLines = estimateTutorTextLines(node.goal, textWidth, 11.5);
    const extraHeight = Math.max(0, titleLines - 2) * 13 * 1.25
      + Math.max(0, goalLines - 2) * 11.5 * 1.38;
    if (extraHeight > maxExtraTextHeight) maxExtraTextHeight = extraHeight;
  }
  const cardHeight = TUTOR_LAYOUT.cardHeight + maxSourceRefs * TUTOR_LAYOUT.sourceRowHeight
    + Math.ceil(maxExtraTextHeight);
  const manualPositions = options?.positions && typeof options.positions === "object"
    && !Array.isArray(options.positions) ? options.positions : null;
  const byId = new Map();
  for (let index = 0; index < list.length; index++) {
    const node = list[index];
    const id = String(node.id ?? node.key ?? `node-${index}`);
    if (!byId.has(id)) byId.set(id, { node, index, id });
  }
  const entries = [...byId.values()];
  const normalized = entries.map((entry) => ({ ...entry.node, id: entry.id }));
  const rawParent = new Map();
  for (const entry of entries) {
    rawParent.set(entry.id, tutorPrimaryParentId({ ...entry.node, id: entry.id }, normalized));
  }
  const parentById = new Map();
  for (const entry of entries) {
    let parent = rawParent.get(entry.id) || "";
    if (parent) {
      const seen = new Set([entry.id]);
      let cursor = parent;
      let cycle = false;
      while (cursor) {
        if (seen.has(cursor)) {
          cycle = true;
          break;
        }
        seen.add(cursor);
        cursor = rawParent.get(cursor) || "";
      }
      if (cycle) parent = "";
    }
    parentById.set(entry.id, parent);
  }
  const children = new Map(entries.map((entry) => [entry.id, []]));
  const roots = [];
  for (const entry of entries) {
    const parent = parentById.get(entry.id);
    if (parent && byId.has(parent)) children.get(parent).push(entry);
    else roots.push(entry);
  }
  const orientation = options.orientation === "vertical" ? "vertical" : "horizontal";
  const yById = new Map();
  const xById = new Map();
  const depthById = new Map();
  const ordered = [];
  let leafRow = 0;
  if (orientation === "vertical") {
    let leafColumn = 0;
    const visitVertical = (entry, depth) => {
      depthById.set(entry.id, depth);
      ordered.push(entry);
      const kids = children.get(entry.id) || [];
      if (!kids.length) {
        const x = TUTOR_LAYOUT.padding + leafColumn * (TUTOR_LAYOUT.cardWidth + TUTOR_LAYOUT.verticalColumnGap);
        leafColumn += 1;
        xById.set(entry.id, x);
        return x;
      }
      const childXs = kids.map((child) => visitVertical(child, depth + 1));
      const x = (childXs[0] + childXs[childXs.length - 1]) / 2;
      xById.set(entry.id, x);
      return x;
    };
    for (const root of roots) visitVertical(root, 0);
  } else {
    const visit = (entry, depth) => {
      depthById.set(entry.id, depth);
      ordered.push(entry);
      const kids = children.get(entry.id) || [];
      if (!kids.length) {
        const y = TUTOR_LAYOUT.padding + leafRow * (cardHeight + TUTOR_LAYOUT.rowGap);
        leafRow += 1;
        yById.set(entry.id, y);
        return y;
      }
      const childYs = kids.map((child) => visit(child, depth + 1));
      const y = (childYs[0] + childYs[childYs.length - 1]) / 2;
      yById.set(entry.id, y);
      return y;
    };
    for (const root of roots) visit(root, 0);
  }
  const positioned = ordered.map((entry, index) => {
    const layer = depthById.get(entry.id) || 0;
    const item = {
      id: entry.id,
      node: entry.node,
      index: entry.index,
      order: index + 1,
      layer,
      x: orientation === "vertical"
        ? (xById.get(entry.id) ?? TUTOR_LAYOUT.padding)
        : TUTOR_LAYOUT.padding + layer * (TUTOR_LAYOUT.cardWidth + TUTOR_LAYOUT.columnGap),
      y: orientation === "vertical"
        ? TUTOR_LAYOUT.padding + layer * (cardHeight + TUTOR_LAYOUT.verticalRowGap)
        : (yById.get(entry.id) ?? TUTOR_LAYOUT.padding),
      width: TUTOR_LAYOUT.cardWidth,
      height: cardHeight,
    };
    return item;
  });
  if (manualPositions) {
    for (const item of positioned) {
      const position = manualPositions[item.id];
      if (!position || typeof position !== "object") continue;
      if (typeof position.x !== "number" || !Number.isFinite(position.x)) continue;
      if (typeof position.y !== "number" || !Number.isFinite(position.y)) continue;
      item.x = position.x;
      item.y = position.y;
    }
  }
  const maxDepth = depthById.size ? Math.max(...depthById.values()) : 0;
  const depthCount = positioned.length ? maxDepth + 1 : 0;
  const layers = Array.from({ length: depthCount }, () => []);
  const positions = {};
  for (const item of positioned) {
    layers[item.layer].push(item);
    positions[item.id] = { x: item.x, y: item.y, layer: item.layer };
  }
  const grouped = new Map();
  for (const item of positioned) {
    const groupId = tutorNodeBranchGroupId(item.node);
    if (!groupId) continue;
    if (!grouped.has(groupId)) {
      grouped.set(groupId, {
        id: groupId,
        nodeIds: [],
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
      });
    }
    const entry = grouped.get(groupId);
    entry.nodeIds.push(item.id);
    entry.minX = Math.min(entry.minX, item.x);
    entry.minY = Math.min(entry.minY, item.y);
    entry.maxX = Math.max(entry.maxX, item.x + item.width);
    entry.maxY = Math.max(entry.maxY, item.y + item.height);
  }
  const groups = [...grouped.values()].map((entry) => {
    const meta = normalizeTutorBranchGroupRecord(options.branchGroups?.[entry.id]);
    const nodeSet = new Set(entry.nodeIds);
    const rootId = entry.nodeIds.find((id) => {
      const parent = parentById.get(id);
      return !parent || !nodeSet.has(parent);
    }) || entry.nodeIds[0];
    const parentTitle = byId.get(parentById.get(rootId))?.node?.title || "";
    const fallbackTitle = parentTitle || byId.get(rootId)?.node?.title || "";
    const x = entry.minX - TUTOR_BRANCH_GROUP_PADDING;
    const y = entry.minY - TUTOR_BRANCH_GROUP_PADDING;
    const width = Math.max(1, entry.maxX + TUTOR_BRANCH_GROUP_PADDING - x);
    const height = Math.max(1, entry.maxY + TUTOR_BRANCH_GROUP_PADDING - y);
    const groupOrientation = meta?.orientation
      || (!meta && orientation === "vertical" ? "vertical" : undefined);
    return {
      id: entry.id,
      name: meta?.name || Array.from(`分支 · ${fallbackTitle || "未命名"}`).slice(0, 120).join(""),
      kind: meta?.kind || "branch",
      ...(groupOrientation ? { orientation: groupOrientation } : {}),
      x,
      y,
      width,
      height,
      nodeIds: entry.nodeIds,
    };
  });
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const positionedById = new Map(positioned.map((item) => [item.id, item]));
  const edges = [];
  for (const item of positioned) {
    const parent = parentById.get(item.id);
    if (!parent) continue;
    const source = positionedById.get(parent);
    if (!source) continue;
    const sourceGroupId = tutorNodeBranchGroupId(source.node);
    const targetGroupId = tutorNodeBranchGroupId(item.node);
    const crossGroup = Boolean(targetGroupId && targetGroupId !== sourceGroupId);
    const targetGroup = targetGroupId ? groupById.get(targetGroupId) : null;
    const sameVerticalGroup = Boolean(
      !crossGroup
      && sourceGroupId
      && targetGroupId
      && sourceGroupId === targetGroupId
      && targetGroup?.orientation === "vertical",
    );
    const tone = targetGroup?.kind === "group" ? "group" : (targetGroup ? "branch" : "main");
    let fromX;
    let fromY;
    let toX;
    let toY;
    let control1X;
    let control1Y;
    let control2X;
    let control2Y;
    const sourceCenterX = source.x + source.width / 2;
    const sourceCenterY = source.y + source.height / 2;
    const targetCenterX = item.x + item.width / 2;
    const targetCenterY = item.y + item.height / 2;
    const centerDx = targetCenterX - sourceCenterX;
    const centerDy = targetCenterY - sourceCenterY;
    if (Math.abs(centerDy) >= Math.abs(centerDx)) {
      const down = centerDy >= 0;
      fromX = sourceCenterX;
      fromY = down ? source.y + source.height : source.y;
      toX = targetCenterX;
      toY = down ? item.y : item.y + item.height;
      const direction = down ? 1 : -1;
      const curve = Math.max(28, Math.abs(toY - fromY) / 2);
      control1X = fromX;
      control1Y = fromY + direction * curve;
      control2X = toX;
      control2Y = toY - direction * curve;
    } else {
      const right = centerDx >= 0;
      fromX = right ? source.x + source.width : source.x;
      fromY = sourceCenterY;
      toX = right ? item.x : item.x + item.width;
      toY = targetCenterY;
      const direction = right ? 1 : -1;
      const curve = Math.max(28, Math.abs(toX - fromX) / 2);
      control1X = fromX + direction * curve;
      control1Y = fromY;
      control2X = toX - direction * curve;
      control2Y = toY;
    }
    const path = `M ${fromX} ${fromY} C ${control1X} ${control1Y}, ${control2X} ${control2Y}, ${toX} ${toY}`;
    edges.push({
      from: parent,
      to: item.id,
      fromX,
      fromY,
      toX,
      toY,
      crossGroup,
      sameVerticalGroup,
      targetGroupId,
      tone,
      path,
    });
  }
  const autoWidth = TUTOR_LAYOUT.padding * 2
    + depthCount * TUTOR_LAYOUT.cardWidth
    + Math.max(0, depthCount - 1) * TUTOR_LAYOUT.columnGap;
  const autoHeight = TUTOR_LAYOUT.padding * 2
    + Math.max(0, leafRow) * cardHeight
    + Math.max(0, leafRow - 1) * TUTOR_LAYOUT.rowGap;
  let width = autoWidth;
  let height = autoHeight;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of positioned) {
    minX = Math.min(minX, item.x);
    minY = Math.min(minY, item.y);
    maxX = Math.max(maxX, item.x + item.width);
    maxY = Math.max(maxY, item.y + item.height);
    width = Math.max(width, item.x + item.width + TUTOR_LAYOUT.padding);
    height = Math.max(height, item.y + item.height + TUTOR_LAYOUT.padding);
  }
  for (const group of groups) {
    minX = Math.min(minX, group.x);
    minY = Math.min(minY, group.y);
    maxX = Math.max(maxX, group.x + group.width);
    maxY = Math.max(maxY, group.y + group.height);
    width = Math.max(width, group.x + group.width + TUTOR_LAYOUT.padding);
    height = Math.max(height, group.y + group.height + TUTOR_LAYOUT.padding);
  }
  const bounds = positioned.length
    ? { minX, minY, maxX, maxY }
    : { minX: TUTOR_LAYOUT.padding, minY: TUTOR_LAYOUT.padding, maxX: TUTOR_LAYOUT.padding, maxY: TUTOR_LAYOUT.padding };
  return {
    ...TUTOR_LAYOUT,
    cardHeight,
    layers,
    positioned,
    positions,
    groups,
    edges,
    primaryParents: Object.fromEntries(parentById),
    bounds,
    width,
    height,
  };
}

export function withTutorGroupLayoutGeometry(groups, groupId, layout) {
  const group = layout?.groups?.find((item) => item.id === groupId);
  const base = groups && typeof groups === "object" && !Array.isArray(groups) ? groups : {};
  if (!group) return base;
  const stored = normalizeTutorBranchGroupRecord(base[groupId]);
  const orientation = stored?.orientation || group.orientation;
  return {
    ...base,
    [groupId]: {
      name: stored?.name || group.name || "分支",
      kind: stored?.kind || (group.kind === "group" ? "group" : "branch"),
      ...(orientation === "vertical" ? { orientation: "vertical" } : {}),
      x: group.x,
      y: group.y,
      width: group.width,
      height: group.height,
    },
  };
}

export function migrateLegacyTutorBranchGroups(project) {
  if (!project || !Array.isArray(project.nodes)) return { project, changed: false };
  const sourceGroups = project.branchGroups && typeof project.branchGroups === "object"
    && !Array.isArray(project.branchGroups) ? project.branchGroups : null;
  if (!sourceGroups) return { project, changed: false };
  const candidateIds = [];
  for (const [groupId, raw] of Object.entries(sourceGroups)) {
    const meta = normalizeTutorBranchGroupRecord(raw);
    if (!meta || meta.kind !== "branch" || meta.orientation === "vertical") continue;
    if (project.nodes.some((node) => tutorNodeBranchGroupId(node) === groupId)) candidateIds.push(groupId);
  }
  if (!candidateIds.length) return { project, changed: false };
  const nodes = project.nodes;
  const positions = { ...(project.nodePositions || {}) };
  const branchGroups = { ...sourceGroups };
  let changed = false;
  for (const groupId of candidateIds) {
    const meta = normalizeTutorBranchGroupRecord(sourceGroups[groupId]);
    if (!meta) continue;
    const groupNodes = nodes.filter((node) => tutorNodeBranchGroupId(node) === groupId);
    if (!groupNodes.length) continue;
    const currentLayout = layoutTutorGraph(nodes, { positions, branchGroups });
    const currentGroup = currentLayout.groups.find((group) => group.id === groupId);
    const autoLayout = layoutTutorGraph(groupNodes);
    const autoGroup = autoLayout.groups.find((group) => group.id === groupId);
    if (!currentGroup || !autoGroup) continue;
    const currentById = new Map(currentLayout.positioned.map((item) => [item.id, item]));
    const autoById = new Map(autoLayout.positioned.map((item) => [item.id, item]));
    const untouchedAutoLayout = groupNodes.every((node) => {
      const actual = currentById.get(node.id);
      const expected = autoById.get(node.id);
      if (!actual || !expected) return false;
      const actualX = actual.x - currentGroup.x;
      const actualY = actual.y - currentGroup.y;
      const expectedX = expected.x - autoGroup.x;
      const expectedY = expected.y - autoGroup.y;
      return Math.abs(actualX - expectedX) < 1.25 && Math.abs(actualY - expectedY) < 1.25;
    });
    if (!untouchedAutoLayout) continue;
    const verticalLayout = layoutTutorGraph(groupNodes, { orientation: "vertical" });
    const verticalGroup = verticalLayout.groups.find((group) => group.id === groupId);
    if (!verticalGroup) continue;
    const memberIds = new Set(groupNodes.map((node) => node.id));
    const rootNode = groupNodes.find((node) => {
      const parent = currentLayout.primaryParents[node.id] || "";
      return !parent || !memberIds.has(parent);
    }) || groupNodes[0];
    const parentId = currentLayout.primaryParents[rootNode.id] || "";
    const parentRect = currentLayout.positioned.find((item) => item.id === parentId);
    if (!parentRect) continue;
    const occupiedRects = [
      ...currentLayout.positioned
        .filter((item) => !memberIds.has(item.id))
        .map((item) => ({ x: item.x, y: item.y, width: item.width, height: item.height })),
      ...currentLayout.groups
        .filter((group) => group.id !== groupId)
        .map((group) => ({ x: group.x, y: group.y, width: group.width, height: group.height })),
    ];
    const placed = placeTutorBranchGroup(verticalGroup, parentRect, occupiedRects, { gap: 64, clearance: 24 });
    if (!placed) continue;
    for (const item of currentLayout.positioned) {
      positions[item.id] = { x: item.x, y: item.y };
    }
    const offsetX = placed.x - verticalGroup.x;
    const offsetY = placed.y - verticalGroup.y;
    for (const item of verticalLayout.positioned) {
      positions[item.id] = { x: item.x + offsetX, y: item.y + offsetY };
    }
    branchGroups[groupId] = {
      name: meta.name,
      kind: "branch",
      orientation: "vertical",
      x: placed.x,
      y: placed.y,
      width: placed.width,
      height: placed.height,
    };
    changed = true;
  }
  if (!changed) return { project, changed: false };
  return {
    project: {
      ...project,
      nodePositions: positions,
      branchGroups,
      revision: Math.max(0, Number(project.revision) || 0) + 1,
      updatedAt: Date.now(),
    },
    changed: true,
  };
}
