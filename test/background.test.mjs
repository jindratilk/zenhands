/* The promise of the project: the agent works in the background, visibly, and never gets in the user's way. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { browser } from "./harness.mjs";

const t = browser();
const { run, js, ref, click } = t;
const userView = () => t.user.chrome(`return { onOwnTab: gBrowser.selectedTab === window.userTab, windows: [...Services.wm.getEnumerator("navigator:browser")].length, popups: [...document.querySelectorAll("menupopup[open], panel[panelopen=true]:not(#feature-callout)")].map(p => p.id || p.className) }`);

test("pages in a background tab keep running as if they were visible", async () => {
  await t.open("/life");
  await sleep(1200);
  assert.equal(await js("state.textContent"), "visible frames=true");
  assert.equal((await userView()).onOwnTab, true);
});

for (const button of ["New tab link", "Open tab", "Open window", "Open later"]) {
  test(`"${button}" does not take over the user's screen, and the agent gets the tab`, async () => {
    await t.open("/popups");
    const seen = await t.user.chrome(`window.zhSwitches = 0; gBrowser.tabContainer.addEventListener("TabSelect", () => window.zhSwitches++); return gBrowser.tabs.length`);
    await click(button);
    await sleep(900);
    const { switches, tabs } = await t.user.chrome("return { switches: window.zhSwitches, tabs: gBrowser.tabs.length }");
    assert.equal(tabs, seen + 1);
    assert.equal(switches, 0, "the user's tab must not change, not even briefly");
    assert.deepEqual(await userView(), { onOwnTab: true, windows: 1, popups: [] });
    assert.match(await run("tabs"), /\/second/);
  });
}

test("the browser's own settings are back to normal afterwards", async () => {
  await sleep(1200);
  assert.deepEqual(await t.user.chrome(`return [Services.prefs.getBoolPref("browser.tabs.loadDivertedInBackground"), Services.prefs.getIntPref("browser.link.open_newwindow.restriction")]`), [false, 2]);
});

for (const view of ["background", "front"]) {
  test(`right click, dropdown and date picker open nothing native, tab in ${view}`, async () => {
    await t.open("/form");
    if (view === "front") await t.user.chrome(`gBrowser.selectedTab = [...gBrowser.tabs].findLast(t => t.linkedBrowser.currentURI.spec.endsWith("/form"))`);
    const opened = await t.user.chrome(`window.zhPopups = []; addEventListener("popupshowing", e => window.zhPopups.push(e.target.id || e.target.localName)); return window.zhPopups`);
    assert.deepEqual(opened, []);
    await run("click", await ref("Email"), "--right");
    await run("fill", await ref("Plan combobox"), "Pro"); // leaves it focused
    await run("key", "space");
    await run("fill", await ref("Date date input"), "2026-03-04");
    await run("key", "space");
    await sleep(400);
    const native = (await t.user.chrome("return window.zhPopups")).filter(id => !/tooltip|callout/.test(id));
    await t.user.chrome("gBrowser.selectedTab = window.userTab");
    assert.deepEqual(native, []);
  });
}

test("dialogs: reported, block other actions, can be answered", async () => {
  await t.open("/dialogs");
  assert.match(await click("Delete"), /confirm dialog is open: "Delete it\?"/);
  assert.match(await t.fails("read"), /Delete it\?/);
  await run("dialog", "accept");
  assert.equal(await js("out.textContent"), "deleted");
  await click("Name");
  await run("dialog", "accept", "Ana");
  assert.equal(await js("out.textContent"), "hi Ana");
  await click("Alert");
  await run("dialog", "dismiss");
  assert.equal(await js("out.textContent"), "seen");
  await click("Arm");
  assert.match(await run("go", t.site.url + "/second"), /beforeunload dialog/);
  await run("dialog", "accept");
  assert.match(await run("read"), /heading "Second"/);
  assert.equal((await userView()).onOwnTab, true);
});

test("the tab is marked in the sidebar and in the page, and the user can stop the agent", async () => {
  const id = await t.open("/mouse");
  const agentTab = `[...gBrowser.tabs].find(t => t.linkedBrowser.currentURI.spec.endsWith("/mouse"))`;
  assert.equal(await t.user.chrome(`return ${agentTab}.getAttribute("zenhands")`), "working");
  // The user goes to the agent's tab and presses the real Stop button
  await t.user.chrome(`gBrowser.selectedTab = ${agentTab}`);
  await sleep(400);
  const pressBarButton = () => t.user.chrome(`return (async () => {
    const actor = gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("ZenHands");
    const { innerWidth: w, innerHeight: h } = JSON.parse(await actor.sendQuery("js", { code: "({ innerWidth, innerHeight })" }));
    for (let x = w / 2 + 170; x > w / 2 + 20; x -= 10) {
      const events = ["mousemove", "mousedown", "mouseup"].map(type => ({ type, x, y: h - 29, buttons: type === "mousedown" ? 1 : 0 }));
      await actor.sendQuery("input", { kind: "mouse", events });
      await new Promise(r => setTimeout(r, 60));
      if (gBrowser.selectedTab.getAttribute("zenhands") !== arguments[0]) return gBrowser.selectedTab.getAttribute("zenhands");
    }
  })()`, "working");
  assert.equal(await pressBarButton(), "stopped");
  assert.match(await t.fails("read", "--tab", id), /pressed Stop/);
  assert.match(await t.fails("open", t.site.url), /pressed Stop/);
  // …and the page can't press "Let it continue" for the agent
  await t.user.chrome(`return gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("ZenHands").sendQuery("js", { code: "document.querySelector('zenhands-overlay').click(); document.elementFromPoint(innerWidth / 2 + 80, innerHeight - 36).click()" })`);
  assert.match(await t.fails("tabs"), /pressed Stop/);
  await t.user.chrome("gBrowser.selectedTab = window.userTab");
});

test("agents are kept apart, and the user's tabs are out of reach", async () => {
  const mine = await run("open", t.site.url, "--session", "one");
  const id = /"tabId":(\d+)/.exec(mine)[1];
  assert.match(await t.fails("read", "--tab", id, "--session", "two"), /not one of yours/);
  assert.match(await run("tabs", "--session", "two"), /no tabs yet/);
  for (const guess of [1, 2, 3]) assert.match(await t.fails("read", "--tab", guess, "--session", "one"), /not one of yours/);
  assert.ok(!(await run("tabs", "--session", "one")).includes("private"));
  await run("done", "--session", "one");
  assert.match(await t.fails("read", "--tab", id, "--session", "one"), /no tab|not one of yours/);
  assert.ok((await t.user.chrome("return gBrowser.tabs.length")) > 1, "done leaves tabs open");
});

test("closing a tab does not move the user", async () => {
  await run("open", t.site.url, "--session", "closer");
  await run("close", "--session", "closer");
  assert.equal((await userView()).onOwnTab, true);
});
