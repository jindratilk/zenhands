/* Owns the agent sessions and their tabs, and carries out the tools.
 * Rule for the whole file: an agent can only touch tabs in its own session. The user's other tabs are never read or listed. */
"use strict";

const VERSION = browser.runtime.getManifest().version;
const IDLE_AFTER = 60_000;
const MAX_SHOT = 1440; // longest screenshot side; larger images get downscaled by models and coordinates drift
const ACT_LIMIT = 45_000; // both shorter than the client's own limit, so a stuck page never locks a tab
const TOOL_LIMIT = 80_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const within = (ms, work, what) => {
  let timer;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`${what} took longer than ${ms / 1000}s. The page may be busy. Check what happened before you try again.`)), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

const sessions = new Map(); // session id -> { id, name, stopped, tabs: Map(tabId -> tab), lastTab, clients }
const owned = new Map(); // tabId -> { id, session, refNext, scale, dialog, requests, state, lastUsed }
const clients = new Map(); // socket client number -> session
let offered = new Set(); // tabs the user handed over while no agent was connected
let inputLayer = null; // "native" or "basic", decided once by probing

// -------------------------------------------------------------------- native layer (optional)

const native = (op, tabId, args) => {
  if (!browser.zenhands) throw new Error("native layer missing");
  return browser.zenhands.call(op, tabId, args);
};
const nativeQuietly = async (...args) => {
  try {
    return await native(...args);
  } catch (e) {
    nativeError = `${args[0]}: ${e.message}`;
    return undefined;
  }
};
let nativeError = null; // shown by `zenhands doctor`

async function layer(tab) {
  if (!inputLayer) {
    const ok = await nativeQuietly("child", tab.id, { op: "probe", frameId: 0 });
    // An error page can fail the probe without the layer being broken, so only remember a clear answer
    if (ok === undefined && browser.zenhands) return "basic";
    inputLayer = ok ? "native" : "basic";
  }
  return inputLayer;
}

browser.zenhands?.onDialog.addListener((tabId, dialog) => {
  const tab = owned.get(tabId);
  if (!tab) return;
  tab.dialog = dialog;
  if (dialog) tab.onDialog?.(dialog);
  else if (!tab.busy) page(tab, "through", { on: false }).catch(() => {}); // the user answered it themselves
});

// -------------------------------------------------------------------- tab ownership and marks

function own(session, tabId) {
  let tab = owned.get(tabId);
  if (tab?.session === session) return tab;
  tab?.session.tabs.delete(tabId);
  tab = { id: tabId, session, refNext: 1, scale: 1, dialog: null, requests: [], state: null, lastUsed: 0 };
  owned.set(tabId, tab);
  session.tabs.set(tabId, tab);
  session.lastTab = tabId;
  return tab;
}

function forget(tabId) {
  const tab = owned.get(tabId);
  if (!tab) return;
  owned.delete(tabId);
  tab.session.tabs.delete(tabId);
  if (tab.session.lastTab === tabId) tab.session.lastTab = [...tab.session.tabs.keys()].pop();
}

async function show(tab, state) {
  tab.state = state;
  updateBadge();
  await Promise.all([
    nativeQuietly("active", tab.id, state === "working"),
    paint(tab, state === "stopped" || !tab.greeted),
  ]);
  tab.greeted = true;
}

/** Draws the tab's state in the sidebar and in the page. Says hello only when something is new, not on every page load. */
const paint = (tab, hello = false) => Promise.all([
  nativeQuietly("mark", tab.id, { state: tab.state, name: tab.session.name }),
  page(tab, "overlay", { state: tab.state, name: tab.session.name, cursor: tab.cursor, hello }).catch(() => {}),
]);

async function touch(tab) {
  tab.lastUsed = Date.now();
  tab.session.lastTab = tab.id;
  if (tab.state !== "working") await show(tab, "working");
  else await nativeQuietly("active", tab.id, true); // switching tabs resets it
}

setInterval(() => {
  for (const tab of owned.values()) if (tab.state === "working" && !tab.busy && Date.now() - tab.lastUsed > IDLE_AFTER) show(tab, "idle");
}, 5000);

function release(session) {
  for (const tab of [...session.tabs.values()]) {
    show(tab, null);
    forget(tab.id);
  }
  if (!session.stopped) sessions.delete(session.id); // Stop has to outlast "I'm done", or an agent could undo it
  updateBadge();
}

function setStopped(session, stopped) {
  session.stopped = stopped;
  if (!stopped && !session.tabs.size && !session.persistent) sessions.delete(session.id);
  for (const tab of session.tabs.values()) show(tab, stopped ? "stopped" : "idle");
}

