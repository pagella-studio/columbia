#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const srcDir = path.join(repoRoot, "src");
const entryFile = path.join(srcDir, "index.mjs");
const mainOutPath = path.join(repoRoot, "main.js");
const stylesDir = path.join(repoRoot, "styles");
const stylesOutPath = path.join(repoRoot, "styles.css");

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function tokenizeJs(source, fileLabel) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let braceDepth = 0;
  const templateBraceStack = [];
  let prevSig = null;

  function canStartRegex() {
    if (!prevSig) return true;
    if (prevSig.type === "ident") return REGEX_PREV_KEYWORDS.has(prevSig.value);
    if (prevSig.type === "number" || prevSig.type === "string" || prevSig.type === "template_tail") return false;
    if (prevSig.type === "punct") {
      if (prevSig.value === ")" || prevSig.value === "]" || prevSig.value === "++" || prevSig.value === "--") {
        return false;
      }
      return true;
    }
    return true;
  }

  function pushSig(tok) {
    tokens.push(tok);
    prevSig = tok;
  }

  function readTemplateChunk(startPos, isHead) {
    let j = startPos;
    while (j < len) {
      const ch = source[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "`") {
        const end = j + 1;
        pushSig({
          type: isHead ? "string" : "template_tail",
          value: source.slice(startPos - 1, end),
          start: startPos - 1,
          end,
          depth: braceDepth,
        });
        return end;
      }
      if (ch === "$" && source[j + 1] === "{") {
        const end = j + 2;
        pushSig({
          type: "template_expr_start",
          value: "${",
          start: startPos - 1,
          end,
          depth: braceDepth,
        });
        templateBraceStack.push(braceDepth);
        braceDepth++;
        return end;
      }
      j++;
    }
    throw new Error(`${fileLabel}:${lineNumberAt(source, startPos)}: unterminated template literal`);
  }

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i++;
      if (i >= len) throw new Error(`${fileLabel}:${lineNumberAt(source, start)}: unterminated block comment`);
      i += 2;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      i++;
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\") i += 2;
        else i++;
      }
      if (i >= len) throw new Error(`${fileLabel}:${lineNumberAt(source, start)}: unterminated string literal`);
      i++;
      pushSig({ type: "string", value: source.slice(start, i), start, end: i, depth: braceDepth });
      continue;
    }

    if (ch === "`") {
      i = readTemplateChunk(i + 1, true);
      continue;
    }

    if (ch === "/" && canStartRegex()) {
      const start = i;
      i++;
      let inClass = false;
      while (i < len) {
        const c = source[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          i++;
          continue;
        }
        if (c === "]") {
          inClass = false;
          i++;
          continue;
        }
        if (c === "/" && !inClass) {
          i++;
          while (i < len && isIdentPart(source[i])) i++;
          break;
        }
        if (c === "\n") {
          throw new Error(`${fileLabel}:${lineNumberAt(source, start)}: unterminated regex literal`);
        }
        i++;
      }
      pushSig({ type: "regex", value: source.slice(start, i), start, end: i, depth: braceDepth });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(source[i])) i++;
      pushSig({ type: "ident", value: source.slice(start, i), start, end: i, depth: braceDepth });
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      const start = i;
      i++;
      while (i < len && (isIdentPart(source[i]) || source[i] === ".")) i++;
      pushSig({ type: "number", value: source.slice(start, i), start, end: i, depth: braceDepth });
      continue;
    }

    if (ch === "{") {
      pushSig({ type: "punct", value: "{", start: i, end: i + 1, depth: braceDepth });
      braceDepth++;
      i++;
      continue;
    }

    if (ch === "}") {
      braceDepth--;
      if (braceDepth < 0) {
        throw new Error(`${fileLabel}:${lineNumberAt(source, i)}: unexpected closing brace`);
      }
      if (templateBraceStack.length && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        i = readTemplateChunk(i + 1, false);
        continue;
      }
      pushSig({ type: "punct", value: "}", start: i, end: i + 1, depth: braceDepth });
      i++;
      continue;
    }

    const three = source.slice(i, i + 3);
    if (three === "...") {
      pushSig({ type: "punct", value: three, start: i, end: i + 3, depth: braceDepth });
      i += 3;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (two === "++" || two === "--" || two === "=>" || two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||" || two === "??" || two === "?.") {
      pushSig({ type: "punct", value: two, start: i, end: i + 2, depth: braceDepth });
      i += 2;
      continue;
    }

    pushSig({ type: "punct", value: ch, start: i, end: i + 1, depth: braceDepth });
    i++;
  }

  if (braceDepth !== 0) {
    throw new Error(`${fileLabel}: unbalanced braces at EOF (depth=${braceDepth})`);
  }
  return tokens;
}

function unquoteString(raw) {
  return raw.slice(1, -1);
}

