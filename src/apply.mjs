import { COLUMBIA_APPLY_FENCE_RE } from "./constants.mjs";
import { normalizedPath } from "./utils.mjs";

export function extractColumbiaApplyRequests(source) {
  const text = String(source || "");
  if (!text.includes("```columbia-apply")) {
    return { content: text, requests: [], pending: false };
  }
  // Strip legacy columbia-apply fenced blocks from historical replies so raw JSON never shows.
  let stripped = text.replace(COLUMBIA_APPLY_FENCE_RE, "");
  let pending = false;
  const lastOpen = stripped.lastIndexOf("```columbia-apply");
  if (lastOpen >= 0 && stripped.indexOf("```", lastOpen + 17) === -1) {
    stripped = stripped.slice(0, lastOpen);
    pending = true;
  }
  return {
    content: stripped.replace(/\n{3,}/g, "\n\n").trim(),
    requests: [],
    pending,
  };
}

export function findTextRangeInDoc(markdown, search, filter = null) {
  const doc = String(markdown ?? "");
  const needle = String(search ?? "");
  if (!needle) return { ok: false, reason: "待替换的原文片段为空" };
  // Check uniqueness across both newline styles and return original offsets.
  const normDoc = doc.replace(/\r\n/g, "\n");
  const normNeedle = needle.replace(/\r\n/g, "\n");
  const newlineOffsets = normDoc.length === doc.length ? [] : [...normNeedle.matchAll(/\n/g)].map((m) => m.index);
  let nIdx = 0;
  let oIdx = 0;
  const mapOffset = (targetNormOffset) => {
    while (oIdx < doc.length && nIdx < targetNormOffset) {
      if (doc[oIdx] === "\r" && doc[oIdx + 1] === "\n") oIdx += 2;
      else oIdx += 1;
      nIdx += 1;
    }
    return oIdx;
  };
  let match = null;
  for (let index = normDoc.indexOf(normNeedle); index >= 0; index = normDoc.indexOf(normNeedle, index + 1)) {
    const from = mapOffset(index);
    // The match can overlap the next candidate. Keep the mapper at its start.
    const extra = newlineOffsets.reduce((count, offset) => count + Number(doc[from + offset + count] === "\r"), 0);
    const to = from + normNeedle.length + extra;
    if (filter && !filter(from, to)) continue;
    if (match) return { ok: false, ambiguous: true, reason: "文档中存在多处相同原文，请选中目标内容后再应用" };
    match = { ok: true, from, to, expectedText: doc.slice(from, to) };
  }
  return match || { ok: false, reason: "未找到示例中的原文，可能已被修改。请基于当前原文重新生成示例" };
}

function expandSpanToFullLines(markdown, from, to, rawProposed) {
  const source = String(markdown ?? "");
  const eol = source.match(/\r?\n/)?.[0] ?? "\n";
  const proposedRaw = String(rawProposed ?? "").replace(/\r\n?|\n/g, eol);
  const lineFrom = from === 0 ? 0 : source.lastIndexOf("\n", from - 1) + 1;
  const lineEndIdx = source.indexOf("\n", to);
  let lineTo = lineEndIdx >= 0 ? lineEndIdx : source.length;
  if (lineTo > lineFrom && source[lineTo - 1] === "\r") lineTo -= 1;

  const prefix = source.slice(lineFrom, from);
  const suffix = source.slice(to, lineTo);
  const expectedText = source.slice(lineFrom, lineTo);

  const proposed = prefix + proposedRaw + suffix;
  const startLine = source.slice(0, lineFrom).split(/\r?\n/).length;
  return { ok: true, from: lineFrom, to: lineTo, expectedText, proposed, startLine };
}

