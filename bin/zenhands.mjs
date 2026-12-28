#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client, runTool } from "../src/client.mjs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));

const HELP = `zenhands ${version}: your AI agent's hands in Zen Browser

Setup
  setup                       Install the add-on and bridge (safe to run again)
  doctor                      Check every part of the connection
  uninstall                   Remove everything
  mcp                         Run the MCP server (your agent starts this)

Tabs
  tabs                        List your tabs
  open <url>                  Open a page in a new background tab
  go <url|back|forward|reload>
  close [tab]                 Close a tab
  done                        Finish: remove the marks, leave the tabs open

Look
  read [ref] [--interactive]  Outline of the page, with refs
  find <words>                Find elements
  text                        Readable text of the page
  shot [file.jpg]             Screenshot
  console [--errors] [regex]  Console messages
  network [regex]             Network requests

Act
  click <ref|x,y>             Also: --double, --right, --hover, --mod cmd
  type <text>                 Type into the focused field
  key <keys>                  Enter, Tab, cmd+a …
  fill <ref> <value>          Set a field, dropdown or checkbox
  upload <ref> <file…>        Attach files
  scroll <up|down|left|right> [ticks]
  drag <x,y> <x,y>
  dialog <accept|dismiss> [text]
  js <code>                   Run JavaScript in the page
  tool <name> <json>          Call any MCP tool directly

Options
  --tab <id>                  Tab to use (default: the one you used last)
  --session <name>            Keep several agents apart (or set ZENHANDS_SESSION)
  --profile <folder>          Zen profile, for setup, doctor and uninstall
  --app <name>                Zen app to open the add-on with, for setup`;

const string = { type: "string" }, boolean = { type: "boolean" };
const fail = message => {
  console.error(message);
  process.exit(1);
};

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    allowNegative: false,
    options: { tab: string, session: string, profile: string, app: string, mod: string, interactive: boolean, errors: boolean, double: boolean, right: boolean, hover: boolean, help: { ...boolean, short: "h" }, version: { ...boolean, short: "v" } },
  });
} catch (e) {
  fail(`${e.message}\nPut text that starts with a dash after --, as in: zenhands type -- "-5"`);
}
const { values: o, positionals: [command, ...args] } = parsed;

const need = (value, usage) => value ?? fail(`Usage: zenhands ${usage}`);
const point = text => {
  const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(text);
  return match && [Number(match[1]), Number(match[2])];
};
const where = text => (point(text) ? { coordinate: point(text) } : { ref: text });
const computer = (action, input) => ["computer", { action, ...input }];

const commands = {
  tabs: () => ["tabs_context_mcp"],
  open: ([url]) => ["tabs_create_mcp", { url: need(url, "open <url>") }],
  go: ([url]) => ["navigate", { url: need(url, "go <url|back|forward|reload>") }],
  close: ([tab]) => ["tabs_close_mcp", tab ? { tabId: Number(tab) } : {}],
  done: () => ["end_session"],
  read: ([ref]) => ["read_page", { ...(ref ? { ref_id: ref } : {}), ...(o.interactive ? { filter: "interactive" } : {}) }],
  find: words => ["find", { query: need(words.join(" ") || undefined, "find <words>") }],
  text: () => ["get_page_text"],
  shot: () => computer("screenshot"),
  console: ([pattern]) => ["read_console_messages", { pattern, onlyErrors: !!o.errors }],
  network: ([urlPattern]) => ["read_network_requests", { urlPattern }],
  click: ([to]) => computer(o.hover ? "hover" : o.double ? "double_click" : o.right ? "right_click" : "left_click", { ...where(need(to, "click <ref|x,y>")), ...(o.mod ? { modifiers: o.mod } : {}) }),
  type: words => computer("type", { text: need(words.join(" ") || undefined, "type <text>") }),
  key: keys => computer("key", { text: need(keys.join(" ") || undefined, "key <keys>") }),
  fill: ([ref, ...value]) => ["form_input", { ref: need(ref, "fill <ref> <value>"), value: value.join(" ") }],
  upload: ([ref, ...paths]) => ["file_upload", { ref: need(paths.length ? ref : undefined, "upload <ref> <file…>"), paths }],
  scroll: ([direction, ticks]) => computer("scroll", { scroll_direction: need(direction, "scroll <up|down|left|right> [ticks]"), ...(ticks ? { scroll_amount: Number(ticks) } : {}) }),
  drag: ([from, to]) => computer("left_click_drag", { start_coordinate: point(from ?? ""), coordinate: need(point(to ?? "") ?? undefined, "drag <x,y> <x,y>") }),
  dialog: ([answer, ...text]) => ["dialog", { accept: need({ accept: true, dismiss: false }[answer], "dialog <accept|dismiss> [text]"), ...(text.length ? { text: text.join(" ") } : {}) }],
  js: code => ["javascript_tool", { text: need(code.join(" ") || undefined, "js <code>") }],
  tool: ([name, json = "{}"]) => [need(name, "tool <name> <json>"), JSON.parse(json)],
};

if (o.version) console.log(version);
else if (!command || o.help || command === "help") console.log(HELP);
else if (command === "mcp") (await import("../src/mcp.mjs")).serve(version);
else if (["setup", "doctor", "uninstall"].includes(command)) {
  await (await import("../src/setup.mjs"))[command]({ ...o, version }).catch(e => fail(e.message));
} else if (!Object.hasOwn(commands, command)) fail(`Unknown command "${command}". Run zenhands --help.`);
else {
  const { env } = process;
  // Codex first: people start it from Claude Code, and it then sees both agents' variables
  const [agent, agentSession] = env.CODEX_THREAD_ID ? ["Codex", env.CODEX_THREAD_ID] : env.CLAUDECODE ? ["Claude Code", env.CLAUDE_CODE_SESSION_ID] : [];
  const chosen = o.session ?? env.ZENHANDS_SESSION;
  const session = chosen ?? agentSession ?? "cli";
  const name = env.ZENHANDS_NAME ?? agent ?? chosen ?? "Your agent";
  const client = new Client({ session, name, version });
  try {
    const [tool, input = {}] = commands[command](args);
    if (o.tab) input.tabId ??= Number(o.tab);
    const content = await runTool(client, tool, input);
    const image = content.find(c => c.type === "image");
    if (image) {
      const file = resolve(command === "shot" && args[0] || `zenhands-${Date.now()}.jpg`);
      writeFileSync(file, Buffer.from(image.data, "base64"));
      console.log(file);
    }
    for (const c of content) if (c.type === "text") console.log(c.text);
  } catch (e) {
    fail(e.message);
  } finally {
    client.close();
  }
}
