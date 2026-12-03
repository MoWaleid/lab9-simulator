/* motion-kit 2.1.0 (theme: plain). Generated: change motion-kit, then vendor. */
/* Theme: plain. Set your name and role here, or pass them to Cover() / Closing(). */
window.DECK_THEME = {
  assetBase: new URL(".", document.currentScript.src).href,
  logo: null,
  coverImage: null,
  kicker: "",
  presenter: { name: "", role: "" },
};

(function () {
"use strict";

/* ==== core/base.js ==== */
/* ---------------------------------------------------------------- core/base.js
   The Motion namespace, the engine's own URL (for theme assets), and the theme. */
const Motion = (window.Motion = window.Motion || {});
Motion.version = "2.1.0";

const ENGINE_BASE = typeof __MOTION_BASE !== "undefined" ? __MOTION_BASE
  : (document.currentScript ? new URL(".", document.currentScript.src).href : location.href);
const THEME = Object.assign({ logo: null, coverImage: null, kicker: "", presenter: {}, assetBase: ENGINE_BASE },
                            window.MOTION_THEME || window.DECK_THEME || {});
const asset = (file) => (file ? new URL(file, THEME.assetBase).href : null);
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

Object.assign(Motion, { ENGINE_BASE, THEME, asset, cssVar });


/* ==== core/reactive.js ==== */
/* ---------------------------------------------------------------- core/reactive.js
   Fine-grained reactive state.
     const n = signal(0);  n() reads (and subscribes), n.set(1), n.update(v => v + 1), n.peek()
     const d = computed(() => n() * 2);
     effect(() => console.log(n()));          // re-runs when n changes; returns dispose()
     batch(() => { a.set(1); b.set(2); });   // one update for both
     const st = store({ items: [1, 2], user: { name: "W" } });  st.items.push(3) is reactive
   Ownership: effects created inside an effect / root are disposed with it; onCleanup(fn) runs then. */
let Listener = null, Owner = null, batchDepth = 0, runDepth = 0;
const pending = new Set();

function signal(value, { equals = Object.is } = {}) {
  const subs = new Set();
  const read = () => {
    if (Listener) { subs.add(Listener); Listener.deps.add(subs); }
    return value;
  };
  read.peek = () => value;
  read.set = (next) => {
    if (equals && equals(value, next)) return;
    value = next;
    for (const e of [...subs]) schedule(e);
  };
  read.update = (f) => read.set(f(value));
  read.__signal = true;
  return read;
}

function cleanupNode(n) {
  for (const subs of n.deps) subs.delete(n);
  n.deps.clear();
  const children = n.children.splice(0);
  children.forEach(disposeNode);
  const fns = n.cleanups.splice(0);
  fns.forEach(f => { try { f(); } catch (e) { console.error(e); } });
}
function disposeNode(n) { cleanupNode(n); n.disposed = true; }

function runNode(n) {
  if (n.disposed) return;
  if (++runDepth > 200) { runDepth = 0; throw new Error("motion-kit: effect loop (an effect keeps setting what it reads)"); }
  cleanupNode(n);
  const prevL = Listener, prevO = Owner;
  Listener = n; Owner = n;
  try { n.fn(); } finally { Listener = prevL; Owner = prevO; runDepth--; }
}

function schedule(n) { if (batchDepth) pending.add(n); else runNode(n); }

function effect(fn) {
  const n = { fn, deps: new Set(), children: [], cleanups: [], disposed: false };
  if (Owner) Owner.children.push(n);
  runNode(n);
  return () => disposeNode(n);
}

function computed(fn) {
  const s = signal(undefined);
  effect(() => s.set(fn()));
  const read = () => s();
  read.peek = s.peek;
  read.__signal = true;
  return read;
}

function batch(fn) {
  batchDepth++;
  try { return fn(); } finally {
    if (--batchDepth === 0) { const q = [...pending]; pending.clear(); q.forEach(runNode); }
  }
}

function untrack(fn) { const prev = Listener; Listener = null; try { return fn(); } finally { Listener = prev; } }

// A root owns effects created inside fn; call the returned dispose() to stop them all.
function createRoot(fn) {
  const root = { fn: null, deps: new Set(), children: [], cleanups: [], disposed: false };
  const prevO = Owner, prevL = Listener;
  Owner = root; Listener = null;
  let out;
  try { out = fn(() => disposeNode(root)); } finally { Owner = prevO; Listener = prevL; }
  return out;
}

function onCleanup(f) { if (Owner) Owner.cleanups.push(f); }

const isSignal = (v) => typeof v === "function" && v.__signal === true;

// Deep reactive object/array: every property read subscribes; writes and array mutations notify.
function store(target) {
  const cache = new WeakMap();
  const wrap = (obj) => {
    if (obj === null || typeof obj !== "object" || obj instanceof Node) return obj;
    if (cache.has(obj)) return cache.get(obj);
    const sigs = new Map();
    const sig = (k) => { if (!sigs.has(k)) sigs.set(k, signal(0, { equals: false })); return sigs.get(k); };
    const version = sig("__v");
    const proxy = new Proxy(obj, {
      get(t, k, r) {
        if (k === "__raw") return t;
        const v = Reflect.get(t, k, r);
        if (typeof k === "symbol") return v;
        if (Array.isArray(t) && typeof v === "function") { version(); return v.bind(proxy); }
        sig(k)(); version();
        return wrap(v);
      },
      set(t, k, v) {
        const old = t[k];
        const ok = Reflect.set(t, k, v && v.__raw ? v.__raw : v);
        if (old !== v || k === "length") batch(() => { sig(k).set(0); version.set(0); });
        return ok;
      },
      deleteProperty(t, k) {
        const ok = Reflect.deleteProperty(t, k);
        batch(() => { sig(k).set(0); version.set(0); });
        return ok;
      },
    });
    cache.set(obj, proxy);
    return proxy;
  };
  return wrap(target);
}

Object.assign(Motion, { signal, computed, effect, batch, untrack, createRoot, onCleanup, isSignal, store });


/* ==== motion/tween.js ==== */
/* ---------------------------------------------------------------- motion/tween.js
   Element state and how it is rendered.
   State per element: x, y (stage px), o (opacity), s (scale), b (blur px), a (anchor:
   'c' centre, 'l' left-centre, 'tl' top-left), c (extra classes), h (inner HTML). */
const EASE = "cubic-bezier(.4,0,.2,1)";
const POP = "cubic-bezier(.34,1.45,.64,1)";       // slight overshoot for results appearing
const HIDDEN = { o: 0 };                           // "hidden at start": add(s, id, html, x, y, HIDDEN)
const VANISH = { o: 0, s: 0.4, b: 8 };             // how a value disappears into a result

function applyEl(n, st, animate, d, ease = EASE) {
  n.style.transition = animate
    ? `left ${d}ms ${ease}, top ${d}ms ${ease}, opacity ${d}ms ease, transform ${d}ms ${ease}, ` +
      `filter ${d}ms ease, color ${d}ms ease, background-color ${d}ms ease, border-color ${d}ms ease`
    : "none";
  const tr = st.a === "l" ? "translate(0,-50%)" : st.a === "tl" ? "translate(0,0)" : "translate(-50%,-50%)";
  n.style.left = st.x + "px";
  n.style.top = st.y + "px";
  n.style.opacity = st.o;
  n.style.transform = `${tr} scale(${st.s})`;
  n.style.filter = st.b ? `blur(${st.b}px)` : "none";
  n.className = `e ${n.dataset.base} ${st.c}`;
  if (n._h !== st.h) {
    n.innerHTML = st.h; n._h = st.h;
    if (n._svgSize) sizeSvg(n);
    if (animate) n.animate([{ scale: 1.3 }, { scale: 1 }], { duration: 320, easing: "ease-out" });
  }
}

function pulse(n, d) {
  const c = getComputedStyle(n).color, accent = cssVar("--blue", "#003C93");
  n.animate([{ scale: 1, color: c }, { scale: 1.28, color: accent, offset: 0.45 }, { scale: 1, color: c }],
            { duration: d, easing: "ease-in-out" });
}

function draw(n, d) {
  for (const t of n.querySelectorAll("text"))
    t.animate([
      { strokeDashoffset: 600, strokeOpacity: 1, fillOpacity: 0 },
      { strokeDashoffset: 0, strokeOpacity: 1, fillOpacity: 0, offset: 0.65 },
      { strokeDashoffset: 0, strokeOpacity: 0, fillOpacity: 1 },
    ], { duration: d, easing: "ease-in-out" });
  for (const l of n.querySelectorAll("line, path"))
    l.animate([{ strokeDashoffset: 1600 }, { strokeDashoffset: 0 }], { duration: d, easing: "ease-in-out" });
}

// The state of every element of one timeline after k steps.
function stateAt(s, k) {
  const st = {};
  for (const id in s.init) st[id] = { ...s.init[id] };
  for (let i = 0; i < k; i++)
    for (const ph of s.steps[i])
      for (const id in ph.set) {
        if (!st[id]) throw new Error(`step ${i + 1} sets unknown element "${id}"`);
        st[id] = { ...st[id], ...ph.set[id] };
      }
  return st;
}

Object.assign(Motion, { EASE, POP, HIDDEN, VANISH, applyEl, pulse, draw, stateAt });


/* ==== motion/build.js ==== */
/* ---------------------------------------------------------------- motion/build.js
   Element builders. `s` is any timeline: a deck slide or a scene ({node, nodes, init, steps, layouts}). */

// add(s, id, html, x, y, {cls, css, o, s, b, a:'c'|'l'|'tl', w, h, c})
function add(s, id, html, x, y, opt = {}) {
  if (s.nodes[id]) throw new Error(`duplicate element id "${id}"`);
  const n = document.createElement("div");
  n.dataset.base = opt.cls || "";
  n.className = `e ${n.dataset.base}`;      // positioned from the start, so layout can measure it
  if (opt.css) n.style.cssText = opt.css;
  n.innerHTML = html;
  n._h = html;
  if (opt.w) n.style.width = opt.w + "px";
  if (opt.h) n.style.height = opt.h + "px";
  s.node.appendChild(n);
  s.nodes[id] = n;
  s.init[id] = { x, y, o: opt.o ?? 1, s: opt.s ?? 1, b: opt.b ?? 0, a: opt.a || "c", c: opt.c || "", h: html };
  return n;
}

// A result that will pop out of its causes: starts hidden, small and blurred (see condense()).
const result = (s, id, html, x, y, opt = {}) => add(s, id, html, x, y, { ...opt, ...VANISH });

// An SVG text part whose outline can be drawn. Markup may use <tspan>.
function svgPart(s, id, markup, size, x, y, opt = {}) {
  const n = add(s, id, `<svg class="sv"><text font-size="${size}">${markup}</text></svg>`, x, y, opt);
  n._svgSize = size;
  return n;
}
function sizeSvg(n) {
  const svg = n.querySelector("svg"), t = svg.querySelector("text"), size = n._svgSize;
  t.setAttribute("x", 2); t.setAttribute("y", size * 1.0);
  const bb = t.getBBox();
  svg.setAttribute("width", Math.ceil(bb.width + 6));
  svg.setAttribute("height", Math.ceil(size * 1.35));
}
// Italic variable with a subscript, for svgPart markup: sub("x", 1)
const sub = (v, k) => `<tspan font-style="italic">${v}</tspan><tspan baseline-shift="sub" font-size="65%">${k}</tspan>`;

// A full-stage SVG overlay of lines/paths (drawable). `inner` is SVG markup.
function lines(s, id, inner, opt = {}) {
  const w = s.width || 1600, h = s.height || 900;
  return add(s, id, `<svg class="lines" width="${w}" height="${h}" style="display:block">${inner}</svg>`, 0, 0,
             { ...opt, a: "tl" });
}

// Lay out elements left to right from x0 once fonts are ready (centres go into the initial state).
function inlineRow(s, ids, x0, y, gap) {
  s.layouts.push(() => {
    let cur = x0;
    for (const id of ids) {
      const n = s.nodes[id];
      if (n._svgSize) sizeSvg(n);
      const w = n.offsetWidth;
      s.init[id].x = cur + w / 2; s.init[id].y = y;
      cur += w + gap;
    }
  });
}

// A grid of square cells; f(r, c) returns {t: text, cls, o, c}. Ids are `${pre}${r}_${c}`.
function grid(s, pre, x0, y0, rows, cols, size, f = () => ({}), fontPx) {
  const fs = fontPx ?? Math.round(size * 0.42);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const o = f(r, c) || {};
      add(s, `${pre}${r}_${c}`, o.t ?? "", x0 + size * (c + 0.5), y0 + size * (r + 0.5),
          { cls: "cell " + (o.cls || ""), w: size, h: size, o: o.o ?? 1, c: o.c || "",
            css: `font-size:${fs}px` });
    }
  return (r, c) => [x0 + size * (c + 0.5), y0 + size * (r + 0.5)];   // centre of cell (r, c)
}

// Run layouts (needs fonts) and size SVG text, for one timeline.
function layoutTimeline(s) {
  for (const id in s.nodes) if (s.nodes[id]._svgSize) sizeSvg(s.nodes[id]);
  for (const f of s.layouts) f();
}

Object.assign(Motion, { add, result, svgPart, sizeSvg, sub, lines, inlineRow, grid });


/* ==== motion/moves.js ==== */
/* ---------------------------------------------------------------- motion/moves.js
   Steps and reusable moves. P(d, set, more) is one phase; step(s, ...phases) adds one click
   (arrays are flattened). Moves return phases, so they compose:
     step(s, show("a"), multiply({...}))
   morphNumber, flip and transition work on ordinary DOM (apps), outside timelines. */
const P = (d, set, more = {}) => ({ d, set, ...more });
function step(s, ...phases) { s.steps.push(phases.flat(Infinity)); }

const show = (ids, d = 450) => P(d, Object.fromEntries([].concat(ids).map(id => [id, { o: 1 }])));
const hide = (ids, d = 400) => P(d, Object.fromEntries([].concat(ids).map(id => [id, { o: 0 }])));
const pulseOn = (ids, d = 600) => P(d, {}, { pulse: [].concat(ids) });
// Draw SVG parts one after another (handwriting).
const drawIn = (ids, d = 170) => [].concat(ids).map(id => P(d, { [id]: { o: 1 } }, { draw: [id], gap: -40 }));
// Move an element (usually a hidden copy) to (x, y), fading it in.
const fly = (id, x, y, d = 700) => P(d, { [id]: { o: 1, x, y } });
// Shrink `from` elements into (x, y) and pop `into` (made with result()) out of them.
const condense = (from, into, x, y, d = 550) => [
  P(d, Object.fromEntries([].concat(from).map(id => [id, { ...VANISH, x, y }]))),
  P(d, { [into]: { o: 1, s: 1, b: 0 } }, { ease: POP }),
];
// a × b = product: pulse the sources, fly copies next to each other, show ×, condense into the product.
// srcA/srcB pulse; copyA/copyB are hidden copies; times is a hidden "×"; prod is a result().
function multiply({ srcA, srcB, copyA, copyB, times, prod, x, y, gap = 64, d = 1 }) {
  return [
    pulseOn([srcA, srcB], 650 * d),
    P(750 * d, { [copyA]: { o: 1, x: x - gap, y }, [copyB]: { o: 1, x: x + gap, y } }),
    P(280 * d, { [times]: { o: 1 } }),
    P(600 * d, { [copyA]: { ...VANISH, x }, [copyB]: { ...VANISH, x }, [times]: { o: 0, s: 0.4 },
                 [prod]: { o: 1, s: 1, b: 0 } }, { ease: POP }),
  ];
}
// Sweep a window element over a list of positions, applying extra state at each stop.
const sweep = (win, stops, d = 260) => stops.map(st => P(d, { [win]: { x: st.x, y: st.y }, ...(st.set || {}) }));

/* ---- app-level motion (plain DOM) ---- */

// Tween an element's number from its current value to `to`, then pop. format(v) → text.
function morphNumber(el, to, { d = 500, format = (v) => String(Math.round(v)), from } = {}) {
  const start = from ?? parseFloat(el.dataset.value ?? el.textContent) ?? 0;
  const t0 = performance.now();
  el.dataset.value = to;
  if (el._morph) cancelAnimationFrame(el._morph);
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
    el.textContent = format(start + (to - start) * e);
    if (k < 1) el._morph = requestAnimationFrame(tick);
    else { el.textContent = format(to); el.animate([{ scale: 1.2 }, { scale: 1 }], { duration: 260, easing: "ease-out" }); }
  };
  if (isNaN(start) || d === 0) { el.textContent = format(to); return; }
  el._morph = requestAnimationFrame(tick);
}