function computeCombinedEditSpan(markdown, edits) {
  const doc = String(markdown ?? "");
  if (!Array.isArray(edits) || !edits.length) {
    return { ok: false, reason: "没有可应用的修改项" };
  }
  const located = [];
  for (const edit of edits) {
    const hit = findTextRangeInDoc(doc, edit.search);
    if (!hit.ok) return hit;
    located.push({ ...hit, replace: String(edit.replace ?? "") });
  }
  located.sort((a, b) => a.from - b.from);
  for (let i = 1; i < located.length; i++) {
    if (located[i - 1].to > located[i].from) {
      return { ok: false, reason: "多处修改范围重叠，无法合并应用" };
    }
  }
  const spanFrom = located[0].from;
  const spanTo = located.at(-1).to;
  let innerProposed = "";
  let cursor = spanFrom;
  for (const item of located) {
    innerProposed += doc.slice(cursor, item.from) + item.replace;
    cursor = item.to;
  }
  innerProposed += doc.slice(cursor, spanTo);
  return expandSpanToFullLines(doc, spanFrom, spanTo, innerProposed);
}

export function matchesDocPath(actualPath, requestedPath) {
  if (!actualPath || !requestedPath) return false;
  const actual = normalizedPath(actualPath);
  const req = normalizedPath(requestedPath).replace(/^(?:\.\/)+/, "");
  const absolute = /^(?:[a-z]:\/|\/)/.test(req);
  return actual === req || (!absolute && actual.endsWith(`/${req}`));
}

export function normalizeApplyDocument(value) {
  const path = typeof value?.path === "string" && !value.isVirtual ? value.path : "";
  const docId = typeof value?.docId === "string" ? value.docId : "";
  return path || docId ? { path, docId } : undefined;
}

function matchesApplyDocument(snapshot, target) {
  return target.path && !target.isVirtual ? matchesDocPath(snapshot.path, target.path) :
    !target.docId || snapshot.docId === target.docId;
}

function locateBoundSelection(doc, context, selection) {
  if (context.truncated) {
    return { ok: false, reason: "会话中的原文选区已截断，请选中较短的原文后重新生成示例" };
  }
  const located = findTextRangeInDoc(doc, context.text);
  if (!located.ambiguous && (!located.ok || !context.repeated)) return located;
  const explicit = findTextRangeInDoc(doc, context.text, (from, to) => from === selection?.from && to === selection?.to);
  if (explicit.ok) return explicit;
  const { before, after } = context;
  if (before || after) {
    const normalize = (text) => text.replace(/\r\n/g, "\n");
    const prefix = normalize(before || "");
    const suffix = normalize(after || "");
    const anchored = findTextRangeInDoc(doc, context.text, (from, to) =>
      normalize(doc.slice(Math.max(0, from - prefix.length * 2), from)).endsWith(prefix) &&
      normalize(doc.slice(to, to + suffix.length * 2)).startsWith(suffix)
    );
    if (anchored.ok) return anchored;
  }
  return located.ok
    ? { ok: false, reason: "原文曾出现在多处，请选中目标内容后再应用" }
    : located;
}

