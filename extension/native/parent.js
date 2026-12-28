/* Runs in Zen's parent process. Gives background.js what the public API can't: real input events in background
 * tabs, native dialogs, the console buffer, local file uploads and a mark on the tab in the sidebar. */
"use strict";

const ACTOR = "ZenHands";
// While the agent acts in a background tab, pages it makes open a tab must not pull the user over to it. These are
// set on the default branch only: never written to disk, and a user's own setting still wins.
const QUIET_PREFS = { "browser.tabs.loadDivertedInBackground": true };
const QUIET_INT_PREFS = { "browser.link.open_newwindow.restriction": 0 };

// Calm on purpose: a small dot on the icon and the agent's name in Zen's own subtitle style. No colored tab, nothing that spins.
const TAB_CSS = `
.tabbrowser-tab[zenhands] .tab-icon-stack::after {
  content: ""; grid-area: 1 / 1; place-self: end; z-index: 9; pointer-events: none;
  width: 7px; height: 7px; margin: 0 calc(var(--tab-icon-end-margin, 5px) - 3px) -2px 0; border-radius: 50%;
  background: #f76f53; box-shadow: 0 0 0 1.5px var(--zen-primary-color-surface, Canvas);
  transition: opacity 300ms ease, background-color 300ms ease;
}
.tabbrowser-tab[zenhands="idle"] .tab-icon-stack::after { opacity: .55; }
.tabbrowser-tab[zenhands="stopped"] .tab-icon-stack::after { background: #a09b97; }
@media (prefers-reduced-motion: no-preference) {
  .tabbrowser-tab[zenhands="working"] .tab-icon-stack::after { animation: zenhands-breathe 1.6s ease-in-out infinite alternate; }
}
@keyframes zenhands-breathe { to { opacity: .4; } }
`;

// Zen jumps to a tab that asks "Leave this page?". In an agent's background tab, the agent answers that.
const stayPut = event => {
  const tab = event.originalTarget.ownerDocument?.defaultView.gBrowser?.getTabForBrowser(event.originalTarget);
  if (tab && !tab.selected && tab.hasAttribute("zenhands")) event.stopImmediatePropagation();
};

