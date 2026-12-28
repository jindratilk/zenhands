/* Runs in the page's process, only in tabs an agent owns. Sends the same trusted events a mouse and keyboard would. */

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const BUTTONS = { left: 0, middle: 1, right: 2 };
const EDIT_COMMANDS = { a: "cmd_selectAll", c: "cmd_copy", x: "cmd_cut", v: "cmd_paste", z: "cmd_undo" };

export class ZenHandsChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    return this[name](data);
  }

  /** Checked once per browser start. If Zen's engine changes under us, the add-on falls back to plain page events. */
  probe() {
    return typeof this.contentWindow.synthesizeMouseEvent === "function" && !!this.tip && !!this.docShell.chromeEventHandler;
  }

  input({ kind, ...args }) {
    const root = this.docShell.chromeEventHandler;
    // These would open a native menu, picker or system drag on top of whatever the user is doing.
    const blocked = [];
    const block = e => {
      if (e.type === "contextmenu" || e.type === "dragstart") e.preventDefault();
      else e.stopImmediatePropagation();
      if (e.type !== "contextmenu") blocked.push(e.type);
    };
    const events = [["contextmenu", false], ["dragstart", false], ["mozshowdropdown", true], ["MozOpenDateTimePicker", true]];
    for (const [type, capture] of events) root.addEventListener(type, block, { capture, wantUntrusted: false });
    this.guardPickers(blocked);
    try {
      this[kind](args);
    } finally {
      for (const [type, capture] of events) root.removeEventListener(type, block, { capture });
    }
    return { blocked };
  }

  /** Styled upload buttons open a hidden file input from script, sometimes a moment after the click. */
  guardPickers(blocked) {
    const root = this.docShell.chromeEventHandler;
    const opensPicker = el => el?.localName === "input" && ["file", "color"].includes(el.type);
    const onClick = e => {
      if (!opensPicker(e.composedTarget)) return;
      e.preventDefault();
      blocked.push(e.composedTarget.type);
    };
    root.addEventListener("click", onClick, { capture: true, wantUntrusted: true });

    // showPicker() fires no event
    const { prototype } = Cu.waiveXrays(this.contentWindow).HTMLInputElement;
    const { showPicker } = prototype;
    prototype.showPicker = Cu.exportFunction(function () {
      if (opensPicker(this)) blocked.push(this.type);
      else showPicker.call(this);
    }, this.contentWindow);

    setTimeout(() => {
      root.removeEventListener("click", onClick, { capture: true });
      if (!Cu.isDeadWrapper(prototype)) prototype.showPicker = showPicker;
    }, 600);
  }

  mouse({ events, modifiers = [] }) {
    const win = this.contentWindow;
    const utils = win.windowUtils;
    const flags = modifiers.reduce((sum, m) => sum | utils[`MODIFIER_${m.toUpperCase()}`], 0);
    for (const { type, x, y, button = "left", clickCount = 1, buttons } of events) {
      win.synthesizeMouseEvent(
        type, x, y,
        {
          identifier: utils.DEFAULT_MOUSE_POINTER_ID, button: BUTTONS[button], buttons, clickCount: type === "mousemove" ? 0 : clickCount,
          modifiers: flags, inputSource: win.MouseEvent.MOZ_SOURCE_MOUSE,
        },
        { isDOMEventSynthesized: true, isWidgetEventSynthesized: false, isAsyncEnabled: false }
      );
    }
  }

  get tip() {
    this._tip ??= Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!this._tip.beginInputTransactionForTests(this.contentWindow)) throw new Error("Could not start a keyboard session.");
    return this._tip;
  }

  press(key, modifiers = []) {
    const { tip } = this;
    const { KeyboardEvent } = this.contentWindow;
    const held = modifiers.map(m => new KeyboardEvent("", { key: m, code: tip.computeCodeValueOfNonPrintableKey(m, 0) }));
    held.forEach(e => tip.keydown(e));
    let event, flags = 0;
    if (key.length > 1) {
      event = new KeyboardEvent("", { key, code: tip.computeCodeValueOfNonPrintableKey(key, 0) });
      flags = tip.KEY_NON_PRINTABLE_KEY;
    } else {
      event = new KeyboardEvent("", {
        key,
        code: tip.guessCodeValueOfPrintableKeyInUSEnglishKeyboardLayout(key, 0),
        keyCode: tip.guessKeyCodeValueOfPrintableKeyInUSEnglishKeyboardLayout(key, 0),
      });
    }
    const consumed = tip.keydown(event, flags) & tip.KEYDOWN_IS_CONSUMED;
    tip.keyup(event, flags);
    held.reverse().forEach(e => tip.keyup(e));

    // Editing shortcuts are bound in the browser window, so the page's process has to run them itself.
    if (!consumed && (modifiers.includes("Meta") || modifiers.includes("Control"))) {
      const command = key.toLowerCase() === "z" && modifiers.includes("Shift") ? "cmd_redo" : EDIT_COMMANDS[key.toLowerCase()];
      if (command && this.docShell.isCommandEnabled(command)) this.docShell.doCommand(command);
    }
  }

  keys({ keys }) {
    for (const { key, modifiers } of keys) this.press(key, modifiers);
  }

  text({ text }) {
    for (const char of text.replace(/\r\n?/g, "\n")) this.press({ "\n": "Enter", "\t": "Tab" }[char] ?? char);
  }

  // Runs like the devtools console: in the page, but not blocked by the site's Content-Security-Policy.
  async js({ code }) {
    this.guardPickers([]);
    const win = this.contentWindow;
    const sandbox = new Cu.Sandbox(win, { sandboxPrototype: win, wantXrays: false, sameZoneAs: win });
    // Only code that never started may be tried again in another form, or its effects would happen twice
    sandbox.__ran = false;
    const run = source => Cu.evalInSandbox(source, sandbox, "latest", "zenhands", 1);
    const isSyntaxError = e => e?.name === "SyntaxError" && !sandbox.__ran;
    let value;
    try {
      value = run(`__ran = true; void 0; ${code}`);
    } catch (e) {
      if (!isSyntaxError(e)) throw new Error(String(e));
      try {
        value = run(`__ran = true; void 0; (async () => (${code}\n))()`);
      } catch (e2) {
        if (!isSyntaxError(e2)) throw new Error(String(e2));
        try {
          value = run(`__ran = true; void 0; (async () => {${code}\n})()`);
        } catch (e3) {
          throw new Error(String(e3));
        }
      }
    }
    sandbox.__value = value;
    const { ok, text } = JSON.parse(await run(`(async () => {
      try {
        const v = await __value;
        const text = v === undefined ? "undefined" : typeof v === "function" || typeof v === "symbol" || typeof v === "bigint" ? String(v)
          : v instanceof Element ? v.outerHTML.slice(0, 2000) : typeof v === "string" ? v : JSON.stringify(v, null, 1) ?? String(v);
        return JSON.stringify({ ok: true, text });
      } catch (e) { return JSON.stringify({ ok: false, text: String(e) }); }
    })()`));
    if (!ok) throw new Error(text);
    return text;
  }

  console() {
    const id = this.manager.innerWindowId;
    const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
    const show = arg => {
      try {
        return typeof arg === "string" ? arg : typeof arg === "object" && arg !== null
          ? JSON.stringify(Cu.waiveXrays(arg)) ?? String(arg) : String(arg);
      } catch {
        return "[object]";
      }
    };
    const logs = storage.getEvents(id).map(e => ({
      level: e.level, time: e.timeStamp / (e.timeStamp > 1e14 ? 1000 : 1),
      text: [...(e.arguments ?? [])].map(show).join(" "), source: `${e.filename}:${e.lineNumber}`,
    }));
    const errors = Services.console.getMessageArray()
      .filter(m => m instanceof Ci.nsIScriptError && m.innerWindowID === id)
      .map(m => ({
        level: m.flags & Ci.nsIScriptError.warningFlag ? "warn" : "error", time: m.timeStamp,
        text: m.errorMessage, source: `${m.sourceName}:${m.lineNumber}`,
      }));
    return [...logs, ...errors].sort((a, b) => a.time - b.time);
  }

  files({ files }) {
    const find = root => {
      for (const el of root.querySelectorAll("*")) {
        if (el.hasAttribute("data-zenhands-target")) return el;
        const inner = el.openOrClosedShadowRoot && find(el.openOrClosedShadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const input = find(this.document);
    if (!input) throw new Error("The file input is gone.");
    input.removeAttribute("data-zenhands-target");
    input.mozSetFileArray(input.multiple ? files : files.slice(0, 1));
    const { Event } = this.contentWindow;
    for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
  }
}
