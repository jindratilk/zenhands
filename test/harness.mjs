import assert from "node:assert/strict";
import { after, before } from "node:test";
import { startSite } from "./site.mjs";
import { startZen } from "./zen.mjs";

/** One Zen and one site per test file. Every helper goes through the real command line, bridge and add-on. */
export function browser(options) {
  const t = {};
  before(async () => {
    t.site = await startSite();
    t.zen = await startZen(options);
    t.user = t.zen.user;
    // The user is reading a page of their own
    await t.user.chrome(`gBrowser.selectedTab = window.userTab = gBrowser.addTrustedTab(arguments[0])`, t.site.url + "/second?private");
  }, { timeout: 90_000 });
  after(async () => {
    await t.zen?.stop();
    t.site?.stop();
  });

  t.run = async (...argv) => {
    const { code, out, err } = await t.zen.cli(...argv);
    assert.equal(code, 0, `zenhands ${argv.join(" ")} failed: ${err}`);
    return out;
  };
  t.fails = async (...argv) => {
    const { code, err } = await t.zen.cli(...argv);
    assert.equal(code, 1, `zenhands ${argv.join(" ")} should have failed`);
    return err;
  };
  t.open = async path => Number(/"tabId":(\d+)/.exec(await t.run("open", t.site.url + path))[1]);
  t.ref = async (...words) => /\[(ref_[\d@_]+)\]/.exec(await t.run("find", ...words))?.[1];
  t.js = code => t.run("js", code);
  t.click = async (...words) => t.run("click", await t.ref(...words));
  return t;
}
