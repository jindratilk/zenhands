/* The everyday tools. Runs twice: with real input events, and with the fallback that uses public APIs only. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { browser } from "./harness.mjs";

export function inputTests({ basic }) {
  const t = browser({ basic });
  const { run, js, ref, click } = t;

  test("uses the expected input layer", async () => {
    await t.open("/mouse");
    await click("Press me");
    assert.equal(JSON.parse(await run("tool", "status")).input, basic ? "basic" : "native");
    assert.match(await js("log.textContent"), new RegExp(`click trusted=${!basic} meta=false`));
  });

  test("mouse: double click, modifiers, right click, hover, far element", async () => {
    await t.open("/mouse");
    await run("click", await ref("Press me"), "--double");
    await run("click", await ref("Press me"), "--mod", "cmd");
    await run("click", await ref("Menu"), "--right");
    await run("click", await ref("hover box"), "--hover");
    await click("Far away");
    const log = await js("log.textContent");
    for (const want of ["dbl;", "meta=true;", "menu;", "hover;", "far;"]) assert.ok(log.includes(want), `${want} missing in ${log}`);
  });

  test("mouse: coordinates come from the screenshot, drag, drop, scroll", async () => {
    await t.open("/mouse");
    await run("shot", join(t.zen.dir, "a.jpg"));
    const at = async (id, dx = 0, dy = 0) => {
      const [x, y] = JSON.parse(await js(`(r => [r.x + r.width / 2 + ${dx}, r.y + r.height / 2 + ${dy}])(${id}.getBoundingClientRect())`));
      return `${Math.round(x)},${Math.round(y)}`;
    };
    await run("click", await at("b"));
    await run("drag", await at("pad", -50, -20), await at("pad", 50, 20));
    await run("drag", await at("src"), await at("dst"));
    await run("tool", "computer", JSON.stringify({ action: "scroll", scroll_direction: "down", scroll_amount: 2, ref: await ref("inner scroller") }));
    await run("tool", "computer", JSON.stringify({ action: "scroll", scroll_direction: "up", coordinate: (await at("map")).split(",").map(Number) }));
    const log = await js("log.textContent");
    for (const want of ["click trusted", "dragged 100,40 moved=1", "drop card-1", "wheel -1"]) assert.ok(log.includes(want), `${want} missing in ${log}`);
    assert.equal(await js("box.scrollTop"), "200");
    assert.match(await run("scroll", "down", "5"), /500 of/);
    assert.equal(await js("scrollY"), "500");
  });

  test("typing: fields, keys, rich editors, framework inputs", async () => {
    await t.open("/form");
    await click("Email");
    await run("type", "ana@example.com");
    await run("key", "Backspace");
    await run("type", "é");
    assert.equal(await js("f.email.value"), "ana@example.coé");
    await run("key", "cmd+a");
    await run("type", "b@example.com");
    assert.equal(await js("f.email.value"), "b@example.com");
    await click("Notes");
    await run("type", "line one\nline two");
    assert.match(await js("editor.innerText"), /line one\n+line two/);
    await click("Controlled");
    await run("type", "abc");
    assert.equal(await js("mirror.textContent"), "state:abc");
    await run("fill", await ref("Controlled"), "xyz");
    assert.equal(await js("mirror.textContent"), "state:xyz");
    await click("Email");
    await run("key", "Enter");
    assert.match(await js("out.textContent"), /^sent .*b@example.com/);
  });

  test("forms: dropdown, checkbox, date, editor, and no native popups", async () => {
    await t.open("/form");
    const outline = await run("read");
    for (const secret of ["hunter2", "4111", "737"]) assert.ok(!outline.includes(secret), "secrets must never reach the agent through read_page");
    assert.match(outline, /textbox "Password" \[ref_\d+\] value=\(hidden\)/);
    assert.match(await t.fails("click", await ref("Plan combobox")), /native dropdown.*form_input.*Free \| Pro/);
    assert.match(await t.fails("click", await ref("Files file input")), /file_upload/);
    await run("fill", await ref("Plan combobox"), "Pro");
    await run("fill", await ref("agree checkbox"), "true");
    await run("fill", await ref("Date date input"), "2026-03-04");
    await run("fill", await ref("Notes"), "draft");
    assert.match(await t.fails("fill", await ref("Plan combobox"), "Gold"), /Options: Free \| Pro/);
    await click("Send form");
    const sent = await js("out.textContent");
    for (const want of ['"plan":"p"', '"terms":"on"', '"date":"2026-03-04"']) assert.ok(sent.includes(want), sent);
    assert.equal(await js("editor.textContent"), "draft");
  });

  test("reads and acts inside iframes, also from another site", async () => {
    await t.open("/frames");
    const outline = await run("read");
    assert.match(outline, /button "Inside same" \[ref_\d+@\d+\]/);
    assert.match(outline, /button "Inside cross" \[ref_\d+@\d+\]/);
    await click("Inside same");
    await click("Inside cross");
    await click("field cross");
    await run("type", "deep");
    const after = await run("read");
    assert.match(after, /pressed same/);
    assert.match(after, /pressed cross/);
    assert.match(after, /field cross" \[ref_\d+@\d+\] value="deep"/);
    // and by coordinate, through the frame's border and padding
    const [x, y] = JSON.parse(await js("(r => [r.x + 10 + 20 + 30, r.y + 10 + 20 + 10])(document.querySelectorAll('iframe')[1].getBoundingClientRect())"));
    assert.match(await run("click", `${Math.round(x)},${Math.round(y)}`), /pressed cross/);
  });

  test("closed shadow DOM", async () => {
    await t.open("/shadow");
    await click("Shadow button");
    assert.equal(await js("document.title"), "shadow clicked");
  });

  test("navigation: links, history, bad address, stale refs", async () => {
    await t.open("/");
    const link = await ref("Second page link");
    assert.match(await run("click", link), /now http.*\/second \("Second"\)/);
    assert.match(await t.fails("click", link), /not on the page any more/);
    assert.match(await run("go", "back"), /"Home"/);
    assert.match(await t.fails("go", "http://127.0.0.1:59999/"), /Could not load/);
    assert.match(await t.fails("go", "file:///etc/passwd"), /Only web pages/);
    assert.match(await run("go", t.site.url + "/second"), /"Second"/);
  });

  test("screenshot is a real picture of the page, without the overlay", async () => {
    await t.open("/csp");
    const file = join(t.zen.dir, "shot.jpg");
    assert.match(await run("shot", file), /Screenshot \d+x\d+/);
    // The middle of the left edge would be orange if the glow were in the picture
    const pixel = await t.user.chrome(`return (async () => {
      const bitmap = await createImageBitmap(await File.createFromFileName(arguments[0]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), g = canvas.getContext("2d");
      g.drawImage(bitmap, 0, 0); return [...g.getImageData(1, bitmap.height >> 1, 1, 1).data];
    })()`, file);
    assert.ok(Math.max(...pixel.slice(0, 3)) - Math.min(...pixel.slice(0, 3)) < 12, `edge pixel is ${pixel}`);
  });

  test("network log", async () => {
    await t.open("/logs");
    const requests = await run("network", "data|missing");
    assert.match(requests, /200 GET xmlhttprequest .*\/api\/data\?x=1/);
    assert.match(requests, /404 GET .*\/missing/);
  });

  if (basic) return;

  test("file upload without a picker", async () => {
    await t.open("/form");
    const [a, b] = ["a.txt", "b.txt"].map(name => join(t.zen.dir, name));
    writeFileSync(a, "12345");
    writeFileSync(b, "1");
    await run("upload", await ref("Files file input"), a, b);
    assert.equal(await js("out.textContent"), "files a.txt:5,b.txt:1");
    assert.match(await t.fails("upload", await ref("Files file input"), "/nope"), /No such file/);
  });

  test("JavaScript works under a strict Content-Security-Policy", async () => {
    await t.open("/csp");
    assert.equal(await js("h.textContent"), "Strict");
    assert.equal(await js("await Promise.resolve(6 * 7)"), "42");
    assert.equal(await js("const a = 1; return a + 1"), "2");
    assert.equal(await js("({ a: [1, 2] })").then(s => s.replace(/\s/g, "")), '{"a":[1,2]}');
    assert.match(await t.fails("js", "nope.x"), /nope is not defined/);
  });

  test("console messages and errors", async () => {
    await t.open("/logs");
    const all = await run("console");
    assert.match(all, /\[log\] hello log \{"a":1\}/);
    assert.match(await run("console", "--errors"), /boom/);
    assert.doesNotMatch(await run("console", "--errors"), /hello log/);
  });
}