function updateBadge() {
  const n = [...owned.values()].filter(t => t.state === "working").length;
  browser.browserAction.setBadgeText({ text: n ? String(n) : "" });
  browser.browserAction.setBadgeBackgroundColor({ color: "#f76f53" });
}

browser.tabs.onRemoved.addListener(id => {
  forget(id);
  offered.delete(id);
  updateBadge();
});

// Tabs opened by an agent's tab belong to the agent too, and must not take over the user's screen
browser.tabs.onCreated.addListener(async created => {
  const opener = owned.get(created.openerTabId);
  if (!opener) return;
  const tab = own(opener.session, created.id);
  opener.opened = [...(opener.opened ?? []), created.id];
  if (created.active && opener.background && opener.userTab) {
    await browser.tabs.update(opener.userTab, { active: true }).catch(() => {});
  }
  if (tab.session.stopped) show(tab, "stopped");
  else touch(tab);
});

browser.webNavigation.onDOMContentLoaded.addListener(({ tabId, frameId }) => {
  const tab = owned.get(tabId);
  if (tab?.state && !frameId) paint(tab);
});

// When the user comes to look, say who is here
browser.tabs.onActivated.addListener(({ tabId }) => {
  const tab = owned.get(tabId);
  if (tab?.state) page(tab, "greet").catch(() => {});
});

const logRequest = (details, outcome) => {
  const tab = owned.get(details.tabId);
  if (!tab) return;
  if (details.type === "main_frame") tab.loadError = typeof outcome === "string" && outcome !== "NS_BINDING_ABORTED" ? outcome : null;
  tab.requests.push({ method: details.method, url: details.url, type: details.type, outcome, time: details.timeStamp });
  if (tab.requests.length > 1000) tab.requests.splice(0, 200);
};
browser.webRequest.onCompleted.addListener(d => logRequest(d, d.statusCode), { urls: ["<all_urls>"] });
browser.webRequest.onErrorOccurred.addListener(d => logRequest(d, d.error), { urls: ["<all_urls>"] });

// -------------------------------------------------------------------- talking to the page

async function page(tab, op, args, frameId = 0) {
  const send = () => browser.tabs.sendMessage(tab.id, { op, args, from: tab.refNext, frameId }, { frameId });
  let reply;
  try {
    reply = await send();
  } catch {
    // Not injected yet, or the document changed
    try {
      await browser.tabs.executeScript(tab.id, { file: "page.js", frameId, matchAboutBlank: true, runAt: "document_start" });
      reply = await send();
    } catch (e) {
      const { url } = await browser.tabs.get(tab.id);
      throw new Error(frameId ? "That frame is gone. Call read_page again." : `Zen does not let extensions work on this page (${url}).${tab.loadError ? ` It failed to load: ${tab.loadError}` : ""}`);
    }
  }
  if (!reply) throw new Error("The page did not answer.");
  if (reply.error) throw new Error(reply.error);
  tab.refNext = Math.max(tab.refNext, reply.next);
  return reply.ok;
}

const frameOf = ref => Number(/@(\d+)$/.exec(ref)?.[1] ?? 0);

async function loaded(tab, limit = 20_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const info = await browser.tabs.get(tab.id);
    if (info.status === "complete" || tab.dialog) return true;
    await sleep(80);
  }
  return false;
}

const dialogText = d => `A ${d.type} dialog is open: "${d.text}". The page is paused until you answer it with the dialog tool.`;

// While an agent acts in the background, new windows it causes open as background tabs instead of jumping in front
let quietCount = 0;
function quiet(tab, on) {
  quietCount += on ? 1 : -1;
  return nativeQuietly("quiet", tab.id, quietCount > 0);
}