// FLIP: record children's boxes, run mutate(), then animate every child from its old box to its new one.
function flip(container, mutate, { d = 450, ease = EASE } = {}) {
  const before = new Map([...container.children].map(c => [c, c.getBoundingClientRect()]));
  mutate();
  for (const c of container.children) {
    const a = before.get(c), b = c.getBoundingClientRect();
    if (!a) { c.animate([{ opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1 }], { duration: d, easing: POP }); continue; }
    const dx = a.left - b.left, dy = a.top - b.top;
    if (dx || dy) c.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: d, easing: ease });
  }
}

// Enter / exit transitions for any element. enter(el) on insert; await exit(el) before removing.
const transition = {
  enter(el, { d = 380, from = { opacity: 0, transform: "translateY(10px) scale(.98)" } } = {}) {
    return el.animate([from, { opacity: 1, transform: "none" }], { duration: d, easing: EASE }).finished;
  },
  exit(el, { d = 260, to = { opacity: 0, transform: "translateY(-6px) scale(.98)" } } = {}) {
    return el.animate([{ opacity: 1, transform: "none" }, to], { duration: d, easing: EASE, fill: "forwards" }).finished;
  },
};

Object.assign(Motion, { P, step, show, hide, pulseOn, drawIn, fly, condense, multiply, sweep,
                        morphNumber, flip, transition });


