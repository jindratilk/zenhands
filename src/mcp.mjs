/* MCP server over stdio: newline-delimited JSON-RPC. */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Client, runTool } from "./client.mjs";
import { instructions, tools } from "./tools.mjs";

const LATEST = "2025-11-25";
const NAMES = { "claude-code": "Claude Code", "claude-ai": "Claude", "codex-mcp-client": "Codex", "cursor-vscode": "Cursor", "gemini-cli-mcp-client": "Gemini CLI" };
const pretty = name => NAMES[name] ?? name.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());

export function serve(version) {
  let client;
  const connect = name => (client ??= new Client({ session: randomUUID(), name, persistent: true, version }));

  const methods = {
    initialize({ protocolVersion, clientInfo }) {
      connect(process.env.ZENHANDS_NAME ?? pretty(clientInfo?.title ?? clientInfo?.name ?? "Your agent"));
      return { protocolVersion: protocolVersion ?? LATEST, capabilities: { tools: {} }, serverInfo: { name: "zenhands", title: "ZenHands", version }, instructions };
    },
    ping: () => ({}),
    "tools/list": () => ({ tools }),
    async "tools/call"({ name, arguments: args }) {
      if (!tools.some(t => t.name === name)) return { content: [{ type: "text", text: `Unknown tool "${name}".` }], isError: true };
      try {
        return { content: await runTool(connect("Your agent"), name, args) };
      } catch (e) {
        return { content: e.content ?? [{ type: "text", text: e.message }], isError: true };
      }
    },
  };

  const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

  createInterface({ input: process.stdin }).on("line", async line => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: "Parse error" } });
    }
    const { id, method, params = {} } = message;
    if (id === undefined || !method) return; // notifications need no answer
    if (!Object.hasOwn(methods, method)) return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    try {
      send({ id, result: await methods[method](params) });
    } catch (e) {
      send({ id, error: { code: -32603, message: e.message } });
    }
  }).on("close", () => {
    client?.close();
    process.exit(0);
  });
}