/** Runs an action and reports what it caused: navigation, new tabs, dialogs. */
async function act(tab, action, { settle = 150 } = {}) {
  const before = await browser.tabs.get(tab.id);
  tab.opened = [];
  tab.background = !before.active;
  // Empty when the user is on Zen's blank start page, which extensions can't see
  const [front] = await browser.tabs.query({ active: true, windowId: before.windowId });
  tab.userTab = front?.id;
  await page(tab, "through", { on: true }).catch(() => {});
  if (tab.background) await quiet(tab, true);
  const dialog = new Promise(resolve => (tab.onDialog = resolve));
  let result;
  try {
    // A dialog freezes the page mid-click, so the click itself never returns
    result = await Promise.race([
      action().catch(e => {
        if (/destroyed|AbortError|actor|frame is gone/i.test(e.message)) return {}; // the click navigated away
        throw e;
      }),
      dialog.then(() => ({})),
      within(ACT_LIMIT, new Promise(() => {}), "This"),
    ]);
    if (!tab.dialog) await Promise.race([sleep(settle), dialog]);
    if (!tab.dialog) await loaded(tab, 10_000).catch(() => {}); // it may have closed itself
  } finally {
    tab.onDialog = null;
    if (tab.background) setTimeout(() => quiet(tab, false), 1000); // pages often open a window a moment after the click
    if (!tab.dialog && owned.has(tab.id)) await page(tab, "through", { on: false }).catch(() => {});
  }

  const notes = [result?.text ?? ""];
  if (result?.blocked?.some(t => t === "mozshowdropdown")) notes.push("A native dropdown was kept closed. Use form_input to choose an option.");
  if (result?.blocked?.includes("MozOpenDateTimePicker")) notes.push("A date picker was kept closed. Use form_input with YYYY-MM-DD.");
  if (result?.blocked?.some(t => t === "file" || t === "color")) notes.push("A file or color picker was kept closed. Find the input and use file_upload or form_input.");
  if (tab.dialog) notes.push(dialogText(tab.dialog));
  const after = await browser.tabs.get(tab.id).catch(() => null);
  if (!after) notes.push("The tab closed itself.");
  else if (after.url !== before.url) notes.push(`The page is now ${after.url} ("${after.title}")`);
  for (const id of tab.opened) {
    const opened = await browser.tabs.get(id).catch(() => null);
    if (opened) notes.push(`It opened a new tab, now yours: tabId ${id} ${opened.url}`);
  }
  return notes.filter(Boolean).join("\n");
}

async function input(tab, frameId, kind, args) {
  if ((await layer(tab)) === "native") return native("child", tab.id, { op: "input", frameId, args: { kind, ...args } });
  await page(tab, "dom", { kind, ...args }, frameId);
  return {};
}

/** Screenshot coordinates -> the frame that is really there, in that frame's own coordinates. */
async function resolvePoint(tab, [x, y]) {
  let point = { x: x / tab.scale, y: y / tab.scale };
  let frameId = 0;
  for (let depth = 0; depth < 10; depth++) {
    const hit = await page(tab, "at", point, frameId);
    if (hit.frameId == null) return { ...hit, ...point, frameId };
    ({ frameId } = hit);
    point = { x: hit.x, y: hit.y };
  }
  throw new Error("Frames are nested too deeply.");
}

async function target(tab, { ref, coordinate }) {
  if (ref) return { ...(await page(tab, "locate", { ref }, frameOf(ref))), frameId: frameOf(ref) };
  if (coordinate) return resolvePoint(tab, coordinate);
  throw new Error("Give either ref or coordinate.");
}

// -------------------------------------------------------------------- keyboard names

const KEY_NAMES = {
  enter: "Enter", return: "Enter", tab: "Tab", esc: "Escape", escape: "Escape", space: " ", backspace: "Backspace", delete: "Delete",
  del: "Delete", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft", arrowright: "ArrowRight", home: "Home", end: "End", pageup: "PageUp", page_up: "PageUp", pagedown: "PageDown",
  page_down: "PageDown", insert: "Insert", plus: "+",
};
const MODIFIERS = { cmd: "Meta", command: "Meta", meta: "Meta", super: "Meta", win: "Meta", windows: "Meta", ctrl: "Control", control: "Control", alt: "Alt", option: "Alt", shift: "Shift" };

const parseModifiers = (text = "") => text.split("+").filter(Boolean).map(m => {
  const found = MODIFIERS[m.trim().toLowerCase()];
  if (!found) throw new Error(`Unknown modifier "${m}".`);
  return found;
});

function parseKeys(text) {
  return text.trim().split(/\s+/).map(combo => {
    const parts = combo === "+" ? ["+"] : combo.split("+");
    const name = parts.pop();
    const key = KEY_NAMES[name.toLowerCase()] ?? (/^f\d{1,2}$/i.test(name) ? name.toUpperCase() : name);
    if (key.length > 1 && !Object.values(KEY_NAMES).includes(key) && !/^F\d+$/.test(key)) throw new Error(`Unknown key "${name}". Use the type action for text.`);
    return { key, modifiers: parseModifiers(parts.join("+")) };
  });
}

// -------------------------------------------------------------------- tools