/* ==== motion/player.js ==== */
/* ---------------------------------------------------------------- motion/player.js
   A timeline player over one or more timelines (a deck's slides, or a scene's single timeline).
   One click plays one step; interrupting finishes the step at once; going back re-renders instantly.
   Each player keeps its own state and only touches animations inside its own root element. */
function makePlayer(timelines, root, { onChange } = {}) {
  const p = { cur: { slide: 0, step: 0 }, live: {}, token: 0, playing: false };
  const listeners = [];
  const emit = () => { onChange && onChange(p.cur); listeners.forEach(f => f({ ...p.cur, playing: p.playing })); };

  p.renderInstant = () => {
    root.getAnimations({ subtree: true }).forEach(a => { try { a.finish(); } catch (_) { a.cancel(); } });
    const s = timelines[p.cur.slide];
    p.live = stateAt(s, p.cur.step);
    for (const id in p.live) applyEl(s.nodes[id], p.live[id], false, 0);
    timelines.forEach((x, i) => x.node.classList.toggle("on", i === p.cur.slide));
    emit();
  };

  const wait = ms => new Promise(r => setTimeout(r, ms));
  p.play = async () => {
    const s = timelines[p.cur.slide], tok = ++p.token;
    p.playing = true;
    emit();
    for (const ph of s.steps[p.cur.step - 1]) {
      if (tok !== p.token) return;
      for (const id in ph.set) {
        p.live[id] = { ...p.live[id], ...ph.set[id] };
        applyEl(s.nodes[id], p.live[id], ph.d > 0, ph.d, ph.ease);
      }
      (ph.pulse || []).forEach(id => pulse(s.nodes[id], ph.d));
      (ph.draw || []).forEach(id => draw(s.nodes[id], ph.d));
      if (ph.d === 0) { void root.offsetWidth; continue; }
      await wait(Math.max(0, ph.d + (ph.gap ?? 60)));
    }
    if (tok === p.token) { p.playing = false; emit(); }
  };

  p.next = () => {
    if (p.playing) { p.token++; p.playing = false; p.renderInstant(); return; }   // finish the current step at once
    const s = timelines[p.cur.slide];
    if (p.cur.step < s.steps.length) { p.cur.step++; p.play(); }
    else if (p.cur.slide < timelines.length - 1) { p.cur.slide++; p.cur.step = 0; p.renderInstant(); }
  };
  p.prev = () => {
    p.token++; p.playing = false;
    if (p.cur.step > 0) p.cur.step--;
    else if (p.cur.slide > 0) { p.cur.slide--; p.cur.step = timelines[p.cur.slide].steps.length; }
    p.renderInstant();
  };
  p.show = (slide, step) => { p.token++; p.playing = false; p.cur = { slide, step }; p.renderInstant(); };
  p.on = (f) => { listeners.push(f); return () => listeners.splice(listeners.indexOf(f), 1); };
  return p;
}

Motion.makePlayer = makePlayer;


/* ==== motion/scene.js ==== */
/* ---------------------------------------------------------------- motion/scene.js
   Embeddable animated timelines for apps: any number per page, any size, no global keyboard.

     const sc = Motion.scene(document.querySelector("#demo"), { width: 800, height: 400 });
     sc.add("a", "2", 100, 200, { cls: "num" });
     sc.step(sc.show("b"));          // moves are available on the scene too
     sc.ready.then(() => sc.next()); // control: next, prev, goTo(k), play(), reset(), on("step", fn)
     sc.bind(stepSignal);            // or drive the step from app state (e.g. a slider)

   The stage keeps its design size (width x height) and scales to fit the container's width
   (fit: "width", default) or both dimensions (fit: "contain"), or stays at 1:1 (fit: "none"). */
