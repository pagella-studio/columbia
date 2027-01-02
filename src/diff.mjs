import { escapeHtml } from "./dom.mjs";

function tokenize(text) {
  return String(text || "").match(/\s+|[\u3400-\u9fff]|[A-Za-z0-9_]+|[^\sA-Za-z0-9_\u3400-\u9fff]/g) || [];
}

function buildWordDiff(before, after) {
  const a = tokenize(before);
  const b = tokenize(after);
  const n = a.length, m = b.length;
  if (n * m > 500000) {
    return [{ type: "del", text: before }, { type: "ins", text: after }];
  }
  const dp = new Uint32Array((n + 1) * (m + 1));
  const at = (i, j) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] = a[i] === b[j] ? dp[at(i + 1, j + 1)] + 1 : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
    }
  }
  const parts = [];
  const push = (type, text) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) push("del", a[i++]);
    else push("ins", b[j++]);
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("ins", b[j++]);
  return parts;
}

function splitDiffLines(text) {
  return String(text || "").replace(/\r\n?/g, "\n").split("\n");
}

function buildLineDiffOps(before, after) {
  const a = splitDiffLines(before);
  const b = splitDiffLines(after);
  const n = a.length, m = b.length;
  if (n * m > 400000) {
    let first = 0, tail = 0;
    while (first < n && first < m && a[first] === b[first]) first++;
    while (tail < n - first && tail < m - first && a[n - 1 - tail] === b[m - 1 - tail]) tail++;
    const ops = a.slice(0, first).map((text, i) => ({ type: "same", text, oldNo: i + 1, newNo: i + 1 }));
    const left = a.slice(first, n - tail), right = b.slice(first, m - tail);
    if (left.length && right.length && left.length * right.length <= 400000) {
      for (const op of buildLineDiffOps(left.join("\n"), right.join("\n"))) {
        ops.push({ ...op, oldNo: op.oldNo && op.oldNo + first, newNo: op.newNo && op.newNo + first });
      }
    } else {
      left.forEach((text, i) => ops.push({ type: "del", text, oldNo: first + i + 1 }));
      right.forEach((text, i) => ops.push({ type: "ins", text, newNo: first + i + 1 }));
      if (left.length && right.length) ops.simplified = true;
    }
    for (let i = tail; i > 0; i--) ops.push({ type: "same", text: a[n-i], oldNo: n-i+1, newNo: m-i+1 });
    return ops;
  }
  const dp = new Uint32Array((n + 1) * (m + 1));
  const at = (i, j) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] = a[i] === b[j]
        ? dp[at(i + 1, j + 1)] + 1
        : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "same", text: a[i], oldNo: i + 1, newNo: j + 1 });
      i++; j++;
    } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) {
      ops.push({ type: "del", text: a[i], oldNo: i + 1 });
      i++;
    } else {
      ops.push({ type: "ins", text: b[j], newNo: j + 1 });
      j++;
    }
  }
  while (i < n) {
    ops.push({ type: "del", text: a[i], oldNo: i + 1 });
    i++;
  }
  while (j < m) {
    ops.push({ type: "ins", text: b[j], newNo: j + 1 });
    j++;
  }
  return ops;
}

function renderWordDiffSide(text, otherText, side) {
  const parts = side === "del"
    ? buildWordDiff(text, otherText)
    : buildWordDiff(otherText, text);
  return parts
    .filter((part) => part.type === "same" || part.type === side)
    .map((part) => `<span class="columbia-diff-${part.type}">${escapeHtml(part.text)}</span>`)
    .join("");
}

export function renderDiff(before, after, options = {}) {
  const ops = buildLineDiffOps(before, after);
  const offset = Math.max(0, (Number(options.startLine) || 1) - 1);
  let deletions = 0, additions = 0;
  for (const op of ops) {
    if (op.type === "del") deletions++;
    else if (op.type === "ins") additions++;
  }
  const row = (type, oldNo, newNo, sign, html) =>
    `<div class="columbia-diff-row ${type}" role="row">` +
    `<span class="columbia-diff-num" aria-hidden="true">${oldNo || ""}</span>` +
    `<span class="columbia-diff-num" aria-hidden="true">${newNo || ""}</span>` +
    `<span class="columbia-diff-sign" aria-hidden="true">${sign}</span>` +
    `<span class="columbia-diff-code">${html || " "}</span>` +
    `</div>`;
  const rows = [];
  let index = 0;
  while (index < ops.length) {
    const op = ops[index];
    if (op.type === "same") {
      rows.push(row("same", op.oldNo + offset, op.newNo + offset, " ", escapeHtml(op.text)));
      index++;
      continue;
    }
    const deleted = [], inserted = [];
    while (index < ops.length && ops[index].type !== "same") {
      if (ops[index].type === "del") deleted.push(ops[index]);
      else inserted.push(ops[index]);
      index++;
    }
    const paired = Math.min(deleted.length, inserted.length);
    for (let p = 0; p < deleted.length; p++) {
      const html = p < paired
        ? renderWordDiffSide(deleted[p].text, inserted[p].text, "del")
        : escapeHtml(deleted[p].text);
      rows.push(row("del", deleted[p].oldNo + offset, "", "−", html));
    }
    for (let p = 0; p < inserted.length; p++) {
      const html = p < paired
        ? renderWordDiffSide(inserted[p].text, deleted[p].text, "ins")
        : escapeHtml(inserted[p].text);
      rows.push(row("ins", "", inserted[p].newNo + offset, "+", html));
    }
  }
  return `<div class="columbia-diff-summary">` + (ops.simplified ? "大段差异已简化" : "") +
    `<span class="columbia-diff-badge del">− ${deletions} 行</span>` +
    `<span class="columbia-diff-badge ins">+ ${additions} 行</span>` +
    `${deletions + additions === 0 ? `<span class="columbia-diff-badge plain">无文字变化</span>` : ""}` +
    `</div>` +
    `<div class="columbia-diff-lines" role="table" aria-label="差异">${rows.join("")}</div>`;
}