async function screenshot(tab, region) {
  const { width, height } = await page(tab, "size");
  await page(tab, "veil", { on: true });
  try {
    const options = { format: "jpeg", quality: 82 };
    if (region) {
      const [x0, y0, x1, y1] = region.map(v => v / tab.scale);
      if (!(x1 > x0 && y1 > y0)) throw new Error("region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0.");
      const scroll = await browser.tabs.executeScript(tab.id, { code: "[scrollX, scrollY]" });
      options.rect = { x: x0 + scroll[0][0], y: y0 + scroll[0][1], width: x1 - x0, height: y1 - y0 };
      options.scale = Math.min(4, MAX_SHOT / Math.max(x1 - x0, y1 - y0));
    } else {
      tab.scale = options.scale = Math.min(1, MAX_SHOT / Math.max(width, height));
    }
    const url = await browser.tabs.captureTab(tab.id, options);
    const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(url);
    const size = region ? "" : ` ${Math.round(width * tab.scale)}x${Math.round(height * tab.scale)}`;
    return { text: region ? "Zoomed view. Coordinates still refer to the last full screenshot." : `Screenshot${size}`, image: { data, mimeType } };
  } finally {
    await page(tab, "veil", { on: false }).catch(() => {});
  }
}

const CLICKS = { left_click: ["left", 1], right_click: ["right", 1], middle_click: ["middle", 1], double_click: ["left", 2], triple_click: ["left", 3] };

const computer = {
  screenshot: tab => screenshot(tab),
  zoom: (tab, { region }) => {
    if (!region) throw new Error("zoom needs region [x0, y0, x1, y1].");
    return screenshot(tab, region);
  },
  async wait(tab, { duration = 1 }) {
    await sleep(Math.min(Math.max(duration, 0), 30) * 1000);
    return `Waited ${duration}s`;
  },
  async type(tab, { text }) {
    if (typeof text !== "string") throw new Error("type needs text.");
    const { frameId } = tab.focus ?? { frameId: 0 };
    return act(tab, async () => ({ ...(await input(tab, frameId, "text", { text })), text: `Typed ${text.length} characters` }));
  },
  async key(tab, { text, repeat = 1 }) {
    if (!text) throw new Error('key needs text, such as "Enter" or "cmd+a".');
    const parsed = parseKeys(text);
    const keys = Array.from({ length: Math.min(Math.max(repeat, 1), 100) }, () => parsed).flat();
    return act(tab, async () => ({ ...(await input(tab, tab.focus?.frameId ?? 0, "keys", { keys })), text: `Pressed ${text}${repeat > 1 ? ` ×${repeat}` : ""}` }));
  },
  async hover(tab, args) {
    const at = await target(tab, args);
    await point(tab, at);
    return act(tab, async () => {
      await input(tab, at.frameId, "mouse", { events: [{ type: "mousemove", x: at.x, y: at.y }] });
      return { text: `Hovering ${at.what}` };
    });
  },
  async scroll_to(tab, args) {
    if (!args.ref) throw new Error("scroll_to needs ref.");
    return `Scrolled to ${(await target(tab, args)).what}`;
  },
  async scroll(tab, { scroll_direction, scroll_amount = 3, ...where }) {
    const step = Math.min(scroll_amount, 50) * 100;
    const [dx, dy] = { up: [0, -step], down: [0, step], left: [-step, 0], right: [step, 0] }[scroll_direction] ?? [];
    if (dx === undefined) throw new Error("scroll_direction must be up, down, left or right.");
    const { width, height } = await page(tab, "size");
    const at = where.coordinate ? await resolvePoint(tab, where.coordinate) : { frameId: where.ref ? frameOf(where.ref) : 0, x: width / 2, y: height / 2 };
    return act(tab, () => page(tab, "scroll", { ref: where.ref, x: at.x, y: at.y, dx, dy }, at.frameId), { settle: 100 });
  },
  async left_click_drag(tab, { start_coordinate, coordinate }) {
    if (!start_coordinate || !coordinate) throw new Error("left_click_drag needs start_coordinate and coordinate.");
    const from = await resolvePoint(tab, start_coordinate);
    const to = await resolvePoint(tab, coordinate);
    if (from.frameId !== to.frameId) throw new Error("Can't drag from one frame to another.");
    return act(tab, async () => {
      if (from.draggable) return page(tab, "dragDrop", { from, to }, from.frameId);
      await page(tab, "clearSelection", {}, from.frameId); // dragging selected text would start a system drag
      const steps = Array.from({ length: 10 }, (_, i) => ({
        type: "mousemove", buttons: 1, x: from.x + ((to.x - from.x) * (i + 1)) / 10, y: from.y + ((to.y - from.y) * (i + 1)) / 10,
      }));
      await input(tab, from.frameId, "mouse", { events: [
        { type: "mousemove", x: from.x, y: from.y }, { type: "mousedown", buttons: 1, x: from.x, y: from.y }, ...steps, { type: "mouseup", buttons: 0, x: to.x, y: to.y },
      ] });
      return { text: "Dragged" };
    });
  },
};

