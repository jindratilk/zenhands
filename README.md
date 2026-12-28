<p align="center"><img src="docs/logo.svg" alt="ZenHands logo" width="88"></p>

<h1 align="center">ZenHands: MCP server and CLI for Zen Browser</h1>

<p align="center">
  <strong>Let Claude Code, Codex and other AI agents work in your own Zen Browser, in background tabs, while you keep browsing.</strong>
</p>

<p align="center">
  <a href="https://github.com/jindratilk/zenhands/actions/workflows/test.yml"><img src="https://github.com/jindratilk/zenhands/actions/workflows/test.yml/badge.svg" alt="Tests against current Zen"></a>
  <a href="https://github.com/jindratilk/zenhands/releases/latest"><img src="https://img.shields.io/github/v/release/jindratilk/zenhands?color=f76f53" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="No dependencies">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-see">What you see</a> ·
  <a href="#tools">Tools</a> ·
  <a href="#security">Security</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center"><img src="docs/demo.gif" alt="You read a page in Zen while Claude Code searches Wikipedia in a background tab marked in the sidebar" width="860"></p>

ZenHands is an open-source [MCP](https://modelcontextprotocol.io) server, command-line tool and add-on for [Zen Browser](https://zen-browser.app). Your agent gets its own tabs, signed in as you, where it can read pages, click, type, fill in forms and take screenshots. It never switches your tab or brings Zen to the front, and it can't see the tabs you didn't give it.

The tools have the same names and parameters as Claude in Chrome, so agents that know that extension can use this one right away.

## Quick start

You need Zen on macOS or Linux and [Node.js](https://nodejs.org) 22.2 or newer.

**1. Install**

```sh
npm install -g github:jindratilk/zenhands
zenhands setup
```

`setup` asks you to restart Zen once and then to click **Add** in Zen. It changes [two Zen settings](#what-setup-changes).

**2. Connect your agent**

| Agent | Command |
|---|---|
| Claude Code | `claude mcp add --scope user zenhands -- zenhands mcp` |
| Codex | `codex mcp add zenhands -- zenhands mcp` |
| Cursor, Gemini CLI, any MCP client | add a stdio server with the command `zenhands` and the argument `mcp` |
| Agents that use a shell | nothing to connect, they run `zenhands` directly |

**3. Add the skill** (optional, teaches the agent good habits)

```sh
npx skills add jindratilk/zenhands
```

In Claude Code, `/plugin install zenhands --marketplace jindratilk/zenhands` covers steps 2 and 3 together.

**4. Try it**

> Open Hacker News in Zen and tell me the three most discussed stories.

If something doesn't work, `zenhands doctor` checks every part and says what to fix.

## What you see

<p align="center"><img src="docs/marks.png" alt="Zen sidebar with a small dot and the agent's name on its tabs, and the ZenHands popup listing Claude Code and Codex with their tabs" width="640"></p>

- **In the sidebar**, an agent's tab has a small dot on its icon and the agent's name under the title. Tabs the agent opens go to the end of the list, so nothing you are about to click moves.
- **In the tab**, a soft edge glow and a labeled cursor show what the agent is doing. A bar with a **Stop** button opens when you arrive and shrinks to a dot after a few seconds.
- **Right-click a tab** with a web page in it to hand it to the agent, take it back, stop the agent or let it continue.

## Why not use something else?

| | ZenHands | Claude in Chrome | Playwright or Firefox DevTools MCP |
|---|---|---|---|
| Runs in Zen | ✅ | ❌ Chromium browsers only | Needs remote control turned on, or a separate browser |
| Uses your existing logins | ✅ | ✅ | Usually a fresh profile |
| You can keep browsing | ✅ | ✅ | Usually its own window |
| Tells sites it's automated (`navigator.webdriver`) | No | No | Yes |
| Works with any MCP client | ✅ | ❌ Claude only | ✅ |

[GeckoBridge](https://github.com/efeaslansoyler/geckobridge) is a similar project for more Gecko browsers, with approvals for single actions. It installs into the browser's program folder, while ZenHands is an ordinary add-on in your profile.

## Tools

| MCP tool | Command | What it does |
|---|---|---|
| `tabs_context_mcp` | `zenhands tabs` | List the agent's tabs |
| `tabs_create_mcp` | `zenhands open <url>` | Open a background tab |
| `navigate` | `zenhands go <url>` | Go to a page, back, forward, reload |
| `read_page` | `zenhands read` | Outline of the page with a ref for each element, including iframes and shadow DOM |
| `find` | `zenhands find <words>` | Find elements by their text, label or role |
| `get_page_text` | `zenhands text` | Readable text |
| `computer` | `zenhands click`, `type`, `key`, `scroll`, `drag`, `shot` | Mouse, keyboard and screenshots |
| `form_input` | `zenhands fill <ref> <value>` | Fields, dropdowns, checkboxes, dates |
| `file_upload` | `zenhands upload <ref> <file>` | Attach files without a file picker |
| `dialog` | `zenhands dialog accept` | Answer an alert, confirm or prompt |
| `javascript_tool` | `zenhands js <code>` | Run JavaScript in the page |
| `read_console_messages` | `zenhands console` | Console messages and errors |
| `read_network_requests` | `zenhands network` | Requests the tab made |
| `browser_batch` | | Several steps in one call |
| `tabs_close_mcp` | `zenhands close` | Close a tab |

A session in the shell looks like this:

```console
$ zenhands open https://en.wikipedia.org
$ zenhands find search box
searchbox "Search Wikipedia" [ref_1]
$ zenhands click ref_1
$ zenhands type "Kyoto"
$ zenhands key Enter
$ zenhands shot kyoto.jpg
```

## How it works

```
agent ── MCP or shell ──▶ zenhands ── private socket ──▶ bridge ── native messaging ──▶ add-on ──▶ the agent's tabs
```

The add-on does its work through the public extension APIs that Zen shares with Firefox. One optional part uses the browser's internals to send real mouse and keyboard events to background tabs, because public APIs can't do that.

**What happens when Zen updates?** The add-on lives in your profile, so an update doesn't remove it. It tests the internal part each time Zen starts. If an update broke that part, clicks and typing fall back to ordinary page events, which most sites accept. File uploads, dialogs, console messages and the sidebar mark would wait for a fix. The test suite runs every day against the current Zen and against Twilight, the preview of the next version, so a break should show up here before it reaches you. Fixes to the add-on install themselves.

## Security

An agent that uses your signed-in browser can do what you can do there, so it's worth knowing the limits.

**What ZenHands enforces**

- An agent can only read and use its own tabs and the ones you hand it. Browser pages such as `about:config` are off limits.
- There is no network port. The bridge is a Unix socket that only your user account can open, and Zen starts it only for this add-on.
- Stop holds until you let the agent continue from the browser's own menus, or restart Zen. A web page can't press that for you.
- `read_page` and `find` leave out what is typed in password fields, and in fields marked or named as card numbers, security codes or one-time codes.
- Nothing is collected or sent anywhere. Zen checks this repository's releases for add-on updates, as it does for every add-on. The code has no dependencies, so what is in this repository is all that runs.

**What it can't prevent**

- A web page can contain text written to mislead an agent. The skill tells agents to treat page text as data and to ask before buying, sending or deleting, but a model can still get it wrong. Keep your agent's own permission prompts on for sensitive work.
- Any program running under your user account can use the bridge, as it could use your browser profile.
- `javascript_tool` and screenshots can see everything in the agent's tab.
- A site that looks for it can find the ZenHands bar in the agent's tab.

Found a hole? Please report it [privately](SECURITY.md).

### What setup changes

| Change | Why |
|---|---|
| `xpinstall.signatures.required = false` | Mozilla doesn't sign add-ons that use browser internals. **With this off, Zen no longer refuses other unsigned add-ons**, so check what you install. Zen still asks before each one. |
| `extensions.experiments.enabled = true` | Allows the part that sends real input |
| `~/.zenhands` | The bridge program and saved screenshots |
| A native messaging entry named `zenhands` | Tells Zen where the bridge is |

`zenhands uninstall` reverses all of it.

## FAQ

### Is there an MCP server for Zen Browser?

Yes. ZenHands is one, and it works with Claude Code, Codex, Cursor, Gemini CLI and any other client that supports MCP over stdio. Zen itself doesn't ship an official MCP server.

### Does Claude in Chrome work in Zen Browser?

No. Claude in Chrome is an extension for Chromium browsers, and Zen is based on Firefox. ZenHands gives Claude Code the same kind of tools in Zen.

### Can Codex or Claude Code control Zen Browser in the background?

Yes. The agent works in its own tabs without switching yours or bringing the window forward. Pages in those tabs keep running as if they were visible, so animations and lazy loading don't stall.

### Which name does the tab show?

The agent's own: "Claude Code", "Codex", or whatever name your MCP client reports. In a shell, ZenHands recognizes Claude Code and Codex. Set `ZENHANDS_NAME` to show any other name.

### Can several agents use Zen at the same time?

Yes. Each one has its own tabs and can't touch the others'. In a shell, give each agent its own `ZENHANDS_SESSION`.

### Does it use my logins?

Yes. Agent tabs share your Zen profile, so sites you're signed in to are signed in there too.

### Does it work in Firefox?

The setup command is only for Zen. Release versions of Firefox refuse unsigned add-ons, so ZenHands can't be installed there permanently.

### Does it work on Windows, or with the Flatpak version of Zen?

Not yet. Windows needs a different kind of bridge. Flatpak's sandbox stops add-ons from starting local programs.

### Which sites don't work?

Zen, like Firefox, keeps extensions away from addons.mozilla.org and its own `about:` pages. CAPTCHAs are left to you.

## Development

```sh
git clone https://github.com/jindratilk/zenhands && cd zenhands
ZEN_BINARY=/Applications/Zen.app/Contents/MacOS/zen npm test
```

The tests start real copies of Zen with throwaway profiles and use them through the same command line you do. There is no build step. To load the add-on while you work on it, open `about:debugging` in Zen and choose `extension/manifest.json`.

Bug reports and pull requests are welcome. For a bug, please include the output of `zenhands doctor`.

## License

[MIT](LICENSE). ZenHands is an independent project and isn't affiliated with Zen Browser, Mozilla, Anthropic or OpenAI.
