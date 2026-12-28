import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, dataDir } from "./client.mjs";
import { packExtension } from "./pack.mjs";

const mac = process.platform === "darwin";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADDON_ID = JSON.parse(readFileSync(join(root, "extension/manifest.json"))).browser_specific_settings.gecko.id;
const nativeManifest = mac
  ? join(homedir(), "Library/Application Support/Mozilla/NativeMessagingHosts/zenhands.json")
  : join(homedir(), ".mozilla/native-messaging-hosts/zenhands.json");
const PREFS = ["xpinstall.signatures.required", "extensions.experiments.enabled"];
const VALUES = [false, true];
const MARK = "// Added by ZenHands. Run `zenhands uninstall` to remove.";

const zenRoots = mac ? [join(homedir(), "Library/Application Support/zen")] : [join(homedir(), ".zen"), join(homedir(), ".config/zen")];

function findProfile(option) {
  if (option) {
    if (!existsSync(option)) throw new Error(`No such profile folder: ${option}`);
    return option;
  }
  for (const dir of zenRoots) {
    let ini;
    try {
      ini = readFileSync(join(dir, "profiles.ini"), "utf8");
    } catch {
      continue;
    }
    const sections = ini.split(/^\[/m).slice(1).map(text => ({
      name: text.slice(0, text.indexOf("]")), ...Object.fromEntries([...text.matchAll(/^(\w+)=(.*)$/gm)].map(m => [m[1], m[2].trim()])),
    }));
    // [Install…] names the profile this Zen really uses; Default=1 is the older way
    const path = sections.find(s => s.name.startsWith("Install") && s.Default)?.Default ?? (sections.find(s => s.Default === "1") ?? sections.find(s => s.Path))?.Path;
    if (path) return isAbsolute(path) ? path : join(dir, path);
  }
  if (existsSync(join(homedir(), ".var/app/app.zen_browser.zen"))) {
    throw new Error("This is the Flatpak version of Zen. Its sandbox stops add-ons from starting local programs, so ZenHands needs the version from zen-browser.app.");
  }
  throw new Error("Found no Zen profile. Open Zen once, or pass --profile <folder> (see about:profiles in Zen).");
}

function zenPid() {
  try {
    const list = execFileSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
    return Number(/^\s*(\d+) (?:.*Zen[^/]*\.app\/Contents\/MacOS\/zen|(?:.*\/)?zen(?:-bin|-browser)?)$/m.exec(list)?.[1] ?? 0);
  } catch {
    return 0;
  }
}

const BLOCK = `${MARK}\n${PREFS.map((p, i) => `user_pref("${p}", ${VALUES[i]});`).join("\n")}\n`;
const major = v => v.split(".").map(Number);
const older = (a, b) => major(a).map((n, i) => n - major(b)[i]).find(Boolean) < 0;
const readText = path => (existsSync(path) ? readFileSync(path, "utf8") : "");
const prefsActive = profile => PREFS.every((p, i) => readText(join(profile, "prefs.js")).includes(`user_pref("${p}", ${VALUES[i]});`));

/** Files only; no browser needed. */
export function installFiles(profile) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  copyFileSync(join(root, "src/host.mjs"), join(dataDir, "host.mjs"));
  // Zen starts this without your shell's PATH, and version managers move Node when they update it
  writeFileSync(join(dataDir, "host.sh"), `#!/bin/sh
for node in "${process.execPath}" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node" "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/aliases/default/bin/node "$HOME/.local/share/mise/shims/node"; do
  [ -x "$node" ] && "$node" -e 'process.exit(parseInt(process.versions.node) < 22)' 2>/dev/null && exec "$node" "${join(dataDir, "host.mjs")}"
done
exec node "${join(dataDir, "host.mjs")}"
`);
  chmodSync(join(dataDir, "host.sh"), 0o755);
  mkdirSync(dirname(nativeManifest), { recursive: true });
  writeFileSync(nativeManifest, JSON.stringify({
    name: "zenhands", description: "Connects Zen to ZenHands", path: join(dataDir, "host.sh"), type: "stdio", allowed_extensions: [ADDON_ID],
  }, null, 2));
  const xpi = join(dataDir, "zenhands.xpi");
  writeFileSync(xpi, packExtension(join(root, "extension")));

  const userJs = join(profile, "user.js");
  const kept = readText(userJs).replace(BLOCK, "").trimEnd();
  writeFileSync(userJs, (kept ? kept + "\n" : "") + BLOCK);
  return xpi;
}

const browserName = ({ browser: b }) => (b.zen ? `Zen ${b.zen.version}` : `${b.name} ${b.version}`);