function scene(container, { width = 800, height = 450, fit = "width", click = false } = {}) {
  if (typeof container === "string") container = document.querySelector(container);
  container.classList.add("mk-scene");
  const stage = document.createElement("div");
  stage.className = "mk-stage";
  stage.style.width = width + "px";
  stage.style.height = height + "px";
  container.appendChild(stage);

  const tl = { node: stage, nodes: {}, init: {}, steps: [], layouts: [], width, height };
  const player = makePlayer([tl], stage);

  const resize = () => {
    const cw = container.clientWidth || width, ch = container.clientHeight || height;
    const k = fit === "none" ? 1 : fit === "contain" ? Math.min(cw / width, ch / height) : cw / width;
    stage.style.transform = `scale(${k})`;
    if (fit === "width") container.style.height = height * k + "px";
  };
  if (window.ResizeObserver) new ResizeObserver(resize).observe(container);
  resize();
  if (click) stage.addEventListener("click", () => player.next());

  const sc = {
    node: stage, timeline: tl, player, width, height,
    add: (id, html, x, y, opt) => add(tl, id, html, x, y, opt),
    result: (id, html, x, y, opt) => result(tl, id, html, x, y, opt),
    svgPart: (id, markup, size, x, y, opt) => svgPart(tl, id, markup, size, x, y, opt),
    lines: (id, inner, opt) => lines(tl, id, inner, opt),
    grid: (pre, x0, y0, rows, cols, size, f, fontPx) => grid(tl, pre, x0, y0, rows, cols, size, f, fontPx),
    inlineRow: (ids, x0, y, gap) => inlineRow(tl, ids, x0, y, gap),
    step: (...phases) => step(tl, ...phases),
    get steps() { return tl.steps.length; },
    get current() { return player.cur.step; },
    get playing() { return player.playing; },
    next: () => player.next(),
    prev: () => player.prev(),
    goTo: (k, { animate = false } = {}) => {
      k = Math.max(0, Math.min(tl.steps.length, k));
      if (animate && k === player.cur.step + 1) player.next();
      else player.show(0, k);
    },
    reset: () => player.show(0, 0),
    play: async ({ pause = 400 } = {}) => {            // play every remaining step in a row
      while (player.cur.step < tl.steps.length) {
        player.next();
        while (player.playing) await new Promise(r => setTimeout(r, 30));
        await new Promise(r => setTimeout(r, pause));
      }
    },
    on: (event, f) => (event === "step" ? player.on(f) : () => {}),
    bind: (sig, { animate = true } = {}) => effect(() => sc.goTo(sig(), { animate })),
    // moves, so a scene can be scripted without the globals
    P, show, hide, pulseOn, drawIn, fly, condense, multiply, sweep, sub,
  };
  // layout needs fonts; render the initial state once they are ready
  sc.ready = document.fonts.ready.then(() => { layoutTimeline(tl); player.show(0, 0); return sc; });
  return sc;
}

Motion.scene = scene;


/* ==== core/dom.js ==== */
/* ---------------------------------------------------------------- core/dom.js
   Views from tagged templates, with live bindings and no virtual DOM.

     const count = signal(0);
     const view = html`
       <button class="mk-btn" @click=${() => count.update(c => c + 1)}>+1</button>
       <span>${count}</span>                              <!-- signal or ()=>expr: live text -->
       <div class=${() => count() > 3 ? "big" : ""}       <!-- live attribute -->
            ?hidden=${() => count() === 0}                <!-- boolean attribute -->
            .value=${count} ref=${el => (box = el)}></div> <!-- property, element ref -->
       ${each(items, i => i.id, i => html`<li>${i.name}</li>`)}
       ${when(() => count() > 5, () => html`<b>many</b>`, () => html`<i>few</i>`)}`;
     mount(() => view, document.body);

   A template returns a DocumentFragment. Components are plain functions returning nodes. */
const tplCache = new WeakMap();
const MARK = "mk⁠";                        // marker that can't appear in normal markup

function compile(strings) {
  if (tplCache.has(strings)) return tplCache.get(strings);
  let src = "";
  strings.forEach((s, i) => {
    src += s;
    if (i < strings.length - 1) {
      // inside a tag (an attribute) or between tags (a child)?
      const open = src.lastIndexOf("<"), close = src.lastIndexOf(">");
      src += open > close ? `${MARK}${i}${MARK}` : `<!--${MARK}${i}-->`;
    }
  });
  const t = document.createElement("template");
  t.innerHTML = src;
  tplCache.set(strings, t);
  return t;
}

function html(strings, ...values) {
  const frag = compile(strings).content.cloneNode(true);
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
  const todo = [];
  while (walker.nextNode()) todo.push(walker.currentNode);
  const re = new RegExp(`${MARK}(\\d+)${MARK}`);
  for (const node of todo) {
    if (node.nodeType === 8) {
      const m = node.data.match(new RegExp(`^${MARK}(\\d+)$`));
      if (m) bindChild(node, values[+m[1]]);
      continue;
    }
    for (const attr of [...node.attributes]) {
      const m = attr.value.match(re) || attr.name.match(re);
      if (!m) continue;
      const v = values[+m[1]], name = attr.name;
      node.removeAttribute(name);
      if (name[0] === "@") node.addEventListener(name.slice(1), v);
      else if (name[0] === ".") bindValue(v, x => { node[name.slice(1)] = x; });
      else if (name[0] === "?") bindValue(v, x => node.toggleAttribute(name.slice(1), !!x));
      else if (name === "ref") (typeof v === "function" ? v(node) : (v.current = node));
      else if (attr.value.replace(re, "") === "") bindValue(v, x => setAttr(node, name, x));
      else {                                   // mixed text and values in one attribute
        const parts = attr.value.split(new RegExp(`${MARK}(\\d+)${MARK}`));
        bindValue(() => parts.map((p, i) => (i % 2 ? read(values[+p]) : p)).join(""), x => node.setAttribute(name, x));
      }
    }
  }
  return frag;
}

const read = (v) => (typeof v === "function" ? v() : v);
function setAttr(el, name, v) {
  if (v === false || v == null) el.removeAttribute(name);
  else if (name === "style" && typeof v === "object") Object.assign(el.style, v);
  else el.setAttribute(name, v === true ? "" : v);
}
// A function (signal or thunk) becomes a live binding; anything else is set once.
function bindValue(v, apply) {
  if (typeof v === "function") effect(() => apply(v()));
  else apply(v);
}

// Turn any child value into nodes.
function toNodes(v) {
  if (v == null || v === false || v === true) return [];
  if (v instanceof Node) return v.nodeType === 11 ? [...v.childNodes] : [v];
  if (Array.isArray(v)) return v.flatMap(toNodes);
  return [document.createTextNode(String(v))];
}

// A child slot: a comment marker stays in place; content is inserted before it.
function bindChild(marker, v) {
  if (v && v.__each) return v.mountAt(marker);
  if (typeof v !== "function") { marker.before(...toNodes(v)); marker.remove(); return; }
  let current = [];
  effect(() => {
    const out = v();
    // text updates in place when possible (keeps focus and avoids flicker)
    if (current.length === 1 && current[0].nodeType === 3 && (typeof out === "string" || typeof out === "number")) {
      current[0].data = String(out); return;
    }
    let nodes;
    createRoot(dispose => { nodes = toNodes(out); onCleanup(dispose); });
    current.forEach(n => n.remove());
    marker.before(...nodes);
    current = nodes;
  });
}

