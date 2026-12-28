/* A small site with the things that usually break browser agents. */
import { createServer } from "node:http";

const page = (body, title = "Fixture") => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:16px sans-serif;margin:20px}</style>${body}`;

const pages = {
  "/": () => page(`<h1>Home</h1><a href="/second">Second page</a><p>Hello from the fixture.</p>`, "Home"),
  "/second": () => page(`<h1>Second</h1><a href="/">Back home</a>`, "Second"),

  "/form": () => page(`
    <form id="f" onsubmit="event.preventDefault(); out.textContent = 'sent ' + JSON.stringify(Object.fromEntries(new FormData(f)))">
      <label>Email <input name="email" type="email"></label>
      <label for="pw">Password</label><input id="pw" name="pw" type="password" value="hunter2">
      <label>Plan <select name="plan"><option value="f">Free</option><option value="p">Pro</option></select></label>
      <label><input type="checkbox" name="terms"> I agree</label>
      <label>Card <input name="cardnumber" value="4111111111111111"></label><label>Code <input id="cvc" value="737"></label>
      <label>Date <input type="date" name="date"></label>
      <label>Bio <textarea name="bio"></textarea></label>
      <label>Files <input type="file" name="file" multiple onchange="out.textContent = 'files ' + [...this.files].map(f => f.name + ':' + f.size).join()"></label>
      <button>Send form</button>
    </form><output id="out"></output>
    <div id="editor" contenteditable="true" aria-label="Notes" style="border:1px solid;min-height:40px"></div>
    <label>Controlled <input id="controlled"></label><output id="mirror"></output>
    <script>
      // The way React tracks inputs: a value set through the instance setter looks unchanged and is ignored
      const c = document.getElementById("controlled"), d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value"); let last = "";
      Object.defineProperty(c, "value", { get: () => d.get.call(c), set: v => { last = v; d.set.call(c, v) } });
      c.addEventListener("input", () => { if (c.value !== last) { last = c.value; mirror.textContent = "state:" + last } });
    </script>`),

  "/mouse": () => page(`
    <button id="b">Press me</button> <button id="m">Menu</button>
    <div id="hover" style="width:100px;height:30px;background:#eee">hover box</div>
    <div id="pad" style="width:300px;height:120px;background:#def;user-select:none">pad</div>
    <div id="src" draggable="true" style="width:80px;height:30px;background:#fdd">card</div>
    <div id="dst" style="width:120px;height:50px;background:#dfd">bin</div>
    <div id="box" style="width:200px;height:80px;overflow:auto"><div style="height:900px">inner scroller</div></div>
    <canvas id="map" width="100" height="50" style="background:#ccc"></canvas>
    <p id="log"></p><div style="height:3000px"></div><button id="far">Far away</button>
    <script>
      const say = t => log.textContent += t + ";";
      b.onclick = e => say("click trusted=" + e.isTrusted + " meta=" + e.metaKey); b.ondblclick = () => say("dbl");
      m.oncontextmenu = e => { e.preventDefault(); say("menu") };
      hover.onmousemove = () => say("hover");
      let d; pad.onmousedown = e => { d = [e.offsetX, e.offsetY] }; pad.onmousemove = e => { if (d && e.buttons) pad.dataset.moved = 1 };
      pad.onmouseup = e => { say("dragged " + Math.round(e.offsetX - d[0]) + "," + Math.round(e.offsetY - d[1]) + " moved=" + (pad.dataset.moved ?? 0)); d = null };
      src.ondragstart = e => e.dataTransfer.setData("text/plain", "card-1");
      dst.ondragover = e => e.preventDefault(); dst.ondrop = e => { e.preventDefault(); say("drop " + e.dataTransfer.getData("text/plain")) };
      map.addEventListener("wheel", e => { e.preventDefault(); say("wheel " + Math.sign(e.deltaY)) }, { passive: false });
      far.onclick = () => say("far");
    </script>`),

  "/frames": host => page(`<h1>Outer</h1><iframe title="same" src="/frame?same" width="400" height="100"></iframe>
    <iframe title="other site" src="http://${host.startsWith("localhost") ? host.replace("localhost", "127.0.0.1") : host.replace("127.0.0.1", "localhost")}/frame?cross" width="400" height="100" style="padding:7px;border:3px solid"></iframe>`),
  "/frame": (host, query) => page(`<button onclick="this.textContent='pressed ${query}'">Inside ${query}</button><input aria-label="field ${query}">`),

  "/shadow": () => page(`<x-card></x-card><script>
    customElements.define("x-card", class extends HTMLElement { constructor() { super();
      const r = this.attachShadow({ mode: "closed" }); r.innerHTML = '<button>Shadow button</button><slot></slot>';
      r.querySelector("button").onclick = () => { document.title = "shadow clicked" } } })</script>`),

  "/popups": () => page(`<a href="/second" target="_blank">New tab link</a>
    <button onclick="window.open('/second')">Open tab</button> <button onclick="window.open('/second','w','width=300,height=300')">Open window</button>
    <button onclick="setTimeout(() => window.open('/second'), 300)">Open later</button>`),

  "/dialogs": () => page(`<button onclick="out.textContent = confirm('Delete it?') ? 'deleted' : 'kept'">Delete</button>
    <button onclick="out.textContent = 'hi ' + prompt('Your name?')">Name</button><button onclick="alert('Heads up'); out.textContent='seen'">Alert</button>
    <button onclick="onbeforeunload = e => e.preventDefault(); out.textContent='armed'">Arm</button><output id="out"></output>`),

  "/tricky": () => page(`<input type="file" id="up" style="display:none"><button onclick="up.click()">Upload</button>
    <button onclick="setTimeout(() => up.click(), 150)">Upload later</button><button onclick="up.showPicker()">Pick now</button><button onclick="window.close()">Close me</button>
    <div id="w" style="height:60px;background:#eee">wheel area</div><a href="/second" target="_blank">User link</a>
    <a href="/second" target="_blank" rel="noopener">Safe link</a><p id="log"></p><script>
      up.addEventListener("click", e => setTimeout(() => log.textContent += "prevented=" + e.defaultPrevented + ";"));
      w.addEventListener("wheel", () => { log.textContent += confirm("Scroll?") + ";" })</script>`),

  "/life": () => page(`<p id="state"></p><script>
    let frames = 0; (function tick() { frames++; requestAnimationFrame(tick) })();
    setInterval(() => state.textContent = document.visibilityState + " frames=" + (frames > 20), 100)</script>`),

  "/logs": () => page(`<script>console.log("hello log", { a: 1 }); console.warn("careful"); fetch("/api/data?x=1"); fetch("/missing"); setTimeout(() => { throw new Error("boom") })</script>`),
  "/api/data": () => "{}",
  "/csp": () => page(`<h1 id="h">Strict</h1>`),
};

export function startSite() {
  return new Promise(ok => {
    const server = createServer((req, res) => {
      const [path, query] = req.url.split("?");
      const make = pages[path];
      res.writeHead(make ? 200 : 404, { "content-type": "text/html", ...(path === "/csp" ? { "content-security-policy": "default-src 'none'" } : {}) });
      res.end(make ? make(req.headers.host, query) : "not found");
    }).listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${server.address().port}`, stop: () => (server.closeAllConnections(), server.close()) }));
  });
}