/** Moves the visible cursor. Never waits for its animation. */
async function point(tab, { frameId, x, y }, press = false) {
  if (frameId) return;
  tab.cursor = { x, y };
  await page(tab, "cursor", { x, y, press }).catch(() => {});
}

async function click(tab, { action, modifiers, ...where }) {
  const [button, count] = CLICKS[action];
  const at = await target(tab, where);
  if (at.popup) throw new Error(at.popup);
  tab.focus = { frameId: at.frameId };
  await point(tab, at, true);
  const events = [{ type: "mousemove", x: at.x, y: at.y }];
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    for (const type of ["mousedown", "mouseup"]) {
      events.push({ type, x: at.x, y: at.y, button, clickCount, buttons: type === "mouseup" ? 0 : { left: 1, right: 2, middle: 4 }[button] });
    }
    if (button === "right") events.push({ type: "contextmenu", x: at.x, y: at.y, button, clickCount, buttons: 0 });
  }
  return act(tab, async () => {
    const result = await input(tab, at.frameId, "mouse", { events, modifiers: parseModifiers(modifiers) });
    return { ...result, text: `Clicked ${at.what}${at.covered ? `, but ${at.covered} is on top of it and probably got the click` : ""}` };
  });
}
for (const action of Object.keys(CLICKS)) computer[action] = (tab, args) => click(tab, { ...args, action });

const matcher = pattern => {
  if (!pattern) return () => true;
  try {
    const re = new RegExp(pattern, "i");
    return s => re.test(s);
  } catch {
    return s => s.includes(pattern);
  }
};

const describeTab = async tab => {
  const info = await browser.tabs.get(tab.id);
  return { tabId: tab.id, title: info.title, url: info.url, ...(info.active ? { userIsLookingAtIt: true } : {}), ...(tab.dialog ? { dialog: tab.dialog.text } : {}) };
};

async function openTab(session, url) {
  const [win] = (await browser.windows.getAll({ windowTypes: ["normal"] })).sort((a, b) => b.focused - a.focused);
  const options = url ? { url } : {};
  const created = win
    // Last in the list, so nothing the user is about to click moves
    ? await browser.tabs.create({ ...options, windowId: win.id, active: false, index: Math.max(-1, ...(await browser.tabs.query({ windowId: win.id })).map(t => t.index)) + 1 })
    : (await browser.windows.create({ ...options, focused: false })).tabs[0];
  const tab = own(session, created.id);
  await touch(tab);
  return tab;
}