// Keyed list: each(list, keyFn, render). list is a signal/thunk (or array). Nodes are kept per key.
function each(list, keyFn, render, { animate = false } = {}) {
  return {
    __each: true,
    mountAt(marker) {
      let byKey = new Map();
      effect(() => {
        const items = read(list) || [];
        const parent = marker.parentNode;
        const before = animate ? new Map([...byKey.values()].flatMap(e => e.nodes).filter(n => n.getBoundingClientRect)
          .map(n => [n, n.getBoundingClientRect()])) : null;
        const next = new Map();
        items.forEach((item, i) => {
          const k = keyFn ? keyFn(item, i) : i;
          let entry = byKey.get(k);
          if (!entry) {
            let nodes, dispose;
            untrack(() => createRoot(d => { dispose = d; nodes = toNodes(render(item, i)); }));
            entry = { nodes, dispose, fresh: true };
          }
          next.set(k, entry);
        });
        for (const [k, e] of byKey) if (!next.has(k)) { e.nodes.forEach(n => n.remove()); e.dispose(); }
        for (const e of next.values()) e.nodes.forEach(n => parent.insertBefore(n, marker));
        if (animate) for (const e of next.values()) for (const n of e.nodes) {
          if (!n.animate) continue;
          if (e.fresh) n.animate([{ opacity: 0, scale: 0.7 }, { opacity: 1, scale: 1 }], { duration: 380, easing: POP });
          else { const a = before.get(n), b = n.getBoundingClientRect();
            if (a && (a.left !== b.left || a.top !== b.top))
              n.animate([{ transform: `translate(${a.left - b.left}px,${a.top - b.top}px)` }, { transform: "none" }], { duration: 420, easing: EASE }); }
        }
        for (const e of next.values()) e.fresh = false;
        byKey = next;
      });
    },
  };
}

// Conditional content: when(cond, render, renderElse).
const when = (cond, yes, no = () => null) => {
  const c = computed(() => !!read(cond));
  return () => (c() ? yes() : no());
};

// h(tag, props, ...children): the same bindings without a template ("@x", ".x", "?x", "ref").
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k[0] === "@") el.addEventListener(k.slice(1), v);
    else if (k[0] === ".") bindValue(v, x => { el[k.slice(1)] = x; });
    else if (k[0] === "?") bindValue(v, x => el.toggleAttribute(k.slice(1), !!x));
    else if (k === "ref") v(el);
    else bindValue(v, x => setAttr(el, k, x));
  }
  for (const c of children) {
    if (typeof c === "function" || (c && c.__each)) { const m = document.createComment(""); el.appendChild(m); bindChild(m, c); }
    else el.append(...toNodes(c));
  }
  return el;
}

// Mount a component into a container (replacing its content). Returns dispose().
function mount(component, container) {
  if (typeof container === "string") container = document.querySelector(container);
  return createRoot(dispose => {
    container.replaceChildren(...toNodes(component()));
    return dispose;
  });
}

// Run fn after the element is in the document (next frame).
const onMount = (fn) => requestAnimationFrame(() => fn());

Object.assign(Motion, { html, h, each, when, mount, onMount, toNodes });


/* ==== core/router.js ==== */
/* ---------------------------------------------------------------- core/router.js
   Hash router (works from file:// and static hosting such as GitHub Pages).
     const app = router({ "/": Home, "/sim/:id": Sim, "*": NotFound }, { transition: true });
     mount(() => app.view, "#app");       // app.view re-renders on navigation
     navigate("/sim/2");  route()  →  { path, params }    links: <a href="#/sim/2">
   Components receive { params } and return nodes. */
const route = signal(parseHash());

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  return { path: raw.split("?")[0], query: Object.fromEntries(new URLSearchParams(raw.split("?")[1] || "")) };
}
window.addEventListener("hashchange", () => route.set(parseHash()));

function navigate(path) { location.hash = path.startsWith("#") ? path : "#" + path; }

function matchRoute(pattern, path) {
  if (pattern === "*") return {};
  const a = pattern.split("/").filter(Boolean), b = path.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] === ":") params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

function router(routes, { transition: animate = true } = {}) {
  const entries = Object.entries(routes).sort(([a], [b]) => (a === "*") - (b === "*"));
  const current = computed(() => {
    const { path, query } = route();
    for (const [pattern, component] of entries) {
      const params = matchRoute(pattern, path);
      if (params) return { pattern, component, params, query, path };
    }
    return null;
  });
  const view = () => {
    const m = current();
    if (!m) return null;
    const nodes = toNodes(untrack(() => m.component({ params: m.params, query: m.query, path: m.path })));
    if (animate) queueMicrotask(() => nodes.forEach(n => n.animate && transition.enter(n)));
    return nodes;
  };
  return { view, current };
}

Object.assign(Motion, { route, navigate, router });


/* ==== ui/ui.js ==== */
/* ---------------------------------------------------------------- ui/ui.js
   Components: plain functions taking props and returning one element. Any prop may be a plain value,
   a signal, or a function (live). Value props of inputs are two-way: pass a signal and it stays in sync.
     const n = signal(3);
     mount(() => Stack({ children: [Slider({ label: "Inputs", min: 1, max: 9, value: n }),
                                    StatStrip({ items: [{ label: "MACs", value: () => n() * 2 }] })] }), "#app");
   Styles: ui/ui.css (classes start with mk-). Colours come from the theme. */
const val = (v) => (typeof v === "function" ? v() : v);
const asSignal = (v, init) => (isSignal(v) ? v : signal(v ?? init));
const one = (frag) => frag.firstElementChild;
const kids = (c) => toNodes(c ?? []);
let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

function Button({ label, onClick, variant = "default", disabled = false, title } = {}) {
  return one(html`<button type="button" class=${"mk-btn mk-btn-" + variant} ?disabled=${disabled}
                   title=${title ?? ""} @click=${(e) => onClick && onClick(e)}>${label}</button>`);
}

function Toggle({ label, value } = {}) {
  const v = asSignal(value, false), id = nextId("tg");
  return one(html`<label class="mk-toggle" for=${id}>
    <input id=${id} type="checkbox" .checked=${v} @change=${(e) => v.set(e.target.checked)}>
    <span class="mk-switch" aria-hidden="true"></span><span>${label}</span></label>`);
}

function Slider({ label, min = 0, max = 100, step = 1, value, format = (x) => x } = {}) {
  const v = asSignal(value, min), id = nextId("sl");
  return one(html`<div class="mk-field mk-slider">
    <label for=${id}>${label}</label>
    <input id=${id} type="range" min=${min} max=${max} step=${step} .value=${() => String(v())}
           @input=${(e) => v.set(+e.target.value)}>
    <output for=${id}>${() => format(v())}</output></div>`);
}

function NumberInput({ label, value, min, max, step = 1 } = {}) {
  const v = asSignal(value, 0), id = nextId("ni");
  return one(html`<div class="mk-field"><label for=${id}>${label}</label>
    <input id=${id} class="mk-input" type="number" min=${min ?? ""} max=${max ?? ""} step=${step}
           .value=${() => String(v())} @input=${(e) => { const x = parseFloat(e.target.value); if (!isNaN(x)) v.set(x); }}></div>`);
}

function Select({ label, value, options = [] } = {}) {
  const v = asSignal(value, options[0] && (options[0].value ?? options[0])), id = nextId("se");
  const opts = options.map(o => (typeof o === "object" ? o : { value: o, label: String(o) }));
  return one(html`<div class="mk-field"><label for=${id}>${label}</label>
    <select id=${id} class="mk-input" @change=${(e) => v.set(opts[e.target.selectedIndex].value)}>
      ${opts.map(o => html`<option ?selected=${() => v() === o.value}>${o.label}</option>`)}
    </select></div>`);
}

