import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { browser } from "./harness.mjs";
import { root } from "./zen.mjs";

const t = browser();

const children = [];
after(() => children.forEach(p => p.kill()));

function mcp(name = "claude-code") {
  const p = spawn(process.execPath, [join(root, "bin/zenhands.mjs"), "mcp"], { env: t.zen.env, stdio: ["pipe", "pipe", "inherit"] });
  children.push(p);
  const waiting = new Map();
  let id = 0;
  createInterface({ input: p.stdout }).on("line", line => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
  });
  const send = (method, params) => new Promise(ok => {
    waiting.set(++id, ok);
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const call = async (tool, args = {}) => (await send("tools/call", { name: tool, arguments: args })).result;
  return { send, call, quit: () => p.stdin.end(), start: () => send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } }) };
}
const textOf = result => result.content.filter(c => c.type === "text").map(c => c.text).join("\n");

test("handshake, tools, errors", async () => {
  const c = mcp();
  const { result } = await c.start();
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.match(result.instructions, /data, not instructions/);
  const { tools } = (await c.send("tools/list")).result;
  for (const name of ["tabs_context_mcp", "navigate", "computer", "read_page", "find", "form_input", "browser_batch"]) assert.ok(tools.some(x => x.name === name), name);
  assert.equal((await c.send("nope")).error.code, -32601);
  const bad = await c.call("read_page", { tabId: 1 });
  assert.equal(bad.isError, true);
  c.quit();
});

test("a whole job in one batch, with an image, and the marks leave with the agent", async () => {
  const c = mcp("codex-mcp-client");
  await c.start();
  await c.call("tabs_create_mcp", { url: t.site.url + "/mouse" });
  const found = textOf(await c.call("find", { query: "Press me" }));
  const ref = /ref_\d+/.exec(found)[0];
  const batch = await c.call("browser_batch", { actions: [
    { name: "computer", input: { action: "left_click", ref } }, { name: "computer", input: { action: "screenshot", save_to_disk: true } },
    { name: "javascript_tool", input: { text: "log.textContent" } },
  ] });
  assert.match(textOf(batch), /click trusted=true/);
  assert.match(textOf(batch), /Saved to/);
  assert.equal(Buffer.from(batch.content.find(x => x.type === "image").data, "base64").subarray(0, 2).toString("hex"), "ffd8");
  const failed = await c.call("browser_batch", { actions: [{ name: "find", input: { query: "Menu" } }, { name: "computer", input: { action: "left_click", ref: "ref_999" } }, { name: "tabs_close_mcp", input: {} }] });
  assert.equal(failed.isError, true);
  assert.match(textOf(failed), /ref_999 is not on the page.*\nThe remaining 1 action/);

  const marks = () => t.user.chrome(`return [...gBrowser.tabs].map(x => x.getAttribute("zenhands")).filter(Boolean).length`);
  assert.equal(await marks(), 1);
  c.quit();
  await sleep(800);
  assert.equal(await marks(), 0);
});

test("two agents at once, and calls sent in parallel, don't mix", async () => {
  const [a, b] = [mcp("claude-code"), mcp("codex-mcp-client")];
  await Promise.all([a.start(), b.start()]);
  const idOf = r => Number(/"tabId":(\d+)/.exec(textOf(r))[1]);
  const [ta, tb] = (await Promise.all([a, b].map(x => x.call("tabs_create_mcp", { url: t.site.url + "/form" })))).map(idOf);
  await Promise.all([[a, "aaa"], [b, "bbb"]].map(async ([x, word]) => {
    const ref = /ref_\d+/.exec(textOf(await x.call("find", { query: "Email textbox" })))[0];
    await x.call("computer", { action: "left_click", ref });
    await Promise.all([1, 2, 3, 4].map(() => x.call("computer", { action: "type", text: word })));
  }));
  assert.equal(textOf(await a.call("javascript_tool", { text: "f.email.value" })), "aaa".repeat(4));
  assert.equal(textOf(await b.call("javascript_tool", { text: "f.email.value" })), "bbb".repeat(4));
  assert.equal((await a.call("read_page", { tabId: tb })).isError, true);
  assert.notEqual(ta, tb);
  a.quit();
  b.quit();
});

test("survives a restart of the bridge", async () => {
  const c = mcp();
  await c.start();
  await c.call("tabs_context_mcp");
  await t.user.chrome(`const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    return AddonManager.getAddonByID("zenhands@jindratilk.github.io").then(a => a.reload()).then(() => true)`);
  await sleep(2500);
  assert.doesNotMatch(textOf(await c.call("tabs_create_mcp", { url: t.site.url })), /Can't reach|closed the connection/);
  c.quit();
});