function parseModule(filePath) {
  const rel = path.relative(repoRoot, filePath).replace(/\\/g, "/");
  const source = fs.readFileSync(filePath, "utf8");
  const tokens = tokenizeJs(source, rel);
  const imports = [];
  const exportsSet = new Set();
  const topLevelDecls = new Set();
  const removals = [];

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (tok.depth !== 0 || tok.type !== "ident") continue;
    const prev = idx > 0 ? tokens[idx - 1] : null;
    if (prev && prev.type === "punct" && (prev.value === "." || prev.value === "?.")) continue;

    if (tok.value === "import") {
      const next = tokens[idx + 1];
      if (next && next.type === "punct" && next.value === "(") continue;
      if (!next || next.type !== "punct" || next.value !== "{") {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: only named imports (import { ... } from "...") are supported`);
      }
      const names = [];
      let k = idx + 2;
      while (k < tokens.length && !(tokens[k].type === "punct" && tokens[k].value === "}")) {
        if (tokens[k].type === "punct" && tokens[k].value === ",") {
          k++;
          continue;
        }
        if (tokens[k].type !== "ident") {
          throw new Error(`${rel}:${lineNumberAt(source, tokens[k].start)}: expected imported identifier`);
        }
        const importedName = tokens[k].value;
        k++;
        if (tokens[k] && tokens[k].type === "ident" && tokens[k].value === "as") {
          throw new Error(`${rel}:${lineNumberAt(source, tokens[k].start)}: aliased imports (as) are not supported in flat IIFE build`);
        }
        names.push(importedName);
      }
      if (k >= tokens.length) {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: unterminated import block`);
      }
      k++;
      const fromTok = tokens[k];
      const specTok = tokens[k + 1];
      if (!fromTok || fromTok.type !== "ident" || fromTok.value !== "from" || !specTok || specTok.type !== "string") {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: expected 'from "..."' after import`);
      }
      const specifier = unquoteString(specTok.value);
      if (!specifier.startsWith(".")) {
        throw new Error(`${rel}:${lineNumberAt(source, specTok.start)}: non-relative import '${specifier}' is not allowed in runtime plugin`);
      }
      let endIdx = k + 1;
      let endOffset = specTok.end;
      if (tokens[endIdx + 1] && tokens[endIdx + 1].type === "punct" && tokens[endIdx + 1].value === ";") {
        endIdx++;
        endOffset = tokens[endIdx].end;
      }
      while (endOffset < source.length && (source[endOffset] === " " || source[endOffset] === "\t")) endOffset++;
      if (source[endOffset] === "\r" && source[endOffset + 1] === "\n") endOffset += 2;
      else if (source[endOffset] === "\n") endOffset += 1;
      removals.push({ start: tok.start, end: endOffset });
      imports.push({
        specifier,
        resolved: path.resolve(path.dirname(filePath), specifier),
        names,
        line: lineNumberAt(source, tok.start),
      });
      idx = endIdx;
      continue;
    }

    if (tok.value === "export") {
      const next = tokens[idx + 1];
      if (!next) throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: dangling export`);
      if (next.type === "ident" && next.value === "default") {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: default exports are not supported`);
      }
      if (next.type === "punct" && (next.value === "{" || next.value === "*")) {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: re-export syntax is not supported`);
      }
      let removeEnd = next.start;
      removals.push({ start: tok.start, end: removeEnd });

      let declTok = next;
      let nameIdx = idx + 2;
      if (declTok.type === "ident" && declTok.value === "async") {
        declTok = tokens[idx + 2];
        nameIdx = idx + 3;
      }
      if (!declTok || declTok.type !== "ident" || !["function", "const", "let", "var", "class"].includes(declTok.value)) {
        throw new Error(`${rel}:${lineNumberAt(source, tok.start)}: unsupported export declaration`);
      }
      const nameTok = tokens[nameIdx];
      if (!nameTok || nameTok.type !== "ident") {
        throw new Error(`${rel}:${lineNumberAt(source, declTok.start)}: expected identifier after export ${declTok.value}`);
      }
      exportsSet.add(nameTok.value);
      topLevelDecls.add(nameTok.value);
      idx = nameIdx;
      continue;
    }

    if (["function", "const", "let", "var", "class"].includes(tok.value)) {
      if (prev && prev.type === "ident" && prev.value === "export") continue;
      if (prev && prev.type === "punct" && ["=", "(", ",", ":", "?"].includes(prev.value)) continue;
      if (tok.value === "function" && prev && prev.type === "ident" && prev.value !== "async") continue;
      const nameTok = tokens[idx + 1];
      if (nameTok && nameTok.type === "ident") {
        topLevelDecls.add(nameTok.value);
      }
    }
  }

  let body = "";
  let cursor = 0;
  for (const r of removals.sort((a, b) => a.start - b.start)) {
    body += source.slice(cursor, r.start);
    cursor = r.end;
  }
  body += source.slice(cursor);
  body = body.replace(/^\s*\r?\n/, "").trimEnd();

  return { filePath, rel, imports, exports: exportsSet, topLevelDecls, body };
}

