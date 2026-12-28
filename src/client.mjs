import { createConnection } from "node:net";
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const dataDir = process.env.ZENHANDS_HOME ?? join(homedir(), ".zenhands");

const NOT_CONNECTED = "Can't reach Zen. Make sure Zen is open and the ZenHands add-on is on, then try again. `zenhands doctor` shows what is missing.";

const open = path => new Promise((ok, fail) => {
  const socket = createConnection(path, () => ok(socket));
  socket.once("error", fail);
});

/** Connects to the running Zen. With several open, the one started last wins; ZENHANDS_SOCKET picks another. */
async function findZen() {
  if (process.env.ZENHANDS_SOCKET) return open(process.env.ZENHANDS_SOCKET);
  const dir = join(dataDir, "run");
  let sockets = [];
  try {
    sockets = readdirSync(dir).filter(f => f.endsWith(".sock")).map(f => join(dir, f))
      .map(path => ({ path, time: statSync(path).mtimeMs })).sort((a, b) => b.time - a.time);
  } catch {}
  for (const { path } of sockets) {
    try {
      return await open(path);
    } catch (e) {
      if (e.code === "ECONNREFUSED") unlinkSync(path); // left behind by a crash
    }
  }
  throw new Error(NOT_CONNECTED);
}

export class Client {
  #socket;
  #connecting;
  #waiting = new Map();
  #nextId = 1;

  constructor(hello) {
    this.hello = hello;
  }

  async #connect() {
    const socket = await findZen();
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk;
      if (!chunk.includes("\n")) return;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const { id, result, error } = JSON.parse(line);
        const waiting = this.#waiting.get(id);
        this.#waiting.delete(id);
        if (error) waiting?.fail(new Error(error));
        else waiting?.ok(result);
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      this.#socket = null;
      for (const { fail } of this.#waiting.values()) fail(new Error("Zen closed the connection. It may have quit or reloaded the add-on."));
      this.#waiting.clear();
    });
    socket.write(JSON.stringify({ hello: this.hello }) + "\n");
    this.#socket = socket;
  }

  async call(tool, args = {}, timeout = 90_000) {
    if (!this.#socket) await (this.#connecting ??= this.#connect().finally(() => (this.#connecting = null)));
    const id = this.#nextId++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        fail(new Error(`${tool} took longer than ${timeout / 1000}s.`));
      }, timeout);
      const done = settle => value => (clearTimeout(timer), settle(value));
      this.#waiting.set(id, { ok: done(ok), fail: done(fail) });
      this.#socket.write(JSON.stringify({ id, tool, args }) + "\n");
    });
  }

  restartHost() {
    this.#socket?.write('{"restart":true}\n');
  }

  close() {
    this.#socket?.end();
  }
}

/** Runs a tool and returns MCP content blocks. Handles the parts that belong on this side: batches and local files. */
export async function runTool(client, name, args = {}) {
  if (name === "browser_batch") {
    const content = [];
    for (const [i, step] of (args.actions ?? []).entries()) {
      if (step.name === "browser_batch") throw new Error("A batch can't contain a batch.");
      try {
        content.push({ type: "text", text: `[${i + 1}] ${step.name}` }, ...(await runTool(client, step.name, step.input)));
      } catch (e) {
        content.push({ type: "text", text: `[${i + 1}] ${step.name} failed: ${e.message}\nThe remaining ${args.actions.length - i - 1} action(s) were not run.` });
        throw Object.assign(new Error(e.message), { content });
      }
    }
    return content;
  }

  const { save_to_disk, ...input } = args;
  if (name === "file_upload") {
    if (!input.paths?.length) throw new Error("file_upload needs paths.");
    input.paths = input.paths.map(p => {
      const path = resolve(p.replace(/^~(?=\/)/, homedir()));
      if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`No such file: ${path}`);
      return path;
    });
  }
  const { text, image } = await client.call(name, input);
  const content = [];
  if (image) {
    content.push({ type: "image", ...image });
    if (save_to_disk) {
      const dir = join(dataDir, "screenshots");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `${Date.now()}.jpg`);
      writeFileSync(path, Buffer.from(image.data, "base64"));
      content.push({ type: "text", text: `Saved to ${path}` });
    }
  }
  if (text) content.push({ type: "text", text });
  return content;
}
