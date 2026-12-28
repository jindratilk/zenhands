/* Starts a real, headless Zen with a throwaway profile and home folder, with ZenHands installed the way setup installs it.
 * Marionette is used only to look at the browser from the user's side. ZenHands itself never touches it. */
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createConnection, createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ZEN = process.env.ZEN_BINARY ?? ["/Applications/Zen.app/Contents/MacOS/zen", "/opt/zen/zen"].find(existsSync);
const mac = process.platform === "darwin";

const freePort = () => new Promise(ok => {
  const s = tcp().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => ok(port));
  });
});

export class Marionette {
  static async connect(port) {
    for (let i = 0; i < 150; i++) {
      const socket = await new Promise(ok => {
        const s = createConnection(port, "127.0.0.1", () => ok(s));
        s.on("error", () => ok(null));
      });
      if (socket) {
        const m = new Marionette(socket);
        await m.send("WebDriver:NewSession", {});
        await m.send("Marionette:SetContext", { value: "chrome" });
        return m;
      }
      await sleep(200);
    }
    throw new Error("Zen did not start");
  }
  constructor(socket) {
    this.socket = socket;
    this.waiting = new Map();
    this.id = 0;
    let buffer = Buffer.alloc(0);
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let colon; (colon = buffer.indexOf(":")) > 0; ) {
        const length = Number(buffer.subarray(0, colon));
        if (buffer.length < colon + 1 + length) return;
        const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length));
        buffer = buffer.subarray(colon + 1 + length);
        if (!Array.isArray(message)) continue; // greeting
        const [, id, error, result] = message;
        const { ok, fail } = this.waiting.get(id);
        error ? fail(new Error(error.message)) : ok(result);
      }
    });
  }
  send(name, params) {
    const id = ++this.id;
    const body = JSON.stringify([0, id, name, params]);
    this.socket.write(`${Buffer.byteLength(body)}:${body}`);
    return new Promise((ok, fail) => this.waiting.set(id, { ok, fail }));
  }
  /** Runs code in the browser window itself. */
  async chrome(script, ...args) {
    return (await this.send("WebDriver:ExecuteScript", { script, args, newSandbox: true })).value;
  }
  async screenshot(file) {
    writeFileSync(file, Buffer.from((await this.send("WebDriver:TakeScreenshot", { full: false })).value, "base64"));
  }
}

export async function startZen({ basic = false, prefs = {} } = {}) {
  if (!ZEN) throw new Error("Set ZEN_BINARY to a Zen executable.");
  const dir = mkdtempSync(join(tmpdir(), "zh-"));
  const profile = join(dir, "profile");
  mkdirSync(profile);
  const env = { ...process.env, HOME: dir, CFFIXED_USER_HOME: dir, ZENHANDS_HOME: join(dir, "zh"), ZENHANDS_SESSION: "test", MOZ_CRASHREPORTER_DISABLE: "1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CODEX_THREAD_ID;

  // The real installer writes the bridge, the manifest and the two settings
  execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { installFiles } from ${JSON.stringify(join(root, "src/setup.mjs"))}; installFiles(${JSON.stringify(profile)});`], { env });
  let xpi = join(dir, "zh/zenhands.xpi");
  if (basic) {
    const { packExtension } = await import("../src/pack.mjs");
    writeFileSync(xpi, packExtension(join(root, "extension"), ({ experiment_apis, ...manifest }) => manifest));
  }
  mkdirSync(join(profile, "extensions"));
  cpSync(xpi, join(profile, "extensions/zenhands@jindratilk.github.io.xpi"));

  const port = await freePort();
  appendFileSync(join(profile, "user.js"), Object.entries({
    "extensions.autoDisableScopes": 0, // stands in for the user clicking "Add"
    "marionette.port": port, "zen.welcome-screen.seen": true, "browser.shell.checkDefaultBrowser": false, "app.update.enabled": false,
    "datareporting.policy.dataSubmissionEnabled": false, "browser.aboutwelcome.enabled": false, "app.normandy.enabled": false,
    "toolkit.telemetry.reportingpolicy.firstRun": false, "browser.startup.homepage": "about:blank", "browser.tabs.warnOnClose": false, ...prefs,
  }).map(([k, v]) => `user_pref("${k}", ${JSON.stringify(v)});\n`).join(""));

  const args = ["--profile", profile, "--no-remote", "--marionette", "--width", "1280", "--height", "860"];
  if (!process.env.HEADED) args.unshift("--headless");
  const zen = spawn(ZEN, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const s of [zen.stdout, zen.stderr]) s.on("data", d => (log = (log + d).slice(-20_000)));
  const stop = async () => {
    const gone = new Promise(ok => zen.once("exit", ok));
    zen.kill();
    await Promise.race([gone, sleep(8000).then(() => zen.kill("SIGKILL"))]);
    // helper processes can still be writing their caches for a moment
    for (let i = 0; !process.env.KEEP && i < 10; i++) {
      try {
        // macOS protects the Documents, Downloads… it creates in every home folder
        if (mac) execFileSync("chmod", ["-N", ...readdirSync(dir).map(f => join(dir, f))]);
        return rmSync(dir, { recursive: true, force: true });
      } catch {
        await sleep(300);
      }
    }
  };

  const cli = (...argv) => new Promise(ok => {
    const p = spawn(process.execPath, [join(root, "bin/zenhands.mjs"), ...argv.map(String)], { env, cwd: dir });
    let out = "", err = "";
    p.stdout.on("data", d => (out += d));
    p.stderr.on("data", d => (err += d));
    p.on("close", code => ok({ code, out: out.trim(), err: err.trim() }));
  });
  try {
    const user = await Marionette.connect(port);
    for (let i = 0; ; i++) {
      if ((await cli("tool", "status")).code === 0) break;
      if (i > 60) throw new Error(`The add-on did not connect.\n${log}\n${mac ? "" : readFileSync(join(profile, "prefs.js"), "utf8")}`);
      await sleep(300);
    }
    return { dir, profile, env, user, cli, stop, log: () => log };
  } catch (e) {
    await stop();
    throw e;
  }
}
