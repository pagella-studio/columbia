import { FALLBACK_MATH_COMMANDS, ICON_COPY } from "./constants.mjs";
import { escapeHtml } from "./dom.mjs";
import { runtimeStore } from "./state.mjs";
import { stripTutorPlanFences } from "./tutor/plan.mjs";

function renderMathFallback(expr, displayMode) {
  let text = String(expr || "").trim();
  text = text
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, "")
    .replace(/\\(?:mathrm|text|operatorname|mathbf|mathit|boldsymbol|bf|rm)\{([^{}]*)\}/g, "$1")
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
    .replace(/\\[A-Za-z]+|\\[,;!]/g, (cmd) => (
      Object.prototype.hasOwnProperty.call(FALLBACK_MATH_COMMANDS, cmd)
        ? FALLBACK_MATH_COMMANDS[cmd]
        : cmd
    ));
  let html = escapeHtml(text)
    .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
    .replace(/\^([A-Za-z0-9*′'])/g, "<sup>$1</sup>")
    .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
    .replace(/_([A-Za-z0-9])/g, "<sub>$1</sub>");
  return `<span class="columbia-math-fallback${displayMode ? " is-display" : ""}">${html}</span>`;
}

function renderMathHtml(expr, displayMode, customRenderer) {
  const clean = String(expr || "").trim();
  if (!clean) return "";
  const fn = typeof customRenderer === "function"
    ? customRenderer
    : (typeof runtimeStore.hostMathRenderer === "function"
      ? runtimeStore.hostMathRenderer
      : (typeof globalThis !== "undefined" && globalThis.katex && typeof globalThis.katex.renderToString === "function"
        ? (tex, display) => globalThis.katex.renderToString(tex, { displayMode: Boolean(display), output: "html", throwOnError: false, strict: false })
        : null));
  if (fn) {
    try {
      const rendered = fn(clean, Boolean(displayMode));
      if (typeof rendered === "string" && rendered.trim()) return rendered;
    } catch {}
  }
  return renderMathFallback(clean, Boolean(displayMode));
}

export function parseMarkdownLinkTarget(rawHref) {
  const trimmed = String(rawHref || "").trim().replace(/^<(.+)>$/, "$1").trim();
  if (!trimmed) return null;
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return null;
  if (/^columbia-source:/i.test(trimmed)) {
    let sourceRef = trimmed.slice("columbia-source:".length).trim();
    if (!sourceRef) return null;
    try { sourceRef = decodeURIComponent(sourceRef); } catch {}
    sourceRef = sourceRef.trim();
    if (!sourceRef) return null;
    return {
      kind: "tutor-source",
      href: trimmed,
      sourceRef,
      title: `定位原文：${sourceRef}`,
    };
  }
  if (/^(?:https?|mailto):/i.test(trimmed)) {
    return { kind: "external", href: trimmed, title: trimmed };
  }
  if (/^file:/i.test(trimmed)) {
    const hashIdx = trimmed.indexOf("#");
    const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";
    let filePath = rawBase.replace(/^file:\/\//i, "");
    if (/^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1);
    try { filePath = decodeURIComponent(filePath); } catch {}
    const lineMatch = /^L(\d+)(?:-L?(\d+))?$/i.exec(hash);
    const line = lineMatch ? Number(lineMatch[1]) : 0;
    const endLine = lineMatch && lineMatch[2] ? Number(lineMatch[2]) : line;
    const title = line > 0 ? `${filePath}:${line}` : filePath;
    return { kind: "file", href: trimmed, filePath, line, endLine, title };
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const hashIdx = trimmed.indexOf("#");
    const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";
    let filePath = rawBase;
    try { filePath = decodeURIComponent(filePath); } catch {}
    const lineMatch = /^L?(\d+)(?:-L?(\d+))?$/i.exec(hash);
    const line = lineMatch ? Number(lineMatch[1]) : 0;
    const endLine = lineMatch && lineMatch[2] ? Number(lineMatch[2]) : line;
    return { kind: "file", href: trimmed, filePath, line, endLine, title: line > 0 ? `${filePath}:${line}` : filePath };
  }
  return null;
}

export function renderMarkdown(source, options) {
  const normalized = String(source || "").replace(/\r\n?/g, "\n");
  const text = options?.hideTutorPlan ? stripTutorPlanFences(normalized) : normalized;
  const mathFn = options && typeof options.renderMath === "function" ? options.renderMath : null;
  const tutorSources = Boolean(options?.tutorSources);
  let exampleIndex = 0;

  function splitTableCells(line) {
    let s = String(line || "").trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells = [];
    let cur = "";
    let inCode = 0;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
        cur += "|";
        i += 1;
        continue;
      }
      if (ch === "`") {
        let run = 1;
        while (i + run < s.length && s[i + run] === "`") run += 1;
        cur += s.slice(i, i + run);
        if (inCode === 0) inCode = run;
        else if (inCode === run) inCode = 0;
        i += run - 1;
        continue;
      }
      if (ch === "|" && inCode === 0) {
        cells.push(cur.trim());
        cur = "";
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlignments(line) {
    const s = String(line || "").trim();
    if (!s || !s.includes("|")) return null;
    const cells = splitTableCells(s);
    if (cells.length === 0) return null;
    const aligns = [];
    for (const cell of cells) {
      const c = cell.trim();
      if (!/^:?-{2,}:?$/.test(c)) return null;
      if (c.startsWith(":") && c.endsWith(":")) aligns.push("center");
      else if (c.endsWith(":")) aligns.push("right");
      else if (c.startsWith(":")) aligns.push("left");
      else aligns.push("");
    }
    return aligns;
  }

  function isHorizontalRule(line) {
    return /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
  }

  function renderInline(raw) {
    const input = String(raw || "");
    if (!input) return "";
    const tokens = [];
    const stash = (html) => {
      const id = tokens.length;
      tokens.push(html);
      return `\u0000M${id}\u0000`;
    };
    const restore = (str) => {
      let out = str;
      let prev = null;
      while (out !== prev) {
        prev = out;
        out = out.replace(/\u0000M(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? "");
      }
      return out;
    };

    // 1. Protect inline code spans (`...` or ``...``) first.
    let work = "";
    for (let i = 0; i < input.length; ) {
      if (input[i] === "`") {
        let run = 1;
        while (i + run < input.length && input[i + run] === "`") run += 1;
        const delim = "`".repeat(run);
        const close = input.indexOf(delim, i + run);
        if (close !== -1) {
          let code = input.slice(i + run, close);
          if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
            code = code.slice(1, -1);
          }
          work += stash(`<code class="columbia-inline-code">${escapeHtml(code)}</code>`);
          i = close + run;
          continue;
        }
        work += delim;
        i += run;
        continue;
      }
      work += input[i];
      i += 1;
    }

    // 2. Protect inline LaTeX math (\(...\) and $...$).
    let mathPass = "";
    for (let i = 0; i < work.length; ) {
      if (work[i] === "\\" && work[i + 1] === "$") {
        mathPass += stash("$");
        i += 2;
        continue;
      }
      if (work[i] === "\\" && work[i + 1] === "(") {
        const close = work.indexOf("\\)", i + 2);
        if (close !== -1) {
          const expr = work.slice(i + 2, close).trim();
          if (expr) {
            mathPass += stash(`<span class="columbia-math-inline">${renderMathHtml(expr, false, mathFn)}</span>`);
            i = close + 2;
            continue;
          }
        }
      }
      if (work[i] === "$" && work[i + 1] !== "$" && work[i + 1] && !/\s/.test(work[i + 1])) {
        let j = i + 1;
        let found = -1;
        while (j < work.length) {
          if (work[j] === "\\" && j + 1 < work.length) {
            j += 2;
            continue;
          }
          if (work[j] === "$" && work[j - 1] !== " " && work[j - 1] !== "\t" && work[j + 1] !== "$") {
            // Avoid misparsing currency like "$100 and $200" when closing $ is followed immediately by a digit.
            if (!/\d/.test(work[j + 1] || "")) {
              found = j;
              break;
            }
          }
          if (work[j] === "\n") break;
          j += 1;
        }
        if (found !== -1) {
          const expr = work.slice(i + 1, found).trim();
          if (expr && !/\u0000M\d+\u0000/.test(expr)) {
            mathPass += stash(`<span class="columbia-math-inline">${renderMathHtml(expr, false, mathFn)}</span>`);
            i = found + 1;
            continue;
          }
        }
      }
      mathPass += work[i];
      i += 1;
    }

    function applyInlineFormatting(segment) {
      let escaped = escapeHtml(segment);
      // Bare http(s) autolinks
      escaped = escaped.replace(
        /(^|[\s(（【\[])((?:https?:\/\/)[^\s<>"')\]），。；：、）】]+)/g,
        (_, prefix, url) => {
          let cleanUrl = url;
          let trailing = "";
          while (/[.,;:!?)]$/.test(cleanUrl)) {
            const lastChar = cleanUrl.slice(-1);
            if (lastChar === ")" && (cleanUrl.match(/\(/g) || []).length >= (cleanUrl.match(/\)/g) || []).length) break;
            trailing = lastChar + trailing;
            cleanUrl = cleanUrl.slice(0, -1);
          }
          if (!cleanUrl) return prefix + url;
          return `${prefix}<a class="columbia-link" href="${cleanUrl}" data-columbia-href="${cleanUrl}" title="${cleanUrl}">${cleanUrl}</a>${trailing}`;
        }
      );
      escaped = escaped
        .replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
        .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^\p{L}\p{N}_])__([^_\n]+?)__(?![\p{L}\p{N}_])/gu, "$1<strong>$2</strong>")
        .replace(/~~([^~\n]+?)~~/g, "<del>$1</del>")
        .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>")
        .replace(/(^|[^\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])/gu, "$1<em>$2</em>");
      return escaped;
    }

    // 3. Parse Markdown links [label](destination) with balanced parentheses in destination.
    let linkPass = "";
    for (let i = 0; i < mathPass.length; ) {
      if (mathPass[i] === "[") {
        let depth = 1;
        let j = i + 1;
        while (j < mathPass.length && depth > 0) {
          if (mathPass[j] === "\\" && j + 1 < mathPass.length) { j += 2; continue; }
          if (mathPass[j] === "[") depth += 1;
          else if (mathPass[j] === "]") depth -= 1;
          j += 1;
        }
        if (depth === 0 && mathPass[j] === "(") {
          const labelRaw = mathPass.slice(i + 1, j - 1);
          let k = j + 1;
          let pDepth = 1;
          if (mathPass[k] === "<") {
            const angleEnd = mathPass.indexOf(">", k + 1);
            if (angleEnd !== -1 && mathPass[angleEnd + 1] === ")") {
              k = angleEnd + 2;
              pDepth = 0;
            }
          }
          while (k < mathPass.length && pDepth > 0) {
            if (mathPass[k] === "\\" && k + 1 < mathPass.length) { k += 2; continue; }
            if (mathPass[k] === "(") pDepth += 1;
            else if (mathPass[k] === ")") pDepth -= 1;
            k += 1;
          }
          if (pDepth === 0) {
            const rawDest = mathPass.slice(j + 1, k - 1).trim();
            const target = parseMarkdownLinkTarget(rawDest);
            if (target) {
              const labelHtml = restore(applyInlineFormatting(labelRaw));
              if (target.kind === "tutor-source") {
                if (tutorSources && target.sourceRef) {
                  linkPass += stash(
                    `<button type="button" class="columbia-tutor-source-link" data-tutor-source="${escapeHtml(target.sourceRef)}" data-md-tooltip-ignore="true" aria-label="定位原文：${escapeHtml(target.sourceRef)}">${labelHtml}</button>`
                  );
                } else {
                  linkPass += labelHtml;
                }
                i = k;
                continue;
              }
              const fileCls = target.kind === "file" ? " is-file" : "";
              linkPass += stash(
                `<a class="columbia-link${fileCls}" href="${escapeHtml(target.href)}" data-columbia-href="${escapeHtml(target.href)}" title="${escapeHtml(target.title)}">${labelHtml}</a>`
              );
              i = k;
              continue;
            }
          }
        }
      }
      linkPass += mathPass[i];
      i += 1;
    }

    return restore(applyInlineFormatting(linkPass));
  }

  function renderCodeBlock(lang, codeText) {
    const cleanCode = String(codeText || "").replace(/\n$/, "");
    const langLabel = String(lang || "").trim();
    const headHtml = `<div class="columbia-code-head"><span class="columbia-code-lang">${escapeHtml(langLabel || "code")}</span><button type="button" class="columbia-code-copy" data-code-copy="true" title="复制代码" aria-label="复制代码">${ICON_COPY}<span>复制</span></button></div>`;
    return `<div class="columbia-code-block">${headHtml}<pre class="columbia-code"><code>${escapeHtml(cleanCode)}</code></pre></div>`;
  }

  function renderExample(lines, index, replaceLines, original = "") {
    // Timeline text blocks are rendered independently; their local indexes
    // must not share view or applied state with another block in the message.
    const key = options.exampleBlockId ? `${options.exampleBlockId}:${index}` : String(index);
    const raw = options.rawExamples?.has(key);
    const applied = options.appliedExamples?.has(key);
    const applyBtnHtml = options.exampleViews
      ? `<span class="columbia-example-sep" aria-hidden="true"></span><button type="button" class="columbia-example-apply${applied ? " is-applied" : ""}" data-example-apply="${escapeHtml(key)}" title="${applied ? "已应用到编辑器" : "在编辑器中预览差异并应用"}">${applied ? "已应用" : "应用"}</button>`
      : "";
    return `<blockquote class="columbia-example" data-columbia-example="${escapeHtml(key)}" data-mode="${raw ? "raw" : "preview"}"${replaceLines ? ' data-replace-lines="true"' : ""}${original ? ` data-example-original="${escapeHtml(original)}"` : ""}>
      <div class="columbia-example-switch" role="group" aria-label="Example view">
        <button type="button" data-example-view="preview" aria-pressed="${!raw}">Preview</button>
        <button type="button" data-example-view="raw" aria-pressed="${Boolean(raw)}">Raw</button>
        ${applyBtnHtml}
      </div>
      <div data-example-preview${raw ? " hidden" : ""}>${renderBlocks(lines, false)}</div>
      <textarea class="columbia-example-raw" data-example-raw readonly spellcheck="false" aria-label="Raw Markdown"${raw ? "" : " hidden"}>\n${escapeHtml(lines.join("\n"))}</textarea>
    </blockquote>`;
  }

  function renderBlocks(lines, topLevel = true) {
    let html = "";
    let paragraph = [];
    const listStack = []; // { tag: "ul" | "ol", indent: number, liOpen: boolean }

    const flushParagraph = () => {
      if (!paragraph.length) return;
      html += `<p>${paragraph.map(renderInline).join("<br>")}</p>`;
      paragraph = [];
    };

    const closeListsTo = (targetLen) => {
      while (listStack.length > targetLen) {
        const top = listStack.pop();
        if (top.liOpen) html += "</li>";
        html += `</${top.tag}>`;
      }
    };

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const line = rawLine.trimEnd();

      // Fenced code block (``` or ~~~)
      const fenceOpen = /^\s{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (fenceOpen) {
        flushParagraph();
        closeListsTo(0);
        const fenceChar = fenceOpen[1][0];
        const fenceLen = fenceOpen[1].length;
        const lang = fenceOpen[2].trim();
        const body = [];
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        let j = i + 1;
        while (j < lines.length && !closeRe.test(lines[j].trimEnd())) {
          body.push(lines[j]);
          j += 1;
        }
        html += renderCodeBlock(lang, body.join("\n"));
        i = j < lines.length ? j : lines.length - 1;
        continue;
      }

      // Single-line display math: $$ ... $$ or \[ ... \]
      const singleDollarMath = /^\s*\$\$(.+?)\$\$\s*$/.exec(line);
      if (singleDollarMath) {
        flushParagraph();
        closeListsTo(0);
        html += `<div class="columbia-math-block">${renderMathHtml(singleDollarMath[1], true, mathFn)}</div>`;
        continue;
      }
      const singleBracketMath = /^\s*\\\[(.+?)\\\]\s*$/.exec(line);
      if (singleBracketMath) {
        flushParagraph();
        closeListsTo(0);
        html += `<div class="columbia-math-block">${renderMathHtml(singleBracketMath[1], true, mathFn)}</div>`;
        continue;
      }

      // Multi-line display math: $$ ... $$ or \[ ... \]
      if (/^\s*\$\$\s*$/.test(line) || /^\s*\\\[\s*$/.test(line)) {
        flushParagraph();
        closeListsTo(0);
        const isBracket = /^\s*\\\[\s*$/.test(line);
        const closeRe = isBracket ? /^\s*\\\]\s*$/ : /^\s*\$\$\s*$/;
        const body = [];
        let j = i + 1;
        while (j < lines.length && !closeRe.test(lines[j].trimEnd())) {
          body.push(lines[j]);
          j += 1;
        }
        const expr = body.join("\n").trim();
        if (expr) {
          html += `<div class="columbia-math-block">${renderMathHtml(expr, true, mathFn)}</div>`;
        }
        i = j < lines.length ? j : lines.length - 1;
        continue;
      }

      if (!line.trim()) {
        flushParagraph();
        closeListsTo(0);
        continue;
      }

      // GFM pipe table: header row + alignment separator row
      if (line.includes("|") && i + 1 < lines.length) {
        const aligns = parseTableAlignments(lines[i + 1]);
        if (aligns) {
          flushParagraph();
          closeListsTo(0);
          const headers = splitTableCells(line);
          const colCount = Math.max(headers.length, aligns.length);
          const normCell = (arr, idx) => (idx < arr.length ? arr[idx] : "");
          const alignAttr = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "");
          const thHtml = Array.from({ length: colCount }, (_, ci) =>
            `<th${alignAttr(ci)}>${renderInline(normCell(headers, ci))}</th>`
          ).join("");
          const bodyRows = [];
          let j = i + 2;
          while (j < lines.length) {
            const rowLine = lines[j].trimEnd();
            if (!rowLine.trim() || !rowLine.includes("|")) break;
            if (/^\s{0,3}(?:```|~~~|#{1,6}\s|>\s?)/.test(rowLine) || isHorizontalRule(rowLine)) break;
            const cells = splitTableCells(rowLine);
            const tdHtml = Array.from({ length: colCount }, (_, ci) =>
              `<td${alignAttr(ci)}>${renderInline(normCell(cells, ci))}</td>`
            ).join("");
            bodyRows.push(`<tr>${tdHtml}</tr>`);
            j += 1;
          }
          html += `<div class="columbia-table-wrap"><table class="columbia-table"><thead><tr>${thHtml}</tr></thead>${bodyRows.length ? `<tbody>${bodyRows.join("")}</tbody>` : ""}</table></div>`;
          i = j - 1;
          continue;
        }
      }

      // Blockquote (group consecutive `>` lines and recursively render inner Markdown)
      if (/^\s{0,3}>/.test(line)) {
        flushParagraph();
        closeListsTo(0);
        const quoteLines = [];
        let j = i;
        while (j < lines.length && /^\s{0,3}>/.test(lines[j])) {
          quoteLines.push(lines[j].replace(/^[ \t]{0,3}>[ \t]?/, ""));
          j += 1;
        }
        const marker = topLevel && /^\[!EXAMPLE(?::(LINE|REPLACE))?\]\s*$/i.exec(quoteLines[0]);
        const markedExample = Boolean(marker);
        let preceding = i - 1;
        while (preceding >= 0 && !lines[preceding].trim()) preceding -= 1;
        const intro = lines[preceding] || "";
        const introducedExample = topLevel && !/^\s{0,3}>/.test(intro) &&
          /(?:示例|示范|参考写法|改写如下|\bexample\b|\bsample\b).*[:：]\s*$/i.test(intro);
        const body = markedExample ? quoteLines.slice(1) : quoteLines;
        const mode = marker?.[1]?.toUpperCase();
        if (mode === "REPLACE") {
          const divider = body.indexOf("[!REPLACEMENT]");
          const original = body.slice(0, divider).join("\n");
          const replacement = body.slice(divider + 1);
          const complete = divider > 0 && original.trim() && replacement.some((line) => line.trim()) &&
            !replacement.includes("[!REPLACEMENT]");
          html += options?.exampleViews && complete
            ? renderExample(replacement, exampleIndex++, false, original)
            : `<blockquote>${renderBlocks(complete ? replacement : quoteLines, false)}</blockquote>`;
        } else {
          html += options?.exampleViews && (markedExample || introducedExample) && body.some((line) => line.trim())
            ? renderExample(body, exampleIndex++, mode === "LINE")
            : `<blockquote>${renderBlocks(body, false)}</blockquote>`;
        }
        i = j - 1;
        continue;
      }

      // Horizontal rule (---, ***, ___)
      if (isHorizontalRule(line)) {
        flushParagraph();
        closeListsTo(0);
        html += '<hr class="columbia-hr">';
        continue;
      }

      // ATX Heading (# to ######)
      const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(line);
      if (heading) {
        flushParagraph();
        closeListsTo(0);
        const level = Math.min(6, Math.max(2, heading[1].length + 1));
        html += `<h${level}>${renderInline(heading[2].trim())}</h${level}>`;
        continue;
      }

      // Unordered / Ordered / Task list item (supports nesting)
      const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
      const olMatch = !ulMatch ? /^(\s*)(\d{1,9})[.)]\s+(.+)$/.exec(line) : null;
      if (ulMatch || olMatch) {
        flushParagraph();
        const indent = (ulMatch ? ulMatch[1] : olMatch[1]).replace(/\t/g, "  ").length;
        const tag = ulMatch ? "ul" : "ol";
        const startNum = olMatch ? Number(olMatch[2]) : 1;
        const itemRaw = ulMatch ? ulMatch[2] : olMatch[3];

        while (listStack.length > 0 && indent < listStack[listStack.length - 1].indent) {
          closeListsTo(listStack.length - 1);
        }
        if (listStack.length === 0 || indent >= listStack[listStack.length - 1].indent + 2) {
          const startAttr = tag === "ol" && startNum !== 1 ? ` start="${startNum}"` : "";
          html += `<${tag}${startAttr}>`;
          listStack.push({ tag, indent, liOpen: false });
        } else if (listStack[listStack.length - 1].tag !== tag) {
          closeListsTo(listStack.length - 1);
          const startAttr = tag === "ol" && startNum !== 1 ? ` start="${startNum}"` : "";
          html += `<${tag}${startAttr}>`;
          listStack.push({ tag, indent, liOpen: false });
        } else if (listStack[listStack.length - 1].liOpen) {
          html += "</li>";
          listStack[listStack.length - 1].liOpen = false;
        }

        const taskMatch = ulMatch ? /^\[([ xX])\]\s+(.+)$/.exec(itemRaw) : null;
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          html += `<li class="columbia-task-item"><span class="columbia-task-box${checked ? " is-checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span><span class="columbia-task-label">${renderInline(taskMatch[2])}</span>`;
        } else {
          html += `<li>${renderInline(itemRaw)}`;
        }
        listStack[listStack.length - 1].liOpen = true;
        continue;
      }

      closeListsTo(0);
      paragraph.push(line);
    }

    flushParagraph();
    closeListsTo(0);
    return html;
  }

  return renderBlocks(text.split("\n"));
}