this.zenhands = class extends ExtensionAPI {
  onStartup() {
    const { extension } = this;
    this.host = "zenhands-" + Date.now().toString(36);
    this.res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
    this.res.setSubstitution(this.host, Services.io.newURI("native/", null, extension.rootURI));
    ChromeUtils.registerWindowActor(ACTOR, {
      allFrames: true,
      // True because there is no parent-side message handler: a hostile page process can only answer what we ask it.
      safeForUntrustedWebProcess: true,
      child: { esModuleURI: `resource://${this.host}/ZenHandsChild.sys.mjs` },
    });

    this.sheet = "data:text/css," + encodeURIComponent(TAB_CSS);
    this.subtitles = new WeakMap(); // tab -> the subtitle it had before
    this.windows = new Set(); // browser windows with our stylesheet
    this.dialogs = new Map(); // browser element -> dialog window
    this.listeners = new Set();
    this.quiet = false;
    Services.obs.addObserver(this, "common-dialog-loaded");
  }

  onShutdown(isAppShutdown) {
    if (isAppShutdown) return;
    Services.obs.removeObserver(this, "common-dialog-loaded");
    ChromeUtils.unregisterWindowActor(ACTOR);
    this.res.setSubstitution(this.host, null);
    if (this.quiet) this.setQuiet(false);
    for (const win of this.windows) {
      for (const tab of win.gBrowser.tabs) this.mark(tab, null);
      win.windowUtils.removeSheetUsingURIString(this.sheet, win.windowUtils.AUTHOR_SHEET);
      win.windowRoot.removeEventListener("DOMWillOpenModalDialog", stayPut, true);
      win.gBrowser.tabContainer.removeEventListener("TabOpen", this, true);
    }
  }

  prepare(win) {
    this.windows.add(win);
    win.addEventListener("unload", () => this.windows.delete(win), { once: true });
    win.windowUtils.loadSheetUsingURIString(this.sheet, win.windowUtils.AUTHOR_SHEET);
    win.windowRoot.addEventListener("DOMWillOpenModalDialog", stayPut, true);
    win.gBrowser.tabContainer.addEventListener("TabOpen", this, true);
  }

  // The quiet settings are browser-wide, so a link the user clicks meanwhile would open in the background too. Put that right.
  handleEvent({ target: tab, detail }) {
    // Only tabs that were meant to open in front come through BrowserDOMWindow. Cmd-click takes another way.
    if (!this.quiet || !/BrowserDOMWindow/.test(new Error().stack)) return;
    const { gBrowser } = tab.ownerDocument.defaultView;
    const { opener, crossGroupOpener } = tab.linkedBrowser.browsingContext ?? {};
    const from = (opener ?? crossGroupOpener)?.top.embedderElement;
    const clicked = from === gBrowser.selectedBrowser && !gBrowser.selectedTab.hasAttribute("zenhands");
    if (!clicked && !detail.fromExternal) return; // external: a link from another app
    Services.tm.dispatchToMainThread(() => {
      if (tab.isConnected) gBrowser.selectedTab = tab;
    });
  }

  mark(tab, state, name) {
    const label = tab.querySelector(".zen-tab-sublabel");
    const { l10n } = tab.ownerDocument;
    if (state) {
      tab.setAttribute("zenhands", state);
      if (!label) return;
      // Zen uses the same line for its own notes, such as the port of a local site. Keep it to put back.
      if (!this.subtitles.has(tab)) this.subtitles.set(tab, { shown: tab.getAttribute("zen-show-sublabel"), args: l10n.getAttributes(label).args });
      const text = state === "idle" ? name : `${name} · ${state}`;
      tab.setAttribute("zen-show-sublabel", text);
      l10n.setArgs(label, { tabSubtitle: text });
    } else if (tab.hasAttribute("zenhands")) {
      tab.removeAttribute("zenhands");
      const before = this.subtitles.get(tab);
      if (!before) return;
      this.subtitles.delete(tab);
      if (before.shown === null) tab.removeAttribute("zen-show-sublabel");
      else tab.setAttribute("zen-show-sublabel", before.shown);
      l10n.setArgs(label, before.args);
    }
  }

  observe(dialogWindow) {
    const args = dialogWindow.Dialog?.args;
    const browser = args?.owningBrowsingContext?.top?.embedderElement;
    if (!browser) return;
    const tab = browser.ownerDocument.defaultView.gBrowser?.getTabForBrowser(browser);
    if (!tab) return;
    this.dialogs.set(browser, dialogWindow);
    const id = this.extension.tabManager.getWrapper(tab).id;
    const info = {
      type: args.inPermitUnload ? "beforeunload" : args.promptType,
      text: args.text || args.title || "",
    };
    for (const fire of this.listeners) fire.async(id, info);
    dialogWindow.addEventListener("unload", () => {
      this.dialogs.delete(browser);
      for (const fire of this.listeners) fire.async(id, null);
    }, { once: true });
  }

  setQuiet(on) {
    this.quiet = on;
    // The settings reach every window, so every window needs the correction in handleEvent
    if (on) for (const win of Services.wm.getEnumerator("navigator:browser")) if (!this.windows.has(win)) this.prepare(win);
    const defaults = Services.prefs.getDefaultBranch("");
    this.saved ??= {};
    for (const [prefs, type] of [[QUIET_PREFS, "BoolPref"], [QUIET_INT_PREFS, "IntPref"]]) {
      for (const [name, value] of Object.entries(prefs)) {
        if (on) this.saved[name] = defaults[`get${type}`](name);
        defaults[`set${type}`](name, on ? value : this.saved[name]);
      }
    }
  }

  getAPI(context) {
    const get = tabId => {
      const { nativeTab, browser } = context.extension.tabManager.get(tabId);
      return { tab: nativeTab, browser, win: nativeTab.ownerDocument.defaultView };
    };
    const child = (browser, frameId, op, args) => {
      const top = browser.browsingContext;
      const bc = frameId ? top.getAllBrowsingContextsInSubtree().find(b => b.id === frameId) : top;
      if (!bc) throw new ExtensionUtils.ExtensionError("That frame is gone.");
      // Never run anything in a page with more rights than the web has: browser pages, and this add-on's own.
      const principal = bc.currentWindowGlobal.documentPrincipal;
      if (!principal.isNullPrincipal && !principal.schemeIs("https") && !principal.schemeIs("http")) {
        throw new ExtensionUtils.ExtensionError("Agents can only work on web pages.");
      }
      return bc.currentWindowGlobal.getActor(ACTOR).sendQuery(op, args);
    };

    const ops = {
      ping: () => true,

      // Handled in the page's own process
      child: (tabId, { op, frameId, args }) => child(get(tabId).browser, frameId, op, args),

      quiet: (tabId, on) => on === this.quiet || this.setQuiet(on),

      async files(tabId, { frameId, paths }) {
        const { browser, win } = get(tabId);
        const files = await Promise.all(paths.map(p => win.File.createFromFileName(p)));
        return child(browser, frameId, "files", { files });
      },

      // Without this, a background tab gets no animation frames and reports itself hidden, so pages stall.
      active(tabId, on) {
        const { tab, browser } = get(tabId);
        if (on || (!tab.selected && !tab.splitView)) browser.docShellIsActive = !!on;
      },

      mark(tabId, { state, name }) {
        const { tab, win } = get(tabId);
        if (!this.windows.has(win)) this.prepare(win);
        this.mark(tab, state, name);
      },

      dialog(tabId, { accept, text }) {
        const dialog = this.dialogs.get(get(tabId).browser)?.Dialog;
        if (!dialog) throw new ExtensionUtils.ExtensionError("No dialog is open in this tab.");
        if (text != null && dialog.ui.loginTextbox) dialog.ui.loginTextbox.value = text;
        const noCancel = dialog.args.promptType === "alert";
        dialog.ui[accept || noCancel ? "button0" : "button1"].click();
      },
    };

    return {
      zenhands: {
        call: async (op, tabId, args) => {
          try {
            return await ops[op].call(this, tabId, args);
          } catch (e) {
            // Plain Errors reach extensions as "An unexpected error occurred"
            throw new ExtensionUtils.ExtensionError(e?.message || String(e));
          }
        },
        onDialog: new ExtensionCommon.EventManager({
          context,
          name: "zenhands.onDialog",
          register: fire => {
            this.listeners.add(fire);
            return () => this.listeners.delete(fire);
          },
        }).api(),
      },
    };
  }
};
