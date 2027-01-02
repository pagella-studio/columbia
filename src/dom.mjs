import { ICON_TRASH } from "./constants.mjs";

let activeDropdown = null;

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function closeFloatingDropdown() {
  if (!activeDropdown) return;
  const current = activeDropdown;
  activeDropdown = null;
  try { current.cleanup(); } catch {}
}

export function insertPlainTextInto(inputEl, text) {
  if (!inputEl || typeof text !== "string") return false;
  const ownerDoc = getOwnerDoc(inputEl);
  const ownerWin = getOwnerWin(inputEl);
  let sel = ownerWin.getSelection?.() || null;
  if (!sel || !sel.rangeCount || !inputEl.contains(sel.anchorNode)) {
    inputEl.focus?.({ preventScroll: true });
    sel = ownerWin.getSelection?.() || null;
    if (sel) {
      try {
        const endRange = ownerDoc.createRange();
        endRange.selectNodeContents(inputEl);
        endRange.collapse(false);
        sel.removeAllRanges();
        sel.addRange(endRange);
      } catch {}
    }
  }
  let inserted = false;
  try {
    if (typeof ownerDoc.execCommand === "function") {
      inserted = ownerDoc.execCommand("insertText", false, text);
    }
  } catch {}
  if (!inserted && sel && sel.rangeCount > 0 && inputEl.contains(sel.anchorNode)) {
    try {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = ownerDoc.createTextNode(text);
      range.insertNode(node);
      const nextRange = ownerDoc.createRange();
      nextRange.setStartAfter(node);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      inserted = true;
    } catch {}
  }
  return inserted;
}

export function getOwnerDoc(el) {
  return el?.ownerDocument || document;
}

export function getOwnerWin(el) {
  return getOwnerDoc(el).defaultView || window;
}

// Update tooltip text without re-adding native `title` while the host tooltip
// controller has suppressed it into `data-md-tooltip` during hover.
export function setElementTitle(el, text) {
  if (!el) return;
  const value = String(text ?? "");
  const hasMdTooltip = Boolean(el.dataset && el.dataset.mdTooltip !== undefined);
  if (!value) {
    el.removeAttribute("title");
    if (hasMdTooltip) delete el.dataset.mdTooltip;
    return;
  }
  if (hasMdTooltip) {
    el.dataset.mdTooltip = value;
    el.removeAttribute("title");
  } else {
    el.title = value;
  }
}

