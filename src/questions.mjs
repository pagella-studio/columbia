import { COLUMBIA_QUESTION_FENCE_RE, ICON_CHECK, ICON_COPY } from "./constants.mjs";
import { copyTextToClipboard, escapeHtml, setElementTitle } from "./dom.mjs";
import { summarize } from "./utils.mjs";

export function normalizeQuestionItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const question = String(raw.question || "").trim();
  const options = Array.isArray(raw.options)
    ? raw.options
        .map((item) => {
          if (item && typeof item === "object") {
            return String(item.label ?? item.text ?? item.title ?? "").trim();
          }
          return String(item ?? "").trim();
        })
        .filter(Boolean)
        .slice(0, 12)
    : [];
  if (!question || options.length === 0) return null;
  return {
    question,
    multi: Boolean(raw.multi ?? raw.is_multi_select),
    options,
  };
}

export function normalizeQuestionAnswers(raw) {
if (!Array.isArray(raw)) return undefined;
return raw.slice(0, 6).map((item) => {
  if (!item || typeof item !== "object") return { selected: [], other: "" };
  const selected = Array.isArray(item.selected)
    ? item.selected.filter((idx) => Number.isInteger(idx) && idx >= 0).slice(0, 12)
    : [];
  return { selected, other: String(item.other || "").slice(0, 1000) };
});
}

export function normalizeQuestionRounds(raw) {
if (!Array.isArray(raw)) return undefined;
const rounds = raw.slice(0, 12).map((round) => {
  if (!round || typeof round !== "object") return null;
  const questions = Array.isArray(round.questions)
    ? round.questions.map(normalizeQuestionItem).filter(Boolean).slice(0, 6)
    : [];
  if (!questions.length) return null;
  const toolCallIds = Array.isArray(round.toolCallIds)
    ? round.toolCallIds.map((id) => String(id || "")).filter(Boolean).slice(0, 6)
    : [];
  return {
    questions,
    answers: normalizeQuestionAnswers(round.answers) || [],
    ...(toolCallIds.length ? { toolCallIds } : {}),
  };
}).filter(Boolean);
return rounds.length ? rounds : undefined;
}

export function sameQuestionList(a, b) {
if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
return a.every((item, idx) => {
  const other = b[idx];
  if (!item || !other) return false;
  if (item.question !== other.question || Boolean(item.multi) !== Boolean(other.multi)) return false;
  if (!Array.isArray(item.options) || !Array.isArray(other.options) || item.options.length !== other.options.length) return false;
  return item.options.every((opt, oIdx) => opt === other.options[oIdx]);
});
}