const toUrl = url => {
  const text = url.trim();
  if (/^(https?:|data:|blob:|about:blank$)/i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw new Error(`Only web pages can be opened, not ${text.split(":")[0]}: addresses.`);
  return (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(text) ? "http://" : "https://") + text;
};

const withFrames = async (tab, op, args, join) => {
  const frames = (await browser.webNavigation.getAllFrames({ tabId: tab.id })).map(f => f.frameId);
  return join(await Promise.all(frames.map(async id => [id, await page(tab, op, args, id).catch(() => null)])));
};

// Tools that work without a tab, then tools that act in one
const sessionTools = {
  async tabs_context_mcp(session, { createIfEmpty }) {
    for (const id of offered) own(session, id), show(owned.get(id), "idle");
    offered = new Set();
    if (createIfEmpty && !session.tabs.size) await openTab(session);
    const tabs = await Promise.all([...session.tabs.values()].map(describeTab));
    return { text: tabs.length ? JSON.stringify(tabs, null, 1) : "You have no tabs yet. Open one with tabs_create_mcp." };
  },
  async tabs_create_mcp(session, { url }) {
    const tab = await openTab(session, url && toUrl(url));
    if (url) await sleep(150), await loaded(tab);
    return { text: `Opened in the background: ${JSON.stringify(await describeTab(tab))}`, tabId: tab.id };
  },
  async end_session(session) {
    release(session);
    return { text: "Released your tabs. They stay open for the user." };
  },
  async status(session) {
    return { text: JSON.stringify({
      extension: VERSION, input: inputLayer ?? (browser.zenhands ? "native (not used yet)" : "basic"), nativeError,
      browser: await browser.runtime.getBrowserInfo(), stopped: session.stopped,
    }) };
  },
};

/** Runs code in the page itself. Sites with a strict policy forbid that; there it runs beside the page and sees only the DOM. */
async function pageEval(tab, text) {
  const code = /\bawait\b/.test(text) ? `(async () => (${text}\n))()` : text;
  const run = source => browser.tabs.executeScript(tab.id, { code: source });
  const [value] = await run(`window.eval(${JSON.stringify(code)})`).catch(e => {
    if (/EvalError|CSP|Content.Security/i.test(e.message)) return run(code);
    throw e;
  });
  return typeof value === "string" ? value : JSON.stringify(value, null, 1) ?? "undefined";
}

const tabTools = {
  async computer(tab, { action, ...args }) {
    if (!Object.hasOwn(computer, action)) throw new Error(`Unknown action "${action}".`);
    const result = await computer[action](tab, args);
    return typeof result === "string" ? { text: result } : result;
  },
  async navigate(tab, { url }) {
    if (!url) throw new Error("navigate needs url.");
    tab.focus = tab.loadError = null;
    const go = { back: () => browser.tabs.goBack(tab.id), forward: () => browser.tabs.goForward(tab.id), reload: () => browser.tabs.reload(tab.id) }[url] ??
      (() => browser.tabs.update(tab.id, { url: toUrl(url) }));
    const text = await act(tab, async () => void (await go()), { settle: 250 });
    if (tab.dialog) return { text };
    if (tab.loadError) throw new Error(`Could not load ${url}: ${tab.loadError}`);
    const info = await browser.tabs.get(tab.id);
    return { text: `${info.status === "complete" ? "Loaded" : "Still loading"} ${info.url} ("${info.title}")` };
  },
  async read_page(tab, { max_chars = 30_000, ...args }) {
    if (args.ref_id) return { text: (await page(tab, "read", args, frameOf(args.ref_id))).text.slice(0, max_chars) };
    const text = await withFrames(tab, "read", args, results => {
      const byFrame = new Map(results.filter(([, r]) => r).map(([id, r]) => [id, r.text]));
      const expand = (id, indent) => (byFrame.get(id) ?? "").split("\n").filter(Boolean).flatMap(line => {
        const frame = /^( *)iframe.* frame=(\d+)$/.exec(line);
        return frame ? [indent + line, expand(Number(frame[2]), `${indent}${frame[1]} `)] : [indent + line];
      }).join("\n");
      return expand(0, "");
    });
    const { title, url } = await browser.tabs.get(tab.id);
    const { width, height } = await page(tab, "size");
    const short = text.length > max_chars
      ? `${text.slice(0, max_chars)}\n[Cut at ${max_chars} of ${text.length} characters. Use find, filter "interactive", or ref_id to read one part.]` : text;
    return { text: `${title}\n${url}\nviewport ${width}x${height}\n\n${short || "(nothing visible on the page)"}` };
  },
  async find(tab, { query }) {
    if (!query) throw new Error("find needs query.");
    return withFrames(tab, "find", { query }, results => {
      const all = results.filter(([, r]) => r);
      const hits = all.flatMap(([, r]) => r.hits).sort((a, b) => b.score - a.score).slice(0, 20);
      const total = all.reduce((n, [, r]) => n + r.total, 0);
      return { text: hits.length ? hits.map(h => h.line).join("\n") + (total > 20 ? `\n[${total - 20} weaker matches left out]` : "") : `Nothing matches "${query}". Try other words, or read_page.` };
    });
  },
  async get_page_text(tab, { max_chars = 50_000 }) {
    const { text } = await page(tab, "text");
    const { title, url } = await browser.tabs.get(tab.id);
    return { text: `${title}\n${url}\n\n${text.slice(0, max_chars)}${text.length > max_chars ? "\n[cut]" : ""}` };
  },
  form_input: async (tab, { ref, value }) => ({ text: await act(tab, () => page(tab, "set", { ref, value }, frameOf(ref))) }),
  async file_upload(tab, { ref, paths }) {
    const frameId = frameOf(ref);
    const { what, multiple } = await page(tab, "tagFile", { ref }, frameId);
    if (paths.length > 1 && !multiple) throw new Error("This input takes one file.");
    return { text: await act(tab, async () => {
      await native("files", tab.id, { frameId, paths });
      return { text: `Attached ${paths.length} file(s) to ${what}` };
    }) };
  },
  async javascript_tool(tab, { text }) {
    let value;
    const note = await act(tab, async () => {
      if ((await layer(tab)) === "native") value = await native("child", tab.id, { op: "js", frameId: 0, args: { code: text } });
      else value = await pageEval(tab, text);
      return {};
    }, { settle: 50 });
    return { text: [(value ?? "undefined").slice(0, 50_000), note].filter(Boolean).join("\n") || '""' };
  },
  async read_console_messages(tab, { pattern, onlyErrors, limit = 100, clear }) {
    if ((await layer(tab)) !== "native") throw new Error("Console messages need the native layer, which this browser does not offer.");
    const frames = (await browser.webNavigation.getAllFrames({ tabId: tab.id })).map(f => f.frameId);
    const all = (await Promise.all(frames.map(frameId => nativeQuietly("child", tab.id, { op: "console", frameId })))).flatMap(m => m ?? []);
    const match = matcher(pattern);
    const found = all.filter(m => m.time > (tab.consoleFrom ?? 0) && (!onlyErrors || m.level === "error") && match(m.text)).sort((a, b) => a.time - b.time);
    if (clear) tab.consoleFrom = Date.now();
    return { text: found.slice(-limit).map(m => `[${m.level}] ${m.text}  (${m.source})`).join("\n") || "No matching console messages." };
  },
  async read_network_requests(tab, { urlPattern, limit = 100, clear }) {
    const match = matcher(urlPattern);
    const found = tab.requests.filter(r => match(r.url));
    if (clear) tab.requests = [];
    return { text: found.slice(-limit).map(r => `${r.outcome} ${r.method} ${r.type} ${r.url.slice(0, 500)}`).join("\n") || "No matching requests since you got this tab." };
  },
  async dialog(tab, { accept, text }) {
    if (!tab.dialog) throw new Error("No dialog is open in this tab.");
    const { type } = tab.dialog;
    await native("dialog", tab.id, { accept: !!accept, text });
    for (let i = 0; i < 20 && tab.dialog; i++) await sleep(50);
    await sleep(150);
    await loaded(tab, 10_000);
    await page(tab, "through", { on: false }).catch(() => {});
    return { text: `${accept ? "Accepted" : "Dismissed"} the ${type} dialog${tab.dialog ? `. ${dialogText(tab.dialog)}` : ""}` };
  },
  async tabs_close_mcp(tab) {
    await browser.tabs.remove(tab.id);
    return { text: `Closed tab ${tab.id}` };
  },
};

const STOPPED = "The user pressed Stop. Leave their browser alone and ask what they want. To let you go on, they right-click your tab (or open the ZenHands button) and choose to continue.";

async function run(session, tool, args = {}) {
  // In a shell, a new session name is all it would take to get around Stop, so there it covers them all
  const stopped = session.stopped || session.shell && [...sessions.values()].some(s => s.shell && s.stopped);
  if (stopped && tool !== "status") throw new Error(STOPPED);
  if (Object.hasOwn(sessionTools, tool)) return sessionTools[tool](session, args);
  if (!Object.hasOwn(tabTools, tool)) throw new Error(`Unknown tool "${tool}".`);

  const { tabId = session.lastTab, ...rest } = args;
  const tab = session.tabs.get(tabId);
  if (!tab) throw new Error(tabId == null ? "You have no tab yet. Open one with tabs_create_mcp." : `Tab ${tabId} is not one of yours. Call tabs_context_mcp to see your tabs.`);
  if (tab.dialog && !["dialog", "tabs_close_mcp"].includes(tool)) throw new Error(dialogText(tab.dialog));

  const { url } = await browser.tabs.get(tab.id);
  if (/^(about:(?!blank)|chrome:|moz-extension:|view-source:|resource:|file:)/.test(url) && !["navigate", "tabs_close_mcp"].includes(tool)) {
    throw new Error(`Your tab shows a page of the browser itself (${url}), which is off limits. Go to a website with navigate.`);
  }

  // These two have to get through even when another action is stuck
  if (tool === "dialog" || tool === "tabs_close_mcp") return tabTools[tool](tab, rest);

  // One action at a time per tab: parallel tool calls must not interleave their clicks
  const previous = tab.queue ?? Promise.resolve();
  const work = previous.catch(() => {}).then(async () => {
    if (session.stopped) throw new Error(STOPPED);
    if (!owned.has(tab.id)) throw new Error(`Tab ${tab.id} was closed.`);
    tab.busy = true;
    try {
      return await within(TOOL_LIMIT, touch(tab).then(() => tabTools[tool](tab, rest)), tool);
    } finally {
      tab.busy = false;
      tab.lastUsed = Date.now();
    }
  });
  tab.queue = work;
  return work;
}

// -------------------------------------------------------------------- bridge to the MCP server and CLI

let port;
let bridged = false; // the bridge program really started
let retry = 1000;

function connect() {
  port = browser.runtime.connectNative("zenhands");
  port.onMessage.addListener(onBridgeMessage);
  const settled = setTimeout(() => (bridged = true), 500);
  port.onDisconnect.addListener(() => {
    clearTimeout(settled);
    bridged = false;
    port = null;
    for (const client of [...clients.keys()]) onBridgeMessage({ client, closed: true });
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 15_000);
  });
}