function extractLineHints(text) {
  const hints = new Set();
  const s = String(text || "");
  for (const match of s.matchAll(/第\s*(\d{1,5})(?:\s*[-–~至到]\s*(\d{1,5}))?\s*行/g)) {
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (Number.isInteger(start) && start >= 1 && start <= 50000) {
      const cap = Math.min(start + 12, Math.max(start, end));
      for (let ln = start; ln <= cap; ln++) hints.add(ln);
    }
  }
  for (const match of s.matchAll(/\bline\s+(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?\b/gi)) {
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (Number.isInteger(start) && start >= 1 && start <= 50000) {
      const cap = Math.min(start + 12, Math.max(start, end));
      for (let ln = start; ln <= cap; ln++) hints.add(ln);
    }
  }
  return hints;
}

function markdownTableCells(line) {
  const cells = String(line ?? "").trim().split(/(?<!\\)\|/);
  if (cells.length < 2) return [];
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.map((cell) => cell.trim());
}

function isMarkdownTableHeader(header, delimiter) {
  if (!header?.trim() || /^(?: {4}|\t| {0,3}(?:#{1,6}\s|>|[-+*]\s))/.test(header)) return false;
  const cells = markdownTableCells(header);
  const separators = markdownTableCells(delimiter);
  return cells.length > 0 && cells.length === separators.length &&
    separators.every((cell) => /^:?-+:?$/.test(cell));
}

function splitMarkdownBlocksForMatch(markdown) {
  const source = String(markdown ?? "");
  const blocks = [];
  let offset = 0;
  let lineNo = 1;
  let inFrontMatter = /^---\r?\n/.test(source);
  let fence = "";
  let cur = null;

  const flush = () => {
    if (!cur) return;
    let end = cur.to;
    while (end > cur.from && (source[end - 1] === "\r" || source[end - 1] === "\n")) end -= 1;
    if (end > cur.from) {
      const text = source.slice(cur.from, end);
      if (text.trim()) {
        blocks.push({
          from: cur.from,
          to: end,
          startLine: cur.startLine,
          endLine: cur.endLine,
          text,
          isHeading: /^ {0,3}#{1,6}\s+/.test(text),
        });
      }
    }
    cur = null;
  };

  const rawLines = source.split(/(\r?\n)/);
  for (let i = 0; i < rawLines.length; i += 2) {
    const line = rawLines[i];
    const eol = rawLines[i + 1] || "";
    const lineStart = offset;
    const lineEnd = offset + line.length;
    const trimmed = line.trim();

    if (inFrontMatter) {
      if (lineNo > 1 && /^(---|\.\.\.)$/.test(trimmed)) inFrontMatter = false;
      offset = lineEnd + eol.length;
      lineNo += 1;
      continue;
    }
    const delim = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (delim && delim.startsWith(fence) && line.slice(line.indexOf(delim) + delim.length).trim() === "") fence = "";
      offset = lineEnd + eol.length;
      lineNo += 1;
      continue;
    }
    if (delim) {
      flush();
      fence = delim;
      offset = lineEnd + eol.length;
      lineNo += 1;
      continue;
    }
    if (isMarkdownTableHeader(line, rawLines[i + 2])) {
      flush();
      let last = i + 2;
      while (markdownTableCells(rawLines[last + 2]).length &&
             !isMarkdownTableHeader(rawLines[last + 2], rawLines[last + 4])) {
        last += 2;
      }
      const tableText = rawLines.slice(i, last + 1).join("");
      const endLine = lineNo + (last - i) / 2;
      const end = lineStart + tableText.length;
      blocks.push({ from: lineStart, to: end, startLine: lineNo, endLine, text: tableText, isTable: true });
      offset = end + (rawLines[last + 1] || "").length;
      lineNo = endLine + 1;
      i = last;
      continue;
    }
    if (!trimmed) {
      flush();
    } else if (/^ {0,3}#{1,6}\s+/.test(line)) {
      flush();
      blocks.push({
        from: lineStart,
        to: lineEnd,
        startLine: lineNo,
        endLine: lineNo,
        text: line,
        isHeading: true,
      });
    } else {
      if (!cur) cur = { from: lineStart, to: lineEnd, startLine: lineNo, endLine: lineNo };
      else {
        cur.to = lineEnd;
        cur.endLine = lineNo;
      }
    }
    offset = lineEnd + eol.length;
    lineNo += 1;
  }
  flush();
  return blocks;
}

function isWholeMarkdownTable(text) {
  const example = text.trim();
  const blocks = example.includes("\n") ? splitMarkdownBlocksForMatch(example) : [];
  return blocks.length === 1 && blocks[0].isTable && blocks[0].text === example;
}

function expandExampleSelection(doc, from, to, proposedText, replaceLines, literal = false) {
  const end = to > from && doc[to - 1] === "\n"
    ? to - (doc[to - 2] === "\r" ? 2 : 1)
    : to;
  const lineFrom = from === 0 ? 0 : doc.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = doc.indexOf("\n", end);
  const lineTo = lineEnd < 0 ? doc.length : lineEnd - (doc[lineEnd - 1] === "\r" ? 1 : 0);
  const line = doc.slice(lineFrom, lineTo);
  const proposed = proposedText.trim();
  const wholeTable = isWholeMarkdownTable(proposed);
  const inTable = doc.includes("|") && (wholeTable || markdownTableCells(line).length)
    ? splitMarkdownBlocksForMatch(doc).filter((block) => block.isTable && block.from < to && block.to >= from)
    : [];
  if (wholeTable && inTable.length && (!literal || (from === inTable[0].from && end === inTable[0].to))) {
    const [table] = inTable;
    if (inTable.length !== 1 || from < table.from || end > table.to) {
      return { ok: false, reason: "请选择一张表格内的内容后再应用整表修改" };
    }
    return expandSpanToFullLines(doc, table.from, table.to, proposed);
  }
  const oldHeading = /^ {0,3}#{1,6}\s+/.test(line);
  const newHeading = /^#{1,6}\s+/.test(proposed);
  const prefix = doc.slice(lineFrom, from);
  const suffix = doc.slice(end, lineTo);
  const retainsEdges = (prefix || suffix) && (!prefix || proposedText.startsWith(prefix)) &&
    (!suffix || proposedText.endsWith(suffix));
  const wholeLines = !literal && (replaceLines || (oldHeading && newHeading) || retainsEdges ||
    (wholeTable && !prefix && !suffix));
  if (!literal && wholeTable && !wholeLines) {
    return { ok: false, reason: "整表修改需要选中目标表格或完整的原文行" };
  }
  if (!literal && !wholeLines && !inTable.length && !line.includes("\n") && !proposed.includes("\n") &&
      !/^\s*(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|\|)/.test(line) &&
      /[。！？.!?][”’」』）)"']*$/.test(proposed)) {
    const segments = new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(line);
    const sentence = segments.containing(from - lineFrom);
    if (sentence) {
      const text = sentence.segment.trim();
      const start = lineFrom + sentence.index + sentence.segment.indexOf(text);
      const stop = start + text.length;
      if (from >= start && end <= stop && (from > start || end < stop) &&
          /[。！？.!?][”’」』）)"']*$/.test(text) &&
          proposed.length >= Math.max(12, end - from, text.length / 2)) {
        return expandSpanToFullLines(doc, start, stop, proposed);
      }
    }
  }
  const result = wholeLines
    ? expandSpanToFullLines(doc, lineFrom, lineTo, proposedText)
    : expandSpanToFullLines(doc, from, to, proposedText);
  if (inTable.length) {
    const [table] = inTable;
    const next = doc.slice(table.from, result.from) + result.proposed + doc.slice(result.to, table.to);
    const columns = (text) => text.split(/\r?\n/).map((row) => markdownTableCells(row).length).join(",");
    if (inTable.length !== 1 || result.from < table.from || result.to > table.to ||
        !isWholeMarkdownTable(next) || columns(table.text) !== columns(next)) {
      return { ok: false, reason: "这项修改会改变表格结构，请返回完整表格后再应用" };
    }
  }
  return result;
}

function normalizeForMatch(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/\*\*|__|[*`]/g, "")
    .replace(/[\s\u3000]+/g, "");
}

function buildCharBigrams(text) {
  const s = normalizeForMatch(text);
  const out = new Set();
  if (s.length < 2) {
    if (s) out.add(s);
    return out;
  }
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function extractMatchAnchors(text) {
  const out = new Set();
  const s = String(text || "");
  for (const m of s.matchAll(/\$\$?([^$]+?)\$\$?/g)) {
    const inner = m[1].replace(/\s+/g, "").toLowerCase();
    if (inner.length >= 2) out.add(`math:${inner}`);
  }
  for (const m of s.matchAll(/\b\d+(?:\.\d+)+\b/g)) out.add(`num:${m[0]}`);
  for (const m of s.matchAll(/(?:图|表|式|节)\s*[\d（(][\d.\-—–]*/g)) out.add(`ref:${m[0].replace(/\s+/g, "")}`);
  for (const m of s.matchAll(/[a-zA-Z_][a-zA-Z0-9_]{2,}/g)) out.add(`id:${m[0].toLowerCase()}`);
  return out;
}

function scoreBlockMatch(candidateText, exampleText, candidateMeta, exampleIsHeading, hintLines) {
  const candBi = buildCharBigrams(candidateText);
  const exBi = buildCharBigrams(exampleText);
  let biShared = 0;
  for (const g of exBi) if (candBi.has(g)) biShared += 1;
  const dice = (candBi.size + exBi.size) > 0 ? (2 * biShared) / (candBi.size + exBi.size) : 0;

  const exAnchors = extractMatchAnchors(exampleText);
  const candAnchors = extractMatchAnchors(candidateText);
  let anchorScore = 0;
  if (exAnchors.size > 0 && candAnchors.size > 0) {
    let aShared = 0;
    for (const a of exAnchors) if (candAnchors.has(a)) aShared += 1;
    anchorScore = aShared / exAnchors.size;
  }

  let score = exAnchors.size > 0 ? (0.58 * dice + 0.42 * anchorScore) : dice;
  if (exampleIsHeading && candidateMeta.isHeading) {
    const exNum = String(exampleText || "").trim().match(/^#{1,6}\s+(\d+(?:\.\d+)*)/)?.[1];
    const candNum = String(candidateText || "").trim().match(/^#{1,6}\s+(\d+(?:\.\d+)*)/)?.[1];
    if (exNum && candNum && exNum === candNum) score += 0.35;
    else score += 0.1;
  } else if (exampleIsHeading !== candidateMeta.isHeading) {
    score *= 0.65;
  }
  if (hintLines && hintLines.size > 0) {
    for (let ln = candidateMeta.startLine; ln <= candidateMeta.endLine; ln++) {
      if (hintLines.has(ln)) {
        score += 0.22;
        break;
      }
    }
  }
  return Math.min(1, score);
}

function autoLocateExampleTarget(markdown, exampleText, hintText = "") {
  const doc = String(markdown ?? "");
  const example = String(exampleText ?? "").trim();
  if (!doc.trim() || !example) {
    return { ok: false, reason: "未能定位目标位置，请先在编辑器中选中要替换的原文" };
  }
  const exampleIsTable = isWholeMarkdownTable(example);
  const exact = findTextRangeInDoc(doc, example);
  if (exact.ok && !exampleIsTable) {
    return expandSpanToFullLines(doc, exact.from, exact.to, exampleText);
  }
  const blocks = splitMarkdownBlocksForMatch(doc);
  if (!blocks.length) {
    return { ok: false, reason: "当前文档为空，无法定位替换位置" };
  }
  const exampleParagraphs = example.split(/\r?\n\s*\r?\n/).filter((p) => p.trim()).length;
  const windowSize = Math.max(1, Math.min(blocks.length, exampleParagraphs));
  const exampleIsHeading = windowSize === 1 && /^ {0,3}#{1,6}\s+/.test(example);
  const hintLines = extractLineHints(hintText);
  const scored = [];
  for (let i = 0; i <= blocks.length - windowSize; i++) {
    const first = blocks[i];
    const last = blocks[i + windowSize - 1];
    if (exampleIsTable ? first !== last || !first.isTable : blocks.slice(i, i + windowSize).some((block) => block.isTable)) continue;
    const text = doc.slice(first.from, last.to);
    const score = scoreBlockMatch(
      text,
      example,
      {
        startLine: first.startLine,
        endLine: last.endLine,
        isHeading: windowSize === 1 && first.isHeading,
      },
      exampleIsHeading,
      hintLines
    );
    scored.push({ from: first.from, to: last.to, startLine: first.startLine, endLine: last.endLine, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const second = scored[1];
  const minScore = 0.42;
  const minMargin = 0.08;
  if (best && best.score >= minScore && (!second || best.score - second.score >= minMargin)) {
    return expandSpanToFullLines(doc, best.from, best.to, exampleText);
  }
  return { ok: false, reason: "未能唯一定位目标段落，请先在编辑器中选中要替换的原文再点击「应用」" };
}

export function resolveExampleApplyTarget(snapshot, priorContexts, proposedText, hintText = "", replaceLines = false, original = "", applyDocument = null) {
  if (!snapshot || typeof snapshot.markdown !== "string") {
    return { ok: false, reason: "请先打开要应用的 Markdown 文档" };
  }
  const doc = snapshot.markdown;
  const hasProposed = typeof proposedText === "string";
  const finalize = (from, to, expectedText) => {
    if (hasProposed) return expandExampleSelection(doc, from, to, proposedText, replaceLines);
    const startLine = doc.slice(0, from).split(/\r?\n/).length;
    return { ok: true, from, to, expectedText, startLine };
  };
  const contextSelections = (Array.isArray(priorContexts) ? priorContexts : [])
    .filter((item) => item?.kind === "selection" && item.text);
  const selections = contextSelections.filter((item) => matchesApplyDocument(snapshot, item));
  if (contextSelections.length && !selections.length) {
    return { ok: false, reason: "当前文档与会话中的选区不一致，请打开原文档" };
  }
  const sel = snapshot.selection;
  if (original) {
    if (!contextSelections.length && applyDocument && !matchesApplyDocument(snapshot, applyDocument)) {
      return { ok: false, reason: "请打开生成示例时的文档后再应用" };
    }
    const boundContext = selections.length === 1 ? selections[0] : null;
    if (boundContext?.repeated && !boundContext.truncated &&
        boundContext.text.replace(/\r\n/g, "\n").includes(original.replace(/\r\n/g, "\n"))) {
      const bound = locateBoundSelection(doc, boundContext, sel);
      if (!bound.ok) return bound;
      const located = findTextRangeInDoc(doc, original, (from, to) => from >= bound.from && to <= bound.to);
      return located.ok ? expandExampleSelection(doc, located.from, located.to, proposedText, false, true) : located;
    }
    let located = findTextRangeInDoc(doc, original);
    if (located.ambiguous && sel?.to > sel?.from) {
      const selected = findTextRangeInDoc(doc, original, (from, to) => from >= sel.from && to <= sel.to);
      if (selected.ok) located = selected;
    }
    if (located.ambiguous && selections.length === 1) {
      const bound = locateBoundSelection(doc, selections[0], sel);
      if (bound.ok) {
        const anchored = findTextRangeInDoc(doc, original, (from, to) => from >= bound.from && to <= bound.to);
        if (anchored.ok) located = anchored;
      }
    }
    return located.ok ? expandExampleSelection(doc, located.from, located.to, proposedText, false, true) : located;
  }
  if (selections.length === 1) {
    const located = locateBoundSelection(doc, selections[0], sel);
    if (located.ok) {
      return finalize(located.from, located.to, located.expectedText);
    }
    return located;
  }
  if (sel && Number.isInteger(sel.from) && Number.isInteger(sel.to) && sel.from >= 0 && sel.to > sel.from && sel.to <= doc.length) {
    const expectedText = doc.slice(sel.from, sel.to);
    return finalize(sel.from, sel.to, expectedText);
  }
  if (!contextSelections.length && hasProposed && proposedText.trim()) {
    return autoLocateExampleTarget(doc, proposedText, hintText);
  }
  return { ok: false, reason: "请先在编辑器中选中要替换的原文，再点击「应用」" };
}