export function extractColumbiaQuestions(source) {
  const text = String(source || "");
  if (!text.includes("```columbia-question")) {
    return { content: text, questions: [], pending: false };
  }
  const questions = [];
  let stripped = text.replace(COLUMBIA_QUESTION_FENCE_RE, (full, body) => {
    try {
      const parsed = JSON.parse(body.trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      let matched = 0;
      for (const item of items) {
        const normalized = normalizeQuestionItem(item);
        if (normalized) {
          questions.push(normalized);
          matched += 1;
        }
      }
      return matched > 0 ? "" : full;
    } catch {
      return full;
    }
  });
  let pending = false;
  const lastOpen = stripped.lastIndexOf("```columbia-question");
  if (lastOpen >= 0 && stripped.indexOf("```", lastOpen + 20) === -1) {
    stripped = stripped.slice(0, lastOpen);
    pending = true;
  }
  return {
    content: stripped.replace(/\n{3,}/g, "\n\n").trim(),
    questions,
    pending,
  };
}

export function renderQuestionCardsHtml(messageId, questions, interactive, state, answers = null, pending = false) {
  if (!questions.length) return "";
  const msgState = (state && state[messageId]) || {};
  const disabledAttr = interactive ? "" : " disabled";
  const cards = questions.map((item, qIdx) => {
    const qState = (!interactive && Array.isArray(answers) && answers[qIdx])
      ? answers[qIdx]
      : (msgState[qIdx] || { selected: [], other: "" });
    const selectedSet = new Set(qState.selected || []);
    const optionsHtml = item.options.map((opt, oIdx) => {
      const active = selectedSet.has(oIdx);
      return `<button type="button" class="columbia-q-option${active ? " is-selected" : ""}" data-q-action="toggle-option" data-message-id="${escapeHtml(messageId)}" data-q-index="${qIdx}" data-o-index="${oIdx}" data-q-multi="${item.multi ? "1" : "0"}" aria-pressed="${active ? "true" : "false"}"${disabledAttr}><span class="columbia-q-check" aria-hidden="true">${active ? ICON_CHECK : ""}</span><span class="columbia-q-text">${escapeHtml(opt)}</span></button>`;
    }).join("");
    const otherVal = String(qState.other || "");
    const otherHtml = interactive
      ? `<input type="text" class="columbia-q-other" data-q-other data-message-id="${escapeHtml(messageId)}" data-q-index="${qIdx}" value="${escapeHtml(otherVal)}" placeholder="其他（自定义输入，可选）" />`
      : (otherVal.trim() ? `<div class="columbia-q-other-summary">自定义：${escapeHtml(otherVal.trim())}</div>` : "");
    return `<div class="columbia-q-item" data-q-index="${qIdx}">
      <div class="columbia-q-title">${escapeHtml(item.question)}${item.multi ? `<span class="columbia-q-tag">多选</span>` : ""}</div>
      <div class="columbia-q-options" role="group" aria-label="${escapeHtml(item.question)}">${optionsHtml}</div>
      ${otherHtml}
    </div>`;
  }).join("");
  const hasAnswer = questions.some((_, qIdx) => {
    const qState = msgState[qIdx];
    return Boolean(qState && ((qState.selected && qState.selected.length) || String(qState.other || "").trim()));
  });
  const answered = Array.isArray(answers) && answers.length > 0;
  if (!interactive && answered) {
    const summaryRows = questions.map((item, qIdx) => {
      const qState = answers[qIdx] || {};
      const picked = (qState.selected || []).map((idx) => item.options[idx]).filter(Boolean);
      const other = String(qState.other || "").trim();
      if (other) picked.push(other);
      const answerText = picked.join("、") || "（未选择）";
      return `<div class="columbia-q-summary-row"><span class="columbia-q-summary-q">${escapeHtml(item.question)}</span><span class="columbia-q-summary-a">${escapeHtml(answerText)}</span></div>`;
    }).join("");
    return `<details class="columbia-q-summary" data-q-message="${escapeHtml(messageId)}">
      <summary class="columbia-q-summary-list">${summaryRows}</summary>
      <div class="columbia-q-summary-body">${cards}</div>
    </details>`;
  }
  const footer = interactive
    ? `<div class="columbia-q-footer"><button type="button" class="columbia-q-submit" data-q-action="submit" data-message-id="${escapeHtml(messageId)}"${hasAnswer ? "" : " disabled"}>提交选择</button></div>`
    : `<div class="columbia-q-footer"><span class="columbia-q-done">${pending ? "生成中…" : "已结束"}</span></div>`;
  return `<div class="columbia-q-cards${interactive ? "" : " is-answered"}" data-q-message="${escapeHtml(messageId)}">${cards}${footer}</div>`;
}

export function renderPermissionCardHtml(messageId, permission) {
  if (!permission || !Array.isArray(permission.options) || !permission.options.length) return "";
  const title = permission.toolCall?.title || permission.toolCall?.name || "请求操作权限";
  const loc = permission.toolCall?.locations?.[0]?.path || permission.toolCall?.rawInput?.Path || permission.toolCall?.rawInput?.path || "";
  const summary = loc || summarize(permission.toolCall?.rawInput || permission.toolCall?.args || "", 180);
  const disabled = permission.responding ? " disabled" : "";
  const buttons = permission.options.map((opt) => {
    const kind = String(opt.kind || "");
    const cls = kind.includes("allow") ? " is-primary" : "";
    return `<button type="button" class="columbia-perm-btn${cls}" data-perm-action="select" data-message-id="${escapeHtml(messageId)}" data-perm-id="${escapeHtml(permission.key)}" data-option-id="${escapeHtml(opt.optionId)}"${disabled}>${escapeHtml(opt.name || opt.optionId)}</button>`;
  }).join("");
  return `<div class="columbia-perm-card" role="region" aria-label="权限确认">
    <div class="columbia-perm-head"><strong>需要确认：${escapeHtml(title)}</strong></div>
    ${summary ? `<div class="columbia-perm-summary">${escapeHtml(summary)}</div>` : ""}
    <div class="columbia-perm-actions">${buttons}<button type="button" class="columbia-perm-btn" data-perm-action="cancel" data-message-id="${escapeHtml(messageId)}" data-perm-id="${escapeHtml(permission.key)}"${disabled}>取消</button></div>
  </div>`;
}

export function bindMessagesDelegation(api, root, app) {
  const messagesNode = root.querySelector('[data-role="messages"]');
  messagesNode.addEventListener("input", (event) => {
    const input = event.target.closest("[data-q-other]");
    if (!input) return;
    app.setQuestionOther && app.setQuestionOther(input.dataset.messageId, Number(input.dataset.qIndex), input.value);
    const wrap = input.closest(".columbia-q-cards");
    const submitBtn = wrap && wrap.querySelector('[data-q-action="submit"]');
    if (submitBtn && app.hasQuestionAnswer) {
      submitBtn.disabled = !app.hasQuestionAnswer(input.dataset.messageId);
    }
  });
  messagesNode.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    const input = event.target.closest("[data-q-other]");
    if (!input) return;
    event.preventDefault();
    app.submitQuestions && app.submitQuestions(input.dataset.messageId);
  });
  messagesNode.addEventListener("click", (event) => {
    const permBtn = event.target.closest("[data-perm-action]");
    if (permBtn) {
      const msgId = permBtn.dataset.messageId;
      const permId = permBtn.dataset.permId;
      if (permBtn.dataset.permAction === "cancel") {
        app.respondPermission && app.respondPermission(msgId, permId, "");
      } else {
        app.respondPermission && app.respondPermission(msgId, permId, permBtn.dataset.optionId);
      }
      return;
    }
    const qBtn = event.target.closest("[data-q-action]");
    if (qBtn) {
      const qAction = qBtn.dataset.qAction;
      const msgId = qBtn.dataset.messageId;
      if (qAction === "toggle-option") {
        app.toggleQuestionOption && app.toggleQuestionOption(
          msgId,
          Number(qBtn.dataset.qIndex),
          Number(qBtn.dataset.oIndex),
          qBtn.dataset.qMulti === "1",
        );
      } else if (qAction === "submit") {
        app.submitQuestions && app.submitQuestions(msgId);
      }
      return;
    }
    const button = event.target.closest("[data-message-action]");
    if (!button) return;
    const action = button.dataset.messageAction;
    const messageId = button.dataset.messageId;
    const session = app.getActiveSession();
    const message = session && session.messages.find((item) => item.id === messageId);
    if (!message) return;
    if (action === "retry") {
      app.retryMessage(messageId);
    } else if (action === "rewind") {
      app.rewindMessage(messageId);
    } else if (action === "copy") {
      void copyTextToClipboard(message.content || "").then((copied) => {
        if (!copied) {
          api.notify("复制失败，请手动选择文本复制");
          return;
        }
        button.classList.add("is-copied");
        button.innerHTML = ICON_CHECK;
        setElementTitle(button, "已复制");
        button.setAttribute("aria-label", "已复制");
        setTimeout(() => {
          if (!button.isConnected) return;
          button.classList.remove("is-copied");
          button.innerHTML = ICON_COPY;
          setElementTitle(button, "复制");
          button.setAttribute("aria-label", "复制");
        }, 1200);
      });
    }
  });
}