// Tabs({ tabs: [{ id, label, render }], value })
function Tabs({ tabs = [], value } = {}) {
  const v = asSignal(value, tabs[0] && tabs[0].id);
  return one(html`<div class="mk-tabs">
    <div class="mk-tablist" role="tablist">
      ${tabs.map(t => html`<button type="button" role="tab" class="mk-tab" aria-selected=${() => String(v() === t.id)}
                              @click=${() => v.set(t.id)}>${t.label}</button>`)}
    </div>
    <div class="mk-tabpanel" role="tabpanel">${() => {
      const t = tabs.find(x => x.id === v());
      const nodes = t ? toNodes(untrack(() => t.render())) : [];
      queueMicrotask(() => nodes.forEach(n => n.animate && transition.enter(n, { d: 260 })));
      return nodes;
    }}</div></div>`);
}

// Stepper({ scene }): previous / play / next / reset for a scene, with "step k of n".
function Stepper({ scene: sc, labels = {} } = {}) {
  const k = signal(0);
  sc.on("step", e => k.set(e.step));
  return one(html`<div class="mk-stepper">
    ${Button({ label: labels.reset ?? "Reset", onClick: () => sc.reset() })}
    ${Button({ label: labels.prev ?? "Back", onClick: () => sc.prev() })}
    ${Button({ label: labels.next ?? "Next step", variant: "primary", onClick: () => sc.next() })}
    ${Button({ label: labels.play ?? "Play all", onClick: () => sc.play() })}
    <span class="mk-stepcount">${() => `step ${k()} of ${sc.steps}`}</span></div>`);
}

/* ---- layout ---- */
const Stack = ({ gap = 16, children } = {}) => h("div", { class: "mk-stack", style: { gap: gap + "px" } }, ...kids(children));
const Row = ({ gap = 12, align = "center", wrap = true, children } = {}) =>
  h("div", { class: "mk-row", style: { gap: gap + "px", alignItems: align, flexWrap: wrap ? "wrap" : "nowrap" } }, ...kids(children));
const Grid = ({ cols = 2, min, gap = 16, children } = {}) =>
  h("div", { class: "mk-grid", style: { gap: gap + "px", gridTemplateColumns: min ? `repeat(auto-fit, minmax(${min}px, 1fr))` : `repeat(${cols}, 1fr)` } }, ...kids(children));
function Panel({ title, children, accent = true } = {}) {
  return h("section", { class: "mk-panel" + (accent ? " mk-panel-accent" : "") },
    title ? h("h3", { class: "mk-panel-title" }, title) : null, ...kids(children));
}
const Split = ({ left, right, ratio = "1fr 1fr", gap = 24 } = {}) =>
  h("div", { class: "mk-split", style: { gridTemplateColumns: ratio, gap: gap + "px" } },
    h("div", {}, ...kids(left)), h("div", {}, ...kids(right)));

/* ---- overlays ---- */
// Modal({ open: signal, title, children }) — Escape or the backdrop closes it.
function Modal({ open, title, children } = {}) {
  const o = asSignal(open, false);
  const el = one(html`<div class="mk-modal" ?hidden=${() => !o()} @click=${(e) => { if (e.target === el) o.set(false); }}>
    <div class="mk-dialog" role="dialog" aria-modal="true">
      <div class="mk-dialog-head"><h3>${title}</h3>
        <button type="button" class="mk-close" aria-label="Close" @click=${() => o.set(false)}>×</button></div>
      <div class="mk-dialog-body"></div></div></div>`);
  el.querySelector(".mk-dialog-body").append(...kids(children));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && o()) o.set(false); });
  effect(() => { if (o()) queueMicrotask(() => transition.enter(el.querySelector(".mk-dialog"))); });
  return el;
}

function toast(message, { d = 2600 } = {}) {
  let box = document.querySelector(".mk-toasts");
  if (!box) { box = h("div", { class: "mk-toasts", role: "status" }); document.body.appendChild(box); }
  const t = h("div", { class: "mk-toast" }, message);
  box.appendChild(t);
  transition.enter(t);
  setTimeout(async () => { await transition.exit(t); t.remove(); }, d);
  return t;
}

/* ---- data display ---- */
// Table({ columns: [{ key, label, format }], rows })  rows: array, signal or function
function Table({ columns = [], rows = [] } = {}) {
  return one(html`<table class="mk-table">
    <thead><tr>${columns.map(c => html`<th>${c.label ?? c.key}</th>`)}</tr></thead>
    <tbody>${() => (val(rows) || []).map(r => html`<tr>${columns.map(c =>
      html`<td>${c.format ? c.format(r[c.key], r) : r[c.key]}</td>`)}</tr>`)}</tbody></table>`);
}

// StatStrip({ items: [{ label, value, sub }] }) — numeric values morph when they change.
function StatStrip({ items = [] } = {}) {
  return one(html`<div class="mk-stats">${items.map(it => html`<div class="mk-stat">
    <span class="mk-stat-label">${it.label}</span>
    ${NumberToken({ value: it.value, format: it.format, cls: "mk-stat-value" })}
    ${it.sub ? html`<span class="mk-stat-sub">${it.sub}</span>` : null}</div>`)}</div>`);
}

function CodeBlock({ code = "", label } = {}) {
  return one(html`<figure class="mk-code">${label ? html`<figcaption>${label}</figcaption>` : null}
    <pre><code>${code}</code></pre></figure>`);
}

Object.assign(Motion, { Button, Toggle, Slider, NumberInput, Select, Tabs, Stepper, Stack, Row, Grid, Panel, Split,
                        Modal, toast, Table, StatStrip, CodeBlock });


/* ==== viz/viz.js ==== */
/* ---------------------------------------------------------------- viz/viz.js
   Explanation widgets for apps. Data props take signals (or plain values / functions); the widget
   re-renders and animates when they change.
     const W = signal([[0.5, -1, 2], [1, 0, -0.5]]), row = signal(0);
     Matrix({ data: W, label: "W", highlightRow: row, editable: true })
     CellGrid({ data: img, shade: v => `rgb(${255 - v},${255 - v},${255 - v})`, window: win })
     NumberToken({ value: () => macs() })        Chart({ data: series, kind: "line" }) */
const fmtNum = (v) => (typeof v === "number" ? (Math.round(v * 100) / 100).toString().replace("-", "−") : String(v));

// A number that tweens to each new value (and pops). value: signal/function/number.
function NumberToken({ value, format = fmtNum, cls = "mk-token", d = 450 } = {}) {
  const el = document.createElement("span");
  el.className = cls;
  let first = true;
  effect(() => {
    const v = val(value);
    if (typeof v !== "number") { el.textContent = v ?? ""; return; }
    if (first) { el.textContent = format(v); el.dataset.value = v; first = false; }
    else morphNumber(el, v, { d, format });
  });
  return el;
}

// Matrix({ data, label, editable, highlightRow, highlightCol, highlightCell, onEdit, cell, format })
function Matrix({ data, label, editable = false, highlightRow, highlightCol, highlightCell, onEdit,
                  cell = 56, format = fmtNum } = {}) {
  const d = isSignal(data) ? data : signal(val(data));
  const wrap = h("div", { class: "mk-matrix-wrap" });
  if (label) wrap.appendChild(h("div", { class: "mk-matrix-label" }, label));
  const body = h("div", { class: "mk-matrix" });
  wrap.appendChild(body);
  effect(() => {
    const rows = d() || [];
    const cols = rows[0] ? rows[0].length : 0;
    body.style.gridTemplateColumns = `repeat(${cols}, ${cell}px)`;
    body.replaceChildren(...rows.flatMap((row, r) => row.map((v, c) => {
      const hot = () => val(highlightRow) === r || val(highlightCol) === c ||
                        (val(highlightCell) && val(highlightCell)[0] === r && val(highlightCell)[1] === c);
      if (editable) {
        return h("input", { class: () => "mk-mcell" + (hot() ? " mk-hot" : ""), type: "number", step: "any",
          ".value": String(v), style: { height: cell * 0.75 + "px" },
          "@change": (e) => {
            const x = parseFloat(e.target.value); if (isNaN(x)) return;
            const next = untrack(() => d()).map(rr => rr.slice()); next[r][c] = x;
            d.set(next); onEdit && onEdit(r, c, x);
          } });
      }
      return h("div", { class: () => "mk-mcell" + (hot() ? " mk-hot" : ""), style: { height: cell * 0.75 + "px" } }, format(v));
    })));
  });
  return wrap;
}

