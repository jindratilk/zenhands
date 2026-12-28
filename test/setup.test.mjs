import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { root } from "./zen.mjs";

test("setup keeps the user's own settings, runs twice cleanly, and uninstall undoes it", () => {
  const home = mkdtempSync(join(tmpdir(), "zhs-"));
  const profile = join(home, "p");
  mkdirSync(profile);
  const mine = 'user_pref("my.pref", 1);\n';
  writeFileSync(join(profile, "user.js"), mine);
  const env = { ...process.env, HOME: home, ZENHANDS_HOME: join(home, "data") };
  const call = code => execFileSync(process.execPath, ["--input-type=module", "-e", `import * as s from ${JSON.stringify(join(root, "src/setup.mjs"))}; ${code}`], { env });
  call(`s.installFiles(${JSON.stringify(profile)}); s.installFiles(${JSON.stringify(profile)})`);
  const userJs = readFileSync(join(profile, "user.js"), "utf8");
  assert.ok(userJs.startsWith(mine));
  assert.equal(userJs.match(/xpinstall.signatures.required/g).length, 1);
  assert.equal(statSync(join(home, "data")).mode & 0o777, 0o700);
  const manifest = JSON.parse(readFileSync(join(home, process.platform === "darwin" ? "Library/Application Support/Mozilla/NativeMessagingHosts" : ".mozilla/native-messaging-hosts", "zenhands.json")));
  assert.deepEqual(manifest.allowed_extensions, ["zenhands@jindratilk.github.io"]);
  execFileSync("sh", ["-n", manifest.path]);
  rmSync(home, { recursive: true, force: true });
});

test("versions agree everywhere", () => {
  const read = file => JSON.parse(readFileSync(join(root, file)));
  const { version } = read("package.json");
  assert.equal(read("extension/manifest.json").version, version);
  assert.equal(read(".claude-plugin/plugin.json").version, version);
});

test("a shell command says which agent runs it", async () => {
  const socket = join(mkdtempSync(join(tmpdir(), "zhs-")), "s");
  const server = createServer().listen(socket);
  await once(server, "listening");
  const { CLAUDECODE, CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID, ZENHANDS_NAME, ZENHANDS_SESSION, ...clean } = process.env;
  for (const [env, name, session] of [
    [{ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "c1" }, "Claude Code", "c1"], [{ CODEX_THREAD_ID: "x1" }, "Codex", "x1"],
    [{ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "c1", CODEX_THREAD_ID: "x1" }, "Codex", "x1"], [{}, "Your agent", "cli"],
    [{ CODEX_THREAD_ID: "x1", ZENHANDS_NAME: "Shopper", ZENHANDS_SESSION: "s1" }, "Shopper", "s1"],
  ]) {
    const child = execFile(process.execPath, [join(root, "bin/zenhands.mjs"), "tabs"], { env: { ...clean, ...env, ZENHANDS_SOCKET: socket } }, () => {});
    const [connection] = await once(server, "connection");
    const [data] = await once(connection, "data");
    const { hello } = JSON.parse(String(data).split("\n")[0]);
    assert.deepEqual([hello.name, hello.session], [name, session]);
    connection.destroy();
    child.kill();
  }
  server.close();
});
