import {
  TUTOR_CAMERA_MAX_ZOOM,
  TUTOR_CAMERA_MIN_ZOOM,
  TUTOR_FIT_MAX_ZOOM,
  TUTOR_FIT_MIN_ZOOM,
  TUTOR_LOCATE_MAX_ZOOM,
  TUTOR_LOCATE_MIN_ZOOM,
} from "../constants.mjs";
import { escapeHtml, getOwnerDoc, getOwnerWin } from "../dom.mjs";
import {
  clampTutorPanelRect,
  computeTutorSafeRegion,
  computeTutorTooltipPosition,
  defaultTutorPanelRect,
  groupTutorSelection,
  layoutTutorGraph,
  mergeTutorMarqueeSelection,
  resizeTutorPanelRect,
  tutorViewportRectToWorld,
  ungroupTutorSelectionGroup,
  withTutorGroupLayoutGeometry,
} from "../tutor/layout.mjs";
import {
  normalizeTutorBranchGroupRecord,
  normalizeTutorSessionMeta,
  renderTutorNodeSourceHtml,
  tutorLocateNodeId,
  tutorNodeBranchGroupId,
} from "../tutor/model.mjs";
import { errorMessage, hashTextFingerprint } from "../utils.mjs";

export function createTutorCanvasController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    root,
    tutorPaneEl,
    tutorSessionActionsEl,
    tutorPanelHandleEl,
    tutorNodeSummaryEl,
    tutorNodeSummaryTitleEl,
    tutorNodeSummaryDetailEl,
    tutorPanelResizeEl,
    tutorPanelResizeTopEl,
    tutorPanelResizeLeftEl,
    tutorPanelResizeRightEl,
    tutorPanelResizeBottomEl,
    mainPaneEl,
    inputEl,
    tutorBodyEl,
  } = ctx.dom;

  let boundTutorEventDoc = null;
  let boundTutorHostWin = null;
  let tutorPanelResizeObserver = null;

  const unbindTutorDocListeners = () => {
    if (!boundTutorEventDoc) return;
    const doc = boundTutorEventDoc;
    boundTutorEventDoc = null;
    doc.removeEventListener("pointerover", onTutorTooltipPointerOver);
    doc.removeEventListener("pointerout", onTutorTooltipPointerOut);
    doc.removeEventListener("focusin", onTutorTooltipFocusIn);
    doc.removeEventListener("focusout", onTutorTooltipFocusOut);
    doc.removeEventListener("pointerdown", hideTutorTooltip, true);
    doc.removeEventListener("scroll", hideTutorTooltip, true);
    doc.removeEventListener("wheel", hideTutorTooltip, { capture: true });
    doc.removeEventListener("keydown", onTutorTutorKeyDown, true);
  };

  const syncTutorDocListeners = () => {
    const ownerDoc = getOwnerDoc(root);
    if (ownerDoc === boundTutorEventDoc) return;
    unbindTutorDocListeners();
    boundTutorEventDoc = ownerDoc;
    ownerDoc.addEventListener("pointerover", onTutorTooltipPointerOver);
    ownerDoc.addEventListener("pointerout", onTutorTooltipPointerOut);
    ownerDoc.addEventListener("focusin", onTutorTooltipFocusIn);
    ownerDoc.addEventListener("focusout", onTutorTooltipFocusOut);
    ownerDoc.addEventListener("pointerdown", hideTutorTooltip, true);
    ownerDoc.addEventListener("scroll", hideTutorTooltip, true);
    ownerDoc.addEventListener("wheel", hideTutorTooltip, { capture: true, passive: true });
    ownerDoc.addEventListener("keydown", onTutorTutorKeyDown, true);
  };

  const onTutorHostResize = () => {
    if (appState.disposed) return;
    applyTutorPanelGeometry();
    recenterTutorPinnedNode();
  };

  const unbindTutorHostObservers = () => {
    if (boundTutorHostWin) boundTutorHostWin.removeEventListener?.("resize", onTutorHostResize);
    boundTutorHostWin = null;
    if (tutorPanelResizeObserver) {
      try { tutorPanelResizeObserver.disconnect(); } catch {}
      tutorPanelResizeObserver = null;
    }
  };

  const syncTutorHostObservers = () => {
    const ownerWin = getOwnerWin(root);
    if (ownerWin === boundTutorHostWin) return;
    unbindTutorHostObservers();
    boundTutorHostWin = ownerWin;
    ownerWin.addEventListener?.("resize", onTutorHostResize);
    const TutorResizeObserver = ownerWin.ResizeObserver
      || (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (tutorBodyEl && TutorResizeObserver) {
      tutorPanelResizeObserver = new TutorResizeObserver(onTutorHostResize);
      tutorPanelResizeObserver.observe(tutorBodyEl);
    }
  };

  function tutorPlanGraphNodes(plan) {
    return (Array.isArray(plan?.nodes) ? plan.nodes : []).map((node) => ({
      id: node.key,
      key: node.key,
      title: node.title,
      goal: node.goal,
      summary: node.summary,
      sourceRefs: [...node.sourceRefs],
      prerequisiteIds: [...node.prerequisites],
    }));
  }

  function getTutorBodySize() {
    const bodyEl = mainPaneEl?.parentElement;
    if (!bodyEl) return { width: 0, height: 0 };
    const rect = bodyEl.getBoundingClientRect?.() || { width: 0, height: 0 };
    return {
      width: Number(rect.width) || Number(bodyEl.clientWidth) || 0,
      height: Number(rect.height) || Number(bodyEl.clientHeight) || 0,
    };
  }

  function setTutorPanelInlineGeometry(rect) {
    if (!mainPaneEl || !rect) return;
    mainPaneEl.style.left = `${rect.x}px`;
    mainPaneEl.style.top = `${rect.y}px`;
    mainPaneEl.style.width = `${rect.width}px`;
    mainPaneEl.style.height = `${rect.height}px`;
  }

  function clearTutorPanelInlineGeometry() {
    if (!mainPaneEl) return;
    mainPaneEl.style.left = "";
    mainPaneEl.style.top = "";
    mainPaneEl.style.width = "";
    mainPaneEl.style.height = "";
    tutorPaneEl?.style.removeProperty?.("--tutor-panel-top");
  }

  function applyTutorPanelGeometry() {
    hideTutorTooltip();
    if (!mainPaneEl) return null;
    if (!appActions.isTutorMode()) {
      clearTutorPanelInlineGeometry();
      appState.tutorPanelAppliedRect = null;
      delete mainPaneEl.dataset.locked;
      return null;
    }
    const size = getTutorBodySize();
    if (!(size.width > 0) || !(size.height > 0)) return null;
    const locked = appActions.isTutorGateActive();
    if (locked) appState.tutorPanelDesiredRect = null;
    const desired = locked
      ? defaultTutorPanelRect(size.width, size.height)
      : (appState.tutorPanelDesiredRect || defaultTutorPanelRect(size.width, size.height));
    const applied = clampTutorPanelRect(desired, size.width, size.height);
    if (!applied) return null;
    if (locked) mainPaneEl.dataset.locked = "true";
    else delete mainPaneEl.dataset.locked;
    appState.tutorPanelAppliedRect = applied;
    setTutorPanelInlineGeometry(applied);
    tutorPaneEl.style.setProperty("--tutor-panel-top", `${applied.y}px`);
    return applied;
  }

  function saveTutorPanelGeometry(rect, cleared = false) {
    const projectId = appState.tutorProject?.id || "";
    if (!projectId) return Promise.resolve(false);
    appState.tutorPanelSavePromise = appState.tutorPanelSavePromise.then(async () => {
      if (!appState.tutorProject || appState.tutorProject.id !== projectId) return false;
      const nextProject = { ...appState.tutorProject, updatedAt: Date.now() };
      if (cleared || !rect) delete nextProject.chatPanelRect;
      else nextProject.chatPanelRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      const ok = await appActions.commitTutorProject(nextProject);
      if (!ok) api.notify("会话面板布局保存失败，当前布局仅保留在本次会话中");
      return ok;
    }).catch((error) => {
      api.notify("会话面板布局保存失败：" + errorMessage(error));
      return false;
    });
    return appState.tutorPanelSavePromise;
  }

  function startTutorPanelInteraction(event, mode, edge = "corner") {
    if (!appActions.isTutorMode() || !appState.tutorProject) return;
    if (appActions.isTutorGateActive()) return;
    if (event.button !== undefined && event.button !== 0) return;
    hideTutorTooltip();
    closeTutorNodeMenu();
    event.preventDefault?.();
    event.stopPropagation?.();
    const base = applyTutorPanelGeometry();
    if (!base) return;
    if (appState.activeTutorPanelCleanup) appState.activeTutorPanelCleanup();
    const interactionProjectId = appState.tutorProject.id;
    const ownerDoc = getOwnerDoc(mainPaneEl);
    const ownerWin = getOwnerWin(mainPaneEl);
    const pointerId = event.pointerId;
    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    let lastRect = base;
    let changed = false;
    const onMove = (moveEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      if (appState.disposed || !appActions.isTutorMode() || appState.tutorProject?.id !== interactionProjectId) {
        cleanup();
        return;
      }
      const dx = (Number(moveEvent.clientX) || 0) - startX;
      const dy = (Number(moveEvent.clientY) || 0) - startY;
      const size = getTutorBodySize();
      const applied = mode === "resize"
        ? resizeTutorPanelRect(base, dx, dy, edge, size.width, size.height)
        : clampTutorPanelRect({
            x: base.x + dx,
            y: base.y + dy,
            width: base.width,
            height: base.height,
          }, size.width, size.height);
      if (!applied) return;
      if (applied.x === base.x && applied.y === base.y
          && applied.width === base.width && applied.height === base.height && !changed) return;
      changed = true;
      lastRect = applied;
      appState.tutorPanelDesiredRect = applied;
      appState.tutorPanelAppliedRect = applied;
      setTutorPanelInlineGeometry(applied);
      recenterTutorPinnedNode();
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointermove", onMove);
      ownerDoc.removeEventListener("pointerup", onEnd);
      ownerDoc.removeEventListener("pointercancel", onEnd);
      ownerWin.removeEventListener?.("blur", onEnd);
      if (appState.activeTutorPanelCleanup === cleanup) appState.activeTutorPanelCleanup = null;
    };
    const onEnd = (endEvent) => {
      if (pointerId !== undefined && endEvent?.pointerId !== undefined && endEvent.pointerId !== pointerId) return;
      cleanup();
      if (changed && !appState.disposed && appActions.isTutorMode() && appState.tutorProject?.id === interactionProjectId) {
        void saveTutorPanelGeometry(lastRect);
      }
    };
    ownerDoc.addEventListener("pointermove", onMove);
    ownerDoc.addEventListener("pointerup", onEnd);
    ownerDoc.addEventListener("pointercancel", onEnd);
    ownerWin.addEventListener?.("blur", onEnd);
    appState.activeTutorPanelCleanup = cleanup;
  }

  function onTutorPanelMovePointerDown(event) {
    if (!appActions.isTutorMode() || (event.button !== undefined && event.button !== 0)) return;
    const target = event.target;
    if (target?.closest?.("button, [data-action], input, textarea, select, a, [contenteditable], .columbia-msg, [data-role^='tutor-panel-resize']")) return;
    const chrome = target?.closest?.(
      '[data-role="tutor-panel-handle"], [data-role="tutor-node-summary"], [data-role="tutor-session-actions"]',
    );
    const rect = mainPaneEl.getBoundingClientRect?.();
    const top = Number(event.clientY) - Number(rect?.top);
    let inTopStrip = false;
    if (rect && Number.isFinite(top) && top >= 0 && top <= 64) {
      const nearScrollbar = Boolean(target?.closest?.('[data-role="messages"]'))
        && Number.isFinite(Number(event.clientX))
        && Number(rect.right) - Number(event.clientX) < 20;
      inTopStrip = !nearScrollbar;
    }
    if (!chrome && !inTopStrip) return;
    startTutorPanelInteraction(event, "move");
  }

  function onTutorPanelResizePointerDown(event) {
    startTutorPanelInteraction(event, "resize", "corner");
  }

  function onTutorPanelResizeLeftPointerDown(event) {
    startTutorPanelInteraction(event, "resize", "left");
  }

  function onTutorPanelResizeTopPointerDown(event) {
    startTutorPanelInteraction(event, "resize", "top");
  }

  function onTutorPanelResizeRightPointerDown(event) {
    startTutorPanelInteraction(event, "resize", "right");
  }

  function onTutorPanelResizeBottomPointerDown(event) {
    startTutorPanelInteraction(event, "resize", "bottom");
  }

  function onTutorPanelReset(event) {
    if (!appActions.isTutorMode() || appActions.isTutorGateActive()) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    appState.tutorPanelDesiredRect = null;
    applyTutorPanelGeometry();
    void saveTutorPanelGeometry(null, true);
  }

  function renderTutorToolsHtml(accepted) {
    const button = (action, label, icon, extraClass = "") =>
      `<button type="button" class="columbia-tutor-tool-btn${extraClass ? " " + extraClass : ""}" data-action="${action}" title="${label}" aria-label="${label}">${icon}</button>`;
    const minus = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3.5 8h9"/></svg>`;
    const plus = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>`;
    const fit = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/></svg>`;
    const pencil = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5M3 13l.5-2.8 7.4-7.4a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L5.8 12.5 3 13z"/></svg>`;
    const locate = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="4"/><path d="M8 1.5V4M8 12v2.5M1.5 8H4M12 8h2.5"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/></svg>`;
    const clear = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6.2 4.5V3.3h3.6v1.2M4.7 4.5l.6 8.2h5.4l.6-8.2M6.8 7.2v3.2M9.2 7.2v3.2"/></svg>`;
    return `<div class="columbia-tutor-tools" data-role="tutor-tools">
      ${button("tutor-zoom-out", "缩小", minus)}
      ${button("tutor-zoom-in", "放大", plus)}
      ${button("tutor-fit", "适应画布", fit)}
      ${button("tutor-locate-active", "定位到当前节点", locate)}
      ${accepted ? button("tutor-adjust", "调整学习路径", pencil, "columbia-tutor-adjust-btn") : ""}
      ${accepted ? button("tutor-clear-all", "清空 Tutor", clear) : ""}
    </div>`;
  }

  function renderTutorLegendHtml() {
    return `<div class="columbia-tutor-legend" data-role="tutor-legend" aria-label="路径图例">
      <span class="columbia-tutor-legend-item"><i data-tone="main"></i>主路径</span>
      <span class="columbia-tutor-legend-item"><i data-tone="branch"></i>分支</span>
      <span class="columbia-tutor-legend-item"><i data-tone="group"></i>组合</span>
    </div>`;
  }

  function syncTutorSelectionForProject(project) {
    if (!project) {
      appState.tutorSelectedNodeIds = new Set();
      appState.tutorSelectionProjectId = "";
      return;
    }
    if (appState.tutorSelectionProjectId !== project.id) {
      appState.tutorSelectedNodeIds = new Set();
      appState.tutorSelectionProjectId = project.id;
      return;
    }
    const validIds = new Set((Array.isArray(project.nodes) ? project.nodes : []).map((node) => node.id));
    appState.tutorSelectedNodeIds = new Set([...appState.tutorSelectedNodeIds].filter((id) => validIds.has(id)));
  }

  function setTutorSelectedNodeIds(ids) {
    const validIds = new Set((appState.tutorProject?.nodes || []).map((node) => node.id));
    const next = new Set();
    for (const id of Array.isArray(ids) || ids instanceof Set ? ids : []) {
      if (validIds.has(id)) next.add(id);
    }
    appState.tutorSelectedNodeIds = next;
    updateTutorSelectionUi();
  }

  function updateTutorSelectionUi() {
    const stage = tutorPaneEl?.querySelector?.('[data-role="tutor-canvas"]');
    if (stage) {
      for (const button of stage.querySelectorAll('[data-action="select-tutor-node"]')) {
        const selected = appState.tutorSelectedNodeIds.has(button.dataset.nodeId);
        button.classList.toggle("is-selected", selected);
        button.dataset.selected = selected ? "true" : "false";
        button.setAttribute("aria-pressed", selected ? "true" : "false");
      }
    }
  }

  function toggleTutorNodeSelection(nodeId) {
    if (!appState.ready || appState.disposed || !appState.tutorProject || !appActions.isTutorMode()) return false;
    if (!appState.tutorProject.nodes.some((node) => node.id === nodeId)) return false;
    const next = new Set(appState.tutorSelectedNodeIds);
    if (next.has(nodeId)) next.delete(nodeId);
    else next.add(nodeId);
    setTutorSelectedNodeIds(next);
    return true;
  }

  function applyTutorCamera() {
    hideTutorTooltip();
    if (appState.disposed) return;
    const stage = tutorPaneEl.querySelector('[data-role="tutor-canvas"]');
    if (!stage) return;
    stage.style.transform = `translate(${appState.tutorCamera.x}px, ${appState.tutorCamera.y}px) scale(${appState.tutorCamera.zoom})`;
  }

  function tutorCanvasViewport() {
    return tutorPaneEl.querySelector('[data-role="tutor-canvas-viewport"]');
  }

  function getTutorFitGeometry() {
    const viewport = tutorCanvasViewport();
    if (!viewport) return null;
    const viewRect = viewport.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    let width = Number(viewRect.width) || Number(viewport.clientWidth) || 0;
    let height = Number(viewRect.height) || Number(viewport.clientHeight) || 0;
    if (!(width > 0) || !(height > 0)) {
      const paneRect = tutorPaneEl.getBoundingClientRect?.() || { width: 0, height: 0 };
      width = Number(paneRect.width) || width;
      height = Number(paneRect.height) || height;
    }
    if (!(width > 0) || !(height > 0)) return null;
    const viewTop = Number(viewRect.top) || 0;
    const viewLeft = Number(viewRect.left) || 0;
    let panelLocal = null;
    const panelRect = mainPaneEl?.getBoundingClientRect?.();
    if (panelRect && Number(panelRect.height) > 0) {
      panelLocal = {
        left: (Number(panelRect.left) || 0) - viewLeft,
        top: (Number(panelRect.top) || 0) - viewTop,
        width: Number(panelRect.width) || 0,
        height: Number(panelRect.height) || 0,
      };
    }
    return computeTutorSafeRegion(width, height, panelLocal);
  }

  function fitTutorCanvas(options = {}) {
    const layout = options.layout || appState.tutorActiveLayout;
    const viewKey = options.viewKey || appState.tutorActiveGraphKey;
    if (!layout || !Array.isArray(layout.positioned) || !layout.positioned.length) return false;
    const geometry = getTutorFitGeometry();
    if (!geometry) return false;
    const padding = Number(layout.padding) || 0;
    const bounds = layout.bounds || {
      minX: padding,
      minY: padding,
      maxX: Math.max(padding, layout.width - padding),
      maxY: Math.max(padding, layout.height - padding),
    };
    const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
    const contentHeight = Math.max(1, bounds.maxY - bounds.minY);
    const rawZoom = Math.min(
      geometry.availW / contentWidth,
      geometry.availH / contentHeight,
    );
    const zoom = Math.max(TUTOR_FIT_MIN_ZOOM, Math.min(TUTOR_FIT_MAX_ZOOM, rawZoom));
    appState.tutorCamera.zoom = zoom;
    appState.tutorCamera.x = contentWidth * zoom <= geometry.availW
      ? (geometry.regionLeft + geometry.regionRight) / 2 - (contentWidth * zoom) / 2 - bounds.minX * zoom
      : geometry.regionLeft - bounds.minX * zoom;
    appState.tutorCamera.y = contentHeight * zoom <= geometry.availH
      ? (geometry.regionTop + geometry.regionBottom) / 2 - (contentHeight * zoom) / 2 - bounds.minY * zoom
      : geometry.regionTop - bounds.minY * zoom;
    appState.tutorCameraViewKey = viewKey || "";
    appState.tutorPinnedNodeId = "";
    applyTutorCamera();
    return true;
  }

  function focusTutorGroup(groupId, layout = appState.tutorActiveLayout) {
    const group = layout?.groups?.find((item) => item.id === groupId);
    const geometry = getTutorFitGeometry();
    if (!group || !geometry) return false;
    const availableWidth = Math.max(120, geometry.availW - 48);
    const availableHeight = Math.max(80, geometry.availH - 48);
    const rawZoom = Math.min(
      availableWidth / Math.max(1, group.width),
      availableHeight / Math.max(1, group.height),
      1.12,
    );
    const zoom = Math.max(
      TUTOR_CAMERA_MIN_ZOOM,
      Math.min(TUTOR_CAMERA_MAX_ZOOM, rawZoom),
    );
    appState.tutorCamera.zoom = zoom;
    appState.tutorCamera.x = (geometry.regionLeft + geometry.regionRight) / 2 - (group.x + group.width / 2) * zoom;
    appState.tutorCamera.y = (geometry.regionTop + geometry.regionBottom) / 2 - (group.y + group.height / 2) * zoom;
    appState.tutorPinnedNodeId = "";
    applyTutorCamera();
    return true;
  }

  function locateTutorActiveNode() {
    if (!appState.ready || appState.disposed || !appActions.isTutorMode() || !appState.tutorProject) return false;
    const nodeId = tutorLocateNodeId(appState.tutorProject, appActions.activeSession());
    if (!nodeId) {
      api.notify("当前没有可定位的节点");
      return false;
    }
    const item = appState.tutorActiveLayout?.positioned?.find((candidate) => candidate.id === nodeId);
    if (!item) {
      api.notify("当前节点不在画布中");
      return false;
    }
    const geometry = getTutorFitGeometry();
    if (!geometry) return false;
    const currentZoom = Number(appState.tutorCamera.zoom) > 0 ? Number(appState.tutorCamera.zoom) : 1;
    const zoom = Math.max(TUTOR_LOCATE_MIN_ZOOM, Math.min(TUTOR_LOCATE_MAX_ZOOM, currentZoom));
    appState.tutorCamera.zoom = zoom;
    appState.tutorCamera.x = (geometry.regionLeft + geometry.regionRight) / 2 - (item.x + item.width / 2) * zoom;
    appState.tutorCamera.y = (geometry.regionTop + geometry.regionBottom) / 2 - (item.y + item.height / 2) * zoom;
    appState.tutorPinnedNodeId = nodeId;
    applyTutorCamera();
    return true;
  }

  function recenterTutorPinnedNode() {
    if (!appState.tutorPinnedNodeId || !appActions.isTutorMode() || !appState.tutorProject) return false;
    const item = appState.tutorActiveLayout?.positioned?.find((candidate) => candidate.id === appState.tutorPinnedNodeId);
    if (!item) {
      appState.tutorPinnedNodeId = "";
      return false;
    }
    const geometry = getTutorFitGeometry();
    if (!geometry) return false;
    const zoom = Number(appState.tutorCamera.zoom) > 0 ? Number(appState.tutorCamera.zoom) : 1;
    appState.tutorCamera.x = (geometry.regionLeft + geometry.regionRight) / 2 - (item.x + item.width / 2) * zoom;
    appState.tutorCamera.y = (geometry.regionTop + geometry.regionBottom) / 2 - (item.y + item.height / 2) * zoom;
    applyTutorCamera();
    return true;
  }

  function zoomTutorCanvasAt(nextZoom, point = null) {
    const viewport = tutorCanvasViewport();
    if (!viewport || !appState.tutorActiveLayout) return;
    appState.tutorPinnedNodeId = "";
    const rect = viewport.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const width = Number(rect.width) || Number(viewport.clientWidth) || 0;
    const height = Number(rect.height) || Number(viewport.clientHeight) || 0;
    if (!(width > 0) || !(height > 0)) return;
    const target = point || { x: width / 2, y: height / 2 };
    const worldX = (target.x - appState.tutorCamera.x) / appState.tutorCamera.zoom;
    const worldY = (target.y - appState.tutorCamera.y) / appState.tutorCamera.zoom;
    const zoom = Math.max(
      TUTOR_CAMERA_MIN_ZOOM,
      Math.min(TUTOR_CAMERA_MAX_ZOOM, Number(nextZoom) || appState.tutorCamera.zoom),
    );
    appState.tutorCamera.zoom = zoom;
    appState.tutorCamera.x = target.x - worldX * zoom;
    appState.tutorCamera.y = target.y - worldY * zoom;
    applyTutorCamera();
  }

  function onTutorCanvasWheel(event) {
    if (!appActions.isTutorMode()) return;
    const viewport = event.target?.closest?.('[data-role="tutor-canvas-viewport"]');
    if (!viewport || !appState.tutorActiveLayout) return;
    event.preventDefault?.();
    appState.tutorPinnedNodeId = "";
    if (appState.activeTutorPanCleanup) appState.activeTutorPanCleanup();
    const unit = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? (Number(viewport.clientHeight) || 800) : 1);
    if (event.ctrlKey || event.metaKey) {
      const rect = viewport.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
      const left = Number(rect.left) || 0;
      const top = Number(rect.top) || 0;
      const width = Number(rect.width) || Number(viewport.clientWidth) || 0;
      const height = Number(rect.height) || Number(viewport.clientHeight) || 0;
      const clientX = Number.isFinite(Number(event.clientX)) ? Number(event.clientX) : left + width / 2;
      const clientY = Number.isFinite(Number(event.clientY)) ? Number(event.clientY) : top + height / 2;
      zoomTutorCanvasAt(
        appState.tutorCamera.zoom * Math.exp(-Number(event.deltaY || 0) * unit * 0.002),
        { x: clientX - left, y: clientY - top },
      );
    } else {
      appState.tutorCamera.x -= (event.shiftKey && !event.deltaX ? Number(event.deltaY || 0) : Number(event.deltaX || 0)) * unit;
      if (!event.shiftKey || event.deltaX) appState.tutorCamera.y -= Number(event.deltaY || 0) * unit;
      applyTutorCamera();
    }
  }

  function onTutorCanvasPointerDown(event) {
    if (!appActions.isTutorMode() || (event.button !== undefined && event.button !== 0)) return;
    hideTutorTooltip();
    if (event.target?.closest?.("button, a, input, textarea, select, [data-action], .columbia-tutor-node, .columbia-tutor-branch-group")) return;
    const viewport = event.target?.closest?.('[data-role="tutor-canvas-viewport"]');
    if (!viewport || !appState.tutorActiveLayout) return;
    event.preventDefault?.();
    appState.tutorPinnedNodeId = "";
    if (appState.activeTutorPanCleanup) appState.activeTutorPanCleanup();
    const ownerDoc = getOwnerDoc(tutorPaneEl);
    const ownerWin = getOwnerWin(tutorPaneEl);
    const pointerId = event.pointerId;
    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    const originX = appState.tutorCamera.x;
    const originY = appState.tutorCamera.y;
    let moved = false;
    const onMove = (moveEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      const dx = (Number(moveEvent.clientX) || 0) - startX;
      const dy = (Number(moveEvent.clientY) || 0) - startY;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      appState.tutorCamera.x = originX + dx;
      appState.tutorCamera.y = originY + dy;
      applyTutorCamera();
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointermove", onMove);
      ownerDoc.removeEventListener("pointerup", onUp);
      ownerDoc.removeEventListener("pointercancel", onUp);
      ownerWin.removeEventListener?.("blur", onUp);
      delete tutorPaneEl.dataset.panning;
      if (appState.activeTutorPanCleanup === cleanup) appState.activeTutorPanCleanup = null;
    };
    const onUp = (upEvent) => {
      if (pointerId !== undefined && upEvent?.pointerId !== undefined && upEvent.pointerId !== pointerId) return;
      cleanup();
      if (!moved && appState.tutorSelectedNodeIds.size) setTutorSelectedNodeIds([]);
    };
    ownerDoc.addEventListener("pointermove", onMove);
    ownerDoc.addEventListener("pointerup", onUp);
    ownerDoc.addEventListener("pointercancel", onUp);
    ownerWin.addEventListener?.("blur", onUp);
    appState.activeTutorPanCleanup = cleanup;
    tutorPaneEl.dataset.panning = "";
  }

  function applyTutorActiveLayout(layout) {
    if (!layout) return;
    const stage = tutorPaneEl.querySelector('[data-role="tutor-canvas"]');
    if (!stage) return;
    appState.tutorActiveLayout = layout;
    stage.style.width = `${layout.width}px`;
    stage.style.height = `${layout.height}px`;
    const groupEls = new Map(
      [...stage.querySelectorAll(".columbia-tutor-branch-group[data-branch-group-id]")]
        .map((element) => [element.dataset.branchGroupId, element]),
    );
    for (const group of Array.isArray(layout.groups) ? layout.groups : []) {
      const element = groupEls.get(group.id);
      if (!element) continue;
      element.style.left = `${group.x}px`;
      element.style.top = `${group.y}px`;
      element.style.width = `${group.width}px`;
      element.style.height = `${group.height}px`;
    }
    const svg = stage.querySelector(".columbia-tutor-edges");
    if (svg) {
      svg.setAttribute("width", String(layout.width));
      svg.setAttribute("height", String(layout.height));
      svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
      const edgeEls = [...svg.querySelectorAll(".columbia-tutor-edge")];
      layout.edges.forEach((edge, index) => {
        if (edgeEls[index]) edgeEls[index].setAttribute("d", edge.path);
      });
    }
    const nodeEls = new Map(
      [...stage.querySelectorAll('[data-action="select-tutor-node"]')]
        .map((element) => [element.dataset.nodeId, element]),
    );
    for (const item of layout.positioned) {
      const element = nodeEls.get(item.id);
      if (!element) continue;
      element.style.left = `${item.x}px`;
      element.style.top = `${item.y}px`;
    }
  }

  function onTutorNodeClickCapture(event) {
    const suppressed = appState.tutorNodeDragSuppressClick;
    if (!suppressed) return;
    const button = event.target?.closest?.('[data-action="select-tutor-node"]');
    if (!button || button.dataset.nodeId !== suppressed.nodeId) return;
    appState.tutorNodeDragSuppressClick = null;
    event.preventDefault?.();
    event.stopPropagation?.();
  }

  function getTutorGroupBase(groupId, project = appState.tutorProject, layout = appState.tutorActiveLayout) {
    if (!groupId) return null;
    const stored = normalizeTutorBranchGroupRecord(project?.branchGroups?.[groupId]);
    const group = layout?.groups?.find((item) => item.id === groupId);
    if (!group && !stored) return null;
    const rect = group || stored;
    return {
      name: stored?.name || group?.name || "分支",
      kind: stored?.kind || (group?.kind === "group" ? "group" : "branch"),
      orientation: stored?.orientation || (group?.orientation === "vertical" ? "vertical" : "horizontal"),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      hasMetadata: Boolean(stored),
    };
  }

  function onTutorNodePointerDown(event) {
    if (!appActions.isTutorMode() || !appState.tutorProject || (event.button !== undefined && event.button !== 0)) return;
    const button = event.target?.closest?.('[data-action="select-tutor-node"]');
    if (!button || button.classList.contains("is-preview")) return;
    const nodeId = button.dataset.nodeId || "";
    const project = appState.tutorProject;
    const node = project.nodes.find((item) => item.id === nodeId);
    const layout = appState.tutorActiveLayout;
    const startItem = layout?.positioned?.find((item) => item.id === nodeId);
    if (!node || !startItem) return;
    const nodeGroupId = tutorNodeBranchGroupId(node);
    const dragBranchGroups = { ...(project.branchGroups || {}) };
    hideTutorTooltip();
    closeTutorNodeMenu();
    appState.tutorNodeDragSuppressClick = null;
    if (appState.activeTutorNodeDragCleanup) appState.activeTutorNodeDragCleanup();
    const ownerDoc = getOwnerDoc(tutorPaneEl);
    const ownerWin = getOwnerWin(tutorPaneEl);
    const pointerId = event.pointerId;
    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    const zoom = Number(appState.tutorCamera.zoom) > 0 ? Number(appState.tutorCamera.zoom) : 1;
    const projectId = project.id;
    let moved = false;
    let lastX = startItem.x;
    let lastY = startItem.y;
    const onMove = (moveEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      if (appState.disposed || !appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) {
        cleanup();
        return;
      }
      const dx = (Number(moveEvent.clientX) || 0) - startX;
      const dy = (Number(moveEvent.clientY) || 0) - startY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      if (!moved) {
        moved = true;
        appState.tutorPinnedNodeId = "";
        button.classList.add("is-dragging");
        try { button.setPointerCapture?.(pointerId); } catch {}
      }
      const x = startItem.x + dx / zoom;
      const y = startItem.y + dy / zoom;
      lastX = x;
      lastY = y;
      const positions = {
        ...(appState.tutorProject.nodePositions || {}),
        [nodeId]: { x, y },
      };
      applyTutorActiveLayout(layoutTutorGraph(appState.tutorProject.nodes, {
        positions,
        branchGroups: Object.keys(dragBranchGroups).length ? dragBranchGroups : null,
      }));
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointermove", onMove);
      ownerDoc.removeEventListener("pointerup", onEnd);
      ownerDoc.removeEventListener("pointercancel", onEnd);
      ownerWin.removeEventListener?.("blur", onEnd);
      try { button.releasePointerCapture?.(pointerId); } catch {}
      button.classList.remove("is-dragging");
      if (appState.activeTutorNodeDragCleanup === cleanup) appState.activeTutorNodeDragCleanup = null;
    };
    const onEnd = (endEvent) => {
      if (pointerId !== undefined && endEvent?.pointerId !== undefined && endEvent.pointerId !== pointerId) return;
      cleanup();
      if (!moved) return;
      const suppressed = { nodeId };
      appState.tutorNodeDragSuppressClick = suppressed;
      ownerWin.setTimeout?.(() => {
        if (appState.tutorNodeDragSuppressClick === suppressed) appState.tutorNodeDragSuppressClick = null;
      }, 400);
      if (appState.disposed || !appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) return;
      const current = appState.tutorProject;
      const positions = {
        ...(current.nodePositions || {}),
        [nodeId]: { x: lastX, y: lastY },
      };
      const nextLayout = layoutTutorGraph(current.nodes, {
        positions,
        branchGroups: Object.keys(dragBranchGroups).length ? dragBranchGroups : null,
      });
      const nextGroups = nodeGroupId
        ? withTutorGroupLayoutGeometry(current.branchGroups, nodeGroupId, nextLayout)
        : current.branchGroups;
      const nextProject = {
        ...current,
        nodePositions: positions,
        ...(nodeGroupId && nextGroups && Object.keys(nextGroups).length ? { branchGroups: nextGroups } : {}),
        revision: Math.max(0, Number(current.revision) || 0) + 1,
        updatedAt: Date.now(),
      };
      appState.tutorProject = nextProject;
      appState.tutorIndex = appActions.tutorIndexWithProject("tutor", nextProject);
      applyTutorActiveLayout(nextLayout);
      void appActions.enqueueTutorOptimisticProjectWrite(
        nextProject,
        appState.tutorIndex,
        Promise.resolve(true),
        "节点位置保存失败",
      );
    };
    ownerDoc.addEventListener("pointermove", onMove);
    ownerDoc.addEventListener("pointerup", onEnd);
    ownerDoc.addEventListener("pointercancel", onEnd);
    ownerWin.addEventListener?.("blur", onEnd);
    appState.activeTutorNodeDragCleanup = cleanup;
  }

  function onTutorBranchGroupPointerDown(event) {
    if (!appActions.isTutorMode() || !appState.tutorProject || (event.button !== undefined && event.button !== 0)) return;
    if (appState.activeTutorGroupRenameCleanup) return;
    if (event.target?.closest?.("button, input, textarea, select, a, [data-action], .columbia-tutor-node")) return;
    const groupEl = event.target?.closest?.(".columbia-tutor-branch-group");
    if (!groupEl) return;
    const groupId = groupEl.dataset.branchGroupId || "";
    const project = appState.tutorProject;
    const layout = appState.tutorActiveLayout;
    const layoutGroup = layout?.groups?.find((group) => group.id === groupId);
    const base = getTutorGroupBase(groupId, project, layout);
    if (!layoutGroup || !base) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    hideTutorTooltip();
    closeTutorNodeMenu();
    if (appState.activeTutorGroupDragCleanup) appState.activeTutorGroupDragCleanup();
    const nodeStarts = layout.positioned
      .filter((item) => layoutGroup.nodeIds.includes(item.id))
      .map((item) => ({ id: item.id, x: item.x, y: item.y }));
    if (!nodeStarts.length) return;
    const ownerDoc = getOwnerDoc(tutorPaneEl);
    const ownerWin = getOwnerWin(tutorPaneEl);
    const pointerId = event.pointerId;
    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    const zoom = Number(appState.tutorCamera.zoom) > 0 ? Number(appState.tutorCamera.zoom) : 1;
    const projectId = project.id;
    let moved = false;
    let lastPositions = null;
    let lastGroup = null;
    const onMove = (moveEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      if (appState.disposed || !appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) {
        cleanup();
        return;
      }
      const rawDx = (Number(moveEvent.clientX) || 0) - startX;
      const rawDy = (Number(moveEvent.clientY) || 0) - startY;
      if (!moved && Math.hypot(rawDx, rawDy) < 3) return;
      moved = true;
      appState.tutorPinnedNodeId = "";
      const dx = rawDx / zoom;
      const dy = rawDy / zoom;
      const current = appState.tutorProject;
      const positions = { ...(current.nodePositions || {}) };
      for (const item of nodeStarts) {
        positions[item.id] = { x: item.x + dx, y: item.y + dy };
      }
      const groups = {
        ...(current.branchGroups || {}),
        [groupId]: {
          name: base.name,
          kind: base.kind,
          ...(base.orientation === "vertical" ? { orientation: "vertical" } : {}),
          x: base.x + dx,
          y: base.y + dy,
          width: base.width,
          height: base.height,
        },
      };
      lastPositions = positions;
      lastGroup = groups[groupId];
      applyTutorActiveLayout(layoutTutorGraph(current.nodes, { positions, branchGroups: groups }));
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointermove", onMove);
      ownerDoc.removeEventListener("pointerup", onEnd);
      ownerDoc.removeEventListener("pointercancel", onEnd);
      ownerWin.removeEventListener?.("blur", onEnd);
      try { groupEl.releasePointerCapture?.(pointerId); } catch {}
      if (appState.activeTutorGroupDragCleanup === cleanup) appState.activeTutorGroupDragCleanup = null;
    };
    const onEnd = (endEvent) => {
      if (pointerId !== undefined && endEvent?.pointerId !== undefined && endEvent.pointerId !== pointerId) return;
      cleanup();
      if (!moved || !lastPositions || !lastGroup) return;
      if (appState.disposed || !appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) return;
      const current = appState.tutorProject;
      const positions = { ...(current.nodePositions || {}), ...lastPositions };
      const draftGroups = {
        ...(current.branchGroups || {}),
        [groupId]: {
          name: base.name,
          kind: base.kind,
          ...(base.orientation === "vertical" ? { orientation: "vertical" } : {}),
          x: lastGroup.x,
          y: lastGroup.y,
          width: lastGroup.width,
          height: lastGroup.height,
        },
      };
      const nextLayout = layoutTutorGraph(current.nodes, { positions, branchGroups: draftGroups });
      const nextGroups = withTutorGroupLayoutGeometry(draftGroups, groupId, nextLayout);
      const nextProject = {
        ...current,
        nodePositions: positions,
        branchGroups: nextGroups,
        revision: Math.max(0, Number(current.revision) || 0) + 1,
        updatedAt: Date.now(),
      };
      appState.tutorProject = nextProject;
      appState.tutorIndex = appActions.tutorIndexWithProject("tutor", nextProject);
      applyTutorActiveLayout(nextLayout);
      void appActions.enqueueTutorOptimisticProjectWrite(
        nextProject,
        appState.tutorIndex,
        Promise.resolve(true),
        "分支组位置保存失败",
      );
    };
    ownerDoc.addEventListener("pointermove", onMove);
    ownerDoc.addEventListener("pointerup", onEnd);
    ownerDoc.addEventListener("pointercancel", onEnd);
    ownerWin.addEventListener?.("blur", onEnd);
    try { groupEl.setPointerCapture?.(pointerId); } catch {}
    appState.activeTutorGroupDragCleanup = cleanup;
  }

  function groupSelectedTutorNodes() {
    if (!appState.ready || appState.disposed || !appActions.isTutorMode() || !appState.tutorProject) return false;
    const result = groupTutorSelection(appState.tutorProject, [...appState.tutorSelectedNodeIds]);
    if (!result.ok) {
      api.notify(result.error || "所选节点无法组合到容器");
      return false;
    }
    const nextProject = result.project;
    const nextIndex = appActions.tutorIndexWithProject("tutor", nextProject);
    appState.tutorProject = nextProject;
    appState.tutorIndex = nextIndex;
    appState.tutorSelectedNodeIds = new Set();
    closeTutorNodeMenu();
    closeTutorBlankMenu();
    appActions.renderAll();
    focusTutorGroup(result.groupId, appState.tutorActiveLayout);
    void appActions.enqueueTutorOptimisticProjectWrite(
      nextProject,
      nextIndex,
      Promise.resolve(true),
      "组合容器保存失败",
    );
    return true;
  }

  function ungroupTutorSelectionNodes(groupId) {
    if (!appState.ready || appState.disposed || !appActions.isTutorMode() || !appState.tutorProject) return false;
    const result = ungroupTutorSelectionGroup(appState.tutorProject, groupId);
    if (!result.ok) {
      api.notify(result.error || "无法解除组合");
      return false;
    }
    const nextProject = result.project;
    const nextIndex = appActions.tutorIndexWithProject("tutor", nextProject);
    appState.tutorProject = nextProject;
    appState.tutorIndex = nextIndex;
    const released = new Set(result.nodeIds);
    if ([...appState.tutorSelectedNodeIds].some((id) => released.has(id))) {
      appState.tutorSelectedNodeIds = new Set([...appState.tutorSelectedNodeIds].filter((id) => !released.has(id)));
    }
    closeTutorGroupMenu();
    closeTutorNodeMenu();
    closeTutorBlankMenu();
    appActions.renderAll();
    void appActions.enqueueTutorOptimisticProjectWrite(
      nextProject,
      nextIndex,
      Promise.resolve(true),
      "解除组合保存失败",
    );
    return true;
  }

  function onTutorTutorKeyDown(event) {
    if (event.key !== "Escape" || event.isComposing || !appActions.isTutorMode() || !appState.tutorSelectedNodeIds.size) return;
    if (appState.activeTutorGroupRenameCleanup) return;
    const target = event.target;
    if (target?.closest?.("input, textarea, [contenteditable='true'], .columbia-rename-layer")) return;
    if (appState.activeTutorMarqueeCleanup) appState.activeTutorMarqueeCleanup();
    appState.tutorMarqueeSuppressOnce = false;
    setTutorSelectedNodeIds([]);
  }

  function onTutorPointerDownResetMarqueeSuppression() {
    appState.tutorMarqueeSuppressOnce = false;
    appState.tutorMarqueeSuppressUntil = 0;
  }

  function onTutorMarqueePointerDown(event) {
    if (!appActions.isTutorMode() || !appState.tutorProject || event.button !== 2) return;
    if (event.target?.closest?.("button, a, input, textarea, select, [data-action], .columbia-tutor-node, .columbia-tutor-branch-group, .columbia-tutor-tools, .columbia-tutor-legend, .columbia-tutor-node-menu, .columbia-tutor-group-menu, .columbia-tutor-blank-menu")) return;
    const viewport = event.target?.closest?.('[data-role="tutor-canvas-viewport"]');
    if (!viewport || !appState.tutorActiveLayout) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    closeTutorNodeMenu();
    closeTutorBlankMenu();
    if (appState.activeTutorMarqueeCleanup) appState.activeTutorMarqueeCleanup();
    appState.tutorMarqueeSuppressOnce = false;
    appState.tutorMarqueeSuppressUntil = 0;
    const projectId = appState.tutorProject.id;
    const layout = appState.tutorActiveLayout;
    const ownerDoc = getOwnerDoc(tutorPaneEl);
    const ownerWin = getOwnerWin(tutorPaneEl);
    const marquee = viewport.querySelector(".columbia-tutor-marquee");
    if (!marquee) return;
    const viewRect = viewport.getBoundingClientRect?.() || { left: 0, top: 0 };
    const viewLeft = Number(viewRect.left) || 0;
    const viewTop = Number(viewRect.top) || 0;
    const pointerId = event.pointerId;
    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    const startLocalX = startX - viewLeft;
    const startLocalY = startY - viewTop;
    const baseSelection = new Set(appState.tutorSelectedNodeIds);
    const toggle = Boolean(event.shiftKey || event.ctrlKey || event.metaKey);
    const state = {
      moved: false,
      contextSeen: false,
      pendingBlankMenu: null,
    };
    appState.activeTutorMarqueeState = state;
    const update = (clientX, clientY) => {
      const currentX = clientX - viewLeft;
      const currentY = clientY - viewTop;
      const rect = {
        x: Math.min(startLocalX, currentX),
        y: Math.min(startLocalY, currentY),
        width: Math.abs(currentX - startLocalX),
        height: Math.abs(currentY - startLocalY),
      };
      marquee.hidden = false;
      marquee.style.left = `${rect.x}px`;
      marquee.style.top = `${rect.y}px`;
      marquee.style.width = `${rect.width}px`;
      marquee.style.height = `${rect.height}px`;
      const worldRect = tutorViewportRectToWorld(rect, {
        x: appState.tutorCamera.x,
        y: appState.tutorCamera.y,
        zoom: appState.tutorCamera.zoom,
      });
      setTutorSelectedNodeIds(mergeTutorMarqueeSelection(
        layout,
        worldRect,
        [...baseSelection],
        toggle,
      ));
    };
    const onMove = (moveEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      if (appState.disposed || !appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) {
        cleanup();
        return;
      }
      const clientX = Number(moveEvent.clientX) || 0;
      const clientY = Number(moveEvent.clientY) || 0;
      if (!state.moved && Math.hypot(clientX - startX, clientY - startY) < 4) return;
      state.moved = true;
      update(clientX, clientY);
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointermove", onMove);
      ownerDoc.removeEventListener("pointerup", onUp);
      ownerDoc.removeEventListener("pointercancel", onCancel);
      ownerWin.removeEventListener?.("blur", onCancel);
      marquee.hidden = true;
      marquee.style.width = "0px";
      marquee.style.height = "0px";
      if (appState.activeTutorMarqueeCleanup === cleanup) appState.activeTutorMarqueeCleanup = null;
      if (appState.activeTutorMarqueeState === state) appState.activeTutorMarqueeState = null;
    };
    const finish = (endEvent, allowMenu) => {
      if (endEvent && pointerId !== undefined && endEvent.pointerId !== undefined && endEvent.pointerId !== pointerId) return;
      const wasMoved = state.moved;
      const pending = state.pendingBlankMenu;
      const contextSeen = state.contextSeen;
      if (wasMoved && endEvent) update(Number(endEvent.clientX) || 0, Number(endEvent.clientY) || 0);
      cleanup();
      if (wasMoved) {
        if (!contextSeen) {
          appState.tutorMarqueeSuppressOnce = true;
          appState.tutorMarqueeSuppressUntil = Date.now() + 700;
        }
        return;
      }
      if (allowMenu) {
        const point = pending || (endEvent && Number.isFinite(Number(endEvent.clientX))
          && Number.isFinite(Number(endEvent.clientY))
          ? { clientX: Number(endEvent.clientX), clientY: Number(endEvent.clientY) }
          : { clientX: startX, clientY: startY });
        appState.tutorMarqueeSuppressOnce = true;
        appState.tutorMarqueeSuppressUntil = Date.now() + 700;
        openTutorBlankMenu(point.clientX, point.clientY);
      }
    };
    const onUp = (upEvent) => finish(upEvent, true);
    const onCancel = () => finish(null, false);
    ownerDoc.addEventListener("pointermove", onMove);
    ownerDoc.addEventListener("pointerup", onUp);
    ownerDoc.addEventListener("pointercancel", onCancel);
    ownerWin.addEventListener?.("blur", onCancel);
    appState.activeTutorMarqueeCleanup = cleanup;
  }

  function openTutorBranchGroupRename(groupId) {
    if (!appActions.isTutorMode() || !appState.tutorProject || !groupId) return;
    if (appState.activeTutorGroupRenameCleanup) appState.activeTutorGroupRenameCleanup();
    const project = appState.tutorProject;
    const projectId = project.id;
    const stage = tutorPaneEl.querySelector('[data-role="tutor-canvas"]');
    const groupEl = stage?.querySelector(`.columbia-tutor-branch-group[data-branch-group-id="${groupId}"]`);
    const label = groupEl?.querySelector(".columbia-tutor-branch-group-label");
    const base = getTutorGroupBase(groupId, project, appState.tutorActiveLayout);
    if (!groupEl || !label || !base) return;
    const kindLabel = base.kind === "group" ? "容器名称" : "分支名称";
    const ownerDoc = getOwnerDoc(root);
    const input = ownerDoc.createElement("input");
    input.type = "text";
    input.className = "columbia-tutor-branch-group-input";
    input.maxLength = 120;
    input.value = base.name;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", kindLabel);
    label.hidden = true;
    groupEl.appendChild(input);
    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      input.remove();
      label.hidden = false;
      if (appState.activeTutorGroupRenameCleanup === cleanup) {
        appState.activeTutorGroupRenameCleanup = null;
        appState.activeTutorGroupRenameGroupId = "";
      }
    };
    const close = (focusLabel = true) => {
      cleanup();
      if (focusLabel) label.focus?.();
    };
    const commit = (fromBlur = false) => {
      if (finished) return;
      const name = input.value.replace(/\s+/g, " ").trim();
      if (!name) {
        api.notify(`${kindLabel}不能为空`);
        if (fromBlur) close(false);
        else { input.focus(); input.select?.(); }
        return;
      }
      if (Array.from(name).length > 120) {
        api.notify(`${kindLabel}最多 120 个字符`);
        if (fromBlur) close(false);
        else { input.focus(); input.select?.(); }
        return;
      }
      const current = appState.tutorProject;
      if (!appActions.isTutorMode() || !current || current.id !== projectId) {
        close(false);
        return;
      }
      const layoutGroup = appState.tutorActiveLayout?.groups?.find((group) => group.id === groupId);
      const stored = normalizeTutorBranchGroupRecord(current.branchGroups?.[groupId]);
      const rect = layoutGroup
        ? { x: layoutGroup.x, y: layoutGroup.y, width: layoutGroup.width, height: layoutGroup.height }
        : (stored || { x: base.x, y: base.y, width: base.width, height: base.height });
      const nextProject = {
        ...current,
        branchGroups: {
          ...(current.branchGroups || {}),
          [groupId]: {
            name,
            kind: base.kind,
            ...(base.orientation === "vertical" ? { orientation: "vertical" } : {}),
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          },
        },
        revision: Math.max(0, Number(current.revision) || 0) + 1,
        updatedAt: Date.now(),
      };
      appState.tutorProject = nextProject;
      appState.tutorIndex = appActions.tutorIndexWithProject("tutor", nextProject);
      label.textContent = name;
      if (layoutGroup) layoutGroup.name = name;
      close(true);
      void appActions.enqueueTutorOptimisticProjectWrite(
        nextProject,
        appState.tutorIndex,
        Promise.resolve(true),
        "分支名称保存失败",
      );
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        commit(false);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    });
    input.addEventListener("blur", () => commit(true));
    appState.activeTutorGroupRenameCleanup = cleanup;
    appState.activeTutorGroupRenameGroupId = groupId;
    input.focus();
    try { input.select?.(); } catch {}
  }

  function renderTutorGraphHtml(nodes, options = {}) {
    const interactive = options.interactive !== false;
    const preview = Boolean(options.preview);
    const activeNodeId = options.activeNodeId || "";
    const sourceText = String(options.sourceText ?? "");
    const layout = options.layout || layoutTutorGraph(nodes);
    const selectedIds = new Set(
      options.selectedNodeIds instanceof Set
        ? [...options.selectedNodeIds]
        : (Array.isArray(options.selectedNodeIds) ? options.selectedNodeIds : []),
    );
    const edges = layout.edges.map((edge) => {
      const tone = ["main", "branch", "group"].includes(edge.tone) ? edge.tone : "main";
      return `<path class="columbia-tutor-edge is-${tone}" data-edge-tone="${tone}" d="${escapeHtml(edge.path)}" marker-end="url(#${escapeHtml(appState.tutorArrowIds[tone])})" />`;
    }).join("");
    const groupsHtml = (Array.isArray(layout.groups) ? layout.groups : []).map((group) => {
      const tone = group.kind === "group" ? "group" : "branch";
      const orientation = group.orientation === "vertical" ? "vertical" : "horizontal";
      return `<div class="columbia-tutor-branch-group is-${tone}${orientation === "vertical" ? " is-vertical" : ""}" data-tone="${tone}" data-kind="${tone}" data-orientation="${orientation}" data-branch-group-id="${escapeHtml(group.id)}" style="left:${group.x}px;top:${group.y}px;width:${group.width}px;height:${group.height}px"><button type="button" class="columbia-tutor-branch-group-label" data-action="rename-tutor-branch-group" data-branch-group-id="${escapeHtml(group.id)}">${escapeHtml(group.name || (tone === "group" ? "组合" : "分支"))}</button></div>`;
    }).join("");
    const nodesHtml = layout.positioned.map((item) => {
      const node = item.node;
      const active = interactive && activeNodeId === node.id;
      const nodeGroupId = tutorNodeBranchGroupId(node);
      const group = nodeGroupId
        ? (Array.isArray(layout.groups) ? layout.groups.find((candidate) => candidate.id === nodeGroupId) : null)
        : null;
      const tone = group?.kind === "group" ? "group" : (group ? "branch" : "main");
      const selected = interactive && selectedIds.has(node.id);
      const className = `columbia-tutor-node is-${tone}${active ? " is-active" : ""}${selected ? " is-selected" : ""}${preview ? " is-preview" : ""}`;
      const depthOpacity = Math.max(0.32, 0.9 - item.layer * 0.12).toFixed(2);
      const content = `<span class="columbia-tutor-node-meta">
          <span class="columbia-tutor-node-index">${String(item.order).padStart(2, "0")}</span>
          <span class="columbia-tutor-node-depth" data-depth="${item.layer}" style="opacity:${depthOpacity}"></span>
        </span>
        <span class="columbia-tutor-node-title">${escapeHtml(node.title)}</span>
        <span class="columbia-tutor-node-goal">${escapeHtml(node.goal)}</span>
        ${renderTutorNodeSourceHtml(node, sourceText)}`;
      const style = `left:${item.x}px;top:${item.y}px;width:${item.width}px;height:${item.height}px`;
      if (!interactive) {
        return `<div class="${className}" data-node-id="${escapeHtml(node.id)}" data-tone="${tone}" data-selected="false" style="${style}">
          ${content}
        </div>`;
      }
      return `<button type="button" class="${className}" data-action="select-tutor-node" data-node-id="${escapeHtml(node.id)}" data-tone="${tone}" data-selected="${selected ? "true" : "false"}" aria-pressed="${selected ? "true" : "false"}" aria-current="${active ? "true" : "false"}" style="${style}">
        ${content}
      </button>`;
    }).join("");
    const transform = `translate(${appState.tutorCamera.x}px, ${appState.tutorCamera.y}px) scale(${appState.tutorCamera.zoom})`;
    const arrowMarkers = ["main", "branch", "group"].map((tone) =>
      `<marker id="${escapeHtml(appState.tutorArrowIds[tone])}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="columbia-tutor-arrow" data-tone="${tone}" d="M 0 0 L 10 5 L 0 10 z" /></marker>`
    ).join("");
    return `<div class="columbia-tutor-canvas-viewport" data-role="tutor-canvas-viewport">
      <div class="columbia-tutor-canvas" data-role="tutor-canvas" style="width:${layout.width}px;height:${layout.height}px;transform:${transform}">
        ${groupsHtml}
        <svg class="columbia-tutor-edges" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" aria-hidden="true">
          <defs>${arrowMarkers}</defs>
          ${edges}
        </svg>
        ${nodesHtml}
      </div>
      <div class="columbia-tutor-marquee" data-role="tutor-marquee" hidden></div>
    </div>`;
  }

  function renderTutorDecisionButtonsHtml() {
    return `<button type="button" class="columbia-tutor-primary-btn" data-action="tutor-accept-plan">采用新方案</button>
      <button type="button" class="columbia-tutor-btn" data-action="tutor-keep-current">保留当前路径</button>`;
  }

  function updateTutorSessionActions(planState, accepted, adjusting) {
    if (!tutorSessionActionsEl) return;
    const visible = appActions.isTutorMode() && accepted && adjusting
      && planState?.status === "ready" && planState.proposal;
    tutorSessionActionsEl.hidden = !visible;
    tutorSessionActionsEl.innerHTML = visible ? renderTutorDecisionButtonsHtml() : "";
  }

  function renderTutorNodeSummary() {
    if (!tutorNodeSummaryEl) return;
    const session = appActions.activeSession();
    const meta = normalizeTutorSessionMeta(session?.tutor);
    const project = appState.tutorProject;
    const node = appActions.isTutorMode() && project && meta?.projectId === project.id && meta.role === "node"
      ? project.nodes.find((item) => item.id === meta.nodeId) || null
      : null;
    if (!node) {
      tutorNodeSummaryEl.hidden = true;
      tutorNodeSummaryTitleEl.textContent = "";
      tutorNodeSummaryDetailEl.textContent = "";
      return;
    }
    tutorNodeSummaryTitleEl.textContent = node.title;
    tutorNodeSummaryDetailEl.textContent = node.goal || node.summary || "";
    tutorNodeSummaryEl.hidden = false;
  }

  function renderTutorPane() {
    renderTutorNodeSummary();
    if (appState.activeTutorGroupRenameCleanup) appState.activeTutorGroupRenameCleanup();
    if (!appActions.isTutorMode() || !appState.tutorProject) {
      appState.tutorSelectedNodeIds = new Set();
      appState.tutorSelectionProjectId = "";
    }
    if (appState.activeTutorBlankMenuCleanup
        && (!appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== appState.activeTutorBlankMenuProjectId)) {
      closeTutorBlankMenu();
    }
    if (appState.activeTutorNodeMenuCleanup
        && (!appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== appState.activeTutorNodeMenuProjectId)) {
      closeTutorNodeMenu();
    }
    if (appState.activeTutorGroupMenuCleanup
        && (!appActions.isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== appState.activeTutorGroupMenuProjectId)) {
      closeTutorGroupMenu();
    }
    if (!tutorPaneEl) return;
    const tutor = appActions.isTutorMode();
    tutorPaneEl.hidden = !tutor;
    if (!tutor) {
      tutorPaneEl.innerHTML = "";
      delete tutorPaneEl.dataset.viewKey;
      appState.tutorActiveLayout = null;
      appState.tutorActiveGraphKey = "";
      clearTutorPanelInlineGeometry();
      appState.tutorPanelAppliedRect = null;
      updateTutorSessionActions(null, false, false);
      return;
    }
    const project = appState.tutorProject;
    const panelProjectId = project?.id || "";
    if (appState.tutorPanelProjectId !== panelProjectId) {
      appState.tutorPanelProjectId = panelProjectId;
      appState.tutorPanelDesiredRect = project?.chatPanelRect ? { ...project.chatPanelRect } : null;
    }
    applyTutorPanelGeometry();
    if (!project) {
      appState.tutorActiveLayout = null;
      appState.tutorActiveGraphKey = "";
      tutorPaneEl.innerHTML = `<div class="columbia-tutor-empty"><p>回答几个问题后，这里会生成学习路径</p></div>`;
      updateTutorSessionActions(null, false, false);
      return;
    }
    const active = appActions.activeSession();
    const activeTutorMeta = normalizeTutorSessionMeta(active?.tutor);
    if (activeTutorMeta?.role === "branch" && activeTutorMeta.projectId === project.id) {
      appActions.scheduleTutorBranchPlanApply(active.id);
    }
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId) || null;
    const planState = appActions.activeTutorPlanState(project, onboarding);
    const accepted = project.nodes.length > 0;
    const adjusting = active?.tutor?.role === "onboarding";
    if (accepted) syncTutorSelectionForProject(project);
    else {
      appState.tutorSelectedNodeIds = new Set();
      appState.tutorSelectionProjectId = project.id;
    }
    if (!accepted) appActions.scheduleInitialTutorPlanApply(project, planState);
    let graphNodes = null;
    let layout = null;
    let interactive = false;
    let preview = false;
    let graphKey = "";
    let body = "";
    if (planState.status === "ready" && planState.proposal && (!accepted || adjusting)) {
      graphNodes = tutorPlanGraphNodes(planState.proposal);
      interactive = false;
      preview = true;
      graphKey = `${project.id}:preview:${planState.hash}`;
    } else if (!accepted) {
      if (appActions.isTutorGateActive()) {
        body = "";
      } else {
        const hint = planState.status === "pending"
          ? "正在了解你的基础"
          : (planState.status === "invalid" ? "方案暂不可用" : "回答几个问题后，这里会生成学习路径");
        body = `<div class="columbia-tutor-empty"${planState.status === "pending" ? ' role="status"' : ""}><p>${escapeHtml(hint)}</p></div>`;
      }
    } else {
      graphNodes = project.nodes;
      interactive = true;
      const graphHash = project.acceptedPlanHash
        || hashTextFingerprint(JSON.stringify(project.nodes.map((node) => [node.id, node.key, node.title, node.goal, node.prerequisiteIds])));
      graphKey = `${project.id}:graph:${graphHash}`;
    }
    if (graphNodes) {
      if (!interactive) {
        appState.tutorSelectedNodeIds = new Set();
        appState.tutorSelectionProjectId = project.id;
      }
      layout = layoutTutorGraph(graphNodes, {
        positions: accepted ? project.nodePositions : null,
        branchGroups: accepted ? project.branchGroups : null,
      });
      body = renderTutorGraphHtml(graphNodes, {
        layout,
        interactive,
        preview,
        activeNodeId: project.activeNodeId,
        sourceText: project.sourceText,
        selectedNodeIds: appState.tutorSelectedNodeIds,
      });
    }
    appState.tutorActiveLayout = layout;
    appState.tutorActiveGraphKey = graphKey;
    tutorPaneEl.innerHTML = layout
      ? `${body}${renderTutorToolsHtml(accepted)}${accepted ? renderTutorLegendHtml() : ""}`
      : body;
    if (layout) updateTutorSelectionUi();
    updateTutorSessionActions(planState, accepted, adjusting);
    if (layout) {
      if (graphKey !== appState.tutorCameraViewKey) {
        appState.tutorPinnedNodeId = "";
        const fitted = fitTutorCanvas({ layout, viewKey: graphKey });
        if (!fitted) {
          const win = getOwnerWin(tutorPaneEl);
          win.requestAnimationFrame?.(() => {
            if (appState.disposed || !appActions.isTutorMode() || appState.tutorActiveGraphKey !== graphKey || appState.tutorCameraViewKey === graphKey) return;
            fitTutorCanvas({ layout: appState.tutorActiveLayout, viewKey: graphKey });
          });
        }
      } else {
        if (!recenterTutorPinnedNode()) applyTutorCamera();
      }
    }
    if (appState.pendingTutorNodeFocusId) {
      const targetId = appState.pendingTutorNodeFocusId;
      appState.pendingTutorNodeFocusId = "";
      const target = [...tutorPaneEl.querySelectorAll('[data-action="select-tutor-node"]')]
        .find((button) => button.dataset.nodeId === targetId);
      if (target) target.focus({ preventScroll: true });
      else inputEl.focus();
    }
  }

  function ensureTutorTooltip() {
    if (appState.tutorTooltipEl?.isConnected) return appState.tutorTooltipEl;
    const doc = getOwnerDoc(root);
    const element = doc.createElement("div");
    element.className = "columbia-tutor-tooltip";
    element.dataset.role = "tutor-tooltip";
    element.setAttribute("role", "tooltip");
    element.hidden = true;
    element.innerHTML = `<div class="columbia-tutor-tooltip-head">
        <span class="columbia-tutor-tooltip-title">定位原文</span>
        <span class="columbia-tutor-tooltip-line"></span>
      </div>
      <div class="columbia-tutor-tooltip-ref"></div>`;
    root.appendChild(element);
    appState.tutorTooltipEl = element;
    return element;
  }

  function hideTutorTooltip() {
    if (appState.tutorTooltipEl) appState.tutorTooltipEl.hidden = true;
    appState.tutorTooltipTarget = null;
  }

  function resolveTutorTooltipTarget(target) {
    if (!target || typeof target.closest !== "function") return null;
    const source = target.closest("[data-tutor-source]");
    if (!source || !root.contains(source)) return null;
    return { element: source, text: source.dataset.tutorSource || "" };
  }

  function showTutorTooltip(target) {
    const resolved = resolveTutorTooltipTarget(target);
    if (!resolved) {
      hideTutorTooltip();
      return;
    }
    const element = ensureTutorTooltip();
    element.dataset.kind = "source";
    const ref = resolved.text;
    const line = resolved.element.dataset.tutorSourceLine || "";
    element.querySelector(".columbia-tutor-tooltip-title").textContent = "定位原文";
    element.querySelector(".columbia-tutor-tooltip-line").textContent = line ? `L${line}` : "";
    element.querySelector(".columbia-tutor-tooltip-ref").textContent = ref;
    appState.tutorTooltipTarget = resolved.element;
    element.hidden = false;
    element.style.visibility = "hidden";
    const rootRect = root.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const targetRect = target.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const rootWidth = Number(rootRect.width) || Number(root.clientWidth) || 0;
    const rootHeight = Number(rootRect.height) || Number(root.clientHeight) || 0;
    const tipWidth = Number(element.offsetWidth) || 260;
    const tipHeight = Number(element.offsetHeight) || 50;
    const position = computeTutorTooltipPosition(
      {
        x: (Number(targetRect.left) || 0) - (Number(rootRect.left) || 0),
        y: (Number(targetRect.top) || 0) - (Number(rootRect.top) || 0),
        width: Number(targetRect.width) || 0,
        height: Number(targetRect.height) || 0,
      },
      { width: tipWidth, height: tipHeight },
      { width: rootWidth, height: rootHeight },
      { gap: 7, margin: 6 },
    );
    element.style.left = `${position.left}px`;
    element.style.top = `${position.top}px`;
    element.style.visibility = "visible";
  }

  function onTutorTooltipPointerOver(event) {
    const resolved = resolveTutorTooltipTarget(event.target);
    if (!resolved) return;
    showTutorTooltip(resolved.element);
  }

  function onTutorTooltipPointerOut(event) {
    const resolved = resolveTutorTooltipTarget(event.target);
    if (!resolved || resolved.element !== appState.tutorTooltipTarget) return;
    const related = event.relatedTarget;
    if (related && resolved.element.contains?.(related)) return;
    hideTutorTooltip();
  }

  function onTutorTooltipFocusIn(event) {
    const resolved = resolveTutorTooltipTarget(event.target);
    if (resolved) showTutorTooltip(resolved.element);
  }

  function onTutorTooltipFocusOut(event) {
    const resolved = resolveTutorTooltipTarget(event.target);
    if (!resolved || resolved.element !== appState.tutorTooltipTarget) return;
    const related = event.relatedTarget;
    if (related && resolved.element.contains?.(related)) return;
    hideTutorTooltip();
  }

  function closeTutorNodeMenu() {
    if (appState.activeTutorNodeMenuCleanup) appState.activeTutorNodeMenuCleanup();
  }

  function closeTutorGroupMenu() {
    if (appState.activeTutorGroupMenuCleanup) appState.activeTutorGroupMenuCleanup();
  }

  function closeTutorBlankMenu() {
    if (appState.activeTutorBlankMenuCleanup) appState.activeTutorBlankMenuCleanup();
  }

  function openTutorBlankMenu(clientX, clientY) {
    closeTutorBlankMenu();
    closeTutorNodeMenu();
    closeTutorGroupMenu();
    const project = appState.tutorProject;
    if (!project || !appActions.isTutorMode()) return;
    const ownerDoc = getOwnerDoc(root);
    const menu = ownerDoc.createElement("div");
    menu.className = "columbia-tutor-blank-menu";
    menu.dataset.role = "tutor-blank-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "画布操作");
    const count = appState.tutorSelectedNodeIds.size;
    menu.innerHTML = `
      <button type="button" role="menuitem" data-tutor-blank-action="group" ${count >= 2 ? "" : "disabled"}>将已选节点组合到容器</button>
      <button type="button" role="menuitem" data-tutor-blank-action="select-all">全选节点</button>
      <button type="button" role="menuitem" data-tutor-blank-action="clear">取消选择</button>`;
    root.appendChild(menu);
    const rootRect = root.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const rootWidth = Number(rootRect.width) || Number(root.clientWidth) || 0;
    const rootHeight = Number(rootRect.height) || Number(root.clientHeight) || 0;
    const menuWidth = Number(menu.offsetWidth) || 206;
    const menuHeight = Number(menu.offsetHeight) || 112;
    const localX = Number.isFinite(Number(clientX)) ? Number(clientX) - (Number(rootRect.left) || 0) : 6;
    const localY = Number.isFinite(Number(clientY)) ? Number(clientY) - (Number(rootRect.top) || 0) : 6;
    const maxX = Math.max(6, rootWidth - menuWidth - 6);
    const maxY = Math.max(6, rootHeight - menuHeight - 6);
    menu.style.left = `${Math.max(6, Math.min(maxX, localX))}px`;
    menu.style.top = `${Math.max(6, Math.min(maxY, localY))}px`;
    const onPointerDown = (event) => {
      if (!menu.contains(event.target)) closeTutorBlankMenu();
    };
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      closeTutorBlankMenu();
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointerdown", onPointerDown, true);
      ownerDoc.removeEventListener("keydown", onKeyDown, true);
      menu.remove();
      if (appState.activeTutorBlankMenuCleanup === cleanup) {
        appState.activeTutorBlankMenuCleanup = null;
        appState.activeTutorBlankMenuProjectId = "";
      }
    };
    menu.addEventListener("click", (event) => {
      const item = event.target?.closest?.("[data-tutor-blank-action]");
      if (!item) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (item.disabled) return;
      const action = item.dataset.tutorBlankAction;
      closeTutorBlankMenu();
      if (action === "group") void groupSelectedTutorNodes();
      else if (action === "select-all") {
        setTutorSelectedNodeIds((appState.tutorProject?.nodes || []).map((node) => node.id));
      } else if (action === "clear") {
        setTutorSelectedNodeIds([]);
      }
    });
    ownerDoc.addEventListener("pointerdown", onPointerDown, true);
    ownerDoc.addEventListener("keydown", onKeyDown, true);
    appState.activeTutorBlankMenuCleanup = cleanup;
    appState.activeTutorBlankMenuProjectId = project.id;
  }

  function openTutorGroupMenu(groupId, clientX, clientY) {
    closeTutorGroupMenu();
    closeTutorNodeMenu();
    closeTutorBlankMenu();
    const project = appState.tutorProject;
    if (!project || !appActions.isTutorMode() || !groupId) return;
    const ownerDoc = getOwnerDoc(root);
    const menu = ownerDoc.createElement("div");
    menu.className = "columbia-tutor-node-menu columbia-tutor-group-menu";
    menu.dataset.role = "tutor-group-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "容器操作");
    menu.innerHTML = `<button type="button" role="menuitem" data-tutor-menu-action="ungroup" data-group-id="${escapeHtml(groupId)}">解除组合</button>`;
    root.appendChild(menu);
    const rootRect = root.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const rootWidth = Number(rootRect.width) || Number(root.clientWidth) || 0;
    const rootHeight = Number(rootRect.height) || Number(root.clientHeight) || 0;
    const menuWidth = Number(menu.offsetWidth) || 140;
    const menuHeight = Number(menu.offsetHeight) || 42;
    const rawX = Number(clientX);
    const rawY = Number(clientY);
    const localX = Number.isFinite(rawX) ? rawX - (Number(rootRect.left) || 0) : 6;
    const localY = Number.isFinite(rawY) ? rawY - (Number(rootRect.top) || 0) : 6;
    const maxX = Math.max(6, rootWidth - menuWidth - 6);
    const maxY = Math.max(6, rootHeight - menuHeight - 6);
    menu.style.left = `${Math.max(6, Math.min(maxX, localX))}px`;
    menu.style.top = `${Math.max(6, Math.min(maxY, localY))}px`;
    const onPointerDown = (event) => {
      if (!menu.contains(event.target)) closeTutorGroupMenu();
    };
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      closeTutorGroupMenu();
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointerdown", onPointerDown, true);
      ownerDoc.removeEventListener("keydown", onKeyDown, true);
      menu.remove();
      if (appState.activeTutorGroupMenuCleanup === cleanup) {
        appState.activeTutorGroupMenuCleanup = null;
        appState.activeTutorGroupMenuProjectId = "";
      }
    };
    menu.addEventListener("click", (event) => {
      const item = event.target?.closest?.("[data-tutor-menu-action]");
      if (!item) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (item.disabled) return;
      const action = item.dataset.tutorMenuAction;
      closeTutorGroupMenu();
      if (action === "ungroup") ungroupTutorSelectionNodes(item.dataset.groupId || groupId);
    });
    ownerDoc.addEventListener("pointerdown", onPointerDown, true);
    ownerDoc.addEventListener("keydown", onKeyDown, true);
    appState.activeTutorGroupMenuCleanup = cleanup;
    appState.activeTutorGroupMenuProjectId = project.id;
  }

  function onTutorNodeContextMenu(event) {
    if (!appActions.isTutorMode() || !appState.tutorProject) return;
    hideTutorTooltip();
    if (appState.activeTutorMarqueeState) {
      event.preventDefault?.();
      event.stopPropagation?.();
      appState.activeTutorMarqueeState.contextSeen = true;
      if (!appState.activeTutorMarqueeState.moved) {
        appState.activeTutorMarqueeState.pendingBlankMenu = {
          clientX: event.clientX,
          clientY: event.clientY,
        };
      }
      return;
    }
    if (appState.tutorMarqueeSuppressOnce && Date.now() <= appState.tutorMarqueeSuppressUntil) {
      appState.tutorMarqueeSuppressOnce = false;
      event.preventDefault?.();
      event.stopPropagation?.();
      return;
    }
    const preview = event.target?.closest?.(".columbia-tutor-node.is-preview");
    if (preview) {
      event.preventDefault?.();
      return;
    }
    const button = event.target?.closest?.('[data-action="select-tutor-node"]');
    if (button) {
      const node = appState.tutorProject.nodes.find((item) => item.id === button.dataset.nodeId);
      if (!node) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (!appState.tutorSelectedNodeIds.has(node.id)) setTutorSelectedNodeIds([node.id]);
      openTutorNodeMenu(node, event.clientX, event.clientY);
      return;
    }
    const groupEl = event.target?.closest?.(".columbia-tutor-branch-group");
    if (groupEl && !event.target?.closest?.("input, textarea, select, [contenteditable='true']")) {
      event.preventDefault?.();
      event.stopPropagation?.();
      closeTutorNodeMenu();
      closeTutorBlankMenu();
      closeTutorGroupMenu();
      const groupId = groupEl.dataset.branchGroupId || "";
      const groupBase = getTutorGroupBase(groupId, appState.tutorProject, appState.tutorActiveLayout);
      if (groupBase?.kind === "group") openTutorGroupMenu(groupId, event.clientX, event.clientY);
      return;
    }
    const viewport = event.target?.closest?.('[data-role="tutor-canvas-viewport"]');
    if (!viewport || !appState.tutorActiveLayout) return;
    if (event.target?.closest?.("button, a, input, textarea, select, [data-action], .columbia-tutor-node, .columbia-tutor-branch-group, .columbia-tutor-tools, .columbia-tutor-legend, .columbia-tutor-node-menu, .columbia-tutor-group-menu, .columbia-tutor-blank-menu")) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    openTutorBlankMenu(event.clientX, event.clientY);
  }

  function openTutorNodeMenu(node, clientX, clientY) {
    closeTutorNodeMenu();
    closeTutorGroupMenu();
    const project = appState.tutorProject;
    if (!project || !node) return;
    const nodeGroupId = tutorNodeBranchGroupId(node);
    const nodeGroupBase = nodeGroupId ? getTutorGroupBase(nodeGroupId, project, appState.tutorActiveLayout) : null;
    const canUngroup = nodeGroupBase?.kind === "group";
    const menu = getOwnerDoc(root).createElement("div");
    menu.className = "columbia-tutor-node-menu";
    menu.dataset.role = "tutor-node-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "节点操作");
    menu.innerHTML = `
      <button type="button" role="menuitem" data-tutor-menu-action="branch">新建分支</button>
      ${canUngroup ? `<button type="button" role="menuitem" data-tutor-menu-action="ungroup" data-group-id="${escapeHtml(nodeGroupId)}">解除组合</button>` : ""}
      ${appState.tutorSelectedNodeIds.size >= 2 ? `<button type="button" role="menuitem" data-tutor-menu-action="group-selection">将已选 ${appState.tutorSelectedNodeIds.size} 个节点组合到容器</button>` : ""}
      ${node.sourceRefs?.length ? '<button type="button" role="menuitem" data-tutor-menu-action="locate">定位原文</button>' : ""}`;
    root.appendChild(menu);
    const rootRect = root.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const rootWidth = Number(rootRect.width) || Number(root.clientWidth) || 0;
    const rootHeight = Number(rootRect.height) || Number(root.clientHeight) || 0;
    const menuWidth = Number(menu.offsetWidth) || 184;
    const menuHeight = Number(menu.offsetHeight) || 78;
    const rawX = Number(clientX);
    const rawY = Number(clientY);
    const localX = Number.isFinite(rawX) ? rawX - (Number(rootRect.left) || 0) : 6;
    const localY = Number.isFinite(rawY) ? rawY - (Number(rootRect.top) || 0) : 6;
    const maxX = Math.max(6, rootWidth - menuWidth - 6);
    const maxY = Math.max(6, rootHeight - menuHeight - 6);
    menu.style.left = `${Math.max(6, Math.min(maxX, localX))}px`;
    menu.style.top = `${Math.max(6, Math.min(maxY, localY))}px`;
    const ownerDoc = getOwnerDoc(root);
    const onPointerDown = (event) => {
      if (!menu.contains(event.target)) closeTutorNodeMenu();
    };
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      closeTutorNodeMenu();
    };
    const cleanup = () => {
      ownerDoc.removeEventListener("pointerdown", onPointerDown, true);
      ownerDoc.removeEventListener("keydown", onKeyDown, true);
      menu.remove();
      if (appState.activeTutorNodeMenuCleanup === cleanup) {
        appState.activeTutorNodeMenuCleanup = null;
        appState.activeTutorNodeMenuProjectId = "";
      }
    };
    menu.addEventListener("click", (event) => {
      const item = event.target?.closest?.("[data-tutor-menu-action]");
      if (!item) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      const action = item.dataset.tutorMenuAction;
      closeTutorNodeMenu();
      if (action === "branch") void appActions.startTutorBranchSession(node.id);
      else if (action === "ungroup") ungroupTutorSelectionNodes(item.dataset.groupId || nodeGroupId);
      else if (action === "group-selection") void groupSelectedTutorNodes();
      else if (action === "locate") void appActions.locateTutorSourceRef(node.sourceRefs?.[0] || "");
    });
    ownerDoc.addEventListener("pointerdown", onPointerDown, true);
    ownerDoc.addEventListener("keydown", onKeyDown, true);
    appState.activeTutorNodeMenuCleanup = cleanup;
    appState.activeTutorNodeMenuProjectId = project.id;
  }

  function bindTutorCanvasEvents() {
    tutorPaneEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const button = event.target.closest?.('[data-action="select-tutor-node"]');
      if (!button) return;
      event.preventDefault();
      void appActions.selectTutorNode(button.dataset.nodeId || "");
    });
    tutorPaneEl.addEventListener("wheel", onTutorCanvasWheel, { passive: false });
    tutorPaneEl.addEventListener("pointerdown", onTutorCanvasPointerDown);
    tutorPaneEl.addEventListener("pointerdown", onTutorNodePointerDown);
    tutorPaneEl.addEventListener("pointerdown", onTutorBranchGroupPointerDown);
    tutorPaneEl.addEventListener("pointerdown", onTutorMarqueePointerDown);
    tutorPaneEl.addEventListener("pointerdown", onTutorPointerDownResetMarqueeSuppression, true);
    tutorPaneEl.addEventListener("click", onTutorNodeClickCapture, true);
    tutorPaneEl.addEventListener("contextmenu", onTutorNodeContextMenu);
    root.addEventListener("pointerleave", hideTutorTooltip);
    syncTutorDocListeners();
    appState.cleanups.push(() => {
      tutorPaneEl.removeEventListener("wheel", onTutorCanvasWheel);
      tutorPaneEl.removeEventListener("pointerdown", onTutorCanvasPointerDown);
      tutorPaneEl.removeEventListener("pointerdown", onTutorNodePointerDown);
      tutorPaneEl.removeEventListener("pointerdown", onTutorBranchGroupPointerDown);
      tutorPaneEl.removeEventListener("pointerdown", onTutorMarqueePointerDown);
      tutorPaneEl.removeEventListener("pointerdown", onTutorPointerDownResetMarqueeSuppression, true);
      tutorPaneEl.removeEventListener("click", onTutorNodeClickCapture, true);
      tutorPaneEl.removeEventListener("contextmenu", onTutorNodeContextMenu);
      root.removeEventListener("pointerleave", hideTutorTooltip);
      unbindTutorDocListeners();
      if (appState.activeTutorPanCleanup) appState.activeTutorPanCleanup();
      if (appState.activeTutorNodeDragCleanup) appState.activeTutorNodeDragCleanup();
      if (appState.activeTutorGroupDragCleanup) appState.activeTutorGroupDragCleanup();
      if (appState.activeTutorGroupRenameCleanup) appState.activeTutorGroupRenameCleanup();
      if (appState.activeTutorMarqueeCleanup) appState.activeTutorMarqueeCleanup();
      if (appState.activeTutorBlankMenuCleanup) appState.activeTutorBlankMenuCleanup();
      if (appState.activeTutorNodeMenuCleanup) appState.activeTutorNodeMenuCleanup();
      if (appState.activeTutorGroupMenuCleanup) appState.activeTutorGroupMenuCleanup();
    });
    mainPaneEl.addEventListener("pointerdown", onTutorPanelMovePointerDown);
    tutorPanelHandleEl.addEventListener("dblclick", onTutorPanelReset);
    tutorPanelResizeEl.addEventListener("pointerdown", onTutorPanelResizePointerDown);
    tutorPanelResizeTopEl.addEventListener("pointerdown", onTutorPanelResizeTopPointerDown);
    tutorPanelResizeLeftEl.addEventListener("pointerdown", onTutorPanelResizeLeftPointerDown);
    tutorPanelResizeRightEl.addEventListener("pointerdown", onTutorPanelResizeRightPointerDown);
    tutorPanelResizeBottomEl.addEventListener("pointerdown", onTutorPanelResizeBottomPointerDown);
    syncTutorHostObservers();
    appState.cleanups.push(() => {
      mainPaneEl.removeEventListener("pointerdown", onTutorPanelMovePointerDown);
      tutorPanelHandleEl.removeEventListener("dblclick", onTutorPanelReset);
      tutorPanelResizeEl.removeEventListener("pointerdown", onTutorPanelResizePointerDown);
      tutorPanelResizeTopEl.removeEventListener("pointerdown", onTutorPanelResizeTopPointerDown);
      tutorPanelResizeLeftEl.removeEventListener("pointerdown", onTutorPanelResizeLeftPointerDown);
      tutorPanelResizeRightEl.removeEventListener("pointerdown", onTutorPanelResizeRightPointerDown);
      tutorPanelResizeBottomEl.removeEventListener("pointerdown", onTutorPanelResizeBottomPointerDown);
      if (appState.activeTutorPanelCleanup) appState.activeTutorPanelCleanup();
      unbindTutorHostObservers();
    });
  }

  return {
    unbindTutorDocListeners,
    syncTutorDocListeners,
    onTutorHostResize,
    unbindTutorHostObservers,
    syncTutorHostObservers,
    tutorPlanGraphNodes,
    getTutorBodySize,
    setTutorPanelInlineGeometry,
    clearTutorPanelInlineGeometry,
    applyTutorPanelGeometry,
    saveTutorPanelGeometry,
    startTutorPanelInteraction,
    onTutorPanelMovePointerDown,
    onTutorPanelResizePointerDown,
    onTutorPanelResizeLeftPointerDown,
    onTutorPanelResizeTopPointerDown,
    onTutorPanelResizeRightPointerDown,
    onTutorPanelResizeBottomPointerDown,
    onTutorPanelReset,
    renderTutorToolsHtml,
    renderTutorLegendHtml,
    syncTutorSelectionForProject,
    setTutorSelectedNodeIds,
    updateTutorSelectionUi,
    toggleTutorNodeSelection,
    applyTutorCamera,
    tutorCanvasViewport,
    getTutorFitGeometry,
    fitTutorCanvas,
    focusTutorGroup,
    locateTutorActiveNode,
    recenterTutorPinnedNode,
    zoomTutorCanvasAt,
    onTutorCanvasWheel,
    onTutorCanvasPointerDown,
    applyTutorActiveLayout,
    onTutorNodeClickCapture,
    getTutorGroupBase,
    onTutorNodePointerDown,
    onTutorBranchGroupPointerDown,
    groupSelectedTutorNodes,
    ungroupTutorSelectionNodes,
    onTutorTutorKeyDown,
    onTutorPointerDownResetMarqueeSuppression,
    onTutorMarqueePointerDown,
    openTutorBranchGroupRename,
    renderTutorGraphHtml,
    renderTutorDecisionButtonsHtml,
    updateTutorSessionActions,
    renderTutorNodeSummary,
    renderTutorPane,
    ensureTutorTooltip,
    hideTutorTooltip,
    resolveTutorTooltipTarget,
    showTutorTooltip,
    onTutorTooltipPointerOver,
    onTutorTooltipPointerOut,
    onTutorTooltipFocusIn,
    onTutorTooltipFocusOut,
    closeTutorNodeMenu,
    closeTutorGroupMenu,
    closeTutorBlankMenu,
    openTutorBlankMenu,
    openTutorGroupMenu,
    onTutorNodeContextMenu,
    openTutorNodeMenu,
    bindTutorCanvasEvents,
  };
}
