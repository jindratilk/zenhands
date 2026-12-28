"use strict";
const $ = id => document.getElementById(id);
const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? "" });

async function refresh(op, args) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const state = await browser.runtime.sendMessage({ op, tabId: tab?.id, ...args });

  $("agents").replaceChildren(...state.sessions.map(agent => {
    const box = make("section", `agent ${agent.stopped ? "stopped" : agent.working ? "working" : "idle"}`);
    const head = make("div", "head");
    const who = make("div", "who", agent.name);
    if (agent.stopped) who.append(make("span", "", "  stopped"));
    const act = make("button", "act", agent.stopped ? "Continue" : "Stop");
    act.onclick = () => refresh(agent.stopped ? "resume" : "stop", { session: agent.id });
    head.append(make("i", "dot"), who, act);
    box.append(head, ...agent.tabs.map(({ id, title, icon }) => {
      const row = make("button", "tab");
      row.append(/^(data:|https?:)/.test(icon ?? "") ? Object.assign(make("img"), { src: icon, alt: "" }) : make("i"), make("span", "", title));
      row.onclick = async () => {
        await browser.runtime.sendMessage({ op: "look", tabId: id });
        close();
      };
      return row;
    }));
    return box;
  }));

  $("empty").hidden = state.sessions.length > 0;
  $("title").textContent = state.connected ? "No agent is using Zen" : "Not set up yet";
  $("hint").textContent = state.connected ? "Ask yours to open a page, and its tabs will show up here." : "Run this in a terminal, then come back:";
  $("command").hidden = state.connected;
  $("share").hidden = !state.connected || !/^https?:/.test(tab?.url);
  $("share").textContent = state.mine ? "Take this tab back" : `Let ${state.next ?? "an agent"} use this tab`;
  $("share").onclick = () => refresh(state.mine ? "take" : "give", { tabId: tab.id });
}
refresh();
