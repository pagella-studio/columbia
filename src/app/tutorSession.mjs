import { matchesDocPath } from "../apply.mjs";
import {
  TUTOR_BRANCH_MESSAGE,
  TUTOR_INDEX_STORAGE_KEY,
  TUTOR_MAX_NODES,
  TUTOR_ONBOARDING_MESSAGE,
  TUTOR_PROJECT_STORAGE_PREFIX,
  TUTOR_START_NODE_MESSAGE,
} from "../constants.mjs";
import { layoutTutorGraph, migrateLegacyTutorBranchGroups, placeTutorBranchGroup } from "../tutor/layout.mjs";
import {
  normalizeTutorSessionMeta,
  normalizeTutorSourceDocId,
  tutorIndexEntryMatchesSnapshot,
  tutorProjectMatchesSnapshot,
  tutorSnapshotIdentity,
  tutorSourceRefSelection,
  tutorSourceRefsForDisplay,
} from "../tutor/model.mjs";
import { appendTutorBranchPlan, extractTutorPlanProposal, mapTutorPlanToProject, normalizeTutorProjectRecord } from "../tutor/plan.mjs";
import {
  basenameOf,
  errorMessage,
  hashTextFingerprint,
  normalizedPath,
  uid,
} from "../utils.mjs";
import { resolveWorkspaceContext, scopeOf } from "../workspace.mjs";

