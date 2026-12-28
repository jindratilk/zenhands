/* Injected only into tabs an agent owns. Reads the page, finds elements, fills forms and draws the "agent at work" overlay. */
"use strict";

if (!globalThis.zenhandsPage) {
  globalThis.zenhandsPage = true;

  const refs = new Map(); // "ref_12" -> WeakRef(element)
  const refOf = new WeakMap();
  let nextRef = 1;
  let suffix = ""; // "@<frameId>" inside iframes, so a ref always says where it lives

  const refFor = el => {
    let ref = refOf.get(el);
    if (!ref) {
      ref = `ref_${nextRef++}${suffix}`;
      refOf.set(el, ref);
      refs.set(ref, new WeakRef(el));
    }
    return ref;
  };

  const byRef = ref => {
    const el = refs.get(ref)?.deref();
    if (!el?.isConnected) throw new Error(`${ref} is not on the page any more. Call read_page or find again for fresh refs.`);
    return el;
  };

  // ---------------------------------------------------------------- reading

  const clean = s => (s ?? "").replace(/\s+/g, " ").trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const shadowOf = el => el.openOrClosedShadowRoot ?? el.shadowRoot;
  const childrenOf = el => {
    if (el.localName === "slot") {
      const assigned = el.assignedNodes();
      if (assigned.length) return assigned;
    }
    return (shadowOf(el) ?? el).childNodes;
  };

  const ROLES = {
    a: "link", button: "button", select: "combobox", textarea: "textbox", summary: "button", img: "image", iframe: "iframe",
    h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
    nav: "navigation", main: "main", header: "banner", footer: "contentinfo", aside: "complementary", form: "form",
    ul: "list", ol: "list", li: "listitem", table: "table", tr: "row", td: "cell", th: "columnheader",
    dialog: "dialog", article: "article", section: "region", label: "label", p: "paragraph", video: "video", audio: "audio",
    canvas: "canvas", progress: "progressbar", option: "option", fieldset: "group",
  };
  const INPUT_ROLES = {
    checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button",
    range: "slider", number: "spinbutton", search: "searchbox", file: "file input", date: "date input", color: "color input",
  };
  const INTERACTIVE = new Set([
    "link", "button", "combobox", "textbox", "checkbox", "radio", "slider", "spinbutton", "searchbox", "file input", "date input",
    "color input", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "listbox", "gridcell",
  ]);
  const NAME_FROM_TEXT = new Set([
    "link", "button", "heading", "label", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "switch", "treeitem",
    "checkbox", "radio",
  ]);

  const roleOf = el => {
    const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
    if (explicit && explicit !== "none" && explicit !== "presentation") return explicit;
    if (el.localName === "input") return INPUT_ROLES[el.type] ?? "textbox";
    if (el.localName === "a" && !el.hasAttribute("href")) return "generic";
    return ROLES[el.localName] ?? (el.isContentEditable && !el.parentElement?.isContentEditable ? "textbox" : "generic");
  };

  const isInteractive = (el, role) =>
    INTERACTIVE.has(role) || el.isContentEditable && !el.parentElement?.isContentEditable || el.hasAttribute("onclick") ||
    el.hasAttribute("tabindex") && el.tabIndex >= 0;

  const isShown = el => {
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) {
      // display: contents has no box of its own but its children do
      return el.localName === "slot" || getComputedStyle(el).display === "contents";
    }
    return el.getAttribute("aria-hidden") !== "true";
  };

  const textOf = el => {
    let out = "";
    for (const node of childrenOf(el)) {
      if (node.nodeType === Node.TEXT_NODE) out += node.data;
      else if (node.nodeType === Node.ELEMENT_NODE && !SKIP.has(node.localName) && isShown(node)) {
        out += node.localName === "img" ? ` ${node.alt} ` : ` ${node.getAttribute("aria-label") ?? textOf(node)} `;
      }
      if (out.length > 2000) break;
    }
    return clean(out);
  };

  const nameOf = (el, role) => {
    const labelled = el.getAttribute("aria-labelledby");
    if (labelled) {
      const name = clean(labelled.split(/\s+/).map(id => el.getRootNode().getElementById?.(id)?.textContent ?? "").join(" "));
      if (name) return name;
    }
    const label = clean(el.getAttribute("aria-label"));
    if (label) return label;
    if (el.labels?.length) {
      const name = clean([...el.labels].map(l => l.textContent).join(" "));
      if (name) return name;
    }
    if (el.localName === "input" && ["submit", "button", "reset"].includes(el.type)) return el.value || el.type;
    if (NAME_FROM_TEXT.has(role)) {
      const text = textOf(el);
      if (text) return text;
    }
    return clean(el.getAttribute("alt") ?? el.getAttribute("title") ?? el.getAttribute("placeholder") ?? "");
  };

  const isSecret = el => el.type === "password" || /(^|\s)(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete ?? "") ||
    /card.?(num|no\b)|cc.?(num|no\b)|cvc|cvv|csc|security.?code|card.?code|\botp|one.?time/i.test(`${el.name} ${el.id}`);

  const stateOf = (el, role) => {
    const out = [];
    const flag = (on, name) => on && out.push(name);
    if (role === "link") {
      const href = el.getAttribute("href");
      if (href) out.push(`href="${cut(href, 120)}"`);
    }
    if (role === "heading") out.push(`level=${el.getAttribute("aria-level") ?? el.localName[1] ?? ""}`);
    if (el.localName === "select") {
      out.push(`value="${clean(el.selectedOptions[0]?.label)}"`, `options=[${cut([...el.options].map(o => clean(o.label)).join(" | "), 300)}]`);
    } else if (["input", "textarea"].includes(el.localName) && !["checkbox", "radio", "submit", "button", "reset", "file", "image"].includes(el.type)) {
      if (el.value) out.push(isSecret(el) ? "value=(hidden)" : `value="${cut(clean(el.value), 200)}"`);
      if (el.placeholder && !el.value) out.push(`placeholder="${cut(el.placeholder, 80)}"`);
    }
    flag(el.checked || el.getAttribute("aria-checked") === "true", "checked");
    flag(el.getAttribute("aria-selected") === "true", "selected");
    flag(el.getAttribute("aria-pressed") === "true", "pressed");
    flag(el.disabled || el.getAttribute("aria-disabled") === "true", "disabled");
    flag(el.required, "required");
    flag(el.matches(":focus"), "focused");
    const expanded = el.getAttribute("aria-expanded");
    if (expanded) out.push(expanded === "true" ? "expanded" : "collapsed");
    return out.length ? " " + out.join(" ") : "";
  };

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "path", "zenhands-overlay"]);

  function read({ filter = "all", ref_id, depth = 40 }) {
    const lines = [];
    const visit = (node, level, insideNamed) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = clean(node.data);
        if (text && filter === "all" && !insideNamed) lines.push(" ".repeat(level) + `"${cut(text, 1000)}"`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.localName) || !isShown(node)) return;
      const role = roleOf(node);
      const interactive = isInteractive(node, role);
      const show = role === "iframe" || (filter === "interactive" ? interactive : interactive || role !== "generic" && role !== "paragraph");
      let named = insideNamed;
      if (show && level <= depth) {
        const name = nameOf(node, role);
        let line = " ".repeat(level) + role + (name ? ` "${cut(name, 200)}"` : "") + ` [${refFor(node)}]` + stateOf(node, role);
        if (role === "iframe") {
          try {
            line += ` frame=${browser.runtime.getFrameId(node)}`;
          } catch {}
        }
        lines.push(line);
        level++;
        named ||= NAME_FROM_TEXT.has(role) && !!name;
      }
      if (level > depth || node.localName === "select" || node.localName === "svg") return;
      for (const child of childrenOf(node)) visit(child, level, named);
    };
    visit(ref_id ? byRef(ref_id) : document.body ?? document.documentElement, 0, false);
    return { text: lines.join("\n") };
  }

  function find({ query }) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w && !["the", "a", "an", "to", "for", "of", "in", "with"].includes(w));
    const hits = [];
    const visit = node => {
      for (const el of childrenOf(node)) {
        if (el.nodeType !== Node.ELEMENT_NODE || SKIP.has(el.localName) || !isShown(el)) continue;
        const role = roleOf(el);
        const interactive = isInteractive(el, role);
        const ownText = [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.data.trim());
        if (interactive || role !== "generic" || ownText) {
          const name = nameOf(el, role) || (ownText ? textOf(el) : "");
          const strong = `${name} ${role} ${el.type ?? ""}`.toLowerCase();
          const weak = `${el.id} ${el.getAttribute("name") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("title") ?? ""} ${el.getAttribute("href") ?? ""} ${el.getAttribute("data-testid") ?? ""} ${typeof el.className === "string" ? el.className : ""}`.toLowerCase();
          let score = 0;
          for (const w of words) score += strong.includes(w) ? 2 : weak.includes(w) ? 1 : 0;
          if (score) {
            if (name.toLowerCase() === query.toLowerCase()) score += 3;
            if (interactive) score += 1;
            score -= Math.min(name.length, 1000) / 1000; // prefer the tightest match
            hits.push({ score, el, role, name });
          }
        }
        visit(el);
      }
    };
    visit(document.documentElement);
    hits.sort((a, b) => b.score - a.score);
    return {
      total: hits.length,
      hits: hits.slice(0, 20).map(h => ({
        score: h.score, line: `${h.role}${h.name ? ` "${cut(h.name, 120)}"` : ""} [${refFor(h.el)}]${stateOf(h.el, h.role)}`,
      })),
    };
  }

  function text() {
    const main = [...document.querySelectorAll("article, main, [role=main]")]
      .map(el => el.innerText).reduce((a, b) => (b.length > a.length ? b : a), "");
    const body = document.body?.innerText ?? "";
    return { text: (main.length > 200 ? main : body).replace(/\n{3,}/g, "\n\n").trim() };
  }

  // ---------------------------------------------------------------- acting

  const describe = el => {
    const role = roleOf(el);
    const name = nameOf(el, role);
    return `${role === "generic" ? el.localName : role}${name ? ` "${cut(name, 60)}"` : ""}`;
  };

  const deepElementAt = (x, y) => {
    const solid = host && !ui.wrap.hasAttribute("data-through");
    if (solid) ui.wrap.setAttribute("data-through", "");
    let el = document.elementFromPoint(x, y);
    if (solid) ui.wrap.removeAttribute("data-through");
    for (let inner; el && shadowOf(el) && (inner = shadowOf(el).elementFromPoint(x, y)) && inner !== el; ) el = inner;
    return el;
  };

  // A real click here would pop a native window over whatever the user is doing. Say what to do instead.
  const nativePopup = el => {
    el = el?.closest?.("select, input, option, label") ?? el;
    if (el?.localName === "label" && el.control) el = el.control;
    if (el?.localName === "option") el = el.closest("select");
    if (el?.localName === "select" && !el.multiple && el.size < 2 && !el.disabled) {
      return `This is a native dropdown [${refFor(el)}]. Use form_input with one of: ${cut([...el.options].map(o => clean(o.label)).join(" | "), 600)}`;
    }
    if (el?.type === "file") return `This opens a file picker. Use file_upload with ref ${refFor(el)}.`;
    if (el?.type === "color") return `This opens a color picker. Use form_input with ref ${refFor(el)} and a value like "#ff8800".`;
    return null;
  };

  function locate({ ref }) {
    const el = byRef(ref);
    const rects = () => [...el.getClientRects()].find(r => r.width && r.height) ?? el.getBoundingClientRect();
    let r = rects();
    const inView = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    if (!inView) {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      r = rects();
    }
    if (!r.width && !r.height) throw new Error(`${ref} (${describe(el)}) has no visible area to act on.`);
    const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
    const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
    const hit = deepElementAt(x, y);
    const related = !hit || el.contains(hit) || hit.contains(el) || el.getRootNode() !== hit.getRootNode() || [...(el.labels ?? [])].some(l => l.contains(hit));
    return { x, y, what: describe(el), popup: nativePopup(el), covered: related ? null : describe(hit) };
  }

  function at({ x, y }) {
    const el = deepElementAt(x, y);
    if (!el) return { what: "empty space" };
    if (el.localName === "iframe" || el.localName === "frame") {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return {
        frameId: browser.runtime.getFrameId(el),
        x: x - r.left - el.clientLeft - parseFloat(s.paddingLeft),
        y: y - r.top - el.clientTop - parseFloat(s.paddingTop),
      };
    }
    return { what: describe(el), popup: nativePopup(el), draggable: !!el.closest?.("[draggable=true]") };
  }

  // The page wraps value setters (React does), so go through the native one and fire what a user would.
  const setNative = (el, prop, value) => {
    const proto = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement }[el.localName].prototype;
    Object.getOwnPropertyDescriptor(proto, prop).set.call(el, value);
  };
  const fire = (el, ...types) => types.forEach(t => el.dispatchEvent(new Event(t, { bubbles: true, composed: true })));

  function set({ ref, value }) {
    const el = byRef(ref);
    if (el.disabled || el.readOnly) throw new Error(`${describe(el)} is ${el.disabled ? "disabled" : "read-only"}.`);
    el.scrollIntoView({ block: "nearest", behavior: "instant" });
    el.focus({ preventScroll: true });
    if (el.localName === "select") {
      const wanted = (Array.isArray(value) ? value : [value]).map(v => clean(String(v)).toLowerCase());
      const options = [...el.options];
      const pick = w => options.find(o => clean(o.label).toLowerCase() === w) ?? options.find(o => o.value.toLowerCase() === w) ??
        options.find(o => clean(o.label).toLowerCase().includes(w));
      const picked = wanted.map(pick);
      if (picked.includes(undefined)) throw new Error(`No such option. Options: ${options.map(o => clean(o.label)).join(" | ")}`);
      if (el.multiple) options.forEach(o => (o.selected = picked.includes(o)));
      else setNative(el, "value", picked[0].value), (picked[0].selected = true);
      fire(el, "input", "change");
      return { text: `Selected ${picked.map(o => `"${clean(o.label)}"`).join(", ")} in ${describe(el)}` };
    }
    if (el.type === "checkbox" || el.type === "radio" || ["checkbox", "switch", "radio"].includes(el.getAttribute("role"))) {
      const on = () => (el.localName === "input" ? el.checked : el.getAttribute("aria-checked") === "true");
      const want = !["false", "off", "0", "no", ""].includes(String(value).toLowerCase());
      if (on() !== want) el.click();
      return { text: `${describe(el)} is now ${on() ? "checked" : "unchecked"}` };
    }
    if (el.type === "file") throw new Error("Use file_upload for file inputs.");
    if (el.isContentEditable) {
      getSelection().selectAllChildren(el);
      document.execCommand(String(value) ? "insertText" : "delete", false, String(value));
    } else if (["input", "textarea"].includes(el.localName)) {
      setNative(el, "value", String(value));
      if (value !== "" && el.value === "") throw new Error(`The field rejected that value (type=${el.type}). Dates need YYYY-MM-DD, times HH:MM.`);
      fire(el, "input", "change");
    } else {
      throw new Error(`${describe(el)} is not a form field.`);
    }
    return { text: `Set ${describe(el)}${isSecret(el) ? "" : ` to "${cut(String(value), 80)}"`}` };
  }

  function scroll({ ref, x, y, dx, dy }) {
    const target = ref ? byRef(ref) : deepElementAt(x, y) ?? document.body;
    // Maps, canvases and custom scrollers handle the wheel themselves
    const wheel = new WheelEvent("wheel", { deltaX: dx, deltaY: dy, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true, view: window });
    if (!target.dispatchEvent(wheel)) return { text: "The page handled the scroll itself" };
    const root = document.scrollingElement ?? document.documentElement;
    for (let el = target; el; el = el.parentElement ?? el.getRootNode().host) {
      const isRoot = el === root;
      if (el === document.body && !isRoot) continue;
      const style = getComputedStyle(el);
      const can = axis => isRoot || /auto|scroll|overlay/.test(style[axis]);
      if (dy && can("overflowY") || dx && can("overflowX")) {
        const before = [el.scrollLeft, el.scrollTop];
        el.scrollBy({ left: dx, top: dy, behavior: "instant" });
        if (el.scrollLeft !== before[0] || el.scrollTop !== before[1]) return where(el, isRoot);
      }
    }
    return { text: "Nothing more to scroll in that direction", edge: true };
  }
  const where = (el, isRoot) => ({
    text: `Scrolled ${isRoot ? "the page" : describe(el)} to ${Math.round(el.scrollTop)} of ${el.scrollHeight - el.clientHeight}px`,
  });

  // ---- used when the native input layer is unavailable, and for HTML5 drag and drop

  // Focusing an editor from a script does not always put a caret in it
  const withCaret = () => {
    const el = document.activeElement;
    const selection = getSelection();
    if (el?.isContentEditable && !el.contains(selection.anchorNode)) {
      selection.selectAllChildren(el);
      selection.collapseToEnd();
    }
    return el ?? document.body;
  };

  const domEvents = {
    mouse({ events, modifiers = [] }) {
      const mods = { shiftKey: modifiers.includes("Shift"), ctrlKey: modifiers.includes("Control"), altKey: modifiers.includes("Alt"), metaKey: modifiers.includes("Meta") };
      let down;
      for (const { type, x, y, button = "left", clickCount = 1, buttons = 0 } of events) {
        const el = deepElementAt(x, y);
        if (!el) continue;
        const b = { left: 0, middle: 1, right: 2 }[button];
        const init = { clientX: x, clientY: y, button: b, buttons, detail: clickCount, bubbles: true, cancelable: true, composed: true, view: window, ...mods };
        if (type === "contextmenu") {
          el.dispatchEvent(new MouseEvent(type, init));
          continue;
        }
        el.dispatchEvent(new PointerEvent(type.replace("mouse", "pointer"), { ...init, pointerId: 1, isPrimary: true, pointerType: "mouse" }));
        if (type === "mousemove") el.dispatchEvent(new MouseEvent("mouseover", init));
        const allowed = el.dispatchEvent(new MouseEvent(type, init));
        if (type === "mousedown") {
          down = el;
          if (allowed) (el.closest("input, textarea, select, button, a[href], [tabindex], [contenteditable]") ?? document.activeElement)?.focus?.();
        }
        if (type === "mouseup" && down === el) {
          if (b === 0) {
            if (modifiers.length) el.dispatchEvent(new MouseEvent("click", init));
            else el.click ? el.click() : el.dispatchEvent(new MouseEvent("click", init));
            if (clickCount === 2) el.dispatchEvent(new MouseEvent("dblclick", init));
          } else {
            el.dispatchEvent(new MouseEvent("auxclick", init));
          }
        }
      }
    },
    keys({ keys }) {
      for (const { key, modifiers = [] } of keys) {
        const el = withCaret();
        const init = { key, bubbles: true, cancelable: true, composed: true, shiftKey: modifiers.includes("Shift"), ctrlKey: modifiers.includes("Control"), altKey: modifiers.includes("Alt"), metaKey: modifiers.includes("Meta") };
        if (el.dispatchEvent(new KeyboardEvent("keydown", init))) {
          const command = init.ctrlKey || init.metaKey;
          if (command && key.toLowerCase() === "a") el.select ? el.select() : document.execCommand("selectAll");
          else if (key === "Enter" && el.localName === "input") el.form?.requestSubmit();
          else if (key === "Enter" && el.localName === "textarea") document.execCommand("insertText", false, "\n");
          else if (key === "Enter" && el.isContentEditable) document.execCommand("insertParagraph");
          else if (key === "Enter" || key === " " && el.localName === "button") el.click?.();
          else if (key === "Backspace") document.execCommand("delete");
          else if (key === "Delete") document.execCommand("forwardDelete");
          else if (key.length === 1 && !command) document.execCommand("insertText", false, key);
        }
        el.dispatchEvent(new KeyboardEvent("keyup", init));
      }
    },
    text({ text }) {
      withCaret();
      document.execCommand("insertText", false, text);
    },
  };

  function dragDrop({ from, to }) {
    const source = deepElementAt(from.x, from.y)?.closest("[draggable=true]");
    const target = deepElementAt(to.x, to.y);
    if (!source || !target) throw new Error("Nothing to drag there.");
    const dataTransfer = new DataTransfer();
    const send = (el, type, p) => el.dispatchEvent(new DragEvent(type, { dataTransfer, clientX: p.x, clientY: p.y, bubbles: true, cancelable: true, composed: true, view: window }));
    send(source, "dragstart", from);
    send(target, "dragenter", to);
    const accepted = !send(target, "dragover", to);
    if (accepted) send(target, "drop", to);
    send(source, "dragend", to);
    return { text: accepted ? `Dropped ${describe(source)} on ${describe(target)}` : `${describe(target)} did not accept the drop` };
  }

  // ---------------------------------------------------------------- overlay

  let host, ui, settle, rest;
  const CSS = `
    :host { all: initial }
    @media print { :host { display: none } }
    .wrap { --coral: #f76f53; --out: cubic-bezier(.23, 1, .32, 1); font: 500 12.5px/18px system-ui, -apple-system, sans-serif; opacity: 1; transition: opacity .35s ease }
    @starting-style { .wrap { opacity: 0 } }

    /* Blooms when you arrive or work starts, then steps back */
    .aura { position: fixed; inset: 0; opacity: .38; transition: opacity 1.4s ease;
      box-shadow: inset 0 0 0 1px rgb(247 111 83 / .5), inset 0 0 36px rgb(247 111 83 / .34) }
    [data-open] .aura { opacity: 1; transition-duration: .3s }
    [data-state=idle] .aura, [data-state=stopped] .aura { opacity: 0 }

    .puck { position: fixed; bottom: 14px; left: 50%; translate: -50% 0; display: flex; align-items: center; height: 30px; border-radius: 15px; pointer-events: auto;
      color: #fff; background: rgb(28 26 25 / .86); backdrop-filter: blur(14px) saturate(1.5);
      box-shadow: 0 0 0 .5px rgb(255 255 255 / .16) inset, 0 1px 2px rgb(0 0 0 / .2), 0 6px 20px rgb(0 0 0 / .16); cursor: default; user-select: none; -moz-user-select: none }
    [data-through] .puck { pointer-events: none }
    .glyph { width: 30px; height: 30px; display: grid; place-items: center }
    .glyph i { width: 8px; height: 8px; border-radius: 50%; background: var(--coral); transition: background .3s ease }
    [data-state=idle] .glyph i { background: rgb(247 111 83 / .55) } [data-state=stopped] .glyph i { background: #a09b97 }
    .more { display: grid; grid-template-columns: 0fr; opacity: 0; transition: grid-template-columns .2s var(--out), opacity .14s ease }
    [data-open] .more, .puck:hover .more { grid-template-columns: 1fr; opacity: 1; transition-duration: .28s, .2s }
    .inner { overflow: hidden; min-width: 0; display: flex; align-items: center; white-space: nowrap }
    .label { padding-right: 12px } [data-state=stopped] .label { padding-right: 14px }
    button { all: unset; margin: 3px 4px 3px 0; padding: 3px 11px; border-radius: 12px; background: rgb(255 255 255 / .15); cursor: pointer; transition: background .15s ease, scale .14s var(--out) }
    button:hover { background: rgb(255 255 255 / .26) } button:active { scale: .97 } [data-state=stopped] button { display: none }

    .cursor { position: fixed; left: 0; top: 0; opacity: 0; transition: transform .34s cubic-bezier(.3, .9, .3, 1), opacity .3s ease }
    [data-moving] .cursor { opacity: 1 }
    .cursor svg { display: block; width: 20px; height: 20px; filter: drop-shadow(0 1px 2px rgb(0 0 0 / .28)) }
    .tag { position: absolute; left: 15px; top: 17px; padding: 1px 8px; border-radius: 3px 9px 9px 9px; background: var(--coral); color: #2a0f08; font-size: 11px; line-height: 17px; font-weight: 600; white-space: nowrap; box-shadow: 0 1px 4px rgb(0 0 0 / .16) }
    .ring { position: fixed; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%; border: 1.5px solid var(--coral); box-sizing: border-box; opacity: 0 }

    @media (prefers-reduced-motion: no-preference) { [data-state=working] .glyph i { animation: breathe 1.6s ease-in-out infinite alternate } }
    @keyframes breathe { to { opacity: .45 } }
    @media (prefers-reduced-motion: reduce) { .cursor { transition: opacity .2s ease } .more { transition: opacity .2s ease } }`;

  const make = (tag, className, parent) => {
    const el = parent.appendChild(document.createElementNS("http://www.w3.org/1999/xhtml", tag));
    el.className = className;
    return el;
  };

  /** Say who is here for a moment, then get out of the way. */
  function greet(ms = 2600) {
    if (!host) return;
    ui.wrap.dataset.open = "";
    clearTimeout(settle);
    settle = setTimeout(() => delete ui.wrap.dataset.open, ms);
  }

  function overlay({ state, name, cursor, hello }) {
    if (!state) {
      host?.remove();
      host = null;
      return;
    }
    if (!host?.isConnected) {
      document.querySelector("zenhands-overlay")?.remove(); // left by a previous version of the add-on
      host = document.createElement("zenhands-overlay");
      host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
      const root = host.attachShadow({ mode: "closed" });
      make("style", "", root).textContent = CSS;
      const wrap = make("div", "wrap", root);
      make("div", "aura", wrap);
      const ring = make("div", "ring", wrap);
      const pointer = make("div", "cursor", wrap);
      pointer.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M2.300 3.900c-.4-1 .6-2 1.600-1.600l12.800 4.900c1.100.4 1 2-.1 2.300l-5 1.300c-.4.1-.7.400-.8.800l-1.300 5c-.3 1.100-1.900 1.200-2.300.1z" fill="#f76f53" stroke="#fff" stroke-width="1.300" stroke-linejoin="round"/></svg>`;
      const tag = make("span", "tag", pointer);
      const puck = make("div", "puck", wrap);
      make("i", "", make("span", "glyph", puck));
      const inner = make("div", "inner", make("div", "more", puck));
      const label = make("span", "label", inner);
      const button = make("button", "", inner);
      button.textContent = "Stop";
      // Only stopping is possible from here. A page could cover this bar and trick you into a click, and a tricked Stop is harmless.
      button.addEventListener("click", e => e.isTrusted && browser.runtime.sendMessage({ op: "stop" }));
      ui = { wrap, pointer, ring, tag, label };
      document.documentElement.append(host);
      if (cursor) pointer.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
    }
    ui.wrap.dataset.state = state;
    ui.tag.textContent = name;
    ui.label.textContent = { working: `${name} is working here`, idle: `${name} is using this tab`, stopped: `${name} stopped. Right-click the tab to let it go on` }[state];
    if (hello) greet(state === "stopped" ? 5000 : undefined);
  }

  function pointAt({ x, y, press }) {
    if (!host) return;
    ui.pointer.style.transform = `translate(${x}px, ${y}px)`;
    ui.wrap.dataset.moving = "";
    clearTimeout(rest);
    rest = setTimeout(() => delete ui.wrap.dataset.moving, 2400);
    if (press) {
      const at = `translate(${x}px, ${y}px)`;
      ui.ring.animate([{ transform: `${at} scale(.45)`, opacity: .9 }, { transform: `${at} scale(1.15)`, opacity: 0 }], { duration: 420, delay: 180, easing: "cubic-bezier(.23, 1, .32, 1)" });
    }
  }

  const ops = {
    read, find, text, locate, at, set, scroll, dragDrop, overlay,
    dom: ({ kind, ...args }) => domEvents[kind](args),
    greet: () => greet(),
    cursor: pointAt,
    // Out of the picture for screenshots
    veil: ({ on }) => void (host && (host.style.display = on ? "none" : "")),
    // Out of the way of the agent's own clicks
    through: ({ on }) => void (host && ui.wrap.toggleAttribute("data-through", on)),
    size: () => ({ width: innerWidth, height: innerHeight }),
    tagFile({ ref }) {
      const el = byRef(ref);
      const input = el.type === "file" ? el : el.control?.type === "file" ? el.control : el.querySelector("input[type=file]");
      if (!input) throw new Error(`${describe(el)} is not a file input.`);
      input.setAttribute("data-zenhands-target", "");
      return { what: describe(input), multiple: input.multiple };
    },
    clearSelection: () => getSelection()?.removeAllRanges(),
  };

  browser.runtime.onMessage.addListener(({ op, args = {}, from, frameId }) => {
    if (!Object.hasOwn(ops, op)) return undefined;
    nextRef = Math.max(nextRef, from ?? 1);
    suffix = frameId ? `@${frameId}` : "";
    try {
      return Promise.resolve({ ok: ops[op](args), next: nextRef });
    } catch (e) {
      return Promise.resolve({ error: e.message });
    }
  });
}