export function openFloatingDropdown({ trigger, options, value, onSelect, onDelete, deleteTitle = "删除", align = "start", prefer = "up", matchTriggerWidth = false }) {
  if (!trigger || !Array.isArray(options) || options.length === 0) return;
  if (activeDropdown && activeDropdown.trigger === trigger) {
    closeFloatingDropdown();
    return;
  }
  closeFloatingDropdown();
  const ownerDoc = getOwnerDoc(trigger);
  const ownerWin = getOwnerWin(trigger);
  const menu = ownerDoc.createElement("div");
  menu.className = "columbia-dropdown-menu";
  menu.setAttribute("role", "listbox");
  const hasDelete = typeof onDelete === "function";
  menu.innerHTML = options.map((option) => {
    const selected = option.value === value;
    const optionBtn = `<button type="button" class="columbia-dropdown-option${selected ? " selected" : ""}" role="option" aria-selected="${selected ? "true" : "false"}" data-dropdown-value="${escapeHtml(option.value)}"><span class="columbia-dropdown-text"><span class="columbia-dropdown-label">${escapeHtml(option.label)}</span>${option.hint ? `<span class="columbia-dropdown-hint">${escapeHtml(option.hint)}</span>` : ""}</span><svg class="columbia-dropdown-check" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg></button>`;
    if (!hasDelete) return optionBtn;
    const label = option.deleteLabel || deleteTitle;
    return `<div class="columbia-dropdown-row${selected ? " selected" : ""}">${optionBtn}<button type="button" class="columbia-dropdown-delete" data-dropdown-delete="${escapeHtml(option.value)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${ICON_TRASH}</button></div>`;
  }).join("");
  ownerDoc.body.appendChild(menu);
  const rect = trigger.getBoundingClientRect();
  if (matchTriggerWidth) {
    const width = Math.min(Math.max(rect.width, 184), ownerWin.innerWidth - 16);
    menu.style.width = `${width}px`;
    menu.style.minWidth = `${width}px`;
    menu.style.maxWidth = `${width}px`;
  }
  const menuRect = menu.getBoundingClientRect();
  let left = align === "end" ? rect.right - menuRect.width : rect.left;
  left = Math.max(8, Math.min(left, ownerWin.innerWidth - menuRect.width - 8));
  let top;
  const fitsAbove = rect.top - menuRect.height - 6 >= 8;
  const fitsBelow = rect.bottom + menuRect.height + 6 <= ownerWin.innerHeight - 8;
  if (prefer === "down" && fitsBelow) top = rect.bottom + 6;
  else if (fitsAbove) top = rect.top - menuRect.height - 6;
  else if (fitsBelow) top = rect.bottom + 6;
  else top = Math.max(8, Math.min(rect.bottom + 6, ownerWin.innerHeight - menuRect.height - 8));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  trigger.setAttribute("aria-expanded", "true");
  const onPointerDown = (event) => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeFloatingDropdown();
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFloatingDropdown();
      trigger.focus();
      return;
    }
    if (!menu.contains(ownerDoc.activeElement)) return;
    const buttons = [...menu.querySelectorAll(".columbia-dropdown-option")];
    if (!buttons.length) return;
    const index = buttons.indexOf(ownerDoc.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length;
      buttons[next].focus();
    }
  };
  const onViewportChange = () => closeFloatingDropdown();
  const onScroll = (event) => {
    const target = event?.target;
    if (target && menu.contains(target)) return;
    if (
      target
      && target !== ownerDoc
      && target !== ownerDoc.documentElement
      && !(typeof target.contains === "function" && target.contains(trigger))
    ) {
      return;
    }
    closeFloatingDropdown();
  };
  const onMenuClick = (event) => {
    const delButton = event.target.closest("[data-dropdown-delete]");
    if (delButton) {
      event.preventDefault();
      event.stopPropagation();
      const targetId = delButton.dataset.dropdownDelete;
      closeFloatingDropdown();
      if (typeof onDelete === "function") onDelete(targetId);
      return;
    }
    const button = event.target.closest("[data-dropdown-value]");
    if (!button) return;
    const next = button.dataset.dropdownValue;
    closeFloatingDropdown();
    onSelect(next);
  };
  menu.addEventListener("click", onMenuClick);
  ownerDoc.addEventListener("pointerdown", onPointerDown, true);
  ownerDoc.addEventListener("keydown", onKeyDown, true);
  ownerWin.addEventListener("resize", onViewportChange);
  ownerWin.addEventListener("scroll", onScroll, true);
  activeDropdown = {
    trigger,
    cleanup() {
      menu.remove();
      trigger.setAttribute("aria-expanded", "false");
      menu.removeEventListener("click", onMenuClick);
      ownerDoc.removeEventListener("pointerdown", onPointerDown, true);
      ownerDoc.removeEventListener("keydown", onKeyDown, true);
      ownerWin.removeEventListener("resize", onViewportChange);
      ownerWin.removeEventListener("scroll", onScroll, true);
    },
  };
}

const hasClipboard = () => typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function";

export async function copyTextToClipboard(text, contextEl = null) {
  const ownerDoc = getOwnerDoc(contextEl);
  const ownerWin = getOwnerWin(contextEl);
  try {
    const clip = ownerWin.navigator?.clipboard;
    if (clip && typeof clip.writeText === "function") {
      await clip.writeText(text);
      return true;
    }
    if (hasClipboard()) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const textarea = ownerDoc.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    ownerDoc.body.appendChild(textarea);
    textarea.select();
    const copied = ownerDoc.execCommand("copy");
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}
