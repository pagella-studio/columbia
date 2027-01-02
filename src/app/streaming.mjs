import { stripAcpQuestionEcho } from "../acp.mjs";
import { extractColumbiaApplyRequests } from "../apply.mjs";
import { escapeHtml, getOwnerDoc, getOwnerWin } from "../dom.mjs";
import { renderMarkdown } from "../markdown.mjs";
import { appendTimelineText, appendWorkflowThought, finishWorkflowThoughts, sealTimelineOpenBlocks } from "../timeline.mjs";
import {
  formatWorkflowDuration,
  normalizeWorkflowSteps,
  workflowShortPath,
  workflowToolKind,
  workflowToolLabel,
} from "../workflow.mjs";
import { TYPEWRITER_BASE_CPS, TYPEWRITER_CATCHUP_SECONDS, TYPEWRITER_MAX_CPS } from "./domScaffold.mjs";

export function createStreamingController(ctx) {
  const { api, options, state: appState, actions: appActions } = ctx;
  const {
    messagesEl,
    scrollBottomBtn,
  } = ctx.dom;

  function syncWorkflowElapsedTimer() {
    const nodes = messagesEl.querySelectorAll("[data-wf-started-at], [data-tl-started-at]");
    if (!nodes.length || appState.disposed) {
      if (appState.workflowElapsedTimer) { clearInterval(appState.workflowElapsedTimer); appState.workflowElapsedTimer = null; }
      return;
    }
    if (appState.workflowElapsedTimer) return;
    appState.workflowElapsedTimer = setInterval(() => {
      if (appState.disposed) { clearInterval(appState.workflowElapsedTimer); appState.workflowElapsedTimer = null; return; }
      const liveWf = messagesEl.querySelectorAll("[data-wf-started-at]");
      const liveTl = messagesEl.querySelectorAll("[data-tl-started-at]");
      if (!liveWf.length && !liveTl.length) { clearInterval(appState.workflowElapsedTimer); appState.workflowElapsedTimer = null; return; }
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

  const updateScrollBottomButton = () => {
    if (!scrollBottomBtn) return;
    const distance = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
    scrollBottomBtn.hidden = distance <= 48;
  };

  const scrollStreamToBottom = (force = false) => {
    if (force) appState.stickToBottom = true;
    if (!appState.stickToBottom) {
      updateScrollBottomButton();
      return;
    }
    appState.programmaticMessagesScroll = true;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    appState.lastMessagesScrollTop = messagesEl.scrollTop;
    appState.programmaticMessagesScroll = false;
    updateScrollBottomButton();
  };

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
    let typewriter = appState.streamTypewriters.get(run.assistant.id);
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
      appState.streamTypewriters.set(run.assistant.id, typewriter);
    }
    return typewriter;
  }

  function updateStreamingMessageDom(typewriter) {
    if (appState.disposed || appState.activeSessionId !== typewriter.sessionId) return;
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
    const activeTutorSession = Boolean(appActions.activeSession() && appActions.isTutorSession(appActions.activeSession()));
    const streamText = extractColumbiaApplyRequests(streamTextRaw).content;
    contentEl.innerHTML = streamText
      ? renderMarkdown(streamText, { hideTutorPlan: activeTutorSession, tutorSources: activeTutorSession })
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
    if (appState.disposed || typewriter.done) return;
    typewriter.targetDirty = true;
    if (typewriter.raf != null) return;
    typewriter.lastTs = 0;
    typewriter.raf = requestAnimationFrame(() => typewriterTick(typewriter));
  }

  function typewriterTick(typewriter) {
    typewriter.raf = null;
    if (appState.disposed || typewriter.done) return;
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
      appActions.finalizeRun(pending.run, pending.result);
    }
  }

  function appendAssistantDelta(run, delta) {
    if (appState.disposed || run.finished || !delta) return;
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
    let tw = appState.thoughtTypewriters.get(run.assistant.id);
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
      appState.thoughtTypewriters.set(run.assistant.id, tw);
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
    if (appState.disposed || appState.activeSessionId !== tw.sessionId) return;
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
    const tutorSession = Boolean(appActions.activeSession() && appActions.isTutorSession(appActions.activeSession()));
  node.innerHTML = rawText ? `${renderMarkdown(rawText, { streaming: true, hideTutorPlan: tutorSession, tutorSources: tutorSession })}<span class="columbia-stream-caret" aria-hidden="true"></span>` : "";
    if (nearBottom) node.scrollTop = node.scrollHeight;
    scrollStreamToBottom();
  }

  function thoughtTypewriterTick(tw) {
    tw.raf = null;
    if (appState.disposed || tw.done) return;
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
    if (appState.disposed || tw.done) return;
    tw.targetDirty = true;
    if (tw.raf != null) return;
    tw.lastTs = 0;
    tw.raf = requestAnimationFrame(() => thoughtTypewriterTick(tw));
  }

  function appendAssistantThought(run, text, groupId = "") {
    if (appState.disposed || !run || run.finished || !text) return;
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
    const tw = appState.thoughtTypewriters.get(message.id);
    if (tw) {
      if (tw.raf != null) cancelAnimationFrame(tw.raf);
      tw.raf = null;
      tw.done = true;
      appState.thoughtTypewriters.delete(message.id);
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
      appActions.finalizeRun(pending.run, pending.result);
    }
  }

  function queueRender() {
    if (!appState.ready || appState.disposed || appState.renderQueued) return;
    appState.renderQueued = true;
    requestAnimationFrame(() => { appState.renderQueued = false; if (!appState.disposed) appActions.renderAll(); });
  }

  function bindStreamingEvents() {
    messagesEl.addEventListener("click", (event) => {
      if (appState.renderingMessages) return;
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
    if (scrollBottomBtn) {
      scrollBottomBtn.addEventListener("click", () => {
        scrollStreamToBottom(true);
      });
    }
    messagesEl.addEventListener("wheel", (event) => {
      if (event.deltaY < 0) appState.stickToBottom = false;
    }, { passive: true });
    messagesEl.addEventListener("scroll", () => {
      if (appState.programmaticMessagesScroll) return;
      const top = messagesEl.scrollTop;
      const distance = messagesEl.scrollHeight - top - messagesEl.clientHeight;
      if (distance <= 48) appState.stickToBottom = true;
      else if (top < appState.lastMessagesScrollTop) appState.stickToBottom = false;
      appState.lastMessagesScrollTop = top;
      updateScrollBottomButton();
    }, { passive: true });
  }

  return {
    syncWorkflowElapsedTimer,
    updateScrollBottomButton,
    scrollStreamToBottom,
    runningStatusLabel,
    thinkingMarkup,
    ensureTypewriter,
    updateStreamingMessageDom,
    startTypewriter,
    typewriterTick,
    appendAssistantDelta,
    setAssistantContent,
    formatThoughtLabel,
    resolveActiveThoughtTarget,
    ensureThoughtTypewriter,
    hasActiveThought,
    extractAcpChunkText,
    updateStreamingThoughtDom,
    thoughtTypewriterTick,
    startThoughtTypewriter,
    appendAssistantThought,
    finishThoughtTypewriter,
    flushTypewriter,
    queueRender,
    bindStreamingEvents,
  };
}
