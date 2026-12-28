/* What an agent must not be able to do, and what must not get stuck. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { browser } from "./harness.mjs";

const t = browser();
const { run, js, ref, click } = t;

test("an address can't lead into the add-on or the browser's own pages", async () => {
  for (const url of ["data/../popup.html", "blob/../popup.html", "httpfoo.invalid"]) {
    await t.zen.cli("open", url);
    assert.doesNotMatch(await run("tabs"), /moz-extension/);
  }
  for (const url of ["about:config", "chrome://browser/content/browser.xhtml", "moz-extension://x/popup.html", "javascript:alert(1)"]) assert.match(await t.fails("open", url), /Only web pages/);
});

test("no rights in a browser page, even if the user opens one in the agent's tab", async () => {
  await t.open("/mouse");
  await t.user.chrome(`const b = [...gBrowser.tabs].find(t => t.linkedBrowser.currentURI.spec.endsWith("/mouse")).linkedBrowser;
    b.fixupAndLoadURIString("about:config", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() })`);
  await sleep(700);
  for (const attempt of [["js", "gBrowser.tabs.length"], ["read"], ["shot"]]) assert.match(await t.fails(...attempt), /off limits/);
  await run("close");
});

test("a script that never ends doesn't lock the tab, and the user's settings come back", async () => {
  await t.open("/");
  const stuck = t.zen.cli("js", "await new Promise(() => {})");
  await sleep(500);
  await run("close");
  await stuck; // comes back now, not after a minute and a half
  await sleep(1300);
  assert.equal(await t.user.chrome(`return Services.prefs.getBoolPref("browser.tabs.loadDivertedInBackground")`), false);
});

test("a dialog from a scroll handler can be answered", async () => {
  await t.open("/tricky");
  assert.match(await run("tool", "computer", JSON.stringify({ action: "scroll", scroll_direction: "down", ref: await ref("wheel area") })), /confirm dialog is open/);
  await run("dialog", "accept");
  assert.match(await js("log.textContent"), /true;/);
});

test("the user can answer a dialog too, and the bar comes back", async () => {
  await t.open("/dialogs");
  await click("Delete");
  await t.user.chrome(`gBrowser.selectedTab = [...gBrowser.tabs].findLast(t => t.hasAttribute("zenhands"))`);
  await sleep(300);
  await t.user.chrome(`gBrowser.getTabDialogBox(gBrowser.selectedBrowser).getContentDialogManager()._dialogs[0]._frame.contentWindow.Dialog.ui.button0.click()`);
  await sleep(400);
  assert.equal(await js("out.textContent"), "deleted");
  await t.user.chrome("gBrowser.selectedTab = window.userTab");
});

test("code with a side effect never runs twice", async () => {
  await t.open("/");
  await t.fails("js", "window.n = (window.n || 0) + 1; JSON.parse('{')");
  await t.fails("js", "window.n = (window.n || 0) + 1; document.querySelector('!')");
  assert.equal(await js("window.n"), "2");
  assert.equal(await js("var gone = document.querySelector('#nope')"), "undefined");
});

test("a styled upload button opens no file picker", async () => {
  // Stands in for the system's file dialog and counts how often it would have opened
  await t.user.chrome(`window.pickers = 0;
    const picker = { QueryInterface: ChromeUtils.generateQI(["nsIFilePicker"]), init() {}, appendFilters() {}, appendFilter() {}, appendRawFilter() {}, open(done) { window.pickers++; done.done(1) } };
    const factory = { createInstance: iid => picker.QueryInterface(iid), QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) };
    Components.manager.QueryInterface(Ci.nsIComponentRegistrar).registerFactory(Services.uuid.generateUUID(), "", "@mozilla.org/filepicker;1", factory)`);
  await t.open("/tricky");
  assert.match(await click("Upload"), /file or color picker was kept closed/);
  await click("Upload later");
  await sleep(500);
  assert.equal(await js("log.textContent.match(/;/g).length"), "2", "both buttons did press the hidden input");
  assert.match(await click("Pick now"), /file or color picker was kept closed/);
  await js("up.click()");
  await sleep(300);
  assert.equal(await t.user.chrome("return window.pickers"), 0);
});

test("a click that closes its own tab is a success", async () => {
  await t.open("/popups");
  await click("Open tab");
  await run("go", t.site.url + "/tricky");
  assert.match(await click("Close me"), /tab closed itself/);
});

test("the user's own clicks work as always while an agent acts: links open in front, Cmd-click in the background", async () => {
  await t.user.chrome(`window.userTab.linkedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() })`, t.site.url + "/tricky");
  await t.open("/mouse");
  const button = await ref("Press me");
  const { user } = t;
  for (const [link, accel, expected] of [["User link", false, "/second"], ["Safe link", false, "/second"], ["User link", true, "/tricky"]]) {
    await user.send("Marionette:SetContext", { value: "content" });
    for (const handle of await user.send("WebDriver:GetWindowHandles", {})) {
      await user.send("WebDriver:SwitchToWindow", { handle, focus: false });
      if ((await user.send("WebDriver:GetCurrentURL", {})).value.endsWith("/tricky")) break;
    }
    const { value: element } = await user.send("WebDriver:FindElement", { using: "link text", value: link });
    await run("click", button); // the agent acts, and right after it the user clicks
    const Accel = process.platform === "darwin" ? "\uE03D" : "\uE009";
    const pause = { type: "pause" };
    await user.send("WebDriver:PerformActions", { actions: [
      { type: "key", id: "k", actions: accel ? [{ type: "keyDown", value: Accel }, pause, pause, { type: "keyUp", value: Accel }] : [pause] },
      { type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", origin: element, x: 0, y: 0 }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] },
    ] });
    await user.send("Marionette:SetContext", { value: "chrome" });
    const quiet = await user.chrome(`return Services.prefs.getBoolPref("browser.tabs.loadDivertedInBackground")`);
    await sleep(500);
    const url = await user.chrome(`const url = gBrowser.selectedBrowser.currentURI.pathQueryRef; gBrowser.selectedTab = window.userTab; return url`);
    assert.deepEqual({ quiet, url }, { quiet: true, url: expected }, `${link}, accel ${accel}`);
  }
});

test("agent tabs go to the end of the list and say who has them, in Zen's own style", async () => {
  await t.open("/mouse");
  const last = () => t.user.chrome(`const x = gBrowser.tabs[gBrowser.tabs.length - 1]; return { path: x.linkedBrowser.currentURI.pathQueryRef, text: x.querySelector(".zen-tab-sublabel").textContent, state: x.getAttribute("zenhands") }`);
  assert.deepEqual(await last(), { path: "/mouse", text: "test · working", state: "working" });
  await run("done");
  await sleep(300);
  const { state, text } = await last();
  assert.equal(state, null);
  assert.doesNotMatch(text, /test/);
});

test("Stop from the popup holds until the user lets the agent go on", async () => {
  await t.open("/mouse");
  await t.user.chrome(`const p = WebExtensionPolicy.getByID("zenhands@jindratilk.github.io");
    gBrowser.selectedTab = window.popupTab = gBrowser.addTab(p.getURL("popup.html"), { triggeringPrincipal: p.extension.principal })`);
  await sleep(700);
  const press = async () => {
    await t.user.send("Marionette:SetContext", { value: "content" });
    for (const handle of await t.user.send("WebDriver:GetWindowHandles", {})) {
      await t.user.send("WebDriver:SwitchToWindow", { handle, focus: false });
      if ((await t.user.send("WebDriver:GetCurrentURL", {})).value.endsWith("popup.html")) break;
    }
    const text = (await t.user.send("WebDriver:ExecuteScript", { script: "const b = document.querySelector('.act'); const text = b.textContent; b.click(); return text", args: [] })).value;
    await t.user.send("Marionette:SetContext", { value: "chrome" });
    await sleep(300);
    return text;
  };
  assert.equal(await press(), "Stop");
  assert.match(await t.fails("read"), /pressed Stop/);
  assert.match(await t.fails("done"), /pressed Stop/);
  assert.match(await t.fails("open", t.site.url, "--session", "another-name"), /pressed Stop/);
  assert.match(await t.fails("open", t.site.url), /pressed Stop/);
  assert.equal(await press(), "Continue");
  await run("read");
});

test("links from other apps and links in a second window open in front while an agent acts", async () => {
  const { user } = t;
  await t.open("/mouse");
  const button = await ref("Press me");
  await run("click", button);
  const external = await user.chrome(`browserDOMWindow.openURI(Services.io.newURI(arguments[0]), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, Services.scriptSecurityManager.createNullPrincipal({}));
    return new Promise(r => setTimeout(r, 500)).then(() => { const url = gBrowser.selectedBrowser.currentURI.pathQueryRef; gBrowser.selectedTab = window.userTab; return url })`, t.site.url + "/second?external");
  assert.equal(external, "/second?external");

  await user.chrome(`const url = arguments[0]; const w = OpenBrowserWindow(); return new Promise(r => w.addEventListener("load", () => setTimeout(() => {
    w.gBrowser.selectedTab = w.gBrowser.addTrustedTab(url); window.second = w; setTimeout(r, 900) }, 900), { once: true })).then(() => true)`, t.site.url + "/tricky?second");
  await user.send("Marionette:SetContext", { value: "content" });
  for (const handle of await user.send("WebDriver:GetWindowHandles", {})) {
    await user.send("WebDriver:SwitchToWindow", { handle, focus: false });
    if ((await user.send("WebDriver:GetCurrentURL", {})).value.endsWith("?second")) break;
  }
  const { value: link } = await user.send("WebDriver:FindElement", { using: "link text", value: "User link" });
  await run("click", button);
  await user.send("WebDriver:ElementClick", { id: Object.values(link)[0] });
  await user.send("Marionette:SetContext", { value: "chrome" });
  await sleep(500);
  const front = await user.chrome(`return gBrowser.selectedBrowser.currentURI.pathQueryRef`); // Marionette now looks from the second window
  assert.equal(front, "/second");
});
