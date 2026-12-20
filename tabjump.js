// TabJump for Vivaldi - UI mod (custom.js style), v0.3.0
//
// Alt+Q: search open tabs (recent first). Enter jumps to the tab AND switches
// to the workspace that holds it. Alt+B: search bookmarks.
//
// This file is pure ASCII on purpose (non-ASCII text is written as \u escapes)
// so the way window.html decodes it can never matter. It does nothing at
// startup except register two key listeners and tab listeners; all CSS and DOM
// are added only when the popup is opened, and are scoped to #tabjump-root.
(() => {
  "use strict";

  // ---- Settings -----------------------------------------------------------
  const CONFIG = {
    hotkeyTabs: "Alt+E",
    hotkeyBookmarks: "Alt+B",
    // true: print every key combo to the UI console (to find the right name)
    debugKeys: false,
    maxResults: 80,
    // Distance from the top of the window to the popup (CSS value).
    top: "22vh",
  };

  const VERSION = "0.3.3";
  const LOG = "[TabJump]";
  const MRU_KEY = "tabjump.mru.v1";
  const THEME_KEY = "tabjump.theme";
  const CHANNEL = "tabjump";

  // ---- Helpers ------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = []; // last errors, shown in the diagnostic panel

  function logErr(where, e) {
    const msg = where + ": " + (e && e.message ? e.message : String(e));
    errors.push(msg);
    if (errors.length > 8) errors.shift();
    console.warn(LOG, msg, e);
  }

  // Call a Chrome-style API that may be callback- or promise-based.
  function call(ns, fn, ...args) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (!done) {
          done = true;
          resolve(v);
        }
      };
      try {
        if (!ns || typeof ns[fn] !== "function") return finish(undefined);
        const r = ns[fn](...args, (v) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          finish(err ? undefined : v);
        });
        if (r && typeof r.then === "function") r.then(finish, () => finish(undefined));
      } catch (e) {
        finish(undefined);
      }
    });
  }

  function parseExt(v) {
    if (!v) return {};
    if (typeof v === "object") return v;
    try {
      return JSON.parse(v) || {};
    } catch (e) {
      return {};
    }
  }

  // Strip Vietnamese accents so "tieng viet" matches "ti\u1ebfng vi\u1ec7t".
  function norm(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\u0111/g, "d")
      .replace(/\u0110/g, "D")
      .toLowerCase();
  }

  function normCombo(str) {
    const alias = { control: "ctrl", cmd: "meta", command: "meta", option: "alt", " ": "space", spacebar: "space", escape: "esc" };
    const parts = String(str || "")
      .split("+")
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean)
      .map((p) => alias[p] || p);
    if (!parts.length) return "";
    const key = parts.pop();
    return [...new Set(parts)].sort().concat(key).join("+");
  }

  function comboFromEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey) mods.push("Shift");
    if (e.metaKey) mods.push("Meta");
    let key = e.key;
    if (["Control", "Alt", "Shift", "Meta"].includes(key)) return "";
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
    else if (key === " ") key = "Space";
    return mods.concat(key).join("+");
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  const myWin = () => window.vivaldiWindowId;

  // ---- Recently used order (MRU) -----------------------------------------
  let mru = {};
  try {
    mru = JSON.parse(localStorage.getItem(MRU_KEY) || "{}") || {};
  } catch (e) {
    mru = {};
  }
  let saveTimer = 0;
  function saveMru() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const fresh = JSON.parse(localStorage.getItem(MRU_KEY) || "{}") || {};
        for (const k of Object.keys(fresh)) if (!(k in mru) || mru[k] < fresh[k]) mru[k] = fresh[k];
        localStorage.setItem(MRU_KEY, JSON.stringify(mru));
      } catch (e) {}
    }, 400);
  }
  function touch(tabId) {
    if (typeof tabId !== "number" || tabId < 0) return;
    mru[tabId] = Date.now();
    saveMru();
  }

  // ---- Tab data -----------------------------------------------------------
  async function getWorkspaces() {
    const p = await call(vivaldi.prefs, "get", "vivaldi.workspaces.list");
    const list = p && p.value !== undefined ? p.value : p;
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach((w, i) => map.set(w.id, Object.assign({}, w, { index: i })));
    return map;
  }

  async function getExt(tab) {
    if (tab.vivExtData) return parseExt(tab.vivExtData);
    if (vivaldi.tabsPrivate && vivaldi.tabsPrivate.get) {
      const extra = await call(vivaldi.tabsPrivate, "get", tab.id);
      if (extra) return parseExt(extra.vivExtData);
    }
    return {};
  }

  async function tabWorkspace(tabId) {
    const t = await call(chrome.tabs, "get", tabId);
    if (!t) return undefined;
    const ext = await getExt(t);
    return ext.workspaceId != null ? ext.workspaceId : null;
  }

  async function loadTabs() {
    const [tabs, workspaces, windows] = await Promise.all([
      call(chrome.tabs, "query", {}),
      getWorkspaces(),
      call(chrome.windows, "getAll", { windowTypes: ["normal"] }),
    ]);
    const normalWins = new Set((windows || []).map((w) => w.id));
    const winIndex = new Map((windows || []).map((w, i) => [w.id, i + 1]));
    const out = [];
    await Promise.all(
      (tabs || []).map(async (tab) => {
        if (typeof tab.id !== "number" || tab.id < 0) return;
        if (normalWins.size && !normalWins.has(tab.windowId)) return;
        const ext = await getExt(tab);
        if (ext.panelId) return; // web panel, not a tab
        const wsId = ext.workspaceId != null ? ext.workspaceId : undefined;
        const ws = wsId !== undefined ? workspaces.get(wsId) : null;
        const title = ext.fixedTitle || tab.title || tab.url || "(kh\u00f4ng ti\u00eau \u0111\u1ec1)";
        const url = tab.url || tab.pendingUrl || "";
        const wsName = ws ? (ws.emoji ? ws.emoji + " " : "") + ws.name : wsId !== undefined ? "Workspace ?" : "";
        out.push({
          kind: "tab",
          id: tab.id,
          windowId: tab.windowId,
          winNo: winIndex.get(tab.windowId) || 0,
          workspaceId: wsId,
          badge: wsName,
          icon: tab.favIconUrl || "",
          tabId: tab.id,
          title,
          url,
          last: Math.max(mru[tab.id] || 0, tab.lastAccessed || 0),
        });
      })
    );
    out.sort((a, b) => b.last - a.last);
    return { items: out, multiWindow: normalWins.size > 1 };
  }

  async function loadBookmarks() {
    const tree = await call(chrome.bookmarks, "getTree");
    if (!tree) throw new Error("chrome.bookmarks.getTree kh\u00f4ng tr\u1ea3 v\u1ec1 g\u00ec");
    const out = [];
    const walk = (node, path) => {
      if (node.url) {
        if (/^(javascript|vivaldi|chrome):/i.test(node.url) && !/^(vivaldi|chrome):\/\/(settings|extensions)/i.test(node.url)) return;
        const folder = path.join(" / ");
        const title = node.title || node.url;
        out.push({
          kind: "bm",
          id: node.id,
          title,
          url: node.url,
          badge: folder,
          icon: "chrome://favicon/size/16@1x/" + node.url,
        });
        return;
      }
      if (/^trash$/i.test(node.title || "") && path.length <= 1) return;
      const next = node.title ? path.concat(node.title) : path;
      (node.children || []).forEach((c) => walk(c, next));
    };
    tree.forEach((n) => walk(n, []));
    return out;
  }

  // ---- Matching -----------------------------------------------------------
  // Each typed word must match the title, the address or the workspace/folder:
  // as a plain substring, as word initials ("gd" -> Google Docs), or as letters
  // in order that stay close together ("ytb" -> youtube). Loose matches spread
  // over the whole text are rejected.
  function prepare(item) {
    if (item.n) return item.n;
    const map = [];
    let nt = "";
    Array.from(item.title).forEach((ch, i, arr) => {
      const n = norm(ch);
      for (let k = 0; k < n.length; k++) map.push(arr.slice(0, i).join("").length);
      nt += n;
    });
    const u = norm(item.url.replace(/^[a-z-]+:\/\/(www\.)?/, ""));
    const slash = u.indexOf("/");
    const starts = [];
    for (let i = 0; i < nt.length; i++) if (/[a-z0-9]/.test(nt[i]) && (i === 0 || !/[a-z0-9]/.test(nt[i - 1]))) starts.push(i);
    item.n = {
      t: nt,
      map,
      host: slash < 0 ? u : u.slice(0, slash),
      path: slash < 0 ? "" : u.slice(slash),
      badge: norm(item.badge || ""),
      starts,
      initials: starts.map((i) => nt[i]).join(""),
    };
    return item.n;
  }

  const isWordStart = (s, i) => i === 0 || !/[a-z0-9]/.test(s[i - 1]);

  // Letters of tok in order inside s, with a short span. Returns positions or null.
  function tightSubseq(tok, s) {
    if (tok.length < 2) return null;
    const maxSpan = tok.length * 2 + 2;
    for (let st = s.indexOf(tok[0]); st >= 0; st = s.indexOf(tok[0], st + 1)) {
      const pos = [st];
      let p = st;
      for (let k = 1; k < tok.length; k++) {
        p = s.indexOf(tok[k], p + 1);
        if (p < 0 || p - st >= maxSpan) break;
        pos.push(p);
      }
      if (pos.length === tok.length) return pos;
    }
    return null;
  }

  // Returns { score, hl: [title positions] } or null.
  function matchToken(tok, n) {
    let i = n.t.indexOf(tok);
    if (i >= 0) {
      // prefer a match at a word start, even if a mid-word one comes first
      for (let j = i; j >= 0; j = n.t.indexOf(tok, j + 1)) if (isWordStart(n.t, j)) { i = j; break; }
      return { score: (isWordStart(n.t, i) ? 300 : 220) - Math.min(i, 60), hl: Array.from({ length: tok.length }, (_, k) => i + k) };
    }
    i = n.host.indexOf(tok);
    if (i >= 0) return { score: isWordStart(n.host, i) ? 200 : 150, hl: [] };
    if (tok.length >= 2) {
      const ini = n.initials.indexOf(tok);
      if (ini >= 0) return { score: 170, hl: n.starts.slice(ini, ini + tok.length) };
    }
    i = n.badge.indexOf(tok);
    if (i >= 0) return { score: 110, hl: [] };
    i = n.path.indexOf(tok);
    if (i >= 0 && tok.length >= 3) return { score: 90, hl: [] };
    let pos = tightSubseq(tok, n.t);
    if (pos && isWordStart(n.t, pos[0])) return { score: 80 - (pos[pos.length - 1] - pos[0]), hl: pos };
    pos = tightSubseq(tok, n.host);
    if (pos && isWordStart(n.host, pos[0])) return { score: 70 - (pos[pos.length - 1] - pos[0]), hl: [] };
    return null;
  }

  function filterItems(items, query) {
    const toks = norm(query).split(/\s+/).filter(Boolean);
    items.forEach((it) => (it.hl = null));
    if (!toks.length) return items.slice();
    const scored = [];
    items.forEach((item, rank) => {
      const n = prepare(item);
      let total = 0;
      const hl = [];
      for (const t of toks) {
        const m = matchToken(t, n);
        if (!m) return;
        total += m.score;
        m.hl.forEach((p) => hl.push(n.map[p]));
      }
      item.hl = hl;
      scored.push({ item, total: total / toks.length, rank });
    });
    // Stronger match first; within the same strength keep recent-first order.
    scored.sort((a, b) => Math.round(b.total / 40) - Math.round(a.total / 40) || a.rank - b.rank);
    return scored.map((s) => s.item);
  }

  // Title as HTML with the matched letters in <b>.
  function titleHtml(it) {
    if (!it.hl || !it.hl.length) return esc(it.title);
    const set = new Set(it.hl);
    let out = "";
    let on = false;
    for (let i = 0; i < it.title.length; i++) {
      const h = set.has(i);
      if (h !== on) {
        out += h ? "<b>" : "</b>";
        on = h;
      }
      out += esc(it.title[i]);
    }
    return out + (on ? "</b>" : "");
  }

  function webSearchItem(q) {
    return {
      kind: "web",
      title: "T\u00ecm \u201c" + q + "\u201d tr\u00ean Google",
      url: "https://www.google.com/search?q=" + encodeURIComponent(q),
      badge: "Google",
      icon: "chrome://favicon/size/16@1x/https://www.google.com/",
    };
  }

  // ---- Jump to tab + workspace -------------------------------------------
  // Vivaldi's own internal action "JS_LOCAL_ACTIVATE_TAB" (used by the Window
  // menu) switches to the tab's workspace and then activates it. We reach it
  // through the React component that handles menu actions.
  let menuHandler = null;
  let handlerKind = "";
  function findMenuHandler() {
    if (menuHandler) return menuHandler;
    const isFiberKey = (k) => k.indexOf("__reactFiber") === 0;
    const cands = [document.getElementById("browser")].concat(Array.prototype.slice.call(document.querySelectorAll("#browser *"), 0, 80));
    const start = cands.find((el) => el && Object.keys(el).some(isFiberKey));
    if (!start) return null;
    let root = start[Object.keys(start).find(isFiberKey)];
    while (root.return) root = root.return;
    const stack = [root];
    let n = 0,
      fallback = null;
    while (stack.length && n++ < 400000) {
      const f = stack.pop();
      const sn = f.stateNode;
      if (sn && typeof sn === "object" && !(sn instanceof Node)) {
        if (typeof sn._onMacMenuAction === "function") {
          menuHandler = (w, a, p) => sn._onMacMenuAction(w, a, p);
          handlerKind = "_onMacMenuAction";
          return menuHandler;
        }
        if (!fallback) {
          for (const k of Object.keys(sn)) {
            const fn = sn[k];
            if (typeof fn === "function" && fn.length === 3) {
              let src = "";
              try {
                src = Function.prototype.toString.call(fn);
              } catch (e) {}
              if (src.length < 800 && src.indexOf("executeLocalAction(") >= 0) {
                fallback = (w, a, p) => fn.call(sn, w, a, p);
                handlerKind = "executeLocalAction:" + k;
                break;
              }
            }
          }
        }
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    menuHandler = fallback;
    return menuHandler;
  }

  async function waitActive(tabId, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const t = await call(chrome.tabs, "get", tabId);
      if (t && t.active) return true;
      await sleep(50);
    }
    return false;
  }

  // Which workspace does the tab bar show right now? We read the ids of the
  // tabs drawn in it (tabs of other workspaces are not drawn) and ask for
  // their workspace. Returns the workspace id, null (no workspace), or
  // undefined when there is no tab bar to look at.
  async function shownWorkspace(preferTabId) {
    const strip = document.querySelector("#tabs-container, .tab-strip");
    if (!strip) return undefined;
    const own = document.getElementById("tab-" + preferTabId);
    const els = (own ? [own] : []).concat(Array.prototype.slice.call(strip.querySelectorAll("[id^='tab-']"), 0, 6));
    for (const el of els) {
      const id = Number(String(el.id).slice(4));
      if (!(id >= 0)) continue;
      const ws = await tabWorkspace(id);
      if (ws !== undefined) return ws;
    }
    return undefined;
  }

  // true: the target workspace is shown, false: it is not, null: cannot tell.
  async function waitWorkspace(item, ms) {
    const want = item.workspaceId === undefined ? null : item.workspaceId;
    const end = Date.now() + ms;
    for (;;) {
      const ws = await shownWorkspace(item.id);
      if (ws === undefined) return null;
      if (ws === want) return true;
      if (Date.now() >= end) return false;
      await sleep(60);
    }
  }

  let lastJump = null;

  async function localJump(item) {
    const win = myWin();
    const report = { tab: item.id, ws: item.workspaceId, curWs: undefined, tried: [], result: "" };
    lastJump = report;
    // Same workspace (or no workspaces): plain activation is enough.
    const cur = await call(chrome.tabs, "query", { active: true, windowId: win });
    report.curWs = cur && cur[0] ? await tabWorkspace(cur[0].id) : undefined;
    const sameWs = item.workspaceId === undefined ? report.curWs == null : report.curWs === item.workspaceId;
    if (sameWs) {
      await call(chrome.tabs, "update", item.id, { active: true });
      report.result = "same-workspace";
      return;
    }

    const methods = [
      ["react", () => {
        const h = findMenuHandler();
        if (!h) return false;
        h(win, "JS_LOCAL_ACTIVATE_TAB", String(item.id));
        return true;
      }],
      ["dispatch", () => {
        const ev = vivaldi.menubar && vivaldi.menubar.onActivated;
        if (!ev || typeof ev.dispatch !== "function") return false;
        ev.dispatch(win, "JS_LOCAL_ACTIVATE_TAB", String(item.id));
        return true;
      }],
      ["popup", async () => {
        if (item.workspaceId === undefined) return false;
        await switchWorkspaceViaPopup(item.workspaceId);
        await call(chrome.tabs, "update", item.id, { active: true });
        return true;
      }],
    ];
    for (const [name, run] of methods) {
      let ran = false;
      try {
        ran = await run();
      } catch (e) {
        logErr(name, e);
      }
      if (!ran) {
        report.tried.push(name + ":skip");
        continue;
      }
      const active = await waitActive(item.id, 700);
      const visible = active ? await waitWorkspace(item, 600) : false;
      report.tried.push(name + ":active=" + +active + ",visible=" + visible);
      if (active && visible !== false) {
        report.result = name;
        return;
      }
    }
    // Nothing switched the workspace: at least show the tab, then explain.
    await call(chrome.tabs, "update", item.id, { active: true });
    report.result = "FAILED";
    showDiag("TabJump ch\u01b0a chuy\u1ec3n \u0111\u01b0\u1ee3c sang workspace c\u1ee7a tab. Ch\u1ee5p m\u00e0n h\u00ecnh khung n\u00e0y g\u1eedi l\u1ea1i \u0111\u1ec3 s\u1eeda.");
  }

  function reactProps(el) {
    if (!el) return null;
    const k = Object.keys(el).find((x) => x.indexOf("__reactProps") === 0);
    return k ? el[k] : null;
  }
  function fakeClick(target) {
    return { preventDefault() {}, stopPropagation() {}, persist() {}, currentTarget: target, target, button: 0, buttons: 1, type: "click", detail: 1 };
  }
  async function switchWorkspaceViaPopup(wsId) {
    const workspaces = await getWorkspaces();
    const ws = workspaces.get(wsId);
    if (!ws) throw new Error("kh\u00f4ng t\u00ecm th\u1ea5y workspace " + wsId);
    let popup = document.querySelector(".WorkspacePopup");
    if (!popup) {
      const btn = document.querySelector(".button-toolbar.workspace-popup button, .button-toolbar.workspace-popup .ToolbarButton-Button");
      if (!btn) throw new Error("kh\u00f4ng th\u1ea5y n\u00fat Workspace tr\u00ean thanh tab");
      const p = reactProps(btn);
      if (p && p.onPointerUp) p.onPointerUp(fakeClick(btn));
      else if (p && p.onClick) p.onClick(fakeClick(btn));
      else btn.click();
      for (let i = 0; i < 40 && !popup; i++) {
        await sleep(50);
        popup = document.querySelector(".WorkspacePopup");
      }
      if (!popup) throw new Error("popup workspace kh\u00f4ng m\u1edf");
    }
    const items = Array.prototype.slice.call(document.querySelectorAll(".WorkspacePopup .workspace-item-wrapper"));
    const el = items.find((n) => (n.textContent || "").indexOf(ws.name) >= 0) || items[ws.index];
    if (!el) throw new Error("kh\u00f4ng th\u1ea5y workspace trong popup");
    const p = reactProps(el);
    if (p && p.onClick) p.onClick(fakeClick(el));
    else el.click();
    await sleep(150);
  }

  // A tab in another window: focus that window and let its copy of the mod jump.
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
  if (channel) {
    channel.onmessage = async (ev) => {
      const m = ev.data || {};
      if (m.type !== "jump" || m.windowId !== myWin()) return;
      try {
        const { items } = await loadTabs();
        const item = items.find((i) => i.id === m.tabId);
        if (item) await localJump(item);
      } catch (e) {
        logErr("remote jump", e);
      }
    };
  }

  async function jump(item) {
    if (item.windowId === myWin() || !channel) {
      if (item.windowId !== myWin()) await call(chrome.windows, "update", item.windowId, { focused: true });
      return localJump(item);
    }
    const w = await call(chrome.windows, "get", item.windowId);
    await call(chrome.windows, "update", item.windowId, w && w.state === "minimized" ? { state: "normal", focused: true } : { focused: true });
    channel.postMessage({ type: "jump", windowId: item.windowId, tabId: item.id });
  }

  async function openBookmark(item, inCurrentTab) {
    if (inCurrentTab) {
      const cur = await call(chrome.tabs, "query", { active: true, windowId: myWin() });
      if (cur && cur[0]) return call(chrome.tabs, "update", cur[0].id, { url: item.url });
    }
    // Already open somewhere? Jump there instead of opening a duplicate.
    const { items } = await loadTabs();
    const strip = (u) => String(u || "").replace(/#.*$/, "").replace(/\/$/, "");
    const open = items.find((t) => strip(t.url) === strip(item.url));
    if (open) {
      touch(open.id);
      return jump(open);
    }
    return call(chrome.tabs, "create", { url: item.url, windowId: myWin(), active: true });
  }

  // ---- Diagnostics --------------------------------------------------------
  function diag() {
    const ev = vivaldi.menubar && vivaldi.menubar.onActivated;
    let handler = false;
    try {
      handler = !!findMenuHandler();
    } catch (e) {
      logErr("findMenuHandler", e);
    }
    return {
      version: VERSION,
      browser: (navigator.userAgent.match(/(Chrome|Vivaldi)\/[\d.]+/g) || []).join(" "),
      window: myWin(),
      reactFiber: !!document.getElementById("browser") && Array.prototype.slice.call(document.querySelectorAll("#browser, #browser *"), 0, 80).some((el) => Object.keys(el).some((k) => k.indexOf("__reactFiber") === 0)),
      handler,
      handlerKind,
      dispatch: !!(ev && typeof ev.dispatch === "function"),
      tabStrip: !!document.querySelector("#tabs-container, .tab-strip"),
      tabIds: !!document.querySelector("#tabs-container [id^='tab-'], .tab-strip [id^='tab-']"),
      wsButton: !!document.querySelector(".button-toolbar.workspace-popup"),
      bookmarksApi: !!(window.chrome && chrome.bookmarks && chrome.bookmarks.getTree),
      lastJump,
      errors,
    };
  }

  function diagText() {
    const d = diag();
    return Object.keys(d)
      .map((k) => k + ": " + (typeof d[k] === "object" ? JSON.stringify(d[k]) : String(d[k])))
      .join("\n");
  }

  // A panel that stays until closed, with selectable text and a Copy button.
  function showDiag(title) {
    ensureStyle();
    const old = document.getElementById("tabjump-diag");
    if (old) old.remove();
    const box = document.createElement("div");
    box.id = "tabjump-diag";
    box.className = "tabjump-root";
    box.setAttribute("data-theme", currentTheme());
    const text = diagText();
    box.innerHTML =
      '<div class="dh"><b>' + esc(title || "TabJump - ch\u1ea9n \u0111o\u00e1n") + '</b><span class="sp"></span>' +
      '<button class="cp">Copy</button><button class="cl">\u2715</button></div><pre>' + esc(text) + "</pre>";
    box.querySelector(".cl").addEventListener("click", () => box.remove());
    box.querySelector(".cp").addEventListener("click", () => {
      try {
        navigator.clipboard.writeText(text);
        box.querySelector(".cp").textContent = "\u0110\u00e3 copy";
      } catch (e) {}
    });
    document.body.appendChild(box);
    console.log(LOG, "diag\n" + text);
  }

  // ---- Theme --------------------------------------------------------------
  // "auto" follows Vivaldi's own theme colours (falls back to the OS setting).
  function getThemePref() {
    try {
      return localStorage.getItem(THEME_KEY) || "auto";
    } catch (e) {
      return "auto";
    }
  }
  function currentTheme() {
    const pref = getThemePref();
    if (pref === "light" || pref === "dark") return pref;
    try {
      const el = document.getElementById("browser") || document.body;
      const bg = getComputedStyle(el).getPropertyValue("--colorBg").trim();
      const m = bg.match(/^#([0-9a-f]{6})/i) || null;
      let rgb = null;
      if (m) rgb = [0, 2, 4].map((i) => parseInt(m[1].substr(i, 2), 16));
      else {
        const r = bg.match(/rgba?\(([^)]+)\)/);
        if (r) rgb = r[1].split(",").slice(0, 3).map((x) => parseFloat(x));
      }
      if (rgb) return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 128 ? "dark" : "light";
    } catch (e) {}
    return window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  const THEME_LABEL = { auto: "T\u1ef1 \u0111\u1ed9ng", light: "S\u00e1ng", dark: "T\u1ed1i" };

  const CSS = `
  .tabjump-root{--tj-bg:#ffffff;--tj-fg:#1f2328;--tj-dim:#6b7280;--tj-line:#e5e7eb;--tj-sel:#2f6fde;--tj-selfg:#ffffff;
    --tj-badge:#eef1f5;--tj-input:#f6f7f9;--tj-hl:#1f5fd1;--tj-shadow:0 16px 48px rgba(0,0,0,.28);--tj-back:rgba(0,0,0,.25)}
  .tabjump-root[data-theme="dark"]{--tj-bg:#1f2126;--tj-fg:#e6e8eb;--tj-dim:#9aa0a8;--tj-line:#33363d;--tj-sel:#3b6fd1;--tj-selfg:#ffffff;
    --tj-badge:#2c2f36;--tj-input:#15171b;--tj-hl:#7fb0ff;--tj-shadow:0 16px 48px rgba(0,0,0,.6);--tj-back:rgba(0,0,0,.45)}
  #tabjump-backdrop{position:fixed;inset:0;z-index:2147483000;background:var(--tj-back);display:flex;justify-content:center;align-items:flex-start}
  #tabjump-backdrop .box{margin-top:var(--tj-top,22vh);width:min(740px,92vw);max-height:min(64vh,calc(96vh - var(--tj-top,22vh)));display:flex;flex-direction:column;background:var(--tj-bg);
    color:var(--tj-fg);border:1px solid var(--tj-line);border-radius:10px;box-shadow:var(--tj-shadow);overflow:hidden;font-size:13px;line-height:1.35}
  #tabjump-backdrop .top{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--tj-line)}
  #tabjump-backdrop .mode{flex:none;padding:3px 9px;border-radius:9px;font-size:12px;background:var(--tj-sel);color:var(--tj-selfg)}
  #tabjump-backdrop input{flex:1;min-width:0;box-sizing:border-box;padding:10px 14px;font-size:17px;font-weight:500;border:2px solid var(--tj-line);border-radius:8px;outline:0;background:var(--tj-input);color:var(--tj-fg);font-family:inherit;caret-color:var(--tj-sel)}
  #tabjump-backdrop input:focus{border-color:var(--tj-sel)}
  #tabjump-backdrop input::placeholder{color:var(--tj-dim)}
  #tabjump-backdrop ul{list-style:none;margin:0;padding:4px 0;overflow-y:auto}
  #tabjump-backdrop li{display:flex;align-items:center;gap:10px;padding:6px 14px;cursor:default;white-space:nowrap}
  #tabjump-backdrop li.sel{background:var(--tj-sel);color:var(--tj-selfg)}
  #tabjump-backdrop li img,#tabjump-backdrop li .ph{width:16px;height:16px;flex:none}
  #tabjump-backdrop .t b{font-weight:700;color:var(--tj-hl)}
  #tabjump-backdrop li.sel .t b{color:inherit;text-decoration:underline}
  #tabjump-backdrop .t{overflow:hidden;text-overflow:ellipsis;flex:1 1 auto;min-width:0}
  #tabjump-backdrop .u{color:var(--tj-dim);overflow:hidden;text-overflow:ellipsis;flex:0 1 35%;min-width:0;font-size:12px}
  #tabjump-backdrop li.sel .u{color:inherit;opacity:.75}
  #tabjump-backdrop .ws{flex:none;max-width:30%;overflow:hidden;text-overflow:ellipsis;font-size:11px;padding:1px 7px;border-radius:9px;background:var(--tj-badge)}
  #tabjump-backdrop li.sel .ws{background:rgba(255,255,255,.2)}
  #tabjump-backdrop .x{flex:none;opacity:0;padding:0 4px}
  #tabjump-backdrop li:hover .x{opacity:.7}
  #tabjump-backdrop .foot{display:flex;gap:8px;align-items:center;padding:6px 14px;font-size:11px;color:var(--tj-dim);border-top:1px solid var(--tj-line)}
  #tabjump-backdrop .foot .sp,#tabjump-diag .sp{flex:1}
  #tabjump-backdrop .foot button,#tabjump-diag button{font:inherit;font-size:11px;color:var(--tj-fg);background:var(--tj-badge);border:1px solid var(--tj-line);border-radius:6px;padding:1px 8px;cursor:pointer}
  #tabjump-backdrop .empty{padding:14px;color:var(--tj-dim)}
  #tabjump-diag{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:2147483001;width:min(760px,90vw);max-height:60vh;
    display:flex;flex-direction:column;background:var(--tj-bg);color:var(--tj-fg);border:2px solid #d9822b;border-radius:10px;box-shadow:var(--tj-shadow);font-size:12px}
  #tabjump-diag .dh{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--tj-line)}
  #tabjump-diag pre{margin:0;padding:10px 12px;overflow:auto;white-space:pre-wrap;word-break:break-all;user-select:text;font:12px/1.4 monospace}
  `;

  function ensureStyle() {
    if (document.getElementById("tabjump-style")) return;
    const st = document.createElement("style");
    st.id = "tabjump-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---- Popup --------------------------------------------------------------
  let ui = null;
  const PLACEHOLDER = {
    tab: "T\u00ecm tab\u2026 (ti\u00eau \u0111\u1ec1, URL, workspace)",
    bm: "T\u00ecm bookmark\u2026 (t\u00ean, URL, th\u01b0 m\u1ee5c)",
  };
  const HELP = {
    tab: "Enter nh\u1ea3y t\u1edbi (kh\u00f4ng kh\u1edbp: t\u00ecm Google) \u00b7 Shift+Delete / chu\u1ed9t gi\u1eefa: \u0111\u00f3ng tab \u00b7 Alt+B: bookmark",
    bm: "Enter m\u1edf (nh\u1ea3y t\u1edbi n\u1ebfu \u0111\u00e3 m\u1edf) \u00b7 Shift+Enter: m\u1edf \u1edf tab hi\u1ec7n t\u1ea1i \u00b7 Alt+Q: tab",
  };

  // Icon candidates, tried in order until one loads. Tabs not loaded since
  // Vivaldi started have no favIconUrl, so fall back to the icon drawn in the
  // tab bar, then to the browser's favicon cache for the page address.
  function iconList(it) {
    const out = [];
    if (it.icon && !/^chrome:\/\/favicon\//.test(it.icon)) out.push(it.icon);
    if (it.tabId != null) {
      const img = document.querySelector("#tab-" + it.tabId + " img");
      if (img && img.src) out.push(img.src);
    }
    if (it.url && /^(https?|ftp|file):/i.test(it.url)) {
      out.push("chrome://favicon/size/16@2x/" + it.url);
      out.push("/_favicon/?pageUrl=" + encodeURIComponent(it.url) + "&size=32");
    }
    if (it.icon && /^chrome:\/\/favicon\//.test(it.icon)) out.push(it.icon);
    return [...new Set(out)];
  }

  function nextIcon(img) {
    const list = img._tjIcons || [];
    const i = (img._tjIdx || 0) + 1;
    if (i >= list.length) {
      img.style.visibility = "hidden";
      return;
    }
    img._tjIdx = i;
    img.src = list[i];
  }

  function render() {
    const { list, shown, sel, mode } = ui;
    if (!shown.length) {
      list.innerHTML = '<li class="empty">' + (ui.loading ? "\u0110ang t\u1ea3i\u2026" : mode === "tab" ? "Kh\u00f4ng c\u00f3 tab n\u00e0o kh\u1edbp" : "Kh\u00f4ng c\u00f3 bookmark n\u00e0o kh\u1edbp") + "</li>";
      return;
    }
    list.innerHTML = shown
      .slice(0, CONFIG.maxResults)
      .map((it, i) => {
        const icons = iconList(it);
        const icon = icons.length ? '<img data-n="' + i + '" src="' + esc(icons[0]) + '">' : '<span class="ph"></span>';
        const badge = [it.badge, it.kind === "tab" && ui.multiWindow ? "C\u1eeda s\u1ed5 " + it.winNo : ""].filter(Boolean).join(" \u00b7 ");
        return (
          '<li data-i="' + i + '" class="' + (i === sel ? "sel" : "") + '">' + icon +
          '<span class="t">' + titleHtml(it) + "</span>" +
          '<span class="u">' + esc(it.url.replace(/^https?:\/\/(www\.)?/, "")) + "</span>" +
          (badge ? '<span class="ws">' + esc(badge) + "</span>" : "") +
          (it.kind === "tab" ? '<span class="x" title="\u0110\u00f3ng tab">\u2715</span>' : "") +
          "</li>"
        );
      })
      .join("");
    list.querySelectorAll("img[data-n]").forEach((img) => {
      img._tjIcons = iconList(shown[Number(img.dataset.n)]);
      img._tjIdx = 0;
      img.addEventListener("error", () => nextIcon(img));
      // The favicon cache answers with a grey globe (16x16 default) when it
      // knows no icon; keep that, it is better than an empty space.
    });
    const selEl = list.querySelector("li.sel");
    if (selEl) selEl.scrollIntoView({ block: "nearest" });
  }

  function move(d) {
    if (!ui || !ui.shown.length) return;
    const n = Math.min(ui.shown.length, CONFIG.maxResults);
    ui.sel = (ui.sel + d + n) % n;
    render();
  }

  function refilter() {
    const q = ui.input.value.trim();
    ui.shown = filterItems(ui.items, q);
    if (!ui.shown.length && q && !ui.loading) ui.shown = [webSearchItem(q)];
    ui.sel = 0;
    render();
  }

  function closeUi(refocusPage) {
    if (!ui) return;
    ui.backdrop.remove();
    ui = null;
    if (refocusPage !== false) {
      try {
        const wv = document.querySelector(".webpageview.active webview, .active.visible.webpageview webview");
        if (wv) wv.focus();
      } catch (e) {}
    }
  }

  async function choose(i, alt) {
    const it = ui && ui.shown[i];
    if (!it) return;
    closeUi(false);
    try {
      if (it.kind === "tab") {
        touch(it.id);
        await jump(it);
      } else if (it.kind === "web") {
        await openBookmark(it, alt);
      } else {
        await openBookmark(it, alt);
      }
    } catch (e) {
      logErr("choose", e);
      showDiag("TabJump g\u1eb7p l\u1ed7i khi m\u1edf m\u1ee5c \u0111\u00e3 ch\u1ecdn. Ch\u1ee5p m\u00e0n h\u00ecnh khung n\u00e0y g\u1eedi l\u1ea1i.");
    }
  }

  async function closeTab(i) {
    const it = ui && ui.shown[i];
    if (!it || it.kind !== "tab") return;
    await call(chrome.tabs, "remove", it.id);
    if (!ui) return;
    ui.items = ui.items.filter((x) => x.id !== it.id);
    ui.shown = ui.shown.filter((x) => x.id !== it.id);
    ui.sel = Math.min(ui.sel, Math.max(0, ui.shown.length - 1));
    render();
  }

  function applyTheme() {
    if (!ui) return;
    ui.backdrop.setAttribute("data-theme", currentTheme());
    ui.themeBtn.textContent = "\u25D0 " + THEME_LABEL[getThemePref()];
  }

  async function setMode(mode) {
    if (!ui) return;
    ui.mode = mode;
    ui.items = [];
    ui.shown = [];
    ui.loading = true;
    ui.modeEl.textContent = mode === "tab" ? "Tab" : "Bookmark";
    ui.input.placeholder = PLACEHOLDER[mode];
    ui.help.textContent = HELP[mode];
    render();
    const token = (ui.token = (ui.token || 0) + 1);
    try {
      if (mode === "tab") {
        const { items, multiWindow } = await loadTabs();
        // Current tab goes last, so Enter right away returns to the previous tab.
        const cur = await call(chrome.tabs, "query", { active: true, windowId: myWin() });
        const curId = cur && cur[0] && cur[0].id;
        const idx = items.findIndex((x) => x.id === curId);
        if (idx >= 0) items.push(items.splice(idx, 1)[0]);
        if (!ui || ui.token !== token) return;
        ui.items = items;
        ui.multiWindow = multiWindow;
      } else {
        const items = await loadBookmarks();
        if (!ui || ui.token !== token) return;
        ui.items = items;
      }
    } catch (e) {
      logErr("load " + mode, e);
      if (ui) {
        closeUi(false);
        showDiag("TabJump kh\u00f4ng t\u1ea3i \u0111\u01b0\u1ee3c danh s\u00e1ch. Ch\u1ee5p m\u00e0n h\u00ecnh khung n\u00e0y g\u1eedi l\u1ea1i.");
      }
      return;
    }
    ui.loading = false;
    refilter();
  }

  function openUi(mode) {
    if (ui) {
      if (ui.mode === mode) move(1);
      else setMode(mode);
      return;
    }
    ensureStyle();
    const backdrop = document.createElement("div");
    backdrop.id = "tabjump-backdrop";
    backdrop.className = "tabjump-root";
    backdrop.style.setProperty("--tj-top", CONFIG.top);
    backdrop.innerHTML =
      '<div class="box"><div class="top"><span class="mode"></span><input spellcheck="false"></div><ul></ul>' +
      '<div class="foot"><span class="help"></span><span class="sp"></span><button class="th"></button><button class="dg" title="Th\u00f4ng tin ch\u1ea9n \u0111o\u00e1n">?</button></div></div>';
    document.body.appendChild(backdrop);
    ui = {
      backdrop,
      input: backdrop.querySelector("input"),
      list: backdrop.querySelector("ul"),
      modeEl: backdrop.querySelector(".mode"),
      help: backdrop.querySelector(".help"),
      themeBtn: backdrop.querySelector(".th"),
      items: [],
      shown: [],
      sel: 0,
      mode,
      multiWindow: false,
      loading: true,
    };
    applyTheme();
    const input = ui.input;
    input.focus();
    setTimeout(() => ui && ui.input.focus(), 30);

    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) closeUi();
    });
    ui.themeBtn.addEventListener("click", () => {
      const order = ["auto", "light", "dark"];
      const next = order[(order.indexOf(getThemePref()) + 1) % order.length];
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (e) {}
      applyTheme();
      ui && ui.input.focus();
    });
    backdrop.querySelector(".dg").addEventListener("click", () => {
      closeUi(false);
      showDiag();
    });
    ui.list.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-i]");
      if (!li) return;
      const i = Number(li.dataset.i);
      if (e.target.classList.contains("x")) closeTab(i);
      else choose(i, e.shiftKey);
    });
    ui.list.addEventListener("auxclick", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li && e.button === 1) closeTab(Number(li.dataset.i));
    });
    input.addEventListener("input", () => ui && refilter());
    input.addEventListener("keydown", (e) => {
      if (!ui) return;
      const k = e.key;
      const combo = normCombo(comboFromEvent(e));
      let handled = true;
      if (k === "Escape") closeUi();
      else if (k === "Enter") choose(ui.sel, e.shiftKey);
      // No Ctrl+letter keys here: Vivaldi still runs its own shortcuts.
      else if (k === "ArrowDown" || (k === "Tab" && !e.shiftKey)) move(1);
      else if (k === "ArrowUp" || (k === "Tab" && e.shiftKey)) move(-1);
      else if (k === "PageDown") move(10);
      else if (k === "PageUp") move(-10);
      else if (e.shiftKey && k === "Delete") closeTab(ui.sel);
      else if (combo === normCombo(CONFIG.hotkeyTabs)) openUi("tab");
      else if (combo === normCombo(CONFIG.hotkeyBookmarks)) openUi("bm");
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    setMode(mode);
  }

  // ---- Hotkeys and startup ------------------------------------------------
  let lastTrigger = 0;
  function trigger(mode) {
    const now = Date.now();
    if (now - lastTrigger < 150) return; // same key press can arrive twice
    lastTrigger = now;
    try {
      openUi(mode);
    } catch (e) {
      logErr("openUi", e);
      showDiag("TabJump kh\u00f4ng m\u1edf \u0111\u01b0\u1ee3c popup. Ch\u1ee5p m\u00e0n h\u00ecnh khung n\u00e0y g\u1eedi l\u1ea1i.");
    }
  }

  function modeFor(combo) {
    const c = normCombo(combo);
    if (c === normCombo(CONFIG.hotkeyTabs)) return "tab";
    if (c === normCombo(CONFIG.hotkeyBookmarks)) return "bm";
    return "";
  }

  function init() {
    // Web page has focus: keys arrive through tabsPrivate.onKeyboardShortcut.
    if (vivaldi.tabsPrivate && vivaldi.tabsPrivate.onKeyboardShortcut) {
      vivaldi.tabsPrivate.onKeyboardShortcut.addListener((windowId, combo) => {
        if (CONFIG.debugKeys) console.log(LOG, "key:", windowId, combo);
        if (Number(windowId) !== myWin()) return;
        const m = modeFor(combo);
        if (m) trigger(m);
      });
    }
    // Vivaldi UI has focus (address bar, panels...).
    document.addEventListener(
      "keydown",
      (e) => {
        if (ui) return;
        const c = comboFromEvent(e);
        if (CONFIG.debugKeys && c) console.log(LOG, "keydown:", c);
        const m = c && modeFor(c);
        if (m) {
          e.preventDefault();
          e.stopPropagation();
          trigger(m);
        }
      },
      true
    );

    chrome.tabs.onActivated.addListener((info) => touch(info.tabId));
    chrome.tabs.onRemoved.addListener((tabId) => {
      delete mru[tabId];
      saveMru();
    });
    chrome.windows.onFocusChanged.addListener(async (winId) => {
      if (winId < 0) return;
      const t = await call(chrome.tabs, "query", { active: true, windowId: winId });
      if (t && t[0]) touch(t[0].id);
    });
    window.addEventListener("blur", () => {
      setTimeout(() => {
        if (ui && !document.hasFocus()) closeUi(false);
      }, 100);
    });

    // Forget MRU entries of tabs that no longer exist.
    call(chrome.tabs, "query", {}).then((tabs) => {
      if (!tabs) return;
      const alive = new Set(tabs.map((t) => String(t.id)));
      for (const k of Object.keys(mru)) if (!alive.has(k)) delete mru[k];
      saveMru();
    });

    window.TabJump = { open: openUi, diag, showDiag, version: VERSION, config: CONFIG };
    console.log(LOG, "v" + VERSION + " ready: " + CONFIG.hotkeyTabs + " tabs, " + CONFIG.hotkeyBookmarks + " bookmarks");
  }

  // Start only after Vivaldi's UI is fully built, and a little later still,
  // so the mod never touches anything while Vivaldi starts up.
  let tries = 0;
  const timer = setInterval(() => {
    if (document.getElementById("browser") && typeof window.vivaldiWindowId === "number" && window.vivaldi && window.chrome && chrome.tabs) {
      clearInterval(timer);
      setTimeout(() => {
        try {
          init();
        } catch (e) {
          logErr("init", e);
        }
      }, 1500);
    } else if (++tries > 300) {
      clearInterval(timer);
      console.warn(LOG, "Vivaldi UI not found, mod not started");
    }
  }, 200);
})();