// CellGrid({ data, size, shade, showValues, window: {r, c, h, w}, onCellClick })
function CellGrid({ data, size = 32, shade, showValues = false, window: win, onCellClick, format = fmtNum } = {}) {
  const box = h("div", { class: "mk-cellgrid" });
  const cells = h("div", { class: "mk-cells" });
  const frame = h("div", { class: "mk-window" });
  box.append(cells, frame);
  effect(() => {
    const rows = val(data) || [];
    const cols = rows[0] ? rows[0].length : 0;
    cells.style.gridTemplateColumns = `repeat(${cols}, ${size}px)`;
    cells.replaceChildren(...rows.flatMap((row, r) => row.map((v, c) => {
      const bg = shade ? shade(v, r, c) : null;
      const dark = typeof v === "number" && shade && v > 140;
      return h("div", { class: "mk-gcell", style: { width: size + "px", height: size + "px", background: bg || "",
        color: dark ? "#fff" : "", fontSize: Math.round(size * 0.34) + "px" },
        "@click": () => onCellClick && onCellClick(r, c) }, showValues ? format(v) : "");
    })));
  });
  effect(() => {
    const w = val(win);
    if (!w) { frame.style.opacity = 0; return; }
    Object.assign(frame.style, { opacity: 1, left: w.c * size + "px", top: w.r * size + "px",
      width: (w.w ?? 3) * size + "px", height: (w.h ?? 3) * size + "px" });
  });
  return box;
}

// Equation({ markup, size, draw }) — SVG text drawn as an outline, then filled. Use sub("x", 1).
function Equation({ markup, size = 32, draw: drawIt = true } = {}) {
  const wrap = h("span", { class: "mk-eq" });
  wrap.innerHTML = `<svg class="sv" overflow="visible"><text font-size="${size}" x="2" y="${size}">${val(markup)}</text></svg>`;
  requestAnimationFrame(() => {
    const svg = wrap.firstChild, t = svg.firstChild, bb = t.getBBox();
    svg.setAttribute("width", Math.ceil(bb.width + 6)); svg.setAttribute("height", Math.ceil(size * 1.35));
    if (drawIt) draw(wrap, 900);
  });
  return wrap;
}

// Network({ layers: [3, 4, 2], width, height, highlight: {layer, node}, labels }) — wires draw in.
function Network({ layers = [3, 4, 2], width = 420, height = 240, highlight, labels } = {}) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.setAttribute("class", "mk-network lines");
  svg.style.width = "100%"; svg.style.maxWidth = width + "px";
  const pos = layers.map((n, l) => Array.from({ length: n }, (_, i) =>
    [30 + (width - 60) * (layers.length === 1 ? 0.5 : l / (layers.length - 1)), (height / (n + 1)) * (i + 1)]));
  const mk = (tag, attrs) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
  for (let l = 0; l < layers.length - 1; l++)
    for (const [x1, y1] of pos[l]) for (const [x2, y2] of pos[l + 1])
      mk("line", { x1, y1, x2, y2, class: "mk-wire" });
  const nodes = pos.map((col, l) => col.map(([cx, cy], i) => mk("circle", { cx, cy, r: 13, class: "mk-node", "data-l": l, "data-i": i })));
  if (labels) labels.forEach((t, l) => { const e = mk("text", { x: pos[l][0][0], y: height - 4, class: "mk-netlabel", "text-anchor": "middle" }); e.textContent = t; });
  effect(() => {
    const hl = val(highlight);
    nodes.flat().forEach(n => n.classList.toggle("mk-node-hot", !!hl && +n.dataset.l === hl.layer && (hl.node == null || +n.dataset.i === hl.node)));
  });
  requestAnimationFrame(() => draw(svg, 900));
  return svg;
}

// Chart({ data: [{x, y}] | number[], kind: "line"|"bar", width, height, yMin, yMax }) — animates on change.
function Chart({ data, kind = "line", width = 480, height = 220, yMin, yMax, color } = {}) {
  const ns = "http://www.w3.org/2000/svg", pad = 28;
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.setAttribute("class", "mk-chart");
  svg.style.width = "100%"; svg.style.maxWidth = width + "px";
  let shown = null, raf = 0;
  const norm = (d) => (d || []).map((p, i) => (typeof p === "number" ? { x: i, y: p } : p));
  const render = (pts) => {
    const ys = pts.map(p => p.y), lo = yMin ?? Math.min(0, ...ys), hi = yMax ?? Math.max(1, ...ys);
    const band = (width - 2 * pad) / Math.max(1, pts.length);   // bars sit in equal bands
    const X = kind === "bar" ? (i) => pad + band * (i + 0.5)
                             : (i) => pad + (width - 2 * pad) * (pts.length > 1 ? i / (pts.length - 1) : 0.5);
    const Y = (y) => height - pad - (height - 2 * pad) * ((y - lo) / (hi - lo || 1));
    let inner = `<line class="mk-axis" x1="${pad}" y1="${Y(Math.max(lo, 0))}" x2="${width - pad}" y2="${Y(Math.max(lo, 0))}"/>`;
    if (kind === "bar") {
      const bw = Math.max(4, band * 0.62);
      pts.forEach((p, i) => { const y0 = Y(Math.max(lo, 0)), y1 = Y(p.y);
        inner += `<rect class="mk-bar" x="${X(i) - bw / 2}" y="${Math.min(y0, y1)}" width="${bw}" height="${Math.abs(y1 - y0)}" ${color ? `fill="${color}"` : ""}/>`; });
    } else {
      inner += `<path class="mk-line" d="${pts.map((p, i) => `${i ? "L" : "M"}${X(i)},${Y(p.y)}`).join("")}" ${color ? `stroke="${color}"` : ""}/>`;
      pts.forEach((p, i) => { inner += `<circle class="mk-pt" cx="${X(i)}" cy="${Y(p.y)}" r="3.5"/>`; });
    }
    svg.innerHTML = inner;
  };
  effect(() => {
    const target = norm(val(data));
    const from = shown && shown.length === target.length ? shown : target.map(p => ({ ...p, y: 0 }));
    cancelAnimationFrame(raf);
    const t0 = performance.now(), D = 450;
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
      shown = target.map((p, i) => ({ ...p, y: from[i].y + (p.y - from[i].y) * e }));
      render(shown);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  });
  return svg;
}