async function status(timeout = 3000) {
  const client = new Client({ session: "setup", name: "Setup" });
  try {
    return JSON.parse((await client.call("status", {}, timeout)).text);
  } catch {
    return null;
  } finally {
    client.close();
  }
}

async function waitFor(check, seconds) {
  for (let i = 0; i < seconds; i++) {
    const value = await check();
    if (value) return value;
    await sleep(1000);
  }
  throw new Error("Gave up waiting. Run `zenhands setup` again when you're ready; it picks up where it left off.");
}

function openInZen(file, app) {
  const [command, args] = mac ? ["open", ["-a", app ?? "Zen", file]] : [app ?? "zen-browser", [file]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => console.log(`Could not open it for you. Drag this file into Zen: ${file}`));
  child.unref();
}

export async function setup({ profile: option, app, version }) {
  if (!["darwin", "linux"].includes(process.platform)) throw new Error("ZenHands runs on macOS and Linux.");
  const profile = findProfile(option);
  const xpi = installFiles(profile);
  console.log(`Prepared ${profile}`);

  let now = await status();
  if (now) {
    const client = new Client({ session: "setup", name: "Setup" });
    await client.call("status").catch(() => {});
    client.restartHost(); // run the host we just copied
    await sleep(1500);
  }
  if (!now || older(now.extension, version)) {
    if (!prefsActive(profile)) {
      const pid = zenPid();
      console.log(pid ? "\n1. Quit Zen and open it again, so it picks up two settings. Waiting…" : "\n1. Open Zen. Waiting…");
      await waitFor(() => zenPid() && zenPid() !== pid, 600);
      await sleep(4000);
    }
    console.log('\n2. Zen is asking to add ZenHands. Choose "Add". Waiting…');
    openInZen(xpi, app);
    now = await waitFor(async () => {
      const s = await status();
      return s && !older(s.extension, version) && s;
    }, 600);
  }
  console.log(`\nConnected to ${browserName(now)}.\n
Now connect your agent:
  Claude Code   claude mcp add --scope user zenhands -- zenhands mcp
  Codex         codex mcp add zenhands -- zenhands mcp
  Others        run "zenhands mcp" as a stdio MCP server
  Skill         npx skills add jindratilk/zenhands`);
}

export async function doctor({ profile: option, version }) {
  const line = (ok, text, fix) => (console.log(`${ok ? "✓" : "✗"} ${text}${ok || !fix ? "" : `\n    ${fix}`}`), ok);
  let profile;
  try {
    profile = findProfile(option);
  } catch {}
  const checks = [
    line(Number(process.versions.node.split(".")[0]) >= 22, `Node ${process.versions.node}`, "ZenHands needs Node 22 or newer."),
    line(!!profile, `Zen profile ${profile ?? "not found"}`, "Open Zen once, or pass --profile <folder>."),
    line(existsSync(nativeManifest) && existsSync(join(dataDir, "host.mjs")), "Bridge installed", "Run: zenhands setup"),
    line(!!profile && prefsActive(profile), "Zen allows the add-on", "Run: zenhands setup, then restart Zen."),
  ];
  const now = await status();
  checks.push(line(!!now, now ? `Connected to ${browserName(now)}` : "Not connected to Zen", "Open Zen and check that ZenHands is on in about:addons."));
  if (now) {
    checks.push(line(now.extension === version, `Add-on ${now.extension}, command ${version}`,
      older(now.extension, version) ? "Run: zenhands setup" : "Update the command: npm install -g github:jindratilk/zenhands"));
    line(!now.input.startsWith("basic"), `Input: ${now.input}`, "Zen's engine changed or the native layer is off. Clicks and typing still work on most sites. Look for a ZenHands update.");
  }
  if (checks.includes(false)) process.exitCode = 1;
}

export async function uninstall({ profile: option }) {
  if (zenPid()) throw new Error("Remove ZenHands in Zen (about:addons), quit Zen, then run this again. Zen would write the settings back while it's open.");
  const profile = findProfile(option);
  for (const name of ["user.js", "prefs.js"]) {
    const path = join(profile, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    // prefs.js holds Zen's own copy of the settings; anything else in user.js is the user's
    const rest = name === "user.js" ? text.replace(BLOCK, "") : text.split("\n").filter(l => !PREFS.some(p => l.startsWith(`user_pref("${p}"`))).join("\n");
    if (rest.trim()) writeFileSync(path, rest);
    else rmSync(path);
  }
  rmSync(nativeManifest, { force: true });
  rmSync(dataDir, { recursive: true, force: true });
  console.log("Removed the bridge and restored Zen's add-on settings. If ZenHands is still listed in about:addons, remove it there.");
}
