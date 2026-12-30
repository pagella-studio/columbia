import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const mainSource = readFileSync(new URL("../main.js", import.meta.url), "utf8");

function decodeEntities(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttrs(raw) {
  const attrs = new Map();
  const re = /([^\s=/>]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs.set(m[1], decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return attrs;
}

class FakeClassList {
  constructor(el) {
    this.el = el;
    this._set = new Set();
  }
  syncFromAttr(value) {
    this._set = new Set(String(value || "").split(/\s+/).filter(Boolean));
  }
  _commit() {
    this.el._attrs.set("class", [...this._set].join(" "));
  }
  add(...names) { for (const n of names) if (n) this._set.add(n); this._commit(); }
  remove(...names) { for (const n of names) this._set.delete(n); this._commit(); }
  toggle(name, force) {
    const next = force !== undefined ? Boolean(force) : !this._set.has(name);
    if (next) this._set.add(name); else this._set.delete(name);
    this._commit();
    return next;
  }
  contains(name) { return this._set.has(name); }
}

function makeDataset(el) {
  const toAttr = (key) => "data-" + String(key).replace(/([A-Z])/g, "-$1").toLowerCase();
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop !== "string") return undefined;
      return el._attrs.get(toAttr(prop));
    },
    set(_t, prop, value) {
      el._attrs.set(toAttr(prop), String(value));
      return true;
    },
    deleteProperty(_t, prop) {
      el._attrs.delete(toAttr(prop));
      return true;
    },
  });
}