function indentBlock(text, spaces = "  ") {
  return text
    .split(/\r?\n/)
    .map((line) => (line.length ? spaces + line : ""))
    .join("\n");
}

function assertPagellaPluginSyntax(code) {
  new Function("exports", "module", "api", "pagella", "mdTransformer", code);
}

export function buildMainJs() {
  if (!fs.existsSync(entryFile)) {
    throw new Error(`Entry module not found: ${entryFile}`);
  }
  const modules = new Map();
  const visiting = [];
  const ordered = [];

  function visit(filePath) {
    const abs = path.resolve(filePath);
    if (modules.has(abs)) {
      if (visiting.includes(abs)) {
        const cycle = [...visiting.slice(visiting.indexOf(abs)), abs]
          .map((p) => path.relative(repoRoot, p).replace(/\\/g, "/"))
          .join(" -> ");
        throw new Error(`Circular module dependency detected: ${cycle}`);
      }
      return modules.get(abs);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`Imported module not found: ${path.relative(repoRoot, abs).replace(/\\/g, "/")}`);
    }
    visiting.push(abs);
    const mod = parseModule(abs);
    modules.set(abs, mod);
    for (const imp of mod.imports) {
      const target = visit(imp.resolved);
      for (const name of imp.names) {
        if (!target.exports.has(name)) {
          throw new Error(
            `${mod.rel}:${imp.line}: '${name}' is not exported by ${target.rel}`
          );
        }
      }
    }
    visiting.pop();
    ordered.push(mod);
    return mod;
  }

  const entry = visit(entryFile);
  if (!entry.exports.has("activate")) {
    throw new Error(`${entry.rel}: entry module must export 'activate'`);
  }

  const seenDecls = new Map();
  for (const mod of ordered) {
    for (const name of mod.topLevelDecls) {
      if (seenDecls.has(name)) {
        throw new Error(
          `Duplicate top-level identifier '${name}' in ${mod.rel} and ${seenDecls.get(name)}`
        );
      }
      seenDecls.set(name, mod.rel);
    }
  }

  const sections = ordered.map((mod) => {
    return `  // --- ${mod.rel} ---\n${indentBlock(mod.body, "  ")}`;
  });

  const output = [
    "// Built from src/ by scripts/build.mjs. Do not edit main.js directly.",
    "(function () {",
    '  "use strict";',
    "",
    sections.join("\n\n"),
    "",
    "  exports.activate = activate;",
    "})();",
    "",
  ].join("\n");

  assertPagellaPluginSyntax(output);

  return { output, moduleCount: ordered.length, modules: ordered.map((m) => m.rel) };
}

export function buildStylesCss() {
  if (!fs.existsSync(stylesDir)) return null;
  const files = fs.readdirSync(stylesDir)
    .filter((name) => name.endsWith(".css"))
    .sort((a, b) => a.localeCompare(b, "en"));
  if (!files.length) return null;
  const parts = files.map((name) => {
    const raw = fs.readFileSync(path.join(stylesDir, name), "utf8").replace(/\r\n/g, "\n").trimEnd();
    return `/* --- styles/${name} --- */\n${raw}`;
  });
  const output = `/* Built from styles/ by scripts/build.mjs. Do not edit styles.css directly. */\n\n${parts.join("\n\n")}\n`;
  return { output, fileCount: files.length, files: files.map((f) => `styles/${f}`) };
}

function normalizeNewlines(text) {
  return String(text || "").replace(/\r\n/g, "\n");
}

function main() {
  const checkOnly = process.argv.includes("--check");
  const { output: jsOut, moduleCount } = buildMainJs();
  const cssResult = buildStylesCss();

  if (checkOnly) {
    const stale = [];
    const currentJs = fs.existsSync(mainOutPath) ? normalizeNewlines(fs.readFileSync(mainOutPath, "utf8")) : "";
    if (currentJs !== jsOut) stale.push("main.js");
    if (cssResult) {
      const currentCss = fs.existsSync(stylesOutPath) ? normalizeNewlines(fs.readFileSync(stylesOutPath, "utf8")) : "";
      if (currentCss !== cssResult.output) stale.push("styles.css");
    }
    if (stale.length) {
      console.error(`[build --check] Out of date: ${stale.join(", ")}. Run 'node scripts/build.mjs'.`);
      process.exit(1);
    }
    console.log(`[build --check] OK (${moduleCount} JS modules${cssResult ? `, ${cssResult.fileCount} CSS partials` : ""})`);
    return;
  }

  fs.writeFileSync(mainOutPath, jsOut, "utf8");
  if (cssResult) {
    fs.writeFileSync(stylesOutPath, cssResult.output, "utf8");
  }
  console.log(
    `[build] main.js (${Buffer.byteLength(jsOut, "utf8")} bytes from ${moduleCount} modules)` +
    (cssResult ? `; styles.css (${Buffer.byteLength(cssResult.output, "utf8")} bytes from ${cssResult.fileCount} partials)` : "")
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