async function onBridgeMessage({ client, id, hello, closed, tool, args }) {
  retry = 1000;
  if (hello) {
    let session = sessions.get(hello.session);
    if (!session) {
      session = { id: hello.session, stopped: false, tabs: new Map(), persistent: 0, shell: !hello.persistent };
      sessions.set(session.id, session);
    }
    session.name = String(hello.name || "An agent").slice(0, 40);
    if (hello.persistent) session.persistent++;
    clients.set(client, { session, persistent: hello.persistent });
    return;
  }
  const { session, persistent } = clients.get(client) ?? {};
  if (closed) {
    clients.delete(client);
    // An MCP client that hangs up is finished. A CLI call hangs up every time, so its tabs just go idle.
    if (persistent && --session.persistent <= 0) release(session);
    return;
  }
  const from = port; // client numbers start over when the bridge restarts
  let reply;
  try {
    if (!session) throw new Error("Say hello first.");
    if (!sessions.has(session.id)) sessions.set(session.id, session);
    reply = { client, id, result: await run(session, tool, args) };
  } catch (e) {
    reply = { client, id, error: e.message || String(e) };
  }
  if (from === port) port?.postMessage(reply);
}

// -------------------------------------------------------------------- the user's controls

const newest = () => [...sessions.values()].filter(s => !s.stopped && (s.tabs.size || s.persistent)).pop();