// Pipeline({ stages: ["abs", ">> shift", "clamp"], at: signal index (-1 = before), token: signal text })
function Pipeline({ stages = [], at, token } = {}) {
  const row = h("div", { class: "mk-pipeline" });
  const boxes = stages.map(s => h("div", { class: "mk-stage-box" }, s));
  boxes.forEach((b, i) => { if (i) row.appendChild(h("span", { class: "mk-arrow" }, "→")); row.appendChild(b); });
  const tok = h("div", { class: "mk-pipe-token" }, () => fmtNum(val(token)));
  row.appendChild(tok);
  effect(() => {
    const i = val(at) ?? -1;
    boxes.forEach((b, k) => b.classList.toggle("mk-stage-hot", k === i));
    requestAnimationFrame(() => {
      const target = boxes[Math.max(0, Math.min(boxes.length - 1, i))];
      if (!target) return;
      const x = i < 0 ? -40 : target.offsetLeft + target.offsetWidth / 2;
      tok.style.left = x + "px";
      tok.style.opacity = i < 0 ? 0.5 : 1;
    });
  });
  return row;
}

Object.assign(Motion, { NumberToken, Matrix, CellGrid, Equation, Network, Chart, Pipeline, fmtNum });


/* ==== deck/deck.js ==== */
/* ---------------------------------------------------------------- deck/deck.js
   Full-page, click-driven slide decks (1600 x 900 stage). A deck is one consumer of the
   timeline player. Keys: → / Space / Enter / click = next, ← / Backspace = back, Home, F.
   URL #7 or #7.3 opens slide 7 (step 3). Recorder hooks: deckReady, deckInfo(), deckShow(i, k). */
const deckSlides = [];
let deckStage = null, deckPlayer = null;

function getStage() {
  if (!deckStage) {
    deckStage = document.getElementById("stage");
    if (!deckStage) { deckStage = document.createElement("div"); deckStage.id = "stage"; document.body.appendChild(deckStage); }
  }
  return deckStage;
}

// Slide(title) adds the title, rule, logo and page number. Slide(null) leaves the title to you.
// {cover: true} is a bare slide. {handout: [k, …]} lists the steps shown by check --sheet.
function Slide(title, opt = {}) {
  const node = document.createElement("section");
  node.className = "slide";
  getStage().appendChild(node);
  const s = { node, nodes: {}, init: {}, steps: [], layouts: [], handout: opt.handout || null };
  deckSlides.push(s);
  if (!opt.cover) {
    const rule = document.createElement("div"); rule.className = "rule"; node.appendChild(rule);
    if (THEME.logo) {
      const logo = document.createElement("img"); logo.className = "logo"; logo.alt = "";
      logo.src = asset(THEME.logo);
      node.appendChild(logo);
    }
    add(s, "pno", String(deckSlides.length), 46, 852, { cls: "pno" });
  }
  if (title) add(s, "title", title, 80, 82, { cls: "title", a: "l" });
  return s;
}

/* ---- opening and closing slides: theme photo, logo, accent rules, title, presenter ---- */
function coverSlide() {
  const s = Slide(null, { cover: true });
  if (THEME.coverImage)
    add(s, "bg", `<img src="${asset(THEME.coverImage)}" alt="" style="width:1600px;height:900px;display:block">`, 0, 0, { a: "tl" });
  if (THEME.logo)
    add(s, "clogo", `<img src="${asset(THEME.logo)}" alt="" style="width:129px;height:129px;display:block">`, 1420, 113);
  return s;
}
const accentRule = (s, id, x1, x2, y) => add(s, id, "", (x1 + x2) / 2, y, { w: x2 - x1, h: 4, css: "background:var(--blue)" });
const who = (o) => ({ name: o.name ?? THEME.presenter.name ?? "", role: o.role ?? THEME.presenter.role ?? "" });

// Cover({kicker, title, subtitle, name, role, titleSize})
function Cover(o) {
  const s = coverSlide(), p = who(o);
  accentRule(s, "r1", 96, 194, 102);
  add(s, "kick", o.kicker ?? THEME.kicker, 80, 244, { a: "l", css: "font-size:23px;font-weight:700;color:var(--blue);letter-spacing:1.5px" });
  add(s, "ttl", o.title, 78, 334, { a: "l", css: `font-size:${o.titleSize || 91}px;font-weight:700;color:var(--ink)` });
  s.layouts.push(() => {                                   // long titles shrink to stay left of the photo
    const n = s.nodes.ttl;
    let fs = o.titleSize || 91;
    while (n.offsetWidth > 820 && fs > 50) { fs -= 2; n.style.fontSize = fs + "px"; }
  });
  if (o.subtitle) add(s, "sbt", o.subtitle, 80, 437, { a: "l", css: "font-size:34px;color:var(--muted)" });
  accentRule(s, "r2", 96, 203, 573);
  add(s, "name", p.name, 80, 634, { a: "l", css: "font-size:44px;font-weight:700;color:var(--ink)" });
  add(s, "role", p.role, 80, 689, { a: "l", css: "font-size:29px;font-weight:700;color:var(--blue)" });
  return s;
}

// Closing({title, subtitle, name, role}) — e.g. "Let's Build It." / "Thank you."
function Closing(o) {
  const s = coverSlide(), p = who(o);
  accentRule(s, "r1", 80, 160, 53);
  add(s, "ttl", o.title, 76, 378, { a: "l", css: "font-size:98px;font-weight:700;color:var(--ink)" });
  if (o.subtitle) add(s, "sbt", o.subtitle, 80, 468, { a: "l", css: "font-size:34px;color:var(--muted)" });
  accentRule(s, "r2", 80, 187, 569);
  add(s, "name", p.name, 80, 628, { a: "l", css: "font-size:40px;font-weight:700;color:var(--ink)" });
  add(s, "role", p.role, 80, 677, { a: "l", css: "font-size:27px;font-weight:700;color:var(--blue)" });
  return s;
}

function startDeck() {
  const stage = getStage();
  deckPlayer = makePlayer(deckSlides, stage);
  window.deckInfo = () => ({ slide: deckPlayer.cur.slide, step: deckPlayer.cur.step, playing: deckPlayer.playing,
    steps: deckSlides.map(s => s.steps.length), handout: deckSlides.map(s => s.handout || [s.steps.length]) });
  window.deckShow = (i, k) => deckPlayer.show(i, k);
  document.addEventListener("keydown", e => {
    if (["ArrowRight", " ", "PageDown", "Enter"].includes(e.key)) { e.preventDefault(); deckPlayer.next(); }
    else if (["ArrowLeft", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); deckPlayer.prev(); }
    else if (e.key === "Home") deckPlayer.show(0, 0);
    else if (e.key === "f" || e.key === "F") {
      if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen();
    }
  });
  stage.addEventListener("click", () => deckPlayer.next());
  const fit = () => { stage.style.transform = `scale(${Math.min(innerWidth / 1600, innerHeight / 900)})`; };
  addEventListener("resize", fit);
  fit();
  document.fonts.ready.then(() => {
    deckSlides.forEach(layoutTimeline);
    const m = location.hash.match(/^#(\d+)(?:\.(\d+))?$/);
    if (m) deckPlayer.cur = { slide: Math.min(deckSlides.length, +m[1]) - 1, step: +(m[2] || 0) };
    deckPlayer.renderInstant();
    window.deckReady = true;
  });
}

// 1.0 compatibility: decks call these as globals. The deck bundle (deck-engine/engine.js) installs them.
function installDeckGlobals() {
  Object.assign(window, {
    ENGINE_BASE, THEME, EASE, POP, HIDDEN, VANISH,
    Slide, Cover, Closing, startDeck, add, result, svgPart, sub, lines, inlineRow, grid,
    P, step, show, hide, pulseOn, drawIn, fly, condense, multiply, sweep,
  });
}

Object.assign(Motion, { Slide, Cover, Closing, startDeck, installDeckGlobals, deck: { slides: deckSlides } });

})();
Motion.installDeckGlobals();