function matchesSimple(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let rest = sel.trim();
  if (!rest) return false;
  // Extract tag name if present at start
  const tagMatch = rest.match(/^[a-zA-Z][\w-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest) {
    const attrM = rest.match(/^\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/);
    if (attrM) {
      const name = attrM[1].trim();
      const expected = attrM[2] ?? attrM[3] ?? attrM[4];
      if (!el._attrs.has(name)) return false;
      if (expected !== undefined && el._attrs.get(name) !== expected) return false;
      rest = rest.slice(attrM[0].length);
      continue;
    }
    const clsM = rest.match(/^\.([\w-]+)/);
    if (clsM) {
      if (!el.classList.contains(clsM[1])) return false;
      rest = rest.slice(clsM[0].length);
      continue;
    }
    const idM = rest.match(/^#([\w-]+)/);
    if (idM) {
      if (el._attrs.get("id") !== idM[1]) return false;
      rest = rest.slice(idM[0].length);
      continue;
    }
    const pseudoM = rest.match(/^:[\w-]+(\([^)]*\))?/);
    if (pseudoM) {
      rest = rest.slice(pseudoM[0].length);
      continue;
    }
    return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  const groups = selector.split(",").map((s) => s.trim()).filter(Boolean);
  return groups.some((group) => {
    // Support descendant + direct child combinators
    const tokens = group.replace(/\s*>\s*/g, " > ").trim().split(/\s+/);
    let idx = tokens.length - 1;
    if (!matchesSimple(el, tokens[idx])) return false;
    idx -= 1;
    let cur = el.parentNode;
    while (idx >= 0) {
      const tok = tokens[idx];
      if (tok === ">") {
        idx -= 1;
        if (!cur || cur.nodeType !== 1 || !matchesSimple(cur, tokens[idx])) return false;
        cur = cur.parentNode;
        idx -= 1;
        continue;
      }
      while (cur && cur.nodeType === 1 && !matchesSimple(cur, tok)) cur = cur.parentNode;
      if (!cur || cur.nodeType !== 1) return false;
      cur = cur.parentNode;
      idx -= 1;
    }
    return true;
  });
}

const VOID_TAGS = new Set(["BR", "HR", "IMG", "INPUT", "META", "LINK", "PATH", "CIRCLE", "RECT", "LINE", "POLYLINE", "POLYGON"]);

class FakeNode {
  constructor(nodeType, doc) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = new Map();
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(type, list.filter((item) => item !== fn));
  }
  dispatchEvent(event) {
    const ev = event || { type: "" };
    if (!ev.target) ev.target = this;
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
    let cur = this;
    while (cur) {
      ev.currentTarget = cur;
      const list = [...(cur._listeners?.get(ev.type) || [])];
      for (const fn of list) fn.call(cur, ev);
      if (ev.bubbles === false || ev._stopped) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (this.ownerDocument && child.ownerDocument !== this.ownerDocument) {
      const adopt = (n, d) => {
        n.ownerDocument = d;
        for (const c of n.childNodes || []) adopt(c, d);
      };
      adopt(child, this.ownerDocument);
    }
    this.childNodes.push(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") this.appendChild(this.ownerDocument.createTextNode(n));
      else if (n) this.appendChild(n);
    }
  }
  before(...nodes) {
    if (!this.parentNode) return;
    const list = this.parentNode.childNodes;
    const idx = list.indexOf(this);
    if (idx < 0) return;
    for (const n of nodes) {
      const node = typeof n === "string" ? this.ownerDocument.createTextNode(n) : n;
      if (!node) continue;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this.parentNode;
      list.splice(idx, 0, node);
    }
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  replaceChildren(...nodes) {
    for (const c of [...this.childNodes]) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
}

class FakeText extends FakeNode {
  constructor(text, doc) {
    super(3, doc);
    this.textContent = String(text ?? "");
    this.nodeValue = this.textContent;
  }
}

class FakeElement extends FakeNode {
  constructor(tag, doc) {
    super(1, doc);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this.classList = new FakeClassList(this);
    this.dataset = makeDataset(this);
    this.style = { setProperty() {}, removeProperty() {}, getPropertyValue() { return ""; } };
    this.inert = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this.focusCalls = 0;
    this._value = "";
    this._rawHtml = "";
  }
  get hidden() { return this._attrs.has("hidden"); }
  set hidden(v) { if (v) this._attrs.set("hidden", ""); else this._attrs.delete("hidden"); }
  get disabled() { return this._attrs.has("disabled"); }
  set disabled(v) { if (v) this._attrs.set("disabled", ""); else this._attrs.delete("disabled"); }
  get id() { return this._attrs.get("id") || ""; }
  set id(v) { this._attrs.set("id", String(v)); }
  get title() { return this._attrs.get("title") || ""; }
  set title(v) { this._attrs.set("title", String(v)); }
  get className() { return this._attrs.get("class") || ""; }
  set className(v) { this._attrs.set("class", String(v)); this.classList.syncFromAttr(v); }
  get value() {
    if (this.tagName === "TEXTAREA") return this._value;
    return this._value;
  }
  set value(v) { this._value = String(v ?? ""); }
  get textContent() {
    if (this.tagName === "TEXTAREA") return this._value;
    return this.childNodes.map((c) => c.textContent || "").join("");
  }
  set textContent(v) {
    const str = String(v ?? "");
    if (this.tagName === "TEXTAREA") this._value = str;
    this.replaceChildren();
    if (str) this.appendChild(this.ownerDocument.createTextNode(str));
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  setAttribute(name, val) {
    const str = String(val);
    this._attrs.set(name, str);
    if (name === "class") this.classList.syncFromAttr(str);
    if (name === "inert") this.inert = true;
  }
  removeAttribute(name) {
    this._attrs.delete(name);
    if (name === "class") this.classList.syncFromAttr("");
    if (name === "inert") this.inert = false;
  }
  hasAttribute(name) { return this._attrs.has(name); }
  focus() {
    // Match Chromium: focusing an element inside an inert host is a silent no-op.
    let cur = this;
    while (cur) {
      if (cur.inert || cur.classList?.contains("dock-host-inactive")) return;
      cur = cur.parentNode;
    }
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelector(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (matchesSelector(child, sel)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 }; }
  set innerHTML(html) {
    this._rawHtml = String(html || "");
    this.replaceChildren();
    parseHtmlInto(this, this._rawHtml, this.ownerDocument);
  }
  get innerHTML() { return this._rawHtml; }
}

function parseHtmlInto(root, html, doc) {
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)([\s\S]*?)(\/?)>/g;
  let last = 0;
  let m;
  while ((m = re.exec(html))) {
    const top = stack.at(-1);
    if (m.index > last) {
      const txt = decodeEntities(html.slice(last, m.index));
      if (top.tagName === "TEXTAREA") top._value += txt;
      else top.appendChild(doc.createTextNode(txt));
    }
    if (m[0].startsWith("<!--")) {
      last = re.lastIndex;
      continue;
    }
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      while (stack.length > 1) {
        const popped = stack.pop();
        if (popped.tagName === closeTag) break;
      }
      if (closeTag === "TEXTAREA" && top._value.startsWith("\n")) {
        top._value = top._value.slice(1);
      }
      last = re.lastIndex;
      continue;
    }
    const tag = m[2].toUpperCase();
    const attrs = parseAttrs(m[3] || "");
    const el = doc.createElement(tag);
    for (const [k, v] of attrs) el.setAttribute(k, v);
    top.appendChild(el);
    if (!m[4] && !VOID_TAGS.has(tag)) {
      if (tag === "TEXTAREA") {
        // Consume raw textarea content until closing </textarea>
        const endIdx = html.toLowerCase().indexOf("</textarea>", re.lastIndex);
        if (endIdx >= 0) {
          let raw = decodeEntities(html.slice(re.lastIndex, endIdx));
          if (raw.startsWith("\r\n")) raw = raw.slice(2);
          else if (raw.startsWith("\n")) raw = raw.slice(1);
          el._value = raw;
          el.appendChild(doc.createTextNode(raw));
          re.lastIndex = endIdx + "</textarea>".length;
          last = re.lastIndex;
          continue;
        }
      }
      stack.push(el);
    }
    last = re.lastIndex;
  }
  if (last < html.length) {
    const top = stack.at(-1);
    const txt = decodeEntities(html.slice(last));
    if (top.tagName === "TEXTAREA") top._value += txt;
    else top.appendChild(doc.createTextNode(txt));
  }
}

function createFakeHostEnv() {
  const rafQueue = [];
  const doc = new FakeNode(9, null);
  doc.ownerDocument = doc;
  doc.documentElement = new FakeElement("html", doc);
  doc.body = new FakeElement("body", doc);
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new FakeElement(tag, doc);
  doc.createTextNode = (txt) => new FakeText(txt, doc);
  doc.createRange = () => ({
    setStart() {}, setEnd() {}, selectNodeContents() {}, collapse() {},
  });

  const selection = {
    rangeCount: 0,
    anchorNode: null,
    removeAllRanges() { this.rangeCount = 0; this.anchorNode = null; },
    addRange() { this.rangeCount = 1; this.anchorNode = doc.activeElement; },
  };
  let nextTimerId = 1;
  const timers = new Map();
  const win = {
    document: doc,
    getSelection: () => selection,
    requestAnimationFrame: (cb) => {
      const id = nextTimerId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((x) => x.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    setTimeout: (cb, ms = 0) => {
      const id = nextTimerId++;
      const real = globalThis.setTimeout(cb, Math.min(ms, 5));
      timers.set(id, real);
      return id;
    },
    clearTimeout: (id) => {
      const real = timers.get(id);
      if (real) { globalThis.clearTimeout(real); timers.delete(id); }
    },
    setInterval: () => 999,
    clearInterval: () => {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    innerWidth: 1280,
    innerHeight: 820,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = init.bubbles !== false;
        this.detail = init.detail;
      }
    },
  };
  doc.defaultView = win;
  const flushRaf = (rounds = 3) => {
    for (let i = 0; i < rounds; i++) {
      const batch = rafQueue.splice(0);
      if (!batch.length) break;
      for (const item of batch) item.cb(Date.now());
    }
  };
  return { doc, win, flushRaf, timers };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function mountColumbiaWithMockHost(options) {
  const { docMarkdown, selection, storedSessions = null, acp = null } = options;
  const { doc, win, flushRaf, timers } = createFakeHostEnv();
  const storage = new Map();
  if (storedSessions) storage.set("sessions", storedSessions);
  const continuation = options.continuation ?? null;
  for (const [key, value] of Object.entries(continuation?.storage || {})) storage.set(key, value);
  const folder = () => continuation?.folder || "C:/ws";
  const path = () => continuation?.path || folder() + "/4.3.md";
  const events = new Map();
  const editorCommands = new Map();
  const reviews = [];
  const notices = [];
  let workspaceTabContribution = null;
  let currentDoc = docMarkdown;
  let currentSelection = selection || { from: 0, to: 0, text: "" };
  let clock = 0;

  const dockHost = doc.createElement("div");
  dockHost.setAttribute("data-dock-host", "true");
  doc.body.appendChild(dockHost);
  const container = doc.createElement("div");
  dockHost.appendChild(container);

  const api = {
    storage: {
      get: async (k) => (storage.has(k) ? structuredClone(storage.get(k)) : null),
      set: async (k, v) => { storage.set(k, structuredClone(v)); return true; },
      delete: async (k) => storage.delete(k),
    },
    notify: (msg) => notices.push(String(msg)),
    getRules: () => ({ name: "默认母版" }),
    getSettings: () => ({}),
    getActiveDoc: () => ({ path: path(), name: "4.3.md" }),
    on: (name, fn) => {
      if (!events.has(name)) events.set(name, []);
      events.get(name).push(fn);
      return () => {};
    },
    registerWorkspaceTab: (contrib) => { workspaceTabContribution = contrib; },
    registerSettingsPage: () => {},
    registerEditorCommand: (cmd) => { editorCommands.set(cmd.id, cmd); },
    registerContextMenuItem: () => {},
    onUnload: () => {},
    ui: {
      openWorkspaceTab: () => {},
      openModal: (modal) => {
        const host = doc.createElement("div");
        const close = modal.render(host, () => {});
        continuation?.modals?.push(modal.title);
        host.querySelector('[data-confirm="cancel"]')?.onclick();
        close?.();
      },
      renderMath: null,
    },
    workspace: {
      getFolders: () => [folder()],
      getOpenTabs: () => [{ id: "d1", path: path(), name: "4.3.md", savedContent: continuation?.savedContent }],
      openFile: async () => true,
      readFile: async (file) => continuation?.files?.[file],
      saveActiveDoc: async () => {
        continuation.saves = (continuation.saves || 0) + 1;
        continuation.files[path()] = currentDoc;
        continuation.dirty = false;
      },
      snapshotMarkdown: async (root) => {
        if (!continuation) return { files: {}, skippedCount: 0 };
        continuation.snapshots.push(root);
        return continuation.snapshotMarkdown ? continuation.snapshotMarkdown(root) :
          { files: { ...continuation.files }, skippedCount: 0 };
      },
    },
    editor: {
      getSnapshot: () => ({
        docId: "d1",
        path: path(),
        name: "4.3.md",
        markdown: currentDoc,
        selection: currentSelection,
        cursorLine: currentDoc.slice(0, currentSelection.from || 0).split(/\r?\n/).length,
        dirty: Boolean(continuation?.dirty),
        isVirtual: false,
      }),
      startReview: (req) => {
        if (currentDoc.slice(req.from, req.to) !== req.expectedText) {
          return { started: false, reason: "原文已变化" };
        }
        reviews.push(req);
        return { started: true };
      },
      applyRangeEdit: () => ({ ok: true }),
    },
    process: {
      spawn: (opts) => { if (acp) return acp.spawn(opts); throw new Error("not used in mock test"); },
      agentCatalog: async () => [],
    },
  };

  const exportsObj = {};
  const sandbox = {
    exports: exportsObj,
    module: { exports: exportsObj },
    window: win,
    document: doc,
    CustomEvent: win.CustomEvent,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    console,
    Date,
    performance: { now: () => (clock += 50) },
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    URL,
    structuredClone,
  };
  vm.runInNewContext(mainSource, sandbox, { filename: "columbia/main.js" });
  exportsObj.activate(api);

  const acceptReview = (index = -1) => {
    const req = reviews.at(index);
    assert.ok(req, "expected active review request");
    currentDoc = currentDoc.slice(0, req.from) + req.proposed + currentDoc.slice(req.to);
    req.onDecision?.(true);
    return req;
  };

  const dispose = () => {
    for (const real of timers.values()) globalThis.clearTimeout(real);
    timers.clear();
  };

  return {
    doc,
    win,
    dockHost,
    container,
    flushRaf,
    editorCommands,
    reviews,
    notices,
    getStored: (key) => structuredClone(storage.get(key)),
    acceptReview,
    getDoc: () => currentDoc,
    setSelection: (sel) => { currentSelection = sel; },
    mountUi: () => workspaceTabContribution.render(container),
    emit: (name) => { for (const fn of events.get(name) || []) fn(); },
    dispose,
  };
}

test("E2E mock host: Ask Columbia waits for inert release + md-dock-reparent before focusing composer", async () => {
  const env = mountColumbiaWithMockHost({
    docMarkdown: "### 4.3.2 参数搜索边界与初值筛选\n\n正文内容。",
    selection: { from: 10, to: 21, text: "参数搜索边界与初值筛选" },
  });
  try {
    // Park Columbia in background (mirrors WorkspaceDock.tsx)
    env.dockHost.inert = true;
    env.dockHost.classList.add("dock-host-inactive");
    env.mountUi();
    await flushMicrotasks(20);

    const inputEl = env.container.querySelector(".columbia-input");
    assert.ok(inputEl, "composer input should be mounted");

    await env.editorCommands.get("add-to-chat").run();
    await flushMicrotasks(10);
    env.flushRaf(2);
    assert.equal(inputEl.focusCalls, 0, "must not focus while dock host is inert");

    // Simulate WorkspaceDock moving tab active, removing inert, and dispatching md-dock-reparent.
    env.dockHost.inert = false;
    env.dockHost.classList.remove("dock-host-inactive");
    env.dockHost.dispatchEvent(new env.win.CustomEvent("md-dock-reparent", { bubbles: false }));
    assert.equal(env.doc.activeElement, inputEl, "composer should receive focus on md-dock-reparent");
    assert.equal(inputEl.focusCalls, 1);
  } finally {
    env.dispose();
  }
});

test("E2E mock host: Ask Columbia cancels pending focus on outside pointerdown", async () => {
  const env = mountColumbiaWithMockHost({
    docMarkdown: "第一行内容。\n\n第二行内容。",
    selection: { from: 0, to: 5, text: "第一行内容" },
  });
  try {
    env.dockHost.inert = true;
    env.dockHost.classList.add("dock-host-inactive");
    env.mountUi();
    await flushMicrotasks(20);

    const inputEl = env.container.querySelector(".columbia-input");
    await env.editorCommands.get("add-to-chat").run();
    await flushMicrotasks(10);

    // User clicks back in the editor before tab transition completes.
    env.doc.dispatchEvent({ type: "pointerdown", target: env.doc.body });
    env.dockHost.inert = false;
    env.dockHost.classList.remove("dock-host-inactive");
    env.dockHost.dispatchEvent(new env.win.CustomEvent("md-dock-reparent", { bubbles: false }));
    env.flushRaf(2);

    assert.equal(inputEl.focusCalls, 0, "must not steal focus after user clicked outside");
  } finally {
    env.dispose();
  }
});

function continuationBackend() {
  const requests = [];
  const spawns = [];
  let output;
  const emit = (payload) => output({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", ...payload }) });
  return {
    requests, spawns,
    async spawn(opts) {
      spawns.push({ cwd: opts.cwd, args: opts.args });
      output = opts.onEvent;
      return {
        writeLine: async (line) => {
          const req = JSON.parse(line);
          requests.push(req);
          if (req.method === "session/prompt" || !req.method) return;
          const result = req.method === "session/resume" ? { sessionId: req.params.sessionId } :
            req.method === "session/new" ? { sessionId: "new-thread" } : {};
          queueMicrotask(() => emit({ id: req.id, result }));
        },
        kill: async () => true,
      };
    },
    completeEdit(file) {
      emit({ method: "session/update", params: { update: {
        sessionUpdate: "tool_call_update", toolCallId: "edit-" + file, name: "edit",
        kind: "edit", status: "completed", locations: [{ path: file }], rawInput: { path: file },
      } } });
    },
    reply(text) {
      emit({ method: "session/update", params: { update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text },
      } } });
    },
    finish() {
      const prompt = requests.findLast(req => req.method === "session/prompt");
      assert.ok(prompt, "expected inline ACP prompt");
      emit({ id: prompt.id, result: { stopReason: "end_turn" } });
    },
  };
}

const continuationScope = JSON.stringify(["c:/ws", "c:/ws"]);
const continuationPath = "C:/ws/4.3.md";
const continuationKey = "checkpoint:v2:s:u";
function continuationFixture({
  folder = "C:/ws", checkpoint = "empty", previousChanges = null, initial = "middle",
  dirty = false, savedContent, snapshotMarkdown, binding, olderQuestion = false,
} = {}) {
  const acp = continuationBackend();
  const workspace = {
    folder, path: folder + "/4.3.md", files: { [folder + "/4.3.md"]: initial },
    snapshots: [], modals: [], dirty, savedContent, snapshotMarkdown,
    storage: previousChanges ? { [continuationKey]: {
      version: 2, scope: continuationScope, root: "C:/ws", sessionId: "s", messageId: "u", changes: previousChanges,
    } } : {},
  };
  const storedSessions = [{
    id: "s", title: "Old session", provider: "antigravity", scope: continuationScope,
    boundCwd: "C:/ws", conversationId: "thread-A", binding,
    messages: [
      { id: "u", role: "user", content: "work on document", scope: continuationScope, checkpoint },
      { id: "a", role: "assistant", content: "", status: "done", questions: [
        { question: "Continue?", options: ["Yes", "No"], multi: false },
      ] },
      ...(olderQuestion ? [{ id: "next-user", role: "user", content: "new turn", scope: continuationScope, checkpoint: "empty" },
        { id: "next-assistant", role: "assistant", content: "another reply", status: "done" }] : []),
    ],
  }];
  const env = mountColumbiaWithMockHost({ docMarkdown: dirty ? "unsaved text" : initial, storedSessions, acp, continuation: workspace });
  return { acp, workspace, env };
}

async function submitContinuation(env) {
  env.mountUi();
  await flushMicrotasks(30);
  env.flushRaf(3);
  const option = env.container.querySelector('[data-q-action="toggle-option"]');
  assert.ok(option, "expected interactive native question");
  option.dispatchEvent({ type: "click", bubbles: true });
  const submit = env.container.querySelector('[data-q-action="submit"]');
  assert.ok(submit);
  submit.dispatchEvent({ type: "click", bubbles: true });
  await flushMicrotasks(100);
  env.flushRaf(3);
}

test("E2E mock host: native question cannot resume in a different workspace and retains draft", async () => {
  const { acp, workspace, env } = continuationFixture({ folder: "C:/other" });
  try {
    await submitContinuation(env);
    assert.equal(acp.spawns.filter(spawn => spawn.args.includes("acp")).length, 0);
    assert.deepEqual(workspace.snapshots, []);
    assert.ok(env.notices.some(notice => notice.includes("原工作区")));
    assert.ok(env.container.querySelector('[data-q-action="submit"]'));
    assert.ok(env.container.querySelector('[data-q-action="toggle-option"].is-selected'));
  } finally { env.dispose(); }
});

test("E2E mock host: native question retains same turn and merges earlier and later checkpoints", async () => {
  const previousChanges = [{ path: continuationPath, before: "original", after: "middle" }];
  const { acp, workspace, env } = continuationFixture({ checkpoint: "ready", previousChanges });
  try {
    await submitContinuation(env);
    assert.equal(acp.spawns.find(spawn => spawn.args.includes("acp"))?.cwd, "C:/ws");
    assert.equal(acp.requests.find(req => req.method === "session/resume")?.params.sessionId, "thread-A");
    assert.equal(acp.requests.find(req => req.method === "session/prompt")?.params.prompt[0].text, "Continue?：Yes");
    assert.deepEqual(workspace.snapshots, ["C:/ws"]);
    assert.equal(env.getStored("sessions")[0].messages[0].checkpoint, "unavailable");
    workspace.files[continuationPath] = "after continuation";
    workspace.files["C:/ws/new.md"] = "new content";
    acp.completeEdit(continuationPath);
    acp.completeEdit("C:/ws/new.md");
    acp.finish();
    await flushMicrotasks(100);
    env.flushRaf(3);
    const messages = env.getStored("sessions")[0].messages;
    assert.equal(messages.length, 2, "no separate user or assistant bubble");
    assert.equal(messages[0].checkpoint, "ready");
    assert.equal(messages[1].questionRounds.length, 1);
    assert.deepEqual(env.getStored(continuationKey).changes, [
      { path: continuationPath, before: "original", after: "after continuation" },
      { path: "C:/ws/new.md", before: null, after: "new content" },
    ]);
    assert.deepEqual(workspace.snapshots, ["C:/ws", "C:/ws"]);
  } finally { env.dispose(); }
});

test("E2E mock host: manual edits between native question phases block unsafe rewind merge", async () => {
  const previousChanges = [{ path: continuationPath, before: "original", after: "middle" }];
  const { acp, workspace, env } = continuationFixture({ checkpoint: "ready", previousChanges, initial: "manual change" });
  try {
    await submitContinuation(env);
    workspace.files[continuationPath] = "after continuation";
    acp.completeEdit(continuationPath);
    acp.finish();
    await flushMicrotasks(100);
    assert.equal(env.getStored("sessions")[0].messages[0].checkpoint, "unavailable");
    assert.deepEqual(env.getStored(continuationKey).changes, previousChanges);
    assert.ok(env.notices.some(notice => notice.includes("无法安全合并检查点")));
  } finally { env.dispose(); }
});

test("E2E mock host: an earlier file edited outside ACP invalidates the cumulative checkpoint", async () => {
  const previousChanges = [{ path: continuationPath, before: "original", after: "middle" }];
  const { acp, workspace, env } = continuationFixture({ checkpoint: "ready", previousChanges, initial: "manual change" });
  try {
    await submitContinuation(env);
    const newPath = "C:/ws/new.md";
    workspace.files[newPath] = "new content";
    acp.completeEdit(newPath);
    acp.finish();
    await flushMicrotasks(100);
    assert.equal(env.getStored("sessions")[0].messages[0].checkpoint, "unavailable");
    assert.deepEqual(env.getStored(continuationKey).changes, previousChanges);
  } finally { env.dispose(); }
});

test("E2E mock host: native question refuses dirty document whose disk contents changed", async () => {
  const { acp, workspace, env } = continuationFixture({ initial: "external edit", dirty: true, savedContent: "last saved" });
  try {
    await submitContinuation(env);
    assert.equal(acp.spawns.filter(spawn => spawn.args.includes("acp")).length, 0);
    assert.deepEqual(workspace.snapshots, []);
    assert.equal(workspace.saves, undefined);
    assert.ok(env.notices.some(notice => notice.includes("核对并保存")));
    assert.ok(env.container.querySelector('[data-q-action="submit"]'));
  } finally { env.dispose(); }
});

test("E2E mock host: cancelling incomplete checkpoint prompt preserves question", async () => {
  const { acp, workspace, env } = continuationFixture({
    snapshotMarkdown: async () => ({ files: {}, skippedCount: 1 }),
  });
  try {
    await submitContinuation(env);
    assert.equal(acp.spawns.filter(spawn => spawn.args.includes("acp")).length, 0);
    assert.deepEqual(workspace.modals, ["文件检查点不可用"]);
    assert.ok(env.container.querySelector('[data-q-action="submit"]'));
  } finally { env.dispose(); }
});

test("E2E mock host: safely saves dirty document before native question checkpoint", async () => {
  const { acp, workspace, env } = continuationFixture({ initial: "last saved", dirty: true, savedContent: "last saved" });
  try {
    await submitContinuation(env);
    assert.equal(workspace.saves, 1);
    assert.equal(workspace.files[continuationPath], "unsaved text");
    assert.equal(env.getStored("sessions")[0].messages[0].checkpoint, "unavailable");
    workspace.files[continuationPath] = "assistant edit";
    acp.completeEdit(continuationPath);
    acp.finish();
    await flushMicrotasks(100);
    assert.equal(env.getStored("sessions")[0].messages[0].checkpoint, "ready");
    assert.deepEqual(env.getStored(continuationKey).changes, [
      { path: continuationPath, before: "unsaved text", after: "assistant edit" },
    ]);
  } finally { env.dispose(); }
});

test("E2E mock host: workspace switch and duplicate clicks during checkpoint preparation do not start ACP", async () => {
  let release;
  const { acp, workspace, env } = continuationFixture({
    snapshotMarkdown: () => new Promise(resolve => { release = resolve; }),
  });
  try {
    await submitContinuation(env);
    assert.ok(release);
    env.container.querySelector('[data-q-action="submit"]').dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(30);
    assert.deepEqual(workspace.snapshots, ["C:/ws"]);
    workspace.folder = "C:/other";
    workspace.path = "C:/other/4.3.md";
    env.emit("workspace:change");
    release({ files: { [continuationPath]: "middle" }, skippedCount: 0 });
    await flushMicrotasks(100);
    assert.equal(acp.spawns.filter(spawn => spawn.args.includes("acp")).length, 0);
    env.flushRaf(3);
    assert.ok(env.container.querySelector('[data-q-action="submit"]'));
  } finally { env.dispose(); }
});

test("E2E mock host: stale native question cannot attach writes to a later user turn", async () => {
  const { acp, workspace, env } = continuationFixture({ olderQuestion: true });
  try {
    env.mountUi();
    await flushMicrotasks(30);
    env.flushRaf(3);
    const option = env.container.querySelector('[data-q-action="toggle-option"]');
    assert.ok(option);
    // Even if a stale event is dispatched programmatically, the old card must not continue.
    option.dispatchEvent({ type: "click", bubbles: true });
    const forged = env.doc.createElement("button");
    forged.setAttribute("data-q-action", "submit");
    forged.setAttribute("data-message-id", "a");
    env.container.querySelector('[data-role="messages"]').appendChild(forged);
    forged.dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(100);
    assert.equal(acp.spawns.filter(spawn => spawn.args.includes("acp")).length, 0);
    assert.deepEqual(workspace.snapshots, []);
  } finally { env.dispose(); }
});

test("E2E mock host: Ask Columbia on fresh openOnDemand mount focuses composer once ready", async () => {
  const env = mountColumbiaWithMockHost({
    docMarkdown: "示例文档段落。",
    selection: { from: 0, to: 7, text: "示例文档段落。" },
  });
  try {
    // Invoke Ask Columbia BEFORE render(container) has ever mounted Columbia.
    await env.editorCommands.get("add-to-chat").run();
    env.mountUi();
    await flushMicrotasks(30);
    env.flushRaf(2);

    const inputEl = env.container.querySelector(".columbia-input");
    assert.equal(env.doc.activeElement, inputEl, "freshly mounted Columbia should focus composer after init");
  } finally {
    env.dispose();
  }
});

test("E2E mock host: Apply auto-locates paraphrased block, sets Columbia title, deduplicates partial heading, and marks 已应用 on boolean onDecision", async () => {
  const initialDoc = [
    "### 4.3.2 参数搜索边界与初值筛选",
    "",
    "联合反演依托宽物理边界与多深度试算构造高质量三维初始种群，兼顾全域寻优能力与收敛效率。三项待估参数须满足井筒几何约束 $0 \\le H_l < H_p$、$0 < H_m \\le H_p$ 与 $d_h > 0$。将液面高度与漏点深度按搜索上下界线性映射，等效漏点直径经对数变换后线性映射至单位立方体 $\\boldsymbol{u} \\in [0, 1]^3$：",
  ].join("\n");
  const paraphrased = "差分进化求解前，需先设定待估参数的约束边界、完成归一化处理，并筛选出初始候选解构成初始种群。受井筒几何条件限制，三项参数须满足 $0 \\le H_l < H_p$、$0 < H_m \\le H_p$ 及 $d_h > 0$。由于三者量纲与相对变化跨度不同，计算中将液面高度和等效漏点深度按搜索上下界线性归一化，将相对变化跨度较大的等效漏点直径先取对数再线性归一化，统一映射到无量纲空间 $\\boldsymbol{u} \\in [0, 1]^3$：";

  const partialTitle = "参数搜索边界与初值筛选";
  const pf = initialDoc.indexOf(partialTitle);
  const pt = pf + partialTitle.length;

  const env = mountColumbiaWithMockHost({
    docMarkdown: initialDoc,
    selection: { from: 0, to: 0, text: "" },
    storedSessions: [{
      id: "s1",
      title: "test",
      provider: "antigravity",
      scope: "C:/ws",
      messages: [
        {
          id: "u1",
          role: "user",
          content: "优化这一段",
          contexts: [],
        },
        {
          id: "a1",
          role: "assistant",
          status: "done",
          content: `可直接替换为：\n\n> [!EXAMPLE]\n> ${paraphrased}\n\n\`\`\`columbia-apply\n{"summary":"old","prompt":"old"}\n\`\`\``,
        },
        {
          id: "u2",
          role: "user",
          content: "标题也改一下",
          contexts: [{
            id: "ctx-h",
            kind: "selection",
            docId: "d1",
            path: "C:/ws/4.3.md",
            from: pf,
            to: pt,
            text: partialTitle,
          }],
        },
        {
          id: "a2",
          role: "assistant",
          status: "done",
          content: "> [!EXAMPLE]\n> ### 4.3.2 参数搜索边界与初值筛选（修订）",
        },
      ],
    }],
  });

  try {
    env.mountUi();
    await flushMicrotasks(30);

    // 1. Legacy columbia-apply card must NOT render.
    assert.equal(env.container.querySelectorAll(".columbia-apply-card").length, 0);

    // 2. Click Apply on a1 (NO selection context, NO editor selection -> auto-locate!)
    const applyBtns = env.container.querySelectorAll("[data-example-apply]");
    assert.equal(applyBtns.length, 2, "both example blocks should have Apply button");
    applyBtns[0].dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(15);

    assert.equal(env.reviews.length, 1);
    assert.equal(env.reviews[0].label, "Columbia");
    assert.match(env.reviews[0].expectedText, /^联合反演依托宽物理边界/);
    assert.equal(env.reviews[0].proposed, paraphrased);
    env.acceptReview(0);
    assert.equal(applyBtns[0].classList.contains("is-applied"), true);
    assert.equal(applyBtns[0].textContent, "已应用");

    // Verify accepted state survives a host re-render (workspace:refresh).
    env.emit("workspace:refresh");
    await flushMicrotasks(15);
    const refreshedBtns = env.container.querySelectorAll("[data-example-apply]");
    assert.equal(refreshedBtns[0].classList.contains("is-applied"), true);
    assert.equal(refreshedBtns[0].textContent, "已应用");

    // 3. Click Apply on a2 (partial heading selection -> full-line deduped heading!)
    refreshedBtns[1].dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(15);

    assert.equal(env.reviews.length, 2);
    assert.equal(env.reviews[1].label, "Columbia");
    assert.equal(env.reviews[1].expectedText, "### 4.3.2 参数搜索边界与初值筛选");
    assert.equal(env.reviews[1].proposed, "### 4.3.2 参数搜索边界与初值筛选（修订）");
    env.acceptReview(1);
    assert.ok(env.getDoc().startsWith("### 4.3.2 参数搜索边界与初值筛选（修订）\n"));
    assert.ok(!env.getDoc().includes("### 4.3.2 ### 4.3.2"));
  } finally {
    env.dispose();
  }
});

test("E2E mock host: Apply keeps the send-time selection after the cursor moves", async () => {
  const { env, acp } = continuationFixture({ initial: "导言\n### 1.2 原标题\n后文" });
  try {
    env.setSelection({ from: 11, to: 14, text: "原标题" });
    env.mountUi();
    await flushMicrotasks(40);
    env.flushRaf(3);
    const input = env.container.querySelector(".columbia-input");
    input.textContent = "改写选中的标题";
    input.dispatchEvent({ type: "input", bubbles: true });
    env.container.querySelector('[data-action="send"]').dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(100);
    env.flushRaf(4);
    assert.equal(env.getStored("sessions")[0].messages.at(-2).applySelection.text, "原标题");
    env.setSelection({ from: 15, to: 17, text: "后文" });
    acp.reply("> [!EXAMPLE]\n> ### 1.2 新标题");
    acp.finish();
    await flushMicrotasks(100);
    env.flushRaf(40);
    await flushMicrotasks(40);
    env.flushRaf(4);
    env.container.querySelector("[data-example-apply]").dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks();
    const review = env.acceptReview();
    assert.equal(review.expectedText, "### 1.2 原标题");
    assert.equal(review.proposed, "### 1.2 新标题");
    assert.equal(env.getDoc(), "导言\n### 1.2 新标题\n后文");
  } finally {
    env.dispose();
  }
});

test("E2E mock host: timeline examples retain independent view and applied state on refresh", async () => {
  const original = "Original sentence.";
  const first = "> [!EXAMPLE]\n> First revision.\n\n> [!EXAMPLE]\n> Alternative revision.";
  const second = "> [!EXAMPLE]\n> Another revision.";
  const env = mountColumbiaWithMockHost({
    docMarkdown: original,
    selection: { from: 0, to: original.length, text: original },
    storedSessions: [{
      id: "s-example",
      title: "Examples",
      provider: "antigravity",
      scope: "C:/ws",
      messages: [{
        id: "u-example",
        role: "user",
        content: "Revise the sentence",
        contexts: [{
          id: "ctx-example", kind: "selection", docId: "d1",
          path: "C:/ws/4.3.md", from: 0, to: original.length, text: original,
        }],
      }, {
        id: "a-example",
        role: "assistant",
        status: "done",
        content: first + "\n\n" + second,
        timelineBlocks: [
          { id: "text:first", type: "text", text: first },
          { id: "tool", type: "tool", key: "tool", kind: "read", name: "read", status: "done" },
          { id: "text:second", type: "text", text: second },
        ],
      }],
    }],
  });
  try {
    env.mountUi();
    await flushMicrotasks(30);
    env.flushRaf(3);

    const examples = () => env.container.querySelectorAll("[data-columbia-example]");
    const applyBtns = () => env.container.querySelectorAll("[data-example-apply]");
    assert.equal(examples().length, 3);
    const ids = applyBtns().map((btn) => btn.dataset.exampleApply);
    assert.equal(new Set(ids).size, 3, "examples in separate text blocks must have different IDs");

    examples()[2].querySelector('[data-example-view="raw"]').dispatchEvent({ type: "click", bubbles: true });
    applyBtns()[0].dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(20);
    assert.equal(env.reviews.length, 1);
    assert.equal(env.reviews[0].proposed, "First revision.");

    // A refresh while the editor review is pending replaces the original button.
    env.emit("workspace:refresh");
    await flushMicrotasks(15);
    env.flushRaf(3);
    assert.deepEqual(examples().map((example) => example.dataset.mode), ["preview", "preview", "raw"]);
    assert.ok(applyBtns().every((btn) => !btn.classList.contains("is-applied")));

    env.acceptReview(0);
    env.emit("workspace:refresh");
    await flushMicrotasks(15);
    env.flushRaf(3);
    assert.deepEqual(applyBtns().map((btn) => btn.dataset.exampleApply), ids);
    assert.deepEqual(applyBtns().map((btn) => btn.classList.contains("is-applied")), [true, false, false]);
    assert.deepEqual(examples().map((example) => example.dataset.mode), ["preview", "preview", "raw"]);
    assert.equal(env.getDoc(), "First revision.");
  } finally {
    env.dispose();
  }
});

test("E2E mock host: Ask Columbia in detached window blurs main editor, calls popup.focus(), and waits for hasFocus()", async () => {
  const env = mountColumbiaWithMockHost({
    docMarkdown: "主窗口文档内容。",
    selection: { from: 0, to: 7, text: "主窗口文档内容" },
  });
  try {
    // Simulate a focused Markdown editor in the main window.
    let mainEditorBlurred = false;
    const mainEditorEl = env.doc.createElement("div");
    mainEditorEl.blur = () => {
      mainEditorBlurred = true;
      env.doc.activeElement = env.doc.body;
    };
    env.doc.body.appendChild(mainEditorEl);
    env.doc.activeElement = mainEditorEl;

    // Create a detached popup window + document for Columbia.
    const popupEnv = createFakeHostEnv();
    let popupFocused = false;
    let popupFocusCalls = 0;
    popupEnv.doc.hasFocus = () => popupFocused;
    popupEnv.win.focus = () => { popupFocusCalls += 1; };

    const popupHost = popupEnv.doc.createElement("div");
    popupHost.setAttribute("data-dock-host", "true");
    popupEnv.doc.body.appendChild(popupHost);
    const popupContainer = popupEnv.doc.createElement("div");
    popupHost.appendChild(popupContainer);

    // Move Columbia's container into the detached popup document and mount it there.
    popupHost.appendChild(env.container);
    // Re-activate into popup by swapping container ref via mount:
    const exportsObj = {};
    const editorCommands = new Map();
    let tabContrib = null;
    const storage = new Map();
    const api = {
      storage: {
        get: async (k) => (storage.has(k) ? structuredClone(storage.get(k)) : null),
        set: async (k, v) => { storage.set(k, structuredClone(v)); return true; },
      },
      notify: () => {},
      getRules: () => ({ name: "默认母版" }),
      getSettings: () => ({}),
      getActiveDoc: () => ({ path: "C:/ws/4.3.md", name: "4.3.md" }),
      on: () => () => {},
      registerWorkspaceTab: (c) => { tabContrib = c; },
      registerSettingsPage: () => {},
      registerEditorCommand: (cmd) => { editorCommands.set(cmd.id, cmd); },
      registerContextMenuItem: () => {},
      onUnload: () => {},
      ui: { openWorkspaceTab: () => {}, renderMath: null },
      workspace: {
        getFolders: () => ["C:/ws"],
        getOpenTabs: () => [{ id: "d1", path: "C:/ws/4.3.md", name: "4.3.md" }],
        openFile: async () => true,
        snapshotMarkdown: async () => ({ files: {}, skippedCount: 0 }),
      },
      editor: {
        getSnapshot: () => ({
          docId: "d1", path: "C:/ws/4.3.md", name: "4.3.md",
          markdown: "主窗口文档内容。", selection: { from: 0, to: 7, text: "主窗口文档内容" },
          cursorLine: 1, dirty: false, isVirtual: false,
        }),
        startReview: () => ({ started: true }),
        applyRangeEdit: () => ({ ok: true }),
      },
      process: { spawn: () => { throw new Error("unused"); }, agentCatalog: async () => [] },
    };
    const sandbox = {
      exports: exportsObj,
      module: { exports: exportsObj },
      window: env.win,
      document: env.doc,
      CustomEvent: env.win.CustomEvent,
      Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
      ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
      requestAnimationFrame: env.win.requestAnimationFrame,
      cancelAnimationFrame: env.win.cancelAnimationFrame,
      setTimeout: env.win.setTimeout,
      clearTimeout: env.win.clearTimeout,
      setInterval: env.win.setInterval,
      clearInterval: env.win.clearInterval,
      console, Date, Math, JSON, Map, Set, Array, Object, String, Number, Boolean, RegExp, Error, Promise, URL, structuredClone,
    };
    vm.runInNewContext(mainSource, sandbox, { filename: "columbia/main.js" });
    exportsObj.activate(api);
    tabContrib.render(popupContainer);
    await flushMicrotasks(30);

    const inputEl = popupContainer.querySelector(".columbia-input");
    // Invoke Ask Columbia synchronously (settingsReady is true now!).
    void editorCommands.get("add-to-chat").run();
    assert.equal(mainEditorBlurred, true, "main window editor must blur immediately so typing never mutates md");
    assert.ok(popupFocusCalls >= 1, "detached popup window.focus() must be called");
    assert.equal(mainEditorBlurred, true, "main window editor must blur immediately so typing never mutates md");
    assert.equal(popupEnv.doc.activeElement, inputEl);

    // While OS window focus hasn't landed yet, plugin must keep retrying popup.focus().
    popupEnv.flushRaf(1);
    assert.ok(popupFocusCalls >= 2, "must retry popup.focus() while ownerDoc.hasFocus() is false");

    // Once OS grants focus to the detached window, retrying stops cleanly.
    popupFocused = true;
    popupEnv.flushRaf(1);
    const settledCalls = popupFocusCalls;
    popupEnv.flushRaf(3);
    assert.equal(popupFocusCalls, settledCalls, "must stop retrying once ownerDoc.hasFocus() is true");
    popupEnv.timers.forEach((t) => globalThis.clearTimeout(t));
  } finally {
    env.dispose();
  }
});

function createPermissionAcpFixture() {
  const sent = [];
  let processEvent;
  let promptId;
  let failNextResponse = false;
  const deliver = (msg) => processEvent({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", ...msg }) });
  return {
    sent,
    spawn: async (opts) => {
      if (!opts.args.includes("acp")) {
        // Antigravity's independent model-list process.
        queueMicrotask(() => opts.onEvent({ type: "exit", code: 0 }));
        return { kill: async () => {} };
      }
      processEvent = opts.onEvent;
      return {
        kill: async () => {},
        writeLine: async (line) => {
          const msg = JSON.parse(line);
          if (!msg.method && failNextResponse) {
            failNextResponse = false;
            throw new Error("synthetic ACP write failure");
          }
          sent.push(msg);
          if (msg.method === "session/prompt") promptId = msg.id;
          else if (msg.method === "session/cancel") {
            queueMicrotask(() => deliver({ id: promptId, result: { stopReason: "cancelled" } }));
          } else if (msg.method && msg.id != null) {
            queueMicrotask(() => deliver({ id: msg.id, result: msg.method === "session/new" ? { sessionId: "mock-thread" } : {} }));
          }
        },
      };
    },
    toolUpdate: () => deliver({ method: "session/update", params: {
      sessionId: "mock-thread", update: {
        sessionUpdate: "tool_call", toolCallId: "edit", name: "write_file", kind: "edit",
        title: "Synthetic edit", status: "in_progress",
      },
    } }),
    request: (id, title, options = [
      { optionId: "allow", kind: "allow_once", name: "Allow" },
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ]) => deliver({
      id, method: "session/request_permission", params: {
        sessionId: "mock-thread",
        toolCall: { kind: "edit", title },
        options,
      },
    }),
    failNextResponse: () => { failNextResponse = true; },
    exit: () => processEvent({ type: "exit", code: 1 }),
    responses: () => sent.filter((msg) => !msg.method),
  };
}

async function startPermissionMockRun(env, acp) {
  env.mountUi();
  await flushMicrotasks(50);
  const input = env.container.querySelector(".columbia-input");
  input.textContent = "Review the synthetic document";
  input.dispatchEvent({ type: "input", bubbles: true });
  env.container.querySelector('[data-action="send"]').dispatchEvent({ type: "click", bubbles: true });
  await flushMicrotasks(100);
  env.flushRaf(3);
  assert.ok(acp.sent.some((msg) => msg.method === "session/prompt"), "ACP prompt must be sent through the composer");
}

test("E2E mock host: all parallel ACP permissions stay visible, with exact request IDs and validated choices", async () => {
  const acp = createPermissionAcpFixture();
  const env = mountColumbiaWithMockHost({
    docMarkdown: "Synthetic document.",
    storedSessions: [{ id: "permission-session", title: "Permissions", provider: "antigravity", messages: [] }],
    acp,
  });
  const cards = () => env.container.querySelectorAll(".columbia-perm-card");
  const click = (button) => button.dispatchEvent({ type: "click", bubbles: true });
  try {
    await startPermissionMockRun(env, acp);
    // Real ACP tool events populate the new timeline rendering branch.
    acp.toolUpdate();
    acp.request(17, "Edit first");
    acp.request("17", "Edit second");
    acp.request(0, "Edit third");
    acp.request(0, "Duplicate third");
    acp.request(0, "Duplicate without options", []);
    env.flushRaf(3);
    assert.equal(cards().length, 3, "concurrent requests must not overwrite one another");
    const [first, second, third] = cards();
    assert.match(first.textContent, /Edit first/);
    assert.match(second.textContent, /Edit second/);
    assert.match(third.textContent, /Edit third/);

    // A stale/mismatched message or undeclared option must not authorize anything.
    const allow = second.querySelector('[data-option-id="allow"]');
    const correctMessage = allow.dataset.messageId;
    allow.dataset.messageId = "different-assistant";
    click(allow);
    allow.dataset.messageId = correctMessage;
    allow.dataset.optionId = "unknown-choice";
    click(allow);
    assert.equal(acp.responses().length, 0);
    allow.dataset.optionId = "allow";

    // Answer the second card first; repeated clicks must send one response only.
    const deny = second.querySelector('[data-option-id="deny"]');
    click(deny);
    click(deny);
    await flushMicrotasks(20);
    env.flushRaf(3);
    assert.deepEqual(acp.responses(), [{
      jsonrpc: "2.0", id: "17", result: { outcome: { outcome: "selected", optionId: "deny" } },
    }]);
    assert.equal(cards().length, 2);
    assert.match(cards()[0].textContent, /Edit first/);
    assert.match(cards()[1].textContent, /Edit third/);

    // A failed response stays available instead of hanging silently.
    acp.failNextResponse();
    click(cards()[0].querySelector('[data-option-id="allow"]'));
    await flushMicrotasks(20);
    env.flushRaf(3);
    assert.equal(cards().length, 2);
    assert.equal(cards()[0].querySelector('[data-option-id="allow"]').disabled, false);
    assert.match(env.notices.at(-1), /权限答复发送失败/);

    click(cards()[0].querySelector('[data-option-id="allow"]'));
    await flushMicrotasks(20);
    env.flushRaf(3);
    assert.equal(cards().length, 1);
    assert.deepEqual(acp.responses().at(-1), {
      jsonrpc: "2.0", id: 17, result: { outcome: { outcome: "selected", optionId: "allow" } },
    });
    click(cards()[0].querySelector('[data-perm-action="cancel"]'));
    await flushMicrotasks(20);
    env.flushRaf(3);
    assert.equal(cards().length, 0);
    assert.deepEqual(acp.responses().at(-1), {
      jsonrpc: "2.0", id: 0, result: { outcome: { outcome: "cancelled" } },
    });

    // Stopping cancels every still-outstanding request using its original wire ID.
    acp.request(31, "Edit fourth");
    acp.request("32", "Edit fifth");
    env.flushRaf(3);
    assert.equal(cards().length, 2);
    click(env.container.querySelector('[data-action="stop"]'));
    await flushMicrotasks(50);
    env.flushRaf(3);
    assert.equal(cards().length, 0);
    assert.deepEqual(acp.responses().slice(-2), [31, "32"].map((id) => ({
      jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } },
    })));
    assert.ok(acp.sent.some((msg) => msg.method === "session/cancel"));
  } finally {
    env.dispose();
  }
});

test("E2E mock host: a permission card renders only valid option IDs", async () => {
  const acp = createPermissionAcpFixture();
  const env = mountColumbiaWithMockHost({
    docMarkdown: "Synthetic document.",
    storedSessions: [{ id: "permission-session", title: "Permissions", provider: "antigravity", messages: [] }],
    acp,
  });
  try {
    await startPermissionMockRun(env, acp);
    acp.request(21, "Permission", [null, { optionId: "" }, { optionId: "deny", kind: "reject_once" }]);
    env.flushRaf(3);
    const options = env.container.querySelectorAll('[data-perm-action="select"]');
    assert.deepEqual(options.map((button) => button.dataset.optionId), ["deny"]);
    options[0].dispatchEvent({ type: "click", bubbles: true });
    await flushMicrotasks(20);
    assert.deepEqual(acp.responses(), [{ jsonrpc: "2.0", id: 21, result: { outcome: { outcome: "selected", optionId: "deny" } } }]);
  } finally { env.dispose(); }
});

test("E2E mock host: ACP process exit clears every pending permission without sending on a closed connection", async () => {
  const acp = createPermissionAcpFixture();
  const env = mountColumbiaWithMockHost({
    docMarkdown: "Synthetic document.",
    storedSessions: [{ id: "permission-session", title: "Permissions", provider: "antigravity", messages: [] }],
    acp,
  });
  try {
    await startPermissionMockRun(env, acp);
    acp.request(41, "Edit first");
    acp.request(42, "Edit second");
    env.flushRaf(3);
    assert.equal(env.container.querySelectorAll(".columbia-perm-card").length, 2);
    acp.exit();
    await flushMicrotasks(50);
    env.flushRaf(3);
    assert.equal(env.container.querySelectorAll(".columbia-perm-card").length, 0);
    assert.equal(acp.responses().length, 0);
    assert.match(env.container.querySelector(".columbia-msg-error").textContent, /ACP 已退出/);
  } finally {
    env.dispose();
  }
});