/** Everything here comes from the user, through browser UI that pages can't touch. */
async function control(op, { tabId, session: id }) {
  const chosen = id ? sessions.get(id) : owned.get(tabId)?.session;
  if (chosen && (op === "stop" || op === "resume")) setStopped(chosen, op === "stop");
  if (op === "give") {
    const session = newest();
    if (session) await show(own(session, tabId), "idle");
    else offered.add(tabId);
  }
  if (op === "take") {
    offered.delete(tabId);
    const tab = owned.get(tabId);
    if (tab) await show(tab, null), forget(tabId);
  }
  if (op === "look") {
    const { windowId } = await browser.tabs.update(tabId, { active: true });
    await browser.windows.update(windowId, { focused: true });
  }
}

const describeSession = async s => ({
  id: s.id, name: s.name, stopped: s.stopped, working: [...s.tabs.values()].some(t => t.state === "working"),
  tabs: await Promise.all([...s.tabs.keys()].map(async id => {
    const { title, url, favIconUrl } = await browser.tabs.get(id);
    return { id, title: title || url, icon: favIconUrl };
  })),
});

browser.runtime.onMessage.addListener(async ({ op, ...args }, sender) => {
  if (sender.tab && !sender.url.startsWith(browser.runtime.getURL(""))) {
    // From the bar inside a page. A page can trick a click out of the user, so all it may do is stop its own agent.
    const session = owned.get(sender.tab.id)?.session;
    if (op === "stop" && session) setStopped(session, true);
    return undefined;
  }
  await control(op, args);
  return {
    connected: !!port && bridged, mine: owned.has(args.tabId) || offered.has(args.tabId), next: newest()?.name,
    sessions: await Promise.all([...sessions.values()].filter(s => s.tabs.size || s.stopped).map(describeSession)),
  };
});

// Right-click on a tab
const MENU = ["stop", "resume", "take", "give"];
for (const id of MENU) browser.menus.create({ id, title: "ZenHands", contexts: ["tab"], visible: false, icons: { 16: "icon.svg" } });
browser.menus.onShown.addListener(async ({ contexts }, tab) => {
  if (!contexts.includes("tab") || !tab) return;
  const session = owned.get(tab.id)?.session;
  const mine = !!session || offered.has(tab.id);
  const who = session?.name ?? newest()?.name ?? "your agent";
  const items = {
    stop: [session && !session.stopped, `Stop ${who}`], resume: [session?.stopped, `Let ${who} continue`],
    take: [mine, `Take this tab back from ${who}`], give: [!mine && /^https?:/.test(tab.url), `Let ${who} use this tab`],
  };
  await Promise.all(MENU.map(id => browser.menus.update(id, { visible: !!items[id][0], title: items[id][1] })));
  browser.menus.refresh();
});
browser.menus.onClicked.addListener(({ menuItemId }, tab) => control(menuItemId, { tabId: tab.id }));

// Install updates between jobs, not in the middle of one
browser.runtime.onUpdateAvailable.addListener(() => {
  setInterval(() => owned.size || browser.runtime.reload(), 10_000);
});

connect();