export function createTutorSessionController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    root,
  } = ctx.dom;

  function isTutorMode() {
    return appState.tutorIndex.mode === "tutor";
  }

  function isTutorSession(session) {
    return Boolean(normalizeTutorSessionMeta(session?.tutor));
  }

  function currentTutorProject(session = appActions.activeSession()) {
    const meta = normalizeTutorSessionMeta(session?.tutor);
    if (!meta || !appState.tutorProject || meta.projectId !== appState.tutorProject.id) return null;
    return appState.tutorProject;
  }

  function setTutorMutationBusy(value) {
    appState.tutorMutationBusy = Boolean(value);
    if (appState.ready && !appState.disposed) appActions.updateComposerState();
    if (!appState.tutorMutationBusy && appState.pendingTutorAgentSwitch) {
      Promise.resolve().then(() => {
        if (appState.disposed || appState.tutorMutationBusy || !appState.pendingTutorAgentSwitch) return;
        appState.pendingTutorAgentSwitch = false;
        const currentScope = scopeOf(resolveWorkspaceContext(api));
        if (isTutorMode() && (!appState.tutorProject || appState.tutorProject.scope !== currentScope)) {
          void setTutorMode("agent");
        }
      });
    }
  }

  function tutorSummaryFor(project) {
    return {
      id: project.id,
      title: project.planTitle || project.title || project.sourceName,
      scope: project.scope,
      sourcePath: project.sourcePath,
      sourceDocId: normalizeTutorSourceDocId(project.sourceDocId),
      sourceName: project.sourceName,
      updatedAt: project.updatedAt,
    };
  }

  function tutorIndexWithProject(mode, project) {
    const projects = appState.tutorIndex.projects.filter((item) => item.id !== project.id);
    projects.push(tutorSummaryFor(project));
    projects.sort((a, b) => b.updatedAt - a.updatedAt);
    return { schemaVersion: 1, mode, projects };
  }

  function enqueueTutorWrite(projectPayload, indexPayload) {
    if (!appState.tutorIndexWritable) {
      api.notify("学习索引当前不可写，已保留原有记录");
      return Promise.resolve(false);
    }
    let projectCopy = null;
    let indexCopy;
    try {
      if (projectPayload) projectCopy = structuredClone(projectPayload);
      indexCopy = structuredClone(indexPayload);
    } catch (error) {
      api.notify("学习记录序列化失败：" + errorMessage(error));
      return Promise.resolve(false);
    }
    appState.tutorWrites = appState.tutorWrites.then(async () => {
      try {
        await api.storage.set(TUTOR_INDEX_STORAGE_KEY, indexCopy);
        if (projectCopy) await api.storage.set(TUTOR_PROJECT_STORAGE_PREFIX + projectCopy.id, projectCopy);
        return true;
      } catch (error) {
        api.notify("学习记录保存失败：" + errorMessage(error));
        return false;
      }
    });
    return appState.tutorWrites;
  }

  function enqueueTutorOptimisticProjectWrite(projectSnapshot, indexSnapshot, sessionSave = Promise.resolve(true), errorLabel = "节点会话保存失败") {
    const task = appState.tutorOptimisticWrites.then(async () => {
      if (appState.disposed) return false;
      const sessionsSaved = await sessionSave;
      if (!sessionsSaved || appState.disposed) return false;
      return enqueueTutorWrite(projectSnapshot, indexSnapshot);
    }).catch((error) => {
      api.notify(errorLabel + "：" + errorMessage(error));
      return false;
    });
    appState.tutorOptimisticWrites = task;
    return task;
  }

  async function commitTutorProject(nextProject, nextMode = appState.tutorIndex.mode) {
    const nextIndex = tutorIndexWithProject(nextMode, nextProject);
    const ok = await enqueueTutorWrite(nextProject, nextIndex);
    if (!ok) return false;
    appState.tutorProject = nextProject;
    appState.tutorIndex = nextIndex;
    return true;
  }

  async function commitTutorMode(nextMode) {
    const nextIndex = {
      schemaVersion: 1,
      mode: nextMode,
      projects: appState.tutorIndex.projects.map((item) => ({ ...item })),
    };
    const ok = await enqueueTutorWrite(null, nextIndex);
    if (!ok) return false;
    appState.tutorIndex = nextIndex;
    return true;
  }

  async function loadTutorProjectRecord(id) {
    try {
      const raw = await api.storage.get(TUTOR_PROJECT_STORAGE_PREFIX + id);
      if (raw == null) {
        api.notify("学习项目记录缺失，已忽略");
        return null;
      }
      const parsed = normalizeTutorProjectRecord(raw, id);
      if (!parsed.valid) {
        api.notify("学习项目格式无效，已忽略：" + parsed.error);
        return null;
      }
      return migrateLegacyTutorBranchGroups(parsed.value).project;
    } catch (error) {
      api.notify("学习项目读取失败，已忽略：" + errorMessage(error));
      return null;
    }
  }

  function restoreTutorState(previous) {
    appState.tutorIndex = previous.index;
    appState.tutorProject = previous.project;
    appState.sessions = previous.sessions;
    appState.activeSessionId = previous.active;
  }

  async function ensureTutorOnboardingSession(project) {
    const existing = appState.sessions.find((item) => item.id === project.onboardingSessionId);
    const existingMeta = normalizeTutorSessionMeta(existing?.tutor);
    if (existing && existingMeta?.projectId === project.id && existingMeta.role === "onboarding") {
      return { session: existing, project };
    }
    const beforeSessions = [...appState.sessions];
    const beforeActive = appState.activeSessionId;
    const session = appActions.createSession({
      ...(existing ? {} : { id: project.onboardingSessionId }),
      title: "了解你的基础",
      provider: appState.settings.provider,
      tutor: { projectId: project.id, role: "onboarding" },
      scope: project.scope,
      persist: false,
    });
    const nextProject = existing
      ? {
          ...project,
          onboardingSessionId: session.id,
          revision: Math.max(0, Number(project.revision) || 0) + 1,
          updatedAt: Date.now(),
        }
      : project;
    if (!await appActions.persistSessions()) {
      appState.sessions = beforeSessions;
      appState.activeSessionId = beforeActive;
      return null;
    }
    if (existing && !await commitTutorProject(nextProject)) {
      appState.sessions = beforeSessions;
      appState.activeSessionId = beforeActive;
      return null;
    }
    return { session, project: nextProject };
  }

  async function ensureTutorNodeSession(nodeId, options = {}) {
    if (!appState.tutorProject) return null;
    const project = appState.tutorProject;
    const node = project.nodes.find((item) => item.id === nodeId);
    if (!node) return null;
    let session = null;
    if (node.sessionId) {
      const candidate = appState.sessions.find((item) => item.id === node.sessionId);
      const meta = normalizeTutorSessionMeta(candidate?.tutor);
      if (candidate && meta?.projectId === project.id && meta.role === "node" && meta.nodeId === node.id) {
        session = candidate;
      }
    }
    if (!session) {
      session = appState.sessions.find((item) => {
        const meta = normalizeTutorSessionMeta(item.tutor);
        return meta?.projectId === project.id && meta.role === "node" && meta.nodeId === node.id;
      }) || null;
    }
    if (session && node.sessionId === session.id && (!options.activate || project.activeNodeId === node.id)) {
      return session;
    }
    const beforeSessions = [...appState.sessions];
    const beforeActive = appState.activeSessionId;
    let created = false;
    if (!session) {
      created = true;
      session = appActions.createSession({
        title: node.title,
        provider: appState.settings.provider,
        tutor: { projectId: project.id, role: "node", nodeId: node.id },
        scope: project.scope,
        persist: false,
      });
    }
    const needsActivate = Boolean(options.activate && project.activeNodeId !== node.id);
    const nextProject = {
      ...project,
      nodes: project.nodes.map((item) => item.id === node.id ? { ...item, sessionId: session.id } : item),
      ...(needsActivate ? { activeNodeId: node.id } : {}),
      revision: Math.max(0, Number(project.revision) || 0) + 1,
      updatedAt: Date.now(),
    };
    if (created && !await appActions.persistSessions()) {
      appState.sessions = beforeSessions;
      appState.activeSessionId = beforeActive;
      return null;
    }
    if (!await commitTutorProject(nextProject)) {
      if (created) {
        appState.sessions = beforeSessions;
        appState.activeSessionId = beforeActive;
      }
      return null;
    }
    return session;
  }

  function latestTutorPlanState(session) {
    if (!session) return { status: "none", pending: false, proposal: null, hash: "", error: "", content: "" };
    let assistant = null;
    for (let index = session.messages.length - 1; index >= 0; index--) {
      const message = session.messages[index];
      if (message && message.role === "assistant") {
        assistant = message;
        break;
      }
    }
    if (!assistant) return { status: "none", pending: false, proposal: null, hash: "", error: "", content: "" };
    if (assistant.status === "running") {
      const pending = extractTutorPlanProposal(assistant.content || "");
      if (pending.status === "pending") return pending;
      return { status: "none", pending: false, proposal: null, hash: "", error: "", content: "" };
    }
    if (assistant.status && assistant.status !== "done") {
      return { status: "none", pending: false, proposal: null, hash: "", error: "", content: "" };
    }
    return extractTutorPlanProposal(assistant.content || "");
  }

  function activeTutorPlanState(project, session) {
    const state = latestTutorPlanState(session);
    if (state.status === "ready" && (
      state.hash === project.acceptedPlanHash
      || appState.tutorDismissedProposals.get(project.id) === state.hash
    )) {
      return { status: "none", pending: false, proposal: null, hash: "", error: "", content: state.content };
    }
    return state;
  }

  async function createTutorProjectForContext(ctx) {
    const snapshot = ctx.snapshot;
    const sourceText = String(snapshot?.markdown ?? "");
    const previous = {
      index: appState.tutorIndex,
      project: appState.tutorProject,
      sessions: [...appState.sessions],
      active: appState.activeSessionId,
    };
    const identity = tutorSnapshotIdentity(ctx, snapshot);
    const scopeStillCurrent = () => !appState.disposed
      && scopeOf(resolveWorkspaceContext(api)) === identity.scope;
    const now = Date.now();
    const projectId = uid("tutor");
    const sourceName = String(snapshot.name || basenameOf(identity.path) || "未命名.md");
    const project = {
      schemaVersion: 1,
      id: projectId,
      title: sourceName.replace(/\.(md|markdown)$/i, "") || sourceName,
      scope: identity.scope,
      sourcePath: identity.path,
      sourceDocId: identity.docId,
      sourceName,
      sourceRoot: ctx.cwd || "",
      sourceText,
      sourceHash: identity.hash,
      planTitle: "",
      planSummary: "",
      nodes: [],
      onboardingSessionId: "",
      activeNodeId: "",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    const onboarding = appActions.createSession({
      title: "了解你的基础",
      provider: appState.settings.provider,
      tutor: { projectId, role: "onboarding" },
      scope: project.scope,
      persist: false,
    });
    project.onboardingSessionId = onboarding.id;
    const nextIndex = tutorIndexWithProject("tutor", project);
    if (!await appActions.persistSessions()) {
      restoreTutorState(previous);
      return false;
    }
    if (!scopeStillCurrent()) {
      restoreTutorState(previous);
      api.notify("工作区已切换，已取消开始学习");
      appState.pendingTutorAgentSwitch = true;
      return false;
    }
    if (!await enqueueTutorWrite(project, nextIndex)) {
      restoreTutorState(previous);
      return false;
    }
    if (!scopeStillCurrent()) {
      restoreTutorState(previous);
      await enqueueTutorWrite(null, previous.index);
      api.notify("工作区已切换，已取消开始学习");
      appState.pendingTutorAgentSwitch = true;
      return false;
    }
    appState.tutorProject = project;
    appState.tutorIndex = nextIndex;
    appState.activeSessionId = onboarding.id;
    appActions.renderAll();
    return true;
  }

  async function activateAgentWorkspace() {
    if (isTutorMode()) {
      if (!await commitTutorMode("agent")) return false;
    }
    let target = appState.lastAgentSessionId
      ? appState.sessions.find((item) => item.id === appState.lastAgentSessionId && !isTutorSession(item))
      : null;
    if (!target) {
      target = [...appState.sessions].filter((item) => !isTutorSession(item)).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
    }
    if (!target) {
      const beforeSessions = [...appState.sessions];
      const beforeActive = appState.activeSessionId;
      target = appActions.createSession({ provider: appState.settings.provider, persist: false });
      if (!await appActions.persistSessions()) {
        appState.sessions = beforeSessions;
        appState.activeSessionId = beforeActive;
        return false;
      }
    }
    appState.activeSessionId = target.id;
    appState.lastAgentSessionId = target.id;
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.renderAll();
    return true;
  }

  async function enterTutorForCurrentDoc() {
    if (!appState.ready || appState.disposed || appState.tutorMutationBusy) return false;
    if (!appState.tutorIndexWritable) {
      api.notify("学习索引当前不可用，已保留原有记录，请检查存储后重试");
      return false;
    }
    const ctx = resolveWorkspaceContext(api);
    const snapshot = ctx.snapshot;
    const sourceText = String(snapshot?.markdown ?? "");
    if (!snapshot || !sourceText.trim()) {
      api.notify("当前文档为空，无法开始学习");
      setTutorMutationBusy(true);
      try {
        await activateAgentWorkspace();
      } finally {
        setTutorMutationBusy(false);
      }
      return false;
    }
    const expectedScope = scopeOf(ctx);
    const scopeStillCurrent = () => !appState.disposed
      && scopeOf(resolveWorkspaceContext(api)) === expectedScope;
    setTutorMutationBusy(true);
    const previous = {
      index: appState.tutorIndex,
      project: appState.tutorProject,
      sessions: [...appState.sessions],
      active: appState.activeSessionId,
    };
    const abortForScope = async (indexWritten) => {
      restoreTutorState(previous);
      if (indexWritten) await enqueueTutorWrite(null, previous.index);
      api.notify("工作区已切换，已取消进入学习模式");
      appState.pendingTutorAgentSwitch = true;
      return false;
    };
    let createdNew = false;
    try {
      const active = appActions.activeSession();
      if (active && !isTutorSession(active)) appState.lastAgentSessionId = active.id;
      await appState.tutorWrites;
      if (!scopeStillCurrent()) return await abortForScope(false);
      const matches = (project) => tutorProjectMatchesSnapshot(project, ctx, snapshot);
      let project = matches(appState.tutorProject) ? appState.tutorProject : null;
      if (!project) {
        const candidates = appState.tutorIndex.projects
          .filter((entry) => tutorIndexEntryMatchesSnapshot(entry, ctx, snapshot))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        for (const entry of candidates) {
          if (!scopeStillCurrent()) return await abortForScope(false);
          const loaded = await loadTutorProjectRecord(entry.id);
          if (!scopeStillCurrent()) return await abortForScope(false);
          if (loaded && matches(loaded)) {
            project = loaded;
            break;
          }
        }
      }
      if (!project) {
        const created = await createTutorProjectForContext(ctx);
        if (!created) return false;
        if (!scopeStillCurrent()) return await abortForScope(true);
        createdNew = true;
      } else {
        const nextIndex = tutorIndexWithProject("tutor", project);
        if (!await enqueueTutorWrite(null, nextIndex)) return false;
        if (!scopeStillCurrent()) return await abortForScope(true);
        appState.tutorIndex = nextIndex;
        appState.tutorProject = project;
        const onboardingResult = await ensureTutorOnboardingSession(project);
        if (!scopeStillCurrent()) return await abortForScope(true);
        if (!onboardingResult) {
          restoreTutorState(previous);
          await enqueueTutorWrite(null, previous.index);
          return false;
        }
        project = onboardingResult.project;
        let target = onboardingResult.session;
        let node = project.activeNodeId ? project.nodes.find((item) => item.id === project.activeNodeId) : null;
        if (!node && project.nodes.length) {
          node = project.nodes.find((item) => item.prerequisiteIds.length === 0) || project.nodes[0];
        }
        if (node) {
          const nodeSession = await ensureTutorNodeSession(node.id, { activate: project.activeNodeId !== node.id });
          if (!scopeStillCurrent()) return await abortForScope(true);
          if (nodeSession) target = nodeSession;
        }
        appState.activeSessionId = target.id;
        appActions.renderAll();
        appActions.scheduleComposerFocus();
      }
    } catch (error) {
      api.notify("进入学习模式失败：" + errorMessage(error));
      restoreTutorState(previous);
      return false;
    } finally {
      setTutorMutationBusy(false);
    }
    if (createdNew) {
      appActions.renderAll();
    }
    return true;
  }

  async function setTutorMode(nextMode) {
    if (!appState.ready || appState.disposed || appState.tutorMutationBusy) return false;
    if (nextMode === "tutor") return enterTutorForCurrentDoc();
    if (nextMode !== "agent") return false;
    setTutorMutationBusy(true);
    try {
      const active = appActions.activeSession();
      if (active && !isTutorSession(active)) appState.lastAgentSessionId = active.id;
      return await activateAgentWorkspace();
    } finally {
      setTutorMutationBusy(false);
    }
  }

  function selectTutorNode(nodeId) {
    if (!appState.ready || appState.disposed || !appState.tutorProject || !isTutorMode()) return false;
    appState.tutorPinnedNodeId = "";
    if (appState.tutorSelectedNodeIds.size) appActions.setTutorSelectedNodeIds([]);
    const project = appState.tutorProject;
    const node = project.nodes.find((item) => item.id === nodeId);
    if (!node) return false;
    let session = null;
    if (node.sessionId) {
      const candidate = appState.sessions.find((item) => item.id === node.sessionId);
      const meta = normalizeTutorSessionMeta(candidate?.tutor);
      if (candidate && meta?.projectId === project.id && meta.role === "node" && meta.nodeId === node.id) {
        session = candidate;
      }
    }
    if (!session) {
      session = appState.sessions.find((item) => {
        const meta = normalizeTutorSessionMeta(item.tutor);
        return meta?.projectId === project.id && meta.role === "node" && meta.nodeId === node.id;
      }) || null;
    }
    let created = false;
    if (!session) {
      created = true;
      session = appActions.createSession({
        title: node.title,
        provider: appState.settings.provider,
        tutor: { projectId: project.id, role: "node", nodeId: node.id },
        scope: project.scope,
        persist: false,
      });
    }
    const sessionChanged = node.sessionId !== session.id;
    const activeChanged = project.activeNodeId !== node.id;
    const nextProject = sessionChanged || activeChanged
      ? {
          ...project,
          nodes: sessionChanged
            ? project.nodes.map((item) => item.id === node.id ? { ...item, sessionId: session.id } : item)
            : project.nodes,
          activeNodeId: node.id,
          revision: Math.max(0, Number(project.revision) || 0) + 1,
          updatedAt: Date.now(),
        }
      : project;
    if (nextProject !== project) {
      appState.tutorProject = nextProject;
      appState.tutorIndex = tutorIndexWithProject("tutor", nextProject);
    }
    appState.activeSessionId = session.id;
    appState.pendingTutorNodeFocusId = nodeId;
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.renderAll();
    if (nextProject !== project) {
      const projectSnapshot = nextProject;
      const indexSnapshot = appState.tutorIndex;
      const sessionSave = created ? appActions.persistSessions() : Promise.resolve(true);
      void enqueueTutorOptimisticProjectWrite(projectSnapshot, indexSnapshot, sessionSave);
    }
    return true;
  }

  function switchTutorToOnboarding() {
    if (!appState.tutorProject) return false;
    const onboarding = appState.sessions.find((item) => item.id === appState.tutorProject.onboardingSessionId);
    if (!onboarding) {
      api.notify("未找到入门会话，请重新进入学习项目");
      return false;
    }
    appState.activeSessionId = onboarding.id;
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.renderAll();
    appActions.scheduleComposerFocus();
    return true;
  }

  function isTutorGateActive(project = appState.tutorProject) {
    if (!project || !Array.isArray(project.nodes) || project.nodes.length > 0) return false;
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId);
    return Boolean(onboarding && Array.isArray(onboarding.messages) && onboarding.messages.length === 0);
  }

  async function startTutorOnboarding() {
    if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorMutationBusy) return false;
    const project = appState.tutorProject;
    if (project.nodes.length > 0) return false;
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId) || null;
    if (!onboarding) {
      api.notify("未找到入门会话，请重新进入学习项目");
      return false;
    }
    if (Array.isArray(onboarding.messages) && onboarding.messages.length > 0) return false;
    if (appState.activeRuns.has(onboarding.id)) return false;
    if (appState.activeSessionId !== onboarding.id) {
      appState.activeSessionId = onboarding.id;
      appActions.closeModelMenu();
      appActions.closeSuggestions();
      appActions.renderAll();
    }
    await appActions.handleSend(TUTOR_ONBOARDING_MESSAGE);
    return true;
  }

  async function clearTutorProjectContent() {
    if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorMutationBusy) return false;
    const project = appState.tutorProject;
    const relatedSessions = appState.sessions.filter((session) => {
      const meta = normalizeTutorSessionMeta(session?.tutor);
      return meta?.projectId === project.id;
    });
    if (relatedSessions.some((session) => appState.activeRuns.has(session.id))) {
      api.notify("Tutor 正在回答，请先停止当前回答再清空");
      return false;
    }
    const existingOnboarding = relatedSessions.find((session) =>
      normalizeTutorSessionMeta(session?.tutor)?.role === "onboarding");
    const onboardingId = existingOnboarding?.id || project.onboardingSessionId || uid("session");
    const onboarding = existingOnboarding || {
      id: onboardingId,
      title: "了解你的基础",
      provider: appState.settings.provider,
      conversationId: "",
      boundCwd: "",
      replayHistory: false,
      rulesFingerprint: "",
      contextUsage: null,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      scope: project.scope,
      tutor: { projectId: project.id, role: "onboarding" },
    };
    if (!project.nodes.length && !onboarding.messages.length && relatedSessions.length <= 1) {
      api.notify("Tutor 已经是空的");
      return false;
    }
    const nextProject = {
      ...project,
      nodes: [],
      nodePositions: {},
      branchGroups: {},
      activeNodeId: "",
      planTitle: "",
      planSummary: "",
      onboardingSessionId: onboarding.id,
      revision: Math.max(0, Number(project.revision) || 0) + 1,
      updatedAt: Date.now(),
    };
    delete nextProject.acceptedPlanHash;
    delete nextProject.chatPanelRect;
    const nextIndex = tutorIndexWithProject("tutor", nextProject);
    setTutorMutationBusy(true);
    try {
      const ok = await enqueueTutorWrite(nextProject, nextIndex);
      if (!ok) {
        api.notify("清空 Tutor 失败，请稍后重试");
        return false;
      }
      if (appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== project.id) return false;
      const nextOnboarding = {
        ...onboarding,
        title: "了解你的基础",
        titleManuallyRenamed: false,
        provider: appState.settings.provider,
        conversationId: "",
        boundCwd: "",
        replayHistory: false,
        rulesFingerprint: "",
        contextUsage: null,
        messages: [],
        updatedAt: Date.now(),
        scope: project.scope,
        tutor: { projectId: project.id, role: "onboarding" },
      };
      const keptSessions = appState.sessions.filter((session) => {
        const meta = normalizeTutorSessionMeta(session?.tutor);
        return !(meta?.projectId === project.id) || session.id === onboarding.id;
      });
      appState.sessions = keptSessions.some((session) => session.id === onboarding.id)
        ? keptSessions.map((session) => session.id === onboarding.id ? nextOnboarding : session)
        : [nextOnboarding, ...keptSessions];
      appState.tutorProject = nextProject;
      appState.tutorIndex = nextIndex;
      appState.activeSessionId = onboarding.id;
      appState.tutorSelectedNodeIds = new Set();
      appState.tutorSelectionProjectId = nextProject.id;
      appState.tutorPinnedNodeId = "";
      appState.pendingTutorNodeFocusId = "";
      appState.tutorAutoApplyKey = "";
      appState.tutorDismissedProposals.delete(project.id);
      appState.tutorBranchApplyKeys.clear();
      appState.tutorPanelProjectId = "";
      appState.tutorPanelDesiredRect = null;
      appState.tutorPanelAppliedRect = null;
      appActions.closeTutorNodeMenu?.();
      appActions.closeTutorBlankMenu?.();
      appActions.closeTutorGroupMenu?.();
      appActions.closeModelMenu();
      appActions.closeSuggestions();
      appActions.hideTutorTooltip();
      await appActions.persistSessions();
      appActions.renderAll();
      api.notify("已清空 Tutor，点击 Tutor 重新开始");
      return true;
    } finally {
      setTutorMutationBusy(false);
    }
  }

  async function startTutorBranchSession(parentId) {
    if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject) return false;
    const project = appState.tutorProject;
    const parent = project.nodes.find((item) => item.id === parentId);
    if (!parent) return false;
    if (project.nodes.length >= TUTOR_MAX_NODES) {
      api.notify(`学习路径最多 ${TUTOR_MAX_NODES} 个节点，无法继续新建分支`);
      return false;
    }
    appActions.closeTutorNodeMenu();
    const session = appActions.createSession({
      title: `新建分支：${parent.title}`,
      provider: appState.settings.provider,
      tutor: { projectId: project.id, role: "branch", nodeId: parent.id },
      scope: project.scope,
      persist: false,
    });
    appState.activeSessionId = session.id;
    appState.pendingTutorNodeFocusId = "";
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.renderAll();
    appActions.persistSessions();
    await appActions.handleSend(TUTOR_BRANCH_MESSAGE);
    return true;
  }

  function scheduleTutorBranchPlanApply(sessionId) {
    if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject) return;
    const session = appState.sessions.find((item) => item.id === sessionId);
    const meta = normalizeTutorSessionMeta(session?.tutor);
    if (!session || !meta || meta.role !== "branch" || meta.projectId !== appState.tutorProject.id) return;
    const planState = latestTutorPlanState(session);
    if (planState.status !== "ready" || !planState.proposal || !planState.hash) return;
    const projectId = appState.tutorProject.id;
    const key = `${projectId}:${sessionId}:${planState.hash}`;
    if (appState.tutorBranchApplyKeys.has(key)) return;
    appState.tutorBranchApplyKeys.add(key);
    const expectedHash = planState.hash;
    Promise.resolve().then(() => {
      if (appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId) {
        appState.tutorBranchApplyKeys.delete(key);
        return;
      }
      void applyTutorBranchPlanFromSession(sessionId, expectedHash, key);
    });
  }

  async function applyTutorBranchPlanFromSession(sessionId, expectedHash, guardKey) {
    const releaseGuard = () => appState.tutorBranchApplyKeys.delete(guardKey);
    if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject) {
      releaseGuard();
      return false;
    }
    const project = appState.tutorProject;
    const session = appState.sessions.find((item) => item.id === sessionId);
    const meta = normalizeTutorSessionMeta(session?.tutor);
    if (!session || !meta || meta.role !== "branch" || meta.projectId !== project.id) {
      releaseGuard();
      return false;
    }
    const planState = latestTutorPlanState(session);
    if (planState.status !== "ready" || !planState.proposal || planState.hash !== expectedHash) {
      releaseGuard();
      return false;
    }
    const token = hashTextFingerprint(`${sessionId}:${planState.hash}`).slice(0, 12);
    const frozen = { ...(project.nodePositions || {}) };
    const currentLayout = layoutTutorGraph(project.nodes, {
      positions: frozen,
      branchGroups: project.branchGroups,
    });
    for (const item of currentLayout.positioned) {
      frozen[item.id] = { x: item.x, y: item.y };
    }
    const appended = appendTutorBranchPlan(
      { ...project, nodePositions: frozen },
      meta.nodeId,
      planState.proposal,
      {
        idPrefix: `node-br-${token}`,
        keyPrefix: `branch-${token}`,
        branchGroupId: `branch-${token}`,
        nodePositions: frozen,
      },
    );
    if (!appended.ok) {
      api.notify(appended.error || "分支方案无法追加");
      return false;
    }
    if (appended.alreadyApplied) {
      if (appState.activeSessionId === sessionId && appended.rootIds[0]) {
        selectTutorNode(appended.rootIds[0]);
      }
      return true;
    }
    const newLayout = layoutTutorGraph(appended.newNodes, { orientation: "vertical" });
    const newGroup = Array.isArray(newLayout.groups) ? newLayout.groups[0] : null;
    const parentRect = currentLayout.positioned.find((item) => item.id === meta.nodeId);
    const occupiedRects = [
      ...currentLayout.positioned.map((item) => ({
        x: item.x, y: item.y, width: item.width, height: item.height,
      })),
      ...(Array.isArray(currentLayout.groups) ? currentLayout.groups.map((group) => ({
        x: group.x, y: group.y, width: group.width, height: group.height,
      })) : []),
    ];
    const placedGroup = placeTutorBranchGroup(newGroup, parentRect, occupiedRects, { gap: 64, clearance: 24 });
    if (!newGroup || !parentRect || !placedGroup) {
      api.notify("无法为分支组找到合适位置");
      releaseGuard();
      return false;
    }
    const offsetX = placedGroup.x - newGroup.x;
    const offsetY = placedGroup.y - newGroup.y;
    const positions = { ...frozen };
    for (const item of newLayout.positioned) {
      positions[item.id] = { x: item.x + offsetX, y: item.y + offsetY };
    }
    let finalProject = {
      ...appended.project,
      nodePositions: positions,
      branchGroups: {
        ...(appended.project.branchGroups || {}),
        [appended.branchGroupId]: {
          name: appended.groupName || newGroup.name || "分支",
          kind: "branch",
          orientation: "vertical",
          x: placedGroup.x,
          y: placedGroup.y,
          width: placedGroup.width,
          height: placedGroup.height,
        },
      },
    };
    const nextIndex = tutorIndexWithProject("tutor", finalProject);
    const ok = await enqueueTutorWrite(finalProject, nextIndex);
    if (!ok) {
      api.notify("分支方案保存失败，请稍后重试");
      releaseGuard();
      return false;
    }
    if (appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== project.id) {
      return false;
    }
    const firstRoot = finalProject.nodes.find((node) => node.id === appended.rootIds[0]);
    if (!firstRoot) return false;
    const nodeSession = appActions.createSession({
      title: firstRoot.title,
      provider: appState.settings.provider,
      tutor: { projectId: project.id, role: "node", nodeId: firstRoot.id },
      scope: project.scope,
      persist: false,
    });
    finalProject = {
      ...finalProject,
      nodes: finalProject.nodes.map((node) => node.id === firstRoot.id
        ? { ...node, sessionId: nodeSession.id }
        : node),
      activeNodeId: firstRoot.id,
    };
    appState.tutorProject = finalProject;
    appState.tutorIndex = tutorIndexWithProject("tutor", finalProject);
    appState.activeSessionId = nodeSession.id;
    appState.pendingTutorNodeFocusId = firstRoot.id;
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.renderAll();
    const indexSnapshot = appState.tutorIndex;
    const sessionSave = appActions.persistSessions();
    void enqueueTutorOptimisticProjectWrite(
      finalProject,
      indexSnapshot,
      sessionSave,
      "新分支保存失败",
    );
    return true;
  }

  async function acceptTutorProposal() {
    if (!appState.ready || appState.disposed || appState.tutorMutationBusy || !appState.tutorProject || !isTutorMode()) return false;
    const project = appState.tutorProject;
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId);
    const planState = activeTutorPlanState(project, onboarding);
    const adjusting = appActions.activeSession()?.tutor?.role === "onboarding";
    if (project.nodes.length === 0 || !adjusting) {
      api.notify("仅可在调整已有学习路径时替换方案");
      return false;
    }
    if (planState.status !== "ready" || !planState.proposal) {
      api.notify(planState.status === "pending" || planState.status === "invalid"
        ? "学习路径方案尚不可用，请稍后重试"
        : "没有可采用的完整学习路径方案");
      appActions.queueRender();
      return false;
    }
    setTutorMutationBusy(true);
    const beforeSessions = [...appState.sessions];
    const beforeActive = appState.activeSessionId;
    let accepted = false;
    try {
      const mapped = mapTutorPlanToProject(project, planState.proposal);
      if (!mapped) {
        api.notify("学习路径方案无效，项目未修改");
        return false;
      }
      const root = mapped.nodes.find((item) => item.prerequisiteIds.length === 0) || mapped.nodes[0];
      mapped.activeNodeId = root.id;
      const session = appActions.createSession({
        title: root.title,
        provider: appState.settings.provider,
        tutor: { projectId: project.id, role: "node", nodeId: root.id },
        scope: project.scope,
        persist: false,
      });
      mapped.nodes = mapped.nodes.map((item) => item.id === root.id ? { ...item, sessionId: session.id } : item);
      if (!await appActions.persistSessions()) {
        appState.sessions = beforeSessions;
        appState.activeSessionId = beforeActive;
        return false;
      }
      const nextIndex = tutorIndexWithProject("tutor", mapped);
      if (!await enqueueTutorWrite(mapped, nextIndex)) {
        appState.sessions = beforeSessions;
        appState.activeSessionId = beforeActive;
        return false;
      }
      appState.tutorProject = mapped;
      appState.tutorIndex = nextIndex;
      appState.activeSessionId = session.id;
      appState.tutorDismissedProposals.delete(project.id);
      appActions.closeModelMenu();
      appActions.closeSuggestions();
      accepted = true;
    } catch (error) {
      if (appState.tutorProject === project) {
        appState.sessions = beforeSessions;
        appState.activeSessionId = beforeActive;
      }
      api.notify("采用学习路径失败：" + errorMessage(error));
      return false;
    } finally {
      setTutorMutationBusy(false);
    }
    if (!accepted) return false;
    appActions.renderAll();
    await appActions.handleSend(TUTOR_START_NODE_MESSAGE);
    return true;
  }

  async function keepCurrentTutorPath() {
    if (!appState.ready || appState.disposed || appState.tutorMutationBusy || !appState.tutorProject) return false;
    const project = appState.tutorProject;
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId);
    const planState = activeTutorPlanState(project, onboarding);
    if (planState.status === "ready" && planState.hash) {
      appState.tutorDismissedProposals.set(project.id, planState.hash);
    }
    const node = project.nodes.find((item) => item.id === project.activeNodeId)
      || project.nodes.find((item) => item.prerequisiteIds.length === 0)
      || project.nodes[0];
    if (node) {
      setTutorMutationBusy(true);
      try {
        const session = await ensureTutorNodeSession(node.id);
        if (session) appState.activeSessionId = session.id;
      } finally {
        setTutorMutationBusy(false);
      }
    }
    appActions.closeModelMenu();
    appActions.closeSuggestions();
    appActions.queueRender();
    return true;
  }

  async function applyInitialTutorPlan(expectedProjectId, expectedHash) {
    const key = `${expectedProjectId}:${expectedHash}`;
    const releaseGuard = () => {
      if (appState.tutorAutoApplyKey === key) appState.tutorAutoApplyKey = "";
    };
    if (!appState.ready || appState.disposed || !isTutorMode() || appState.tutorMutationBusy) {
      releaseGuard();
      return false;
    }
    const project = appState.tutorProject;
    if (!project || project.id !== expectedProjectId || project.nodes.length > 0) {
      releaseGuard();
      return false;
    }
    const onboarding = appState.sessions.find((item) => item.id === project.onboardingSessionId) || null;
    const planState = activeTutorPlanState(project, onboarding);
    if (planState.status !== "ready" || !planState.proposal || planState.hash !== expectedHash) {
      releaseGuard();
      return false;
    }
    const mapped = mapTutorPlanToProject(project, planState.proposal);
    if (!mapped) {
      releaseGuard();
      api.notify("学习路径方案无效，项目未修改");
      return false;
    }
    const nextIndex = tutorIndexWithProject("tutor", mapped);
    let applied = false;
    setTutorMutationBusy(true);
    try {
      const ok = await enqueueTutorWrite(mapped, nextIndex);
      if (!ok) {
        api.notify("学习路径自动生效失败，请稍后重试");
        return false;
      }
      if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject
          || appState.tutorProject.id !== expectedProjectId || appState.tutorProject.nodes.length > 0) {
        return false;
      }
      appState.tutorProject = mapped;
      appState.tutorIndex = nextIndex;
      appState.tutorDismissedProposals.delete(project.id);
      applied = true;
      return true;
    } catch (error) {
      api.notify("学习路径自动生效失败：" + errorMessage(error));
      return false;
    } finally {
      releaseGuard();
      setTutorMutationBusy(false);
      if (applied) appActions.renderAll();
    }
  }

  function scheduleInitialTutorPlanApply(project, planState) {
    if (!project || project.nodes.length > 0) return;
    if (planState?.status !== "ready" || !planState.proposal || !planState.hash) return;
    const key = `${project.id}:${planState.hash}`;
    if (appState.tutorAutoApplyKey === key) return;
    appState.tutorAutoApplyKey = key;
    const expectedProjectId = project.id;
    const expectedHash = planState.hash;
    Promise.resolve().then(() => {
      if (appState.tutorAutoApplyKey !== key) return;
      if (!appState.ready || appState.disposed || !isTutorMode() || !appState.tutorProject
          || appState.tutorProject.id !== expectedProjectId || appState.tutorProject.nodes.length > 0
          || appState.tutorMutationBusy) {
        if (appState.tutorAutoApplyKey === key) appState.tutorAutoApplyKey = "";
        return;
      }
      void applyInitialTutorPlan(expectedProjectId, expectedHash);
    });
  }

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
    for (let i = 0; i < 40 && !appState.disposed; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      try { snapshot = api.editor.getSnapshot(); } catch {}
      if (snapshot && matchesDocPath(snapshot.path, fullPath)) return snapshot;
    }
    return null;
  };

  const locateTutorSourceRef = async (rawRef) => {
    const refText = String(rawRef ?? "").trim();
    if (!refText) {
      api.notify("未指定原文引用");
      return false;
    }
    const project = appState.tutorProject;
    if (!project || !isTutorMode()) return false;
    const projectId = project.id;
    const expectedScope = project.scope;
    const expectedHash = project.sourceHash;
    const currentSnapshot = () => {
      try { return api.editor?.getSnapshot?.() || null; } catch { return null; }
    };
    let snapshot = null;
    if (project.sourcePath) {
      snapshot = await resolveSnapshotForPath(project.sourcePath);
    } else {
      const current = currentSnapshot();
      if (current && tutorProjectMatchesSnapshot(project, resolveWorkspaceContext(api), current)) {
        snapshot = current;
      }
    }
    if (appState.disposed || !isTutorMode() || !appState.tutorProject || appState.tutorProject.id !== projectId
        || appState.tutorProject.sourceHash !== expectedHash
        || scopeOf(resolveWorkspaceContext(api)) !== expectedScope) {
      api.notify("学习项目已切换，未定位原文");
      return false;
    }
    if (!snapshot) {
      api.notify(project.sourcePath
        ? "已尝试打开原文，但文档尚未就绪，无法定位引用位置"
        : "原文路径为空，无法打开原文");
      return false;
    }
    const located = tutorSourceRefsForDisplay(snapshot.markdown, [refText])[0];
    if (!located || !located.line) {
      api.notify(`未找到原文位置：${refText.slice(0, 80)}`);
      return false;
    }
    let view = null;
    try { view = api.editor?.getView?.() || null; } catch {}
    if (!view || !view.state?.doc || typeof view.state.doc.line !== "function") {
      api.notify("已打开原文，但无法定位引用位置");
      return false;
    }
    try {
      const docText = typeof view.state.doc.toString === "function"
        ? view.state.doc.toString() : "";
      const range = tutorSourceRefSelection(docText, located.line, refText);
      if (!range) {
        api.notify("已打开原文，但无法定位引用位置");
        return false;
      }
      view.dispatch({
        selection: { anchor: range.from, head: range.to },
        scrollIntoView: true,
      });
      view.focus?.();
      return true;
    } catch (error) {
      api.notify("已打开原文，但无法定位引用位置");
      return false;
    }
  };
  return {
    isTutorMode,
    isTutorSession,
    currentTutorProject,
    setTutorMutationBusy,
    tutorSummaryFor,
    tutorIndexWithProject,
    enqueueTutorWrite,
    enqueueTutorOptimisticProjectWrite,
    commitTutorProject,
    commitTutorMode,
    loadTutorProjectRecord,
    restoreTutorState,
    ensureTutorOnboardingSession,
    ensureTutorNodeSession,
    latestTutorPlanState,
    activeTutorPlanState,
    createTutorProjectForContext,
    activateAgentWorkspace,
    enterTutorForCurrentDoc,
    setTutorMode,
    selectTutorNode,
    switchTutorToOnboarding,
    isTutorGateActive,
    startTutorOnboarding,
    clearTutorProjectContent,
    startTutorBranchSession,
    scheduleTutorBranchPlanApply,
    applyTutorBranchPlanFromSession,
    acceptTutorProposal,
    keepCurrentTutorPath,
    applyInitialTutorPlan,
    scheduleInitialTutorPlanApply,
    resolveSnapshotForPath,
    locateTutorSourceRef,
  };
}
