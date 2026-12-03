/* Lab 9 simulator: six pages on motion-kit. Every number comes from logic.js (window.LAB9) over data.js. */
"use strict";
const { signal, computed, effect, untrack, html, each, mount, router, navigate, route, scene, Button, Toggle, Slider,
        Select, Panel, Grid, Split, Row, Table, StatStrip, Stepper, NumberToken, Pipeline, toast } = Motion;
const L = window.LAB9, D = L.D, { LZ, RLE } = L;

/* ---------- helpers ---------- */
const raw = (s) => { const t = document.createElement("template"); t.innerHTML = s; return t.content; };
const n0 = (v) => Math.round(v).toLocaleString("en-US");
const sec = (v, d = 2) => (v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + " s";
const ms = (s) => (s * 1000 < 100 ? (s * 1000).toFixed(1) : n0(s * 1000)) + " ms";
const mb = (b) => (b / 1e6).toFixed(2) + " MB";
const baudTxt = (b) => (b >= 1e6 ? b / 1e6 + " Mbaud" : n0(b) + " baud");
const short = (nm) => nm.replace(/\.(png|jpg|jpeg)$/i, "");
const sleep = (t) => new Promise(r => setTimeout(r, t));
const codecCls = (c) => (c === LZ ? "lz" : "rle");
const hex8 = (v) => (v >>> 0).toString(16).toUpperCase().padStart(8, "0");
const spaced = (h) => h.match(/../g).join(" ");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- the board, shared by every page ---------- */
const hw = { codec: signal(LZ), iso: signal(false), busy: signal(false), baudIdx: signal(3), fault: signal(false) };
const beat = signal(true);
setInterval(() => beat.set(!beat()), 500);                  // LD0: 1 Hz heartbeat from the static shell

const Led = (label, on, color, title) =>
  html`<span class=${() => "led " + color + (on() ? " on" : "")} title=${title}><i></i>${label}</span>`;
const Key = (color, label) => html`<span class="key"><span class="sw" style=${"background:" + color}></span>${label}</span>`;

function Board() {
  const slot = () => (hw.fault() ? "corrupt, isolated" : hw.iso() ? "isolated" : L.name(hw.codec()));
  const slotCls = () => "cdot " + (hw.iso() || hw.fault() ? "iso" : codecCls(hw.codec()));
  const tip = "On the real board every LED is green; colours here match the page's key.";
  return html`<div class="board">
    ${Led("LD0 heartbeat", beat, "g", "LD0: 1 Hz counter in the static shell. It never stops, even during a swap. " + tip)}
    ${Led("LD1 isolated", hw.iso, "o", "LD1: rp_isolation clamps the slot's outputs. " + tip)}
    ${Led("LD2 PR busy", hw.busy, "o", "LD2: icap_loader is writing ICAPE2. " + tip)}
    ${Led("LD3", () => (hw.baudIdx() & 1) === 1, "b", "LD3/LD4: baud index in binary. " + tip)}
    ${Led("LD4", () => (hw.baudIdx() & 2) === 2, "b", "LD3/LD4: baud index in binary. " + tip)}
    <span class="sep"></span>
    <span>slot <b><span class=${slotCls}></span>${slot}</b></span>
    <span>link <b>${() => baudTxt(L.BAUDS[hw.baudIdx()])}</b></span>
  </div>`;
}

const PAGES = [["/", "Pipeline"], ["/icap", "ICAP"], ["/baud", "Baud"], ["/ml", "Decide"], ["/cli", "CLI"], ["/results", "Results"]];
function Nav() {
  return html`<nav class="nav">${PAGES.map(([p, t], i) =>
    html`<a href=${"#" + p} class=${() => (route().path === p ? "on" : "")}><span class="nn">${i + 1}</span>${t}</a>`)}</nav>`;
}

function PageHead(kicker, color, title, text) {
  return html`<div class="page-head"><div class="kicker" style=${"color:" + color}>${kicker}</div>
    <h1>${raw(title)}</h1><p>${raw(text)}</p></div>`;
}

function TryThis(items) {
  return html`<details class="try check"><summary><b>Check yourself</b><span>${items.length} questions · predict, then try it</span></summary>
    <ol class="try-list">${items.map(([q, a]) => {
      const open = signal(false);
      return html`<li class=${() => "try-item" + (open() ? " open" : "")}>${raw(q)}
        <button type="button" class="mk-btn mk-btn-ghost try-btn" @click=${() => open.set(!open())}>${() => (open() ? "Hide answer" : "Show answer")}</button>
        <div class="try-a"><div><p>${raw(a)}</p></div></div></li>`;
    })}</ol></details>`;
}

// The swap rule as two bars on one seconds scale.
function SwapBars(gain, cost, explain) {
  const scale = () => Math.max(Math.abs(gain()), cost(), 1e-6) * 1.08;
  const fmt = (v) => sec(v, 3);
  return html`<div class="swapbars">
    <div class="sb-row"><span>Return trip the other codec saves</span>
      <div class="sb-track"><div class="sb-fill fpga" style=${() => `width:${(Math.max(0, gain()) / scale()) * 100}%`}></div></div>
      <span class="sb-val">${NumberToken({ value: gain, format: fmt })}</span></div>
    <div class="sb-row"><span>Time to swap the slot to it</span>
      <div class="sb-track"><div class="sb-fill slot" style=${() => `width:${(cost() / scale()) * 100}%`}></div></div>
      <span class="sb-val">${NumberToken({ value: cost, format: fmt })}</span></div>
    <div class="explain">${explain}</div></div>`;
}

/* =====================================================================================
   Page 1: the seven-step pipeline
   ===================================================================================== */
const items = signal(D.demo.slice());
const cfg = { decider: signal("mlp"), order: signal("given"), baud: signal(4000000), speed: signal(1) };
const sim = {
  stage: signal(-1), token: signal("ready"), done: signal([]), log: signal([]), status: signal({}),
  now: signal(null), wire: signal(""), wireOp: signal(""), icap: signal(0), playing: signal(false), step: signal(""),
};
const run = { plan: null, cursor: 0, gen: 0 };
const simTotals = computed(() => L.totals(sim.done()));
const deciderName = (v) => L.DECIDERS.find(d => d.value === v).label;
const logLine = (t, c = "") => sim.log.set([...untrack(sim.log), { t, c }]);

function resetSim() {
  run.gen++;
  run.cursor = 0;
  run.plan = L.planRun(items(), cfg.decider(), cfg.order(), cfg.baud());
  sim.stage.set(-1); sim.token.set("ready"); sim.done.set([]); sim.status.set({}); sim.now.set(null);
  sim.wire.set(""); sim.wireOp.set(""); sim.icap.set(0); sim.playing.set(false); sim.step.set("");
  hw.codec.set(LZ); hw.iso.set(false); hw.busy.set(false); hw.fault.set(false);
  hw.baudIdx.set(L.BAUDS.indexOf(cfg.baud()));
  sim.log.set([{ t: `ready: ${items().length} images, decider ${deciderName(cfg.decider())}, order ${cfg.order()}, ${baudTxt(cfg.baud())}; slot holds LZ77`, c: "dim" }]);
  run.plan.notes.forEach(n => logLine(n, "dim"));
}
effect(() => { cfg.decider(); cfg.order(); cfg.baud(); items(); untrack(resetSim); });

const STAGES = ["Read", "Decide", "Swap", "Resume", "Send", "Encrypt", "Verify"];

async function playEvent(e, gen) {
  const sp = untrack(cfg.speed);
  const wait = async (t) => { if (sp) await sleep(t / sp); return gen === run.gen; };
  const it = e.it, n = untrack(items).length, k = untrack(sim.done).length + 1;
  const tgt = e.dec.target, sw = e.dec.sw;
  sim.now.set(e);
  sim.status.set({ ...untrack(sim.status), [it.seq]: { k: "run", t: "running" } });
  const stage = (i, tok, txt) => { sim.stage.set(i); sim.token.set(tok); sim.step.set(txt); };

  stage(0, (it.pixels / 1e6).toFixed(2) + " MP", `Read ${it.width}×${it.height} → ${n0(it.pixels)} B grayscale`);
  if (!(await wait(650))) return false;
  const pr = e.pred;
  stage(1, sw ? "swap → " + L.name(tgt) : "stay " + L.name(tgt),
        e.dec.stay ? "Stay decider: never swaps (Lab 8)"
                   : `LZ77 ≈ ${n0(pr.lz)} B · RLE ${n0(pr.rle)} B → ${sw ? "swap" : "stay"} (${ms(e.decideS)})`);
  if (!(await wait(900))) return false;

  if (sw) {
    const pb = L.pbBytes(tgt);
    stage(2, n0(pb) + " B", `Clamp the slot, stream ${n0(pb)} B into ICAPE2`);
    hw.iso.set(true); sim.wire.set("pr"); sim.wireOp.set(`A5 05  LEN ${n0(pb)}  CRC ${spaced(L.CRC[tgt])}`);
    if (!(await wait(250))) return false;
    hw.busy.set(true); sim.icap.set(100);
    if (!(await wait(1100))) return false;
    hw.busy.set(false); sim.wire.set(""); hw.codec.set(tgt);
    stage(3, "PR_DONE", `CRC ok → RESUME as ${L.name(tgt)} (${sec(e.swapS, 3)})`);
    sim.wireOp.set("5A 05 00  PR_DONE · A5 03 RESUME");
    if (!(await wait(700))) return false;
    hw.iso.set(false); sim.icap.set(0);
  } else {
    stage(2, "no swap", `No swap: ${L.name(tgt)} already loaded`);
    if (!(await wait(300))) return false;
  }

  stage(4, n0(e.chunks) + " chunks", `Send ${n0(e.chunks)} × 256 B; ${L.name(tgt)} + AES come back`);
  sim.wire.set("both"); sim.wireOp.set(`A5 01 PROCESS × ${n0(e.chunks)}`);
  if (!(await wait(1500))) return false;
  sim.wire.set("");
  stage(5, mb(e.out), `ENCRYPT_DONE: ${n0(e.out)} B out (${(e.out / it.pixels).toFixed(2)}×)`);
  sim.wireOp.set("A5 08 IMG_END · 5A 08 00 counters");
  if (!(await wait(550))) return false;
  stage(6, "SHA-256 ✓", "Decrypt, decode, SHA-256 match");
  sim.wireOp.set("");
  if (!(await wait(550))) return false;

  const dec = e.dec.stay ? "stay" : `${deciderName(cfg.decider.peek()).split(" ")[0]} ${ms(e.decideS)}`;
  logLine(`[${k}/${n}] ${short(it.name)}  ${it.width}x${it.height}  | ${dec} | ${e.dec.reason}`);
  if (sw) logLine(`        swap → ${L.name(tgt)}: PREP_SWAP, LOAD_PR ${n0(L.pbBytes(tgt))} B, PR_DONE, RESUME OK (${sec(e.swapS, 3)})`, "s");
  logLine(`        ${n0(e.chunks)} chunks, ${n0(e.out)} B back, transfer ${sec(e.tr.s)} (${e.tr.src}), SHA-256 PASS`, e.tr.src === "measured" ? "m" : "");
  sim.done.set([...untrack(sim.done), e]);
  sim.status.set({ ...untrack(sim.status), [it.seq]: sw ? { k: "swap", t: "swap → " + L.name(tgt) } : { k: "stay", t: "stay " + L.name(tgt) } });
  return true;
}

async function playUntil(lastIndex) {
  if (sim.playing()) return;
  const gen = run.gen;
  sim.playing.set(true);
  while (run.cursor <= lastIndex && run.cursor < run.plan.events.length && gen === run.gen) {
    const ok = await playEvent(run.plan.events[run.cursor], gen);
    if (!ok || gen !== run.gen) return;
    run.cursor++;
  }
  sim.playing.set(false);
  if (run.cursor >= run.plan.events.length) {
    const t = simTotals();
    sim.stage.set(-1); sim.token.set("done"); sim.step.set(`Done: ${t.n} images in ${sec(t.total)}`);
    logLine(`SUMMARY ${t.n} images | decide ${sec(t.decide)} | swaps ${t.swaps} (${sec(t.swapS)}) | transfer ${sec(t.transfer)} | total ${sec(t.total)} | verified ${t.n}/${t.n}`, "m");
  }
}
const playAll = () => playUntil(Infinity);
const stepNext = () => playUntil(run.cursor);
async function playImage(seq) {               // fast-forward to the image, then animate it
  if (sim.playing()) return;
  const idx = run.plan.events.findIndex(e => e.it.seq === seq);
  if (idx < run.cursor) resetSim();
  const sp = cfg.speed();
  cfg.speed.set(0);
  await playUntil(idx - 1);
  cfg.speed.set(sp);
  await playUntil(idx);
}

async function addUpload(file) {
  if (!file) return;
  const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch (_) { toast("That file is not an image the browser can read."); return; }
  const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * k)), h = Math.max(16, Math.round(img.naturalHeight * k));
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const cx = cv.getContext("2d"); cx.drawImage(img, 0, 0, w, h);
  const px = cx.getImageData(0, 0, w, h).data, u8 = new Uint8Array(w * h);
  for (let i = 0; i < u8.length; i++) u8[i] = Math.round((px[4 * i] * 299 + px[4 * i + 1] * 587 + px[4 * i + 2] * 114) / 1000);
  const tc = document.createElement("canvas"); tc.width = 160; tc.height = Math.round(160 * h / w);
  tc.getContext("2d").drawImage(cv, 0, 0, tc.width, tc.height);
  const m = D.metrics, MP = u8.length / 1e6, lz = L.lz77Bytes(u8);
  const it = {
    seq: Math.max(...items().map(x => x.seq)) + 1, name: "yours_" + file.name.replace(/\s+/g, "_"), width: w, height: h,
    pixels: u8.length, c_lz77: lz, c_rle: L.rleBytes(u8), sampled64_lz77: lz, features: L.features(u8),
    thumb: tc.toDataURL("image/jpeg", 0.8), hw: {}, yours: true,
    bench_ms: { exact: m.exact.decide_ms_per_MP * MP, mlp: m.mlp.decide_ms_per_MP * MP, tree: m.tree.decide_ms_per_MP * MP, sampled64: m.sampled64.decide_ms_per_MP * MP },
  };
  items.set([...items(), it]);
  toast(`Added ${short(it.name)} (${w}×${h}${k < 1 ? ", scaled to 1024 px" : ""})`);
}

function SystemDiagram() {
  const lane = (cls, on) => html`<div class=${() => "lane " + cls + (on() ? " on" : "")}><i></i><i></i><i></i></div>`;
  const slotCls = () => "blk slot " + (hw.fault() ? "bad" : hw.iso() ? "iso" : codecCls(hw.codec()));
  return html`<div class="sys">
    <div class="sys-box sys-pi"><h4>Raspberry Pi 5 <span>${() => deciderName(cfg.decider())}</span></h4>
      <div class="sys-now">${() => (sim.now() ? short(sim.now().it.name) : "waiting")}</div>
      <div class="sys-step">${() => sim.step() || "Press Play, or click an image"}</div></div>
    <div class="sys-cable">
      <div class="lane-lbl"><span>Pi → FPGA</span><span>pixels / bitstream</span></div>
      ${lane("raw", () => sim.wire() === "both")}
      ${lane("pr", () => sim.wire() === "pr")}
      <div class="lane-lbl"><span>FPGA → Pi</span><span>ciphertext</span></div>
      ${lane("rx", () => sim.wire() === "both")}
      <div class="wire-op">${() => sim.wireOp() || " "}</div>
      <div class="lane-lbl"><span>one USB-UART cable</span><span>${() => baudTxt(cfg.baud())}</span></div></div>
    <div class="sys-box sys-fpga"><h4>Nexys A7-100T <span>static shell stays alive</span></h4>
      <div class="fpga-row">
        <div class="blk"><b>UART + frame_ctrl9</b>static</div>
        <div class=${slotCls}><b>RP slot</b>${() => (hw.iso() ? "clamped (LD1)" : L.name(hw.codec()) + " · 0x0" + hw.codec())}</div>
        <div class="blk"><b>AES-128 CTR</b>static</div></div>
      <div class="icap">icap_loader → ICAPE2 ${() => (hw.busy() ? "· writing frames" : "· idle")}
        <div class="track"><div style=${() => `width:${sim.icap()}%`}></div></div></div></div>
  </div>`;
}

function Console() {
  let el;
  effect(() => { sim.log(); if (el) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; }); });
  return html`<pre class="console" ref=${n => { el = n; }}>${() => sim.log().map(l => html`<div class=${l.c}>${l.t}</div>`)}</pre>`;
}

function PipelinePage() {
  const ev = () => sim.now();
  const gain = computed(() => (ev() ? (ev().dec.stay ? 0 : ev().dec.gain) : 0));
  const cost = computed(() => (ev() ? (ev().dec.stay ? 0 : ev().dec.cost) : 0));
  const explain = () => {
    const e = ev();
    if (!e) return raw("Swap if <code>(C_loaded − C_other)·10/baud &gt; T_swap</code>");
    if (e.dec.stay) return "Lab 8 behaviour: never compares.";
    if (e.dec.grouped) return `Grouped: total gain of all images preferring ${L.name(e.dec.other)} vs one swap.`;
    const be = L.breakEven(e.dec.other, cfg.baud());
    if (e.dec.gain <= 0) return `${L.name(e.dec.other)} would be bigger here: nothing to gain.`;
    return raw(`Break-even: ${L.name(e.dec.other)} must be <b>${n0(be)} B</b> smaller. The baud cancels out.`);
  };
  const verdict = () => {
    const e = ev();
    if (!e) return "No image yet";
    return `${short(e.it.name)}: ${e.dec.sw ? "swap to " + L.name(e.dec.target) : "stay on " + L.name(e.dec.target)}`;
  };
  const t = simTotals;
  return html`
  ${PageHead("1 · Pipeline", "var(--pi-ink)", "The Pi drives the FPGA",
    "Read, decide, swap if it pays, send, verify. Nine real images, timed on the board.")}
  ${Panel({ title: "Run", children: [
    html`<div class="controls">
      ${Select({ label: "Decider", value: cfg.decider, options: L.DECIDERS })}
      ${Select({ label: "Order", value: cfg.order, options: [{ value: "given", label: "Given order" }, { value: "grouped", label: "Grouped (--order grouped)" }] })}
      ${Select({ label: "Baud", value: cfg.baud, options: L.BAUDS.slice().reverse().map(b => ({ value: b, label: baudTxt(b) })) })}
      ${Select({ label: "Speed", value: cfg.speed, options: [{ value: 1, label: "1× readable" }, { value: 4, label: "4× fast" }, { value: 0, label: "Instant" }] })}
      <div class="btns">
      ${Button({ label: "▶ Play all", variant: "primary", onClick: playAll, disabled: sim.playing })}
      ${Button({ label: "Step", onClick: stepNext, disabled: sim.playing })}
      ${Button({ label: "Reset", variant: "ghost", onClick: resetSim })}</div>
    </div>`,
    html`<div class="film" style="margin-top:14px">${each(items, it => it.seq, it => html`
      <button type="button" class=${() => "thumb" + (sim.now() && sim.now().it.seq === it.seq ? " now" : "")} @click=${() => playImage(it.seq)}
              title=${"Simulate " + it.name}>
        <img src=${it.thumb} alt=${it.name}>
        <div class="nm">${it.seq}. ${short(it.name).replace(/^\d+_/, "")}</div>
        <div class="dm">${it.width}×${it.height}${it.yours ? " · yours" : ""}</div>
        <span class=${() => "badge " + ((sim.status()[it.seq] || {}).k || "")}>${() => (sim.status()[it.seq] || { t: "queued" }).t}</span>
      </button>`)}
      <label class="thumb add" title="Add your own image"><input type="file" accept="image/*" @change=${e => addUpload(e.target.files[0])}><span>+</span>Your image</label></div>`,
  ] })}
  ${StatStrip({ items: [
    { label: "Processed", value: () => t().n, format: v => `${Math.round(v)} / ${items().length}` },
    { label: "Deciding", value: () => t().decide, format: v => sec(v) },
    { label: "Swaps", value: () => t().swaps, format: v => String(Math.round(v)), sub: () => sec(t().swapS) },
    { label: "Transfer", value: () => t().transfer, format: v => sec(v) },
    { label: "Total", value: () => t().total, format: v => sec(v) },
    { label: "Verified", value: () => t().n, format: v => (Math.round(v) ? `${Math.round(v)} / ${Math.round(v)}` : "–") },
  ] })}
  ${SystemDiagram()}
  ${Panel({ title: "Current step", children: [html`<div class="pipe-wrap">${Pipeline({ stages: STAGES, at: sim.stage, token: sim.token })}</div>`] })}
  ${Split({ ratio: "1.1fr 1fr", gap: 20,
    left: Panel({ title: "Swap or stay?", children: [
      html`<div class=${() => "verdict" + (ev() && ev().dec.sw ? " swap" : "")} style="margin-bottom:10px">${verdict}</div>`,
      SwapBars(gain, cost, explain)] }),
    right: Panel({ title: "Pi console", children: [Console()] }) })}
  <details class="try"><summary><b>Lab 8 vs Lab 9</b><span>kept and added</span></summary>
    <table class="mk-table" style="margin-top:8px"><thead><tr><th>Layer</th><th>Kept from Lab 8</th><th>Added in Lab 9</th></tr></thead><tbody>
      <tr><td><b>FPGA</b></td><td>Codec slot, isolation, AES-CTR, RAMs, ops 0x01–0x04</td><td>Runtime baud, icap_loader + CRC-32, ops 0x05–0x08, 1 s recovery, LD2–LD4</td></tr>
      <tr><td><b>Pi</b></td><td>Reference codecs</td><td>Protocol, baud ladder, deciders, grouped mode, 3 CLIs</td></tr>
      <tr><td><b>ML</b></td><td>–</td><td>2,998 images, 10 features, MLP 10→32→16→1, tree baseline</td></tr>
    </tbody></table></details>
  ${TryThis([
    ["At 115,200 baud a swap costs ~13 s, not 0.3 s. Fewer swaps?",
     "No, the same 5. Both sides of the rule scale with 10/baud, so the baud cancels. Only the total grows (~35×)."],
    ["Switch Order to <b>Grouped</b>. How many swaps, and how much faster?",
     "1 swap instead of 5, but only 1.6 % faster on the board (123.54 → 121.57 s). Transfer is ~98 % of the time."],
    ["With Decider = <b>Stay (Lab 8)</b>, which image costs the most?",
     "The 4K photo: 12.2 MB with LZ77 vs 7.6 MB with RLE, about 30 s more on the wire."],
  ])}`;
}

/* =====================================================================================
   Page 2: ICAP self-reconfiguration and the fault lab
   ===================================================================================== */
function buildIcapScene(box, target, corrupt) {
  const sc = scene(box, { width: 1100, height: 380 });
  const from = L.other(target), len = L.pbBytes(target), crc = L.CRC[target];
  const bad = hex8(parseInt(crc, 16) ^ 0x00400000);
  const nm = L.name(target), fromNm = L.name(from);
  sc.add("cap", fromNm + " → " + nm + ": press Next step", 550, 32, { cls: "cap" });
  sc.add("frame", "", 300, 70, { cls: "frame", a: "tl", w: 770, h: 290 });
  sc.add("flbl", "Nexys A7 · static region", 322, 94, { cls: "frame-lbl", a: "l" });
  sc.add("pi", `<b>Pi 5</b><span>partial_${nm.toLowerCase()}.bin</span>`, 140, 210, { cls: "box", w: 210, h: 120 });
  sc.add("ld", "<b>icap_loader</b><span>idle</span>", 540, 210, { cls: "box", w: 250, h: 120 });
  sc.add("slot", `<b>RP slot</b><span>${fromNm}</span>`, 880, 210, { cls: "box slotbox", w: 250, h: 130, c: "is-" + codecCls(from) });
  sc.add("clamp", "isolation ON (LD1)", 880, 122, { cls: "clamp", o: 0 });
  sc.add("chip", `A5 05 · LEN ${n0(len)} · CRC ${crc}`, 140, 128, { cls: "chip", o: 0 });
  for (let k = 0; k < 5; k++) sc.add("b" + k, "", 140, 210, { cls: "blob", o: 0 });
  sc.add("res", "", 685, 322, { cls: corrupt ? "bad" : "ok", o: 0 });

  sc.step(sc.P(500, { cap: { h: "1 · PREP_SWAP: clamp the slot" }, clamp: { o: 1 }, slot: { c: "is-iso" } }));
  sc.step(sc.P(450, { cap: { h: "2 · LOAD_PR header: length + CRC" } }),
          sc.fly("chip", 540, 128, 750),
          sc.P(350, { ld: { h: `<b>icap_loader</b><span>expects ${n0(len)} B</span>` } }));
  const stream = [sc.P(400, { cap: { h: "3 · Stream → bit-reverse → ICAPE2" }, ld: { c: "busy" }, slot: { h: "<b>RP slot</b><span>writing…</span>" } }, { gap: -200 })];
  for (let k = 0; k < 5; k++) {
    const got = Math.round(len * (k + 1) / 5);
    stream.push(sc.P(420, { ["b" + k]: { o: 1, x: 540, y: 210 }, ld: { h: `<b>icap_loader</b><span>${n0(got)} / ${n0(len)} B</span>` } }, { gap: -250 }));
    stream.push(sc.P(420, { ["b" + k]: { o: 0, x: 880, y: 210 } }, { gap: -250 }));
  }
  sc.step(stream);
  sc.step(sc.P(500, {
    cap: { h: "4 · Check the CRC-32" }, ld: { c: "", h: `<b>CRC ${corrupt ? bad : crc}</b><span>${corrupt ? "≠ header " + crc : "= header"}</span>` },
    res: { o: 1, h: corrupt ? "PR_CRC: mismatch" : "PR_DONE ✓" },
    slot: corrupt ? { c: "is-bad", h: "<b>RP slot</b><span>damaged</span>" } : {},
  }));
  sc.step(corrupt
    ? sc.P(600, { cap: { h: "5 · No RESUME: slot stays clamped" }, res: { h: "Recover: swap " + nm.toLowerCase() + " again" } })
    : sc.P(600, { cap: { h: "5 · RESUME: release the clamp" }, clamp: { o: 0 }, chip: { o: 0 },
                  slot: { c: "is-" + codecCls(target), h: `<b>RP slot</b><span>${nm} · 0x0${target}</span>` }, res: { h: "RESUME OK ✓ " + nm + " live" } }));
  sc.on("step", ({ step }) => {
    hw.iso.set(step >= 1 && (corrupt || step < 5));
    hw.busy.set(step === 3);
    hw.fault.set(corrupt && step >= 4);
    hw.codec.set(!corrupt && step >= 5 ? target : from);
  });
  return sc;
}

const rev8 = (b) => { let r = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) r |= 1 << (7 - i); return r; };
function buildBitScene(box, byte) {
  const sc = scene(box, { width: 1100, height: 330 });
  const X = (i) => 360 + i * 82, out = rev8(byte), hx = (v) => "0x" + v.toString(16).toUpperCase().padStart(2, "0");
  const bitOf = (v, pos) => (v >> (7 - pos)) & 1;            // pos 0 = MSB, drawn on the left
  sc.add("hin", hx(byte), 150, 92, { cls: "bhex" });
  sc.add("tin", "from UART", 150, 136, { cls: "tag" });
  sc.result("hout", hx(out), 150, 250, { cls: "bhex bout" });
  sc.add("tout", "to ICAPE2", 150, 294, { cls: "tag", o: 0 });
  let wires = "";
  for (let i = 0; i < 8; i++) wires += `<line x1="${X(i)}" y1="122" x2="${X(7 - i)}" y2="222" stroke="#cfc8bc" stroke-width="2.5" stroke-linecap="round"/>`;
  sc.lines("w", wires, { o: 0 });
  for (let i = 0; i < 8; i++) {
    sc.add("lb" + i, "b" + (7 - i), X(i), 40, { cls: "bitlbl" });
    const b = bitOf(byte, i);
    sc.add("t" + i, String(b), X(i), 92, { cls: "bit" + (b ? " one" : "") });
    sc.add("s" + i, "", X(7 - i), 250, { cls: "bit", o: 0.35 });
    sc.add("c" + i, String(b), X(i), 92, { cls: "bit" + (b ? " one" : ""), o: 0 });
  }
  sc.step(sc.P(800, { w: { o: 1 } }));
  const moves = [];
  for (let i = 0; i < 8; i++) moves.push(sc.P(520, { ["c" + i]: { o: 1, x: X(7 - i), y: 250 } }, { gap: -400 }));
  sc.step(moves);
  sc.step(sc.P(520, { hout: { o: 1, s: 1, b: 0 }, tout: { o: 1 } }));
  return sc;
}

function IcapPage() {
  const target = signal(RLE), corrupt = signal(false), byte = signal(0xAA);
  const icapBox = () => {
    const wrap = document.createElement("div"), box = document.createElement("div");
    box.className = "scene-box";
    wrap.append(box);
    const sc = buildIcapScene(box, target(), corrupt());
    wrap.append(Stepper({ scene: sc, labels: { next: "Next step", play: "Play the swap" } }));
    return wrap;
  };
  const bitBox = () => {
    const wrap = document.createElement("div"), box = document.createElement("div");
    wrap.append(box);
    const sc = buildBitScene(box, byte());
    wrap.append(Stepper({ scene: sc }));
    return wrap;
  };
  const SYNC = [0xAA, 0x99, 0x55, 0x66];
  return html`
  ${PageHead("2 · ICAP", "var(--slot-ink)", "The FPGA reconfigures itself",
    "The static shell writes the partial bitstream through <code>ICAPE2</code>. No Vivado, no JTAG.")}
  ${Panel({ title: "A swap, step by step", children: [
    html`<div class="controls" style="margin-bottom:10px">
      ${Select({ label: "Swap to", value: target, options: [{ value: RLE, label: `RLE (${n0(L.pbBytes(RLE))} B)` }, { value: LZ, label: `LZ77 (${n0(L.pbBytes(LZ))} B)` }] })}
      ${Toggle({ label: "Corrupt one bit", value: corrupt })}
      <span class="lead-note">Compressed partials: ${n0(L.pbBytes(LZ))} B / ${n0(L.pbBytes(RLE))} B (Lab 8: 267,954 B)</span></div>`,
    html`${() => icapBox()}`] })}
  ${Panel({ title: "Bit reversal inside icap_loader", children: [
    html`<p class="lead-note" style="margin-top:0">ICAP wants each byte mirrored (b7 ↔ b0). Wiring does it, so the Pi sends Vivado's <code>.bin</code> as is.</p>
    <div class="cmds" style="margin-bottom:8px">${SYNC.map((b, i) => html`<button type="button" class=${() => "mk-btn" + (byte() === b ? " on" : "")} @click=${() => byte.set(b)}>0x${b.toString(16).toUpperCase()}</button>`)}</div>`,
    html`${() => bitBox()}`,
    html`<p class="lead-note">Sync word <code>AA 99 55 66</code> → reversed <code>${SYNC.map(b => rev8(b).toString(16).toUpperCase()).join(" ")}</code> → <b>ICAPE2.I = 0x${SYNC.map(b => rev8(b).toString(16).toUpperCase().padStart(2, "0")).join("")}</b></p>`,
  ] })}
  <div class="note"><b>Build 1 lesson</b> RLE missed timing by −1.522 ns through a static → slot → static path. Registering one check fixed it (+0.53 ns).</div>
  ${TryThis([
    ["Corrupt one bit, then swap cleanly. Why can a fresh LOAD_PR repair the slot?",
     "Only the isolated slot was damaged. Everything that receives bitstreams (UART, frame_ctrl9, icap_loader) is static and untouched."],
    ["The CRC is checked after the bits are written. Why is that safe?",
     "The clamp stays on. Only RESUME after PR_DONE releases it, so damaged logic never drives AES or the UART."],
    ["What if icap_loader skipped the bit reversal?",
     "ICAP never finds the sync word and ignores the rest. Our CRC still passes; RESUME then fails with RM_MISMATCH."],
  ])}`;
}

/* =====================================================================================
   Page 3: baud ladder and the FTDI latency timer
   ===================================================================================== */
function BaudPage() {
  const RUNGS = [3, 2, 1, 0];                    // try order: 4M, 2M, 1M, then the boot rate
  const faults = { 3: signal(false), 2: signal(false), 1: signal(false) };
  const FAULT_TXT = { 3: "Break 4 Mbaud", 2: "Break 2 Mbaud", 1: "Break 1 Mbaud" };
  const state = signal({}), fill = signal({}), log = signal([]), busy = signal(false);
  let gen = 0;
  const say = (t) => log.set([...untrack(log), t]);
  const reset = () => { gen++; state.set({}); fill.set({}); log.set([]); busy.set(false); hw.baudIdx.set(0); };
  async function runLadder() {
    reset();
    const g = gen;
    busy.set(true);
    say("boot at 115,200 (DIV 868)");
    for (const idx of RUNGS) {
      if (g !== gen) return;
      const b = L.BAUDS[idx];
      state.set({ ...untrack(state), [idx]: "trying" });
      if (idx === 0) {
        await sleep(400);
        say("stay at 115,200 (boot rate)");
        state.set({ ...untrack(state), 0: "ok" }); hw.baudIdx.set(0); break;
      }
      say(`SET_BAUD ${idx} → OK, switch to DIV ${L.DIVS[idx]}, 1 s trial`);
      fill.set({ ...untrack(fill), [idx]: 100 });
      await sleep(reduced ? 50 : 1050);
      if (g !== gen) return;
      if (faults[idx]()) {
        say(`  ✗ no valid frame in 1 s → FPGA reverts to 115,200`);
        state.set({ ...untrack(state), [idx]: "fail" });
        await sleep(350);
        continue;
      }
      say(`  ✓ STATUS + 256 B link test OK at ${n0(b)}`);
      state.set({ ...untrack(state), [idx]: "ok" });
      hw.baudIdx.set(idx);
      break;
    }
    if (g === gen) busy.set(false);
  }
  const ft = signal(1);
  const f = computed(() => L.ftdi(ft()));
  const RUNG_LBL = { trying: "trying…", fail: "reverted", ok: "link up" };
  return html`
  ${PageHead("3 · Baud", "var(--fpga-ink)", "Fast link, safe fallback",
    "Try 4 Mbaud first and walk down on failure. Then see why the USB latency timer matters.")}
  ${Split({ ratio: "1.15fr 1fr", gap: 20,
    left: Panel({ title: "Baud ladder", children: [
      html`<div class="controls" style="margin-bottom:12px">
        ${Toggle({ label: FAULT_TXT[3], value: faults[3] })} ${Toggle({ label: FAULT_TXT[2], value: faults[2] })} ${Toggle({ label: FAULT_TXT[1], value: faults[1] })}</div>
      <div class="ladder">${RUNGS.map(idx => html`
        <div class=${() => "rung " + (state()[idx] || "")}><b>${baudTxt(L.BAUDS[idx])}</b>
          <div class="track"><div style=${() => `width:${fill()[idx] || 0}%`}></div></div>
          <span class="st">${() => RUNG_LBL[state()[idx]] || (idx ? "1 s trial" : "boot rate")}</span></div>`)}</div>
      <div class="controls" style="margin-top:12px">${Button({ label: "▶ Run the ladder", variant: "primary", onClick: runLadder, disabled: busy })}${Button({ label: "Reset", variant: "ghost", onClick: reset })}</div>`] }),
    right: Panel({ title: "Log", children: [
      html`<ul class="log">${() => (log().length ? log() : ["Press Run the ladder"]).map(l => html`<li>${l}</li>`)}</ul>`] }) })}
  ${Split({ ratio: "1fr 1fr", gap: 20,
    left: Panel({ title: "Dividers (100 MHz clock)", children: [
      Table({ columns: [
        { key: "i", label: "Index" }, { key: "b", label: "Baud", format: v => n0(v) }, { key: "d", label: "Divider" },
        { key: "err", label: "Error", format: v => v.toFixed(2) + " %" }, { key: "led", label: "LD3 / LD4" },
        { key: "pb", label: "LZ77 swap", format: v => sec(v) } ],
        rows: L.BAUDS.map((b, i) => ({ i, b, d: L.DIVS[i], err: Math.abs(1e8 / L.DIVS[i] - b) / b * 100,
          led: `${i & 1 ? "on" : "off"} / ${i & 2 ? "on" : "off"}`, pb: (L.pbBytes(LZ) + L.C.control_bytes) * 10 / b })) }),
      html`<p class="lead-note">The FT2232H hits the same rates within 1 %.</p>`] }),
    right: Panel({ title: "USB latency timer · 04_photo at 4 Mbaud", children: [
      Slider({ label: "Latency timer", min: 1, max: 16, step: 1, value: ft, format: v => v + " ms" }),
      StatStrip({ items: [
        { label: "Chunks", value: () => f().chunks, format: v => n0(v) },
        { label: "Wire time", value: () => f().wire, format: v => sec(v) },
        { label: "USB waiting", value: () => f().usb, format: v => sec(v) },
        { label: "Total", value: () => f().total, format: v => sec(v) } ] }),
      html`<div class="hbar" style="margin-top:12px">
        <div style=${() => `width:${f().wire / f().total * 100}%;background:var(--fpga)`} title="wire time"></div>
        <div style=${() => `width:${f().usb / f().total * 100}%;background:var(--slot)`} title="USB latency"></div></div>
      <div class="legend" style="margin-top:8px"><span><i class="sw" style="background:var(--fpga)"></i>on the wire</span><span><i class="sw" style="background:var(--slot)"></i>waiting in the FTDI buffer</span></div>
      <p class="lead-note">Model: ½ timer per chunk. 1 ms matches the measured 13.49 s.</p>`] }) })}
  ${TryThis([
    ["Break 4 Mbaud. Why does the FPGA revert by itself?",
     "A broken link can't carry a “go back” message. Silence for 1 s in BAUD_TRIAL is the only signal both sides share."],
    ["Set the timer to 16 ms. Why does that cost more than doubling the baud would save?",
     "Each of the 8,100 replies waits for the timer: ~65 s in total. Doubling the baud saves only ~4.5 s of wire time."],
  ])}`;
}

/* =====================================================================================
   Page 4: the selection rule, the codecs, the MLP and the tree
   ===================================================================================== */
const SAMPLES = {
  doc: { label: "Flat document", arr: Array(24).fill(255) },
  photo: { label: "Smooth photo ramp", arr: [120,120,120,121,121,122,122,122,122,123,123,124,124,124,125,125,126,126,126,127,127,128,128,128] },
  dither: { label: "Dither (period 4)", arr: [20,230,80,190,20,230,80,190,20,230,80,190,20,230,80,190,20,230,80,190,20,230,80,190] },
  texture: { label: "Texture (period 6)", arr: [40,95,180,210,130,60,40,95,180,210,130,60,40,95,180,210,130,60,40,95,180,210,130,60] },
  noise: { label: "Random noise", arr: [17,204,89,142,5,231,64,119,183,42,250,91,13,167,78,215,34,128,244,61,9,176,112,199] },
};
const WHY = {
  doc: "One run is one RLE pair. LZ77 must start with literals, and each copy stops at 8 bytes.",
  photo: "Short runs help RLE. A ramp never repeats 3 bytes, so LZ77 sends literals.",
  dither: "No runs, so RLE pays 2 B per pixel. The pattern repeats every 4, so one 3 B LZ77 copy covers 8 pixels.",
  texture: "Same idea at period 6: any period from 3 to 16 fits LZ77's window.",
  noise: "No runs, no repeats: both codecs double the data.",
  custom: "One RLE token per run. One LZ77 copy covers up to 8 bytes from 3–16 back.",
};

function buildCodecScene(box, a) {
  const sc = scene(box, { width: 1100, height: 420 });
  const n = a.length, cw = Math.min(42, 980 / n), x0 = 60, cx = (i) => x0 + (i + 0.5) * cw, span = (at, k) => x0 + (at + k / 2) * cw;
  const rt = L.rleTokens(a), lt = L.lz77Tokens(a);
  const rB = rt.length * 2, lB = lt.reduce((s, t) => s + t.bytes, 0);
  sc.add("plbl", `${n} pixels (${n} B)`, x0, 40, { cls: "rowlbl", a: "l" });
  a.forEach((v, i) => sc.add("p" + i, String(v), cx(i), 82, { cls: "px", w: cw - 4, h: 38,
    css: `background:rgb(${v},${v},${v});color:${v > 140 ? "#26313d" : "#fffdfa"}` }));
  sc.add("rlbl", "RLE · 2 B per run", x0, 152, { cls: "rowlbl r", a: "l" });
  sc.add("rcnt", "0 B", 1040, 152, { cls: "cnt", a: "c", css: "color:var(--rle-ink)" });
  rt.forEach((t, k) => sc.add("r" + k, `<span>${t.v}</span><small>×${t.n}</small>`, span(t.at, t.n), 200,
    { cls: "tk r", w: t.n * cw - 4, h: 46, o: 0, s: 0.6 }));
  sc.add("llbl", "LZ77 · literal 2 B, copy 3 B", x0, 272, { cls: "rowlbl l", a: "l" });
  sc.add("lcnt", "0 B", 1040, 272, { cls: "cnt", css: "color:var(--lz-ink)" });
  lt.forEach((t, k) => {
    sc.add("l" + k, t.match ? `<span>copy ${t.n}</span><small>${t.d} back</small>` : `<span>${t.v}</span><small>lit</small>`,
      span(t.at, t.n), 320, { cls: "tk " + (t.match ? "m" : "lit"), w: t.n * cw - 4, h: 46, o: 0, s: 0.6 });
    if (t.match) sc.add("src" + k, "", span(t.at - t.d, t.n), 82, { cls: "src", w: t.n * cw, h: 46, o: 0 });
  });
  const win = rB < lB ? "RLE wins" : lB < rB ? "LZ77 wins" : "a tie";
  sc.result("verd", `${rB} B vs ${lB} B: ${win}`, 550, 392, { cls: "cap" });

  const dt = Math.max(70, Math.min(160, 2200 / rt.length));
  let acc = 0;
  sc.step(rt.map((t, k) => { acc += 2; return sc.P(dt + 60, { ["r" + k]: { o: 1, s: 1 }, rcnt: { h: acc + " B" } }, { gap: -60 }); }));
  acc = 0;
  const lp = [];
  const dl = Math.max(90, Math.min(200, 2600 / lt.length));
  lt.forEach((t, k) => {
    acc += t.bytes;
    if (t.match) {
      lp.push(sc.P(260, { ["src" + k]: { o: 1 } }, { gap: 0 }));
      lp.push(sc.P(dl + 80, { ["l" + k]: { o: 1, s: 1 }, lcnt: { h: acc + " B" } }, { gap: 40 }));
      lp.push(sc.P(220, { ["src" + k]: { o: 0 } }, { gap: -180 }));
    } else lp.push(sc.P(dl, { ["l" + k]: { o: 1, s: 1 }, lcnt: { h: acc + " B" } }, { gap: -40 }));
  });
  sc.step(lp);
  sc.step(sc.P(520, { verd: { o: 1, s: 1, b: 0 } }));
  return { sc, rB, lB };
}

function CodecSandbox() {
  const kind = signal("dither"), custom = signal("10 20 30 10 20 30 10 20 30 99 99 99 99 99"), arr = signal(SAMPLES.dither.arr);
  const guess = signal(null), outcome = signal(null);
  const pick = (k) => { kind.set(k); arr.set(SAMPLES[k].arr); guess.set(null); outcome.set(null); };
  const useCustom = () => {
    const v = custom().split(/[\s,]+/).filter(Boolean).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 255).slice(0, 32);
    if (v.length < 3) { toast("Type at least 3 whole numbers from 0 to 255."); return; }
    kind.set("custom"); arr.set(v); guess.set(null); outcome.set(null);
  };
  let cur = null;
  const stage = () => {
    const box = document.createElement("div");
    box.className = "scene-box";
    cur = buildCodecScene(box, arr());
    const wrap = document.createElement("div");
    wrap.append(box, Stepper({ scene: cur.sc, labels: { next: "Next", play: "Play both" } }));
    return wrap;
  };
  const doGuess = async (g) => {
    guess.set(g); outcome.set(null);
    const c = cur;
    c.sc.reset();
    await c.sc.play({ pause: 300 });
    if (c !== cur) return;
    const truth = c.rB < c.lB ? "RLE" : c.lB < c.rB ? "LZ77" : "Tie";
    outcome.set({ ok: truth === g, truth });
  };
  return Panel({ title: "Codec sandbox", children: [
    html`<div class="cmds">${Object.entries(SAMPLES).map(([k, s]) => html`<button type="button" class=${() => "mk-btn" + (kind() === k ? " on" : "")} @click=${() => pick(k)}>${s.label}</button>`)}</div>
    <div class="cs-row" style="margin:10px 0">
      <input class="mk-input" aria-label="Your own pixel values, 3 to 32 numbers from 0 to 255" placeholder="Your pixels: 3–32 values, 0–255" .value=${custom} @input=${e => custom.set(e.target.value)} @keydown=${e => { if (e.key === "Enter") useCustom(); }}>
      ${Button({ label: "Encode", onClick: useCustom })}</div>
    <div class="guess">Smaller output?
      ${["RLE", "LZ77", "Tie"].map(g => html`<button type="button" class=${() => "mk-btn" + (guess() === g ? " on" : "")} @click=${() => doGuess(g)}>${g}</button>`)}
      <span>${() => (outcome() ? html`<span class=${outcome().ok ? "res-ok" : "res-bad"}>${outcome().ok ? "✓ Right" : "✗ No"}: ${outcome().truth === "Tie" ? "a tie" : outcome().truth}</span>` : "")}</span></div>`,
    html`${() => stage()}`,
    html`<div class="why">${() => raw(WHY[kind()])}</div>`,
  ] });
}

const FEAT = [
  ["log_pixels", 16, 24, "log₂ of the pixel count"], ["rle_ratio", 0, 2, "exact RLE size ÷ pixels"],
  ["run_log", 0, 8, "log₂ of the mean run length"], ["entropy", 0, 1, "byte entropy ÷ 8 bits"],
  ["distinct", 0, 1, "distinct grey levels ÷ 256"], ["eq1", 0, 1, "share of equal neighbours"],
  ["eq_lag_max", 0, 1, "best single lag 3–16: share equal"], ["eq_lag_mean", 0, 1, "mean over lags 3–16"],
  ["match3_any", 0, 1, "positions with a 3-byte repeat 3–16 back"], ["match3_short", 0, 1, "the same, lags 3–8 only"],
];

function MlpSvg(mlp) {
  const W = 620, H = 320, cols = [[10, 170], [32, 330], [16, 470], [1, 575]];
  const ys = (n) => Array.from({ length: n }, (_, i) => (n === 1 ? H / 2 : 18 + i * (H - 36) / (n - 1)));
  const m = D.mlp;
  let s = `<svg class="mlp-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="MLP 10-32-16-1, node brightness shows activation">`;
  const link = (W_, from, to, xa, xb, cls) => {
    const ya = ys(from), yb = ys(to);
    W_.forEach((row, r) => {
      const top = row.map((w, j) => [Math.abs(w), j]).sort((p, q) => q[0] - p[0]).slice(0, 3);
      top.forEach(([, j]) => { s += `<line data-l="${cls}" data-r="${r}" data-j="${j}" x1="${xa}" y1="${ya[j]}" x2="${xb}" y2="${yb[r]}" stroke="${row[j] > 0 ? "#5aa2e2" : "#c4554d"}" stroke-width="1" stroke-opacity=".15"/>`; });
    });
  };
  link(m.W0, 10, 32, cols[0][1], cols[1][1], "0");
  link(m.W1, 32, 16, cols[1][1], cols[2][1], "1");
  link(m.W2, 16, 1, cols[2][1], cols[3][1], "2");
  cols.forEach(([n, x], c) => ys(n).forEach((y, i) => {
    s += `<circle data-c="${c}" data-i="${i}" cx="${x}" cy="${y}" r="${c === 1 ? 4.2 : c === 3 ? 9 : 6}" fill="#6a55a8" fill-opacity=".2" stroke="#6a55a8" stroke-opacity=".5"/>`;
  }));
  ys(10).forEach((y, i) => { s += `<text x="${cols[0][1] - 12}" y="${y + 4}" text-anchor="end" font-size="11" fill="#5c636b" font-family="Consolas,monospace">${FEAT[i][0]}</text>`; });
  s += `<text data-out x="${cols[3][1]}" y="${H / 2 + 28}" text-anchor="middle" font-size="12" font-weight="700" fill="#4e3d86"></text>`;
  s += `<text x="${cols[1][1]}" y="${H - 2}" text-anchor="middle" font-size="11" fill="#6b7480">32 ReLU</text><text x="${cols[2][1]}" y="${H - 2}" text-anchor="middle" font-size="11" fill="#6b7480">16 ReLU</text></svg>`;
  const frag = raw(s), svg = frag.firstElementChild;
  effect(() => {
    const r = mlp();
    const acts = [r.norm.map(v => Math.min(1, Math.abs(v) / 2)), r.h1, r.h2, [r.ratio / 2]];
    const mx = acts.map(a => Math.max(1e-9, ...a.map(Math.abs)));
    svg.querySelectorAll("circle").forEach(c => {
      const k = +c.dataset.c, v = Math.abs(acts[k][+c.dataset.i]) / (k === 0 || k === 3 ? 1 : mx[k]);
      c.setAttribute("fill-opacity", (0.08 + 0.85 * v).toFixed(3));
    });
    svg.querySelectorAll("line").forEach(l => {
      const k = +l.dataset.l, src = k === 0 ? acts[0] : k === 1 ? acts[1] : acts[2];
      const v = Math.abs(src[+l.dataset.j]) / (k === 0 ? 1 : mx[k]);
      l.setAttribute("stroke-opacity", (0.06 + 0.5 * v).toFixed(3));
    });
    svg.querySelector("[data-out]").textContent = r.ratio.toFixed(3) + "×";
  });
  return svg;
}

function DatasetChart() {
  const cats = D.categories, W = 640, H = 250, x0 = 40, pw = W - x0 - 10, yMax = 2.1, ph = 190;
  const y = (v) => 10 + ph - v / yMax * ph, bw = pw / cats.length;
  let s = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Median compression ratio per dataset category, LZ77 and RLE">`;
  [0, 0.5, 1, 1.5, 2].forEach(t => { s += `<line x1="${x0}" x2="${W - 10}" y1="${y(t)}" y2="${y(t)}" stroke="${t === 1 ? "#8b8f95" : "#ebe7e0"}" ${t === 1 ? 'stroke-dasharray="4 3"' : ""}/><text x="${x0 - 6}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="#6b7480">${t}×</text>`; });
  cats.forEach((c, i) => {
    const bx = x0 + i * bw + bw * 0.16, w = bw * 0.32;
    [[c.med_lz, "#3aa58f", "LZ77"], [c.med_rle, "#d4a33b", "RLE"]].forEach(([v, col, nm], k) => {
      s += `<rect class="grow" style="animation-delay:${i * 50}ms" x="${bx + k * (w + 2)}" y="${y(v)}" width="${w}" height="${Math.max(1, y(0) - y(v))}" rx="3" fill="${col}"><title>${c.name} (${c.n} images): median ${nm} ${v}×, LZ77 wins ${c.lz_win_pct} %</title></rect>`;
    });
    s += `<text x="${x0 + (i + 0.5) * bw}" y="${H - 34}" text-anchor="middle" font-size="10.5" fill="#5c636b">${c.name}</text>`;
    s += `<text x="${x0 + (i + 0.5) * bw}" y="${H - 20}" text-anchor="middle" font-size="9.5" fill="${c.lz_win_pct > 0 ? "#23715f" : "#8b8f95"}">${c.lz_win_pct > 0 ? c.lz_win_pct + " %" : "–"}</text>`;
  });
  s += `<text x="${W - 10}" y="${H - 4}" text-anchor="end" font-size="10" fill="#6b7480">second row: share of images where LZ77 wins · dashed line: 1× (no change)</text></svg>`;
  return raw(s);
}

function TrainingChart() {
  const hs = D.history, W = 640, H = 230, x0 = 46, pw = W - x0 - 12, ph = 180;
  const vals = hs.flatMap(p => [p.tr, p.va]), lo = Math.log10(Math.min(...vals)), hi = Math.log10(Math.max(...vals));
  const eMax = hs[hs.length - 1].e;
  const X = (e) => x0 + e / eMax * pw, Y = (v) => 10 + (hi - Math.log10(v)) / (hi - lo) * ph;
  const path = (k) => hs.map((p, i) => (i ? "L" : "M") + X(p.e).toFixed(1) + " " + Y(p[k]).toFixed(1)).join(" ");
  let s = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Training and validation loss over ${eMax} epochs, log scale">`;
  for (let d = Math.ceil(lo); d <= Math.floor(hi); d++) s += `<line x1="${x0}" x2="${W - 12}" y1="${Y(10 ** d)}" y2="${Y(10 ** d)}" stroke="#ebe7e0"/><text x="${x0 - 6}" y="${Y(10 ** d) + 4}" text-anchor="end" font-size="11" fill="#6b7480">1e${d}</text>`;
  s += `<line x1="${X(D.best_epoch)}" x2="${X(D.best_epoch)}" y1="10" y2="${10 + ph}" stroke="#8b8f95" stroke-dasharray="4 3"/><text x="${X(D.best_epoch) - 6}" y="22" text-anchor="end" font-size="11" fill="#5c636b">best epoch ${D.best_epoch}</text>`;
  s += `<path class="drawn" pathLength="1" d="${path("tr")}" fill="none" stroke="#5aa2e2" stroke-width="2"/>`;
  s += `<path class="drawn" pathLength="1" style="animation-delay:.5s" d="${path("va")}" fill="none" stroke="#6a55a8" stroke-width="2"/>`;
  [0, 250, 500, 750, 1000].filter(e => e <= eMax).forEach(e => { s += `<text x="${X(e)}" y="${H - 22}" text-anchor="middle" font-size="11" fill="#6b7480">${e}</text>`; });
  s += `<text x="${x0 + pw / 2}" y="${H - 6}" text-anchor="middle" font-size="11" fill="#6b7480">epoch (MSE on the normalised ratio, log scale)</text></svg>`;
  return raw(s);
}

function MlPage({ query }) {
  const feats = FEAT.map(() => signal(0));
  const preset = signal(Math.max(0, Math.min(D.demo.length - 1, +(query.img ?? 0) || 0)));
  const loaded = signal(LZ), baud = signal(4000000), dirty = signal(false);
  const load = (i) => { const it = D.demo[i]; it.features.forEach((v, k) => feats[k].set(v)); dirty.set(false); };
  effect(() => { const i = preset(); untrack(() => load(i)); });
  feats.forEach(f => { let first = true; effect(() => { f(); if (first) { first = false; return; } untrack(() => dirty.set(true)); }); });
  // dirty becomes true on any slider move; load() resets it after setting the values
  const x = computed(() => feats.map(f => f()));
  const mlp = computed(() => L.runMlp(x())), tree = computed(() => L.runTree(x()));
  const px = computed(() => Math.round(2 ** x()[0]));
  const cRle = computed(() => Math.round(x()[1] * px()));
  const cMlp = computed(() => Math.round(mlp().ratio * px()));
  const dec = computed(() => L.decide(cMlp(), cRle(), loaded(), baud()));
  const truth = () => (!dirty() ? D.demo[preset()] : null);
  const fmtR = (v) => v.toFixed(3) + "×";
  const m = D.metrics;
  const metricRows = [["exact", "Exact (pure Python)"], ["mlp", "MLP (deployed)"], ["tree", "Decision tree"], ["sampled64", "Sampled-64"], ["stay", "Stay (Lab 8)"]]
    .map(([k, nm]) => ({ nm, ...m[k] }));
  return html`
  ${PageHead("4 · Decide", "var(--pi-ink)", "Which codec should the slot hold?",
    "Swap only if the bytes saved beat the bitstream. An MLP predicts LZ77's size from 10 features.")}
  ${CodecSandbox()}
  ${Panel({ title: "Workbench", children: [
    html`<div class="controls" style="margin-bottom:12px">
      ${Select({ label: "Image", value: preset, options: D.demo.map((it, i) => ({ value: i, label: short(it.name) })) })}
      ${Select({ label: "Slot holds", value: loaded, options: [{ value: LZ, label: "LZ77" }, { value: RLE, label: "RLE" }] })}
      ${Select({ label: "Baud", value: baud, options: L.BAUDS.slice().reverse().map(b => ({ value: b, label: baudTxt(b) })) })}
      ${Button({ label: "Reset features", variant: "ghost", onClick: () => load(preset()) })}</div>`,
    Split({ ratio: "1fr 1.1fr", gap: 18,
      left: html`<div class="feat">${FEAT.map(([nm, lo, hi, hint], k) => html`<div title=${hint}>
        ${Slider({ label: nm, min: lo, max: hi, step: 0.001, value: feats[k], format: v => v.toFixed(3) })}</div>`)}</div>
        <p class="lead-note">Hover a feature for its meaning.</p>
        <div class=${() => "vbox" + (dec().sw ? " swap" : "")}>
          <div class=${() => "verdict" + (dec().sw ? " swap" : "")}>${() => (dec().sw ? "Swap to " + L.name(dec().target) : "Stay on " + L.name(dec().target))}</div>
          ${SwapBars(computed(() => dec().gain), computed(() => dec().cost),
            () => `LZ77 ≈ ${n0(cMlp())} B · RLE ${n0(cRle())} B · break-even ${n0(L.breakEven(dec().other, baud()))} B`)}</div>`,
      right: html`
        ${StatStrip({ items: [
          { label: "MLP · LZ77", value: () => mlp().ratio, format: fmtR },
          { label: "Tree · LZ77", value: () => tree().ratio, format: fmtR },
          { label: "True LZ77", value: () => (truth() ? truth().c_lz77 / truth().pixels : "–"), format: fmtR },
          { label: "RLE", value: () => x()[1], format: fmtR } ] })}
        ${MlpSvg(mlp)}
        <div class="kicker" style="color:var(--g4);margin-top:8px">Tree path</div>
        <div class="tpath">${each(() => tree().path, p => p.node + (p.left ? "L" : "R"), p => html`<div>${() => {
          const q = tree().path.find(z => z.node === p.node) || p;
          return `${q.feature} = ${q.value.toFixed(3)} ${q.left ? "≤" : ">"} ${q.thr.toFixed(3)} → ${q.left ? "left" : "right"}`;
        }}</div>`)}<div class="leaf">${() => `leaf #${tree().leaf}: LZ77 ratio ${tree().ratio.toFixed(3)}×`}</div></div>`,
    })] })}
  ${Split({ ratio: "1fr 1fr", gap: 20,
    left: Panel({ title: "Dataset · 2,998 images", children: [
      html`<div class="legend"><span><i class="sw" style="background:var(--lz)"></i>median LZ77 ratio</span><span><i class="sw" style="background:var(--rle)"></i>median RLE ratio</span></div>`,
      DatasetChart(),
      html`<p class="lead-note">Photos always favour RLE, so synthetic sets supply LZ77's wins. Split 2,110 / 470 / 418.</p>`] }),
    right: Panel({ title: `Training · ${D.history[D.history.length - 1].e} epochs`, children: [
      html`<div class="legend"><span><i class="sw" style="background:var(--fpga)"></i>train loss</span><span><i class="sw" style="background:var(--pi)"></i>validation loss</span></div>`,
      TrainingChart()] }) })}
  ${Panel({ title: `Test set · ${m._setup.test_images} images`, children: [
    Table({ columns: [
      { key: "nm", label: "Decider" }, { key: "ratio_mae", label: "Ratio MAE", format: v => (v == null || Number.isNaN(v) ? "–" : v.toFixed(4)) },
      { key: "decision_acc", label: "Right", format: v => (v * 100).toFixed(2) + " %" },
      { key: "regret_s", label: "Time lost", format: v => sec(v) },
      { key: "decide_ms_per_MP", label: "ms/MP", format: v => (v ? v.toFixed(1) : "0") },
      { key: "swaps", label: "Swaps" }, { key: "total_s", label: "Total", format: v => sec(v, 1) } ], rows: metricRows }),
    html`<p class="lead-note">The tree decides as well; the MLP predicts the size 1.7× more accurately.</p>`] })}
  ${TryThis([
    ["03_dither, Slot holds = RLE: drag <code>match3_any</code> toward 0.1. Where does the verdict flip?",
     "Near 0.145, where predicted LZ77 passes 1.83× and no longer saves the 152 KB swap. With LZ77 loaded it never flips: RLE is at most 32 KB smaller."],
    ["01_photo: flip Slot holds. Why does the verdict stay put?",
     "RLE saves 47 KB, less than a bitstream, so the slot keeps whatever it has. The answer depends on state, so the model predicts a size, not a label."],
    ["Why does only LZ77 need a model?",
     "RLE size is one cheap run count. Exact LZ77 needs a window search: 2.4 s/MP in Python vs 19 ms/MP for the MLP."],
  ])}`;
}

/* =====================================================================================
   Page 5: CLI tools and the wire protocol
   ===================================================================================== */
const CLIS = [
  { label: "fpga_cli status", cmd: "python -m pi.fpga_cli --port $PORT status",
    req: [["A5", "SOF"], ["04", "OP: STATUS"]], rsp: [["5A", "SOF"], ["04", "STATUS"], ["00", "OK"], ["01", "LZ77"], ["00 00", "LEN=0"]],
    out: "STATUS: RP LZ77 (0x01) at 115,200 baud", exp: "Probes the FPGA and reads back which codec currently occupies the reconfigurable slot." },
  { label: "fpga_cli baud", cmd: "python -m pi.fpga_cli --port $PORT baud",
    req: [["A5", "SOF"], ["06", "OP: SET_BAUD"], ["03", "IDX=3 (4M)"]], rsp: [["5A", "SOF"], ["06", "SET_BAUD"], ["00", "OK (old rate)"], ["...", "then STATUS @ 4M"]],
    out: "STATUS: RP LZ77 (0x01) at 115,200 baud\n  [baud] link up at 4,000,000 baud\nlink at 4,000,000 baud, RP LZ77",
    exp: "Walks the 4M → 2M → 1M → 115.2k ladder, confirms BAUD_TRIAL with STATUS, and passes a 256-byte round-trip link test." },
  { label: "fpga_cli swap rle", cmd: "python -m pi.fpga_cli --port $PORT swap rle",
    req: [["A5", "SOF"], ["05", "OP: LOAD_PR"], ["00 01 B6 74", "LEN=112,244 B"], [spaced(L.CRC[RLE]), "CRC-32"], ["...", ".bin bytes"]],
    rsp: [["5A", "SOF"], ["05", "LOAD_PR"], ["00", "PR_DONE"], ["00", "ISOLATED"], ["00 00", "LEN=0"]],
    out: "PREP_SWAP + LOAD_PR 112,244 B + RESUME RLE ...\nPR_DONE -> RESUME OK: RP RLE after 0.286 s (1 attempt(s)); UART share 0.281 s",
    exp: "Isolates the slot (LD1), streams partial_rle.bin into ICAPE2 (LD2), checks CRC-32, unclamps, and verifies codec_id = 0x02." },
  { label: "fpga_cli corrupt-pr", cmd: "python -m pi.fpga_cli --port $PORT corrupt-pr lz77",
    req: [["A5", "SOF"], ["05", "OP: LOAD_PR"], ["00 02 4A A8", "LEN=150,184 B"], [spaced(L.CRC[LZ]), "GOOD CRC"], ["...", "1 bit flipped!"]],
    rsp: [["5A", "SOF"], ["05", "LOAD_PR"], ["06", "ERR: PR_CRC"], ["00", "STAYS ISOLATED"], ["00 00", "LEN=0"]],
    out: "LOAD_PR with one corrupted bit -> PR_CRC (expected PR_CRC); RP stays isolated\nrecover with:  swap lz77  (or swap rle)",
    exp: "Hardware safety: flipping 1 bit in the bitstream triggers PR_CRC (0x06) and keeps rp_isolation latched on." },
  { label: "fpga_cli send --verify", cmd: "python -m pi.fpga_cli --port $PORT send 06_texture_1366x768.png --verify",
    req: [["A5", "SOF"], ["01", "OP: PROCESS"], ["01 00", "LEN=256"], ["12 B", "AES nonce"], ["...", "256 raw pixels"]],
    rsp: [["5A", "SOF"], ["01", "PROCESS"], ["00", "OK"], ["01", "LZ77"], ["00 85", "LEN=133 (avg for this image)"], ["...", "ciphertext"]],
    out: "06_texture_1366x768.png: 1366x768, 1,049,088 B -> 545,820 B (0.520x) with LZ77 in 8.33 s\nverify: PASS (SHA-256 of decrypted + decoded pixels)",
    exp: "Frames the image with IMG_BEGIN, 256 B PROCESS chunks and IMG_END, then decrypts and decodes on the host and checks SHA-256." },
  { label: "run_pipeline (MLP)", cmd: "python -m pi.run_pipeline --port $PORT --images demo --decider ml/models/mlp.npz --no-numba --t-swap-fixed 0.005 --verify",
    req: [["A5", "SOF"], ["07/01/08", "IMG_BEGIN / PROCESS / IMG_END"]], rsp: [["5A", "SOF"], ["08", "IMG_END"], ["00", "OK"], ["01/02", "CODEC"], ["00 08", "LEN=8"], ["raw + cipher", "8 B counters"]],
    out: "SUMMARY 9 images | decide 0.26 s | swaps 5 (1.61 s) | transfer 121.67 s | total 123.54 s | verified 9/9",
    exp: "Runs the full seven-step loop over a folder with pure NumPy MLP inference (--no-numba matches the Pi 5)." },
  { label: "run_pipeline (grouped)", cmd: "python -m pi.run_pipeline --port $PORT --images demo --decider ml/models/mlp.npz --order grouped --no-numba --t-swap-fixed 0.005 --verify",
    req: [["A5", "SOF"], ["plan", "batch MLP first, at most 1 swap"]], rsp: [["5A", "SOF"], ["08", "IMG_END"], ["00", "OK"], ["01→02", "1 swap only"]],
    out: "grouped: decision pass over 9 images took 0.44 s\ngrouped: 7 image(s) prefer RLE, total gain 19.907 s vs one swap 0.286 s -> one swap\nSUMMARY 9 images | decide 0.44 s | swaps 1 (0.28 s) | transfer 120.84 s | total 121.57 s | verified 9/9",
    exp: "Decides every image up front, runs the LZ77 ones first, swaps once to RLE and finishes the rest: 4 swaps saved." },
  { label: "bench_decide (offline)", cmd: "python -m pi.bench_decide --images demo --models ml/models --out bench_pi.csv",
    req: [["none", "Pi CPU benchmark, no FPGA"]], rsp: [["CSV", "exact / mlp / tree / sampled64 ms"]],
    out: "aarch64 3.13.5  numba=off\n09_photo_3840x2160.jpg  8.29 MP  exact: 21675.5 ms  mlp: 88.7 ms  tree: 91.1 ms  sampled64: 91.2 ms",
    exp: "Measures pure decision latency on the Pi 5 with Numba off, for every decider." },
];
const OPS = [["0x01", "PROCESS", 8, "Compress and AES-CTR encrypt 1–256 raw bytes (+12 B nonce)"], ["0x02", "PREP_SWAP", 8, "Drain the pipeline, isolate the slot (LD1), hold reset"],
  ["0x03", "RESUME", 8, "Unclamp the slot and verify the loaded codec_id"], ["0x04", "STATUS", 8, "Status and active codec (0x00 if isolated)"],
  ["0x05", "LOAD_PR", 9, "Length + CRC-32, then stream the .bin into ICAPE2"], ["0x06", "SET_BAUD", 9, "Reply at the old rate, then a 1 s BAUD_TRIAL at the new one"],
  ["0x07", "IMG_BEGIN", 9, "Declare W, H, pixel count; zero the FPGA counters"], ["0x08", "IMG_END", 9, "Return 8 B ENCRYPT_DONE raw and cipher byte counts"]];
const STATUS = [["0x00", "OK", "Command (or PR_DONE) succeeded"], ["0x01", "BAD_CMD", "Unknown opcode or invalid baud/codec ID"],
  ["0x02", "BAD_LEN", "Invalid payload length (e.g. PR length > 4 MiB or not a multiple of 4)"], ["0x03", "BAD_STATE", "Wrong state (e.g. LOAD_PR without isolation)"],
  ["0x04", "RM_MISMATCH", "RESUME expected a codec the slot does not report"], ["0x05", "PIPE_FAULT", "Compressor/AES watchdog or count fault; recovers in 1 s"],
  ["0x06", "PR_CRC", "CRC-32 mismatch during LOAD_PR; the slot stays isolated"], ["0x07", "PR_TIMEOUT", "Bitstream stalled for more than 1 s"]];

function CliPage() {
  const k = signal(0);
  const toks = (arr, cls) => html`<div class=${"hex " + cls}>${arr.map(([hx, lb], i) => html`<div style=${`animation-delay:${i * 70}ms`}><b>${hx}</b>${lb}</div>`)}</div>`;
  return html`
  ${PageHead("5 · CLI", "var(--fpga-ink)", "The bytes on the wire",
    "Requests start with <code>0xA5</code>, replies with <code>0x5A</code>.")}
  ${Panel({ title: "Command", children: [
    html`<div class="cmds">${CLIS.map((c, i) => html`<button type="button" class=${() => "mk-btn" + (k() === i ? " on" : "")} @click=${() => k.set(i)}>${c.label}</button>`)}</div>`,
    html`${() => { const c = CLIS[k()]; return html`
      <div class="cmdline" style="margin-top:12px">$ ${c.cmd}</div>
      <p class="lead-note">${c.exp}</p>
      <div class="kicker" style="color:var(--fpga-ink)">Request · Pi → FPGA</div>${toks(c.req, "req")}
      <div class="kicker" style="color:var(--pi-ink)">Reply · FPGA → Pi</div>${toks(c.rsp, "rsp")}
      <div class="out">${c.out.split("\n").map((l, i) => html`<div style=${`animation-delay:${200 + i * 160}ms`}>${l}</div>`)}</div>`; }}`] })}
  ${Split({ ratio: "1fr 1fr", gap: 20,
    left: Panel({ title: "Opcodes · Lab 9 shaded", children: [raw(`<table class="mk-table"><thead><tr><th>Op</th><th>Name</th><th>Purpose</th></tr></thead><tbody>${
      OPS.map(([o, n, lab, p]) => `<tr class="${lab === 9 ? "new-op" : ""}"><td><code>${o}</code></td><td><b>${n}</b></td><td>${p}</td></tr>`).join("")}</tbody></table>`)] }),
    right: Panel({ title: "Status codes · Lab 9 shaded", children: [raw(`<table class="mk-table"><thead><tr><th>Code</th><th>Name</th><th>Meaning</th></tr></thead><tbody>${
      STATUS.map(([o, n, p]) => `<tr class="${+o >= 6 ? "new-op" : ""}"><td><code>${o}</code></td><td><b>${n}</b></td><td>${p}</td></tr>`).join("")}</tbody></table>`)] }) })}`;
}

/* =====================================================================================
   Page 6: board results and the quiz
   ===================================================================================== */
const QAS = [
  ["Why swap LZ77 \u2194 RLE instead of two AES cores?",
   "Lab 8 built the reconfigurable partition around the compressor and kept AES static. Lab 9 keeps that boundary and automates the swap."],
  ["What is ICAPE2, and what protects the FPGA from a corrupted bitstream?",
   "The Artix-7's internal configuration port, written by static logic. rp_isolation clamps the slot (LD1); a CRC-32 mismatch returns PR_CRC and the clamp stays on."],
  ["How do you show the static region stays alive during a swap?",
   "LD0, a 1 Hz counter in the static shell, never stops blinking. LD1 shows isolation, LD2 lights for ~0.3 s while ICAP loads."],
  ["How does the link reach 4 Mbaud without bricking itself?",
   "The Pi tries 4M \u2192 2M \u2192 1M \u2192 115.2k. After SET_BAUD the FPGA reverts on its own after 1 s of silence; a 256 B link test confirms the rate."],
  ["What is the selection rule? Why did image 1 stay on LZ77?",
   "Swap if (C_loaded \u2212 C_other)\u00b710/baud > T_swap. Image 1 saves 0.118 s with RLE, but the swap costs 0.286 s."],
  ["Why regression (LZ77 size) rather than a classifier?",
   "The right codec depends on the baud, the bitstream size and what is loaded. A size prediction plugs into the rule for every case."],
  ["Why use ML instead of exact LZ77 on the Pi?",
   "Exact Python LZ77 took 21.4 s on the 4K photo (24 % of the run). The MLP takes 88.7 ms, made the same 5 swaps, and matches 99.5 % of test decisions."],
  ["Why do photos favour RLE, and what makes LZ77 win?",
   "Photos have short runs but rarely repeat 3+ bytes 3\u201316 back. LZ77 wins on repeating patterns: dither 0.71\u00d7 vs 1.97\u00d7, texture 0.52\u00d7 vs 1.97\u00d7."],
  ["Why deploy the MLP when the tree decides as well?",
   "Both decide ~99.5\u201399.8 % right at ~19 ms/MP. The MLP's size error is 1.7\u00d7 lower (MAE 0.0080 vs 0.0137), which matters near break-even. The tree stays as the readable baseline."],
  ["What does grouped mode do?",
   "Decides all images first (0.44 s), runs those that fit the loaded codec, swaps once, finishes the rest: 1 swap, 121.57 s."],
];
const QUIZ_KEY = "lab9-sim-mastered";

function ResultsPage() {
  const logScale = signal(true);
  const LO = Math.log10(5), HI = Math.log10(40000), LIN = 23000;
  const hgt = (v) => (logScale() ? (Math.log10(Math.max(5, v)) - LO) / (HI - LO) : v / LIN) * 100;
  const ticks = () => (logScale() ? [10, 100, 1000, 10000] : [0, 5000, 10000, 15000, 20000]);
  const tLbl = (t) => (t >= 1000 ? t / 1000 + " s" : t + " ms");
  const BENCH = [["exact", "#c2577f", "Exact (Python)"], ["sampled64", "#ab9ae6", "Sampled-64"], ["mlp", "#6a55a8", "MLP (NumPy)"]];
  const hs = D.hardware_summary, maxT = Math.max(...Object.values(hs).map(r => r.total));
  const RUNS = [["Exact", "5 swaps", hs.exact], ["MLP", "5 swaps", hs.mlp], ["Tree", "5 swaps", hs.tree], ["MLP grouped", "1 swap", hs.grouped]];
  let saved;
  try { saved = new Set(JSON.parse(localStorage.getItem(QUIZ_KEY) || "[]")); } catch (_) { saved = new Set(); }
  const mastered = signal(saved), open = signal(new Set());
  const setM = (s) => { mastered.set(s); try { localStorage.setItem(QUIZ_KEY, JSON.stringify([...s])); } catch (_) {} };
  const tog = (sig, i, set = sig.set) => { const s = new Set(sig()); s.has(i) ? s.delete(i) : s.add(i); set(s); };
  let loaded = LZ;
  const hwRows = D.demo.map((im, i) => {
    const pred = Math.round(L.runMlp(im.features).ratio * im.pixels), d = L.decide(pred, im.c_rle, loaded, 4000000);
    loaded = d.target;
    return { im, i, err: (pred - im.c_lz77) / im.c_lz77 * 100, d };
  });
  return html`
  ${PageHead("6 · Results", "var(--good-ink)", "Measured on the board",
    "9 unseen images, 18 MB at 4 Mbaud, 9/9 SHA-256 pass.")}
  ${Split({ ratio: "1fr 1fr", gap: 20,
    left: Panel({ title: "Decide time on the Pi 5", children: [
      html`<div class="controls" style="justify-content:space-between;margin-bottom:8px"><div class="legend" style="margin:0">${BENCH.map(([, c, n]) => html`<span><i class="sw" style=${"background:" + c}></i>${n}</span>`)}</div>
        ${Button({ label: () => "Scale: " + (logScale() ? "log" : "linear"), onClick: () => logScale.set(!logScale()) })}</div>
      <div class="bars"><div class="yax">${() => ticks().map(t => html`<span style=${`bottom:${hgt(t)}%`}>${tLbl(t)}</span>`)}</div>
        <div class="plot">${() => ticks().map(t => html`<div class="gl" style=${`bottom:${hgt(t)}%`}></div>`)}
          ${D.demo.map(im => html`<div class="grp">${BENCH.map(([k, c, n]) => html`<div class="bar" title=${`${im.name} · ${n}: ${im.bench_ms[k].toFixed(1)} ms`}
            style=${() => `height:${Math.max(0.8, hgt(im.bench_ms[k]))}%;background:${c}`}></div>`)}</div>`)}</div>
        <div class="xl">${D.demo.map(im => html`<span>#${im.seq}</span>`)}</div></div>
      <details class="try" style="margin-top:10px"><summary><b>Table</b><span>ms per image</span></summary>
        ${Table({ columns: [{ key: "name", label: "Image", format: short }, { key: "mp", label: "MP", format: v => v.toFixed(2) },
          { key: "exact", label: "Exact" }, { key: "sampled64", label: "Sampled-64" }, { key: "tree", label: "Tree" }, { key: "mlp", label: "MLP" }],
          rows: D.demo.map(im => ({ name: im.name, mp: im.pixels / 1e6, ...Object.fromEntries(Object.entries(im.bench_ms).map(([k, v]) => [k, v.toFixed(1)])) })) })}</details>`] }),
    right: Panel({ title: "Where the time went", children: [
      html`<div class="legend"><span><i class="sw" style="background:var(--pi)"></i>deciding</span><span><i class="sw" style="background:var(--slot)"></i>ICAP swaps</span><span><i class="sw" style="background:var(--fpga)"></i>transfer</span></div>
      <div class="stack-rows">${RUNS.map(([nm, sub, r], i) => html`<div class="srow"><div class="lbl"><b>${nm}</b><small>${sub}</small></div>
        <div class="sbar" title=${`${nm}: decide ${sec(r.decide)}, swaps ${sec(r.swap_s)}, transfer ${sec(r.transfer)}`}>
          <div style=${`width:${r.decide / maxT * 100}%;background:var(--pi);animation-delay:${i * 120}ms`}>${r.decide > 5 ? sec(r.decide, 1) : ""}</div>
          <div style=${`width:${r.swap_s / maxT * 100}%;background:var(--slot);animation-delay:${i * 120 + 80}ms`}></div>
          <div style=${`width:${r.transfer / maxT * 100}%;background:var(--fpga);animation-delay:${i * 120 + 160}ms`}>${sec(r.transfer, 1)}</div></div>
        <div class="tot">${sec(r.total)}</div></div>`)}</div>
      <p class="lead-note">Transfer is ~98 % of every run.</p>`] }) })}
  ${Panel({ title: "Demo images · click a row to inspect", children: [
    html`<div style="overflow-x:auto"><table class="mk-table hw"><thead><tr><th>Image</th><th>LZ77</th><th>RLE</th><th>MLP err</th><th>Action</th><th>Exact</th><th>MLP</th><th>Transfer</th><th>SHA</th></tr></thead>
      <tbody>${hwRows.map(({ im, i, err, d }) => html`<tr tabindex="0" @click=${() => navigate("/ml?img=" + i)} @keydown=${e => { if (e.key === "Enter") navigate("/ml?img=" + i); }}>
        <td><b>${short(im.name)}</b><br><span class="lead-note">${im.width}×${im.height} · ${(im.pixels / 1e6).toFixed(2)} MP</span></td>
        <td>${(im.c_lz77 / im.pixels).toFixed(3)}×</td><td>${(im.c_rle / im.pixels).toFixed(3)}×</td>
        <td>${(err >= 0 ? "+" : "−") + Math.abs(err).toFixed(1)} %</td>
        <td><span class=${"badge " + (d.sw ? "swap" : "stay")}><span class=${"cdot " + codecCls(d.target)}></span>${d.sw ? "swap → " : "stay "}${L.name(d.target)}</span></td>
        <td>${n0(im.bench_ms.exact)} ms</td><td><b>${im.bench_ms.mlp.toFixed(1)} ms</b> (${(im.bench_ms.exact / im.bench_ms.mlp).toFixed(0)}×)</td>
        <td>${sec(im.hw.mlp_transfer_s)}</td><td><span class="badge pass">✓ pass</span></td></tr>`)}</tbody></table></div>`] })}
  ${Panel({ title: "Evaluation questions", children: [
    html`<div class="controls" style="margin-bottom:12px"><b>${() => `${mastered().size} / ${QAS.length} mastered`}</b><span class="grow"></span>
      ${Button({ label: "Open all", onClick: () => open.set(new Set(QAS.map((_, i) => i))) })}
      ${Button({ label: "Close all", onClick: () => open.set(new Set()) })}
      ${Button({ label: "Reset progress", variant: "ghost", onClick: () => setM(new Set()) })}</div>
    <div class="quiz">${QAS.map(([q, a], i) => html`<div class=${() => "qa" + (open().has(i) ? " open" : "") + (mastered().has(i) ? " done" : "")}>
      <div class="qa-q" tabindex="0" role="button" @click=${() => tog(open, i)} @keydown=${e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tog(open, i); } }}>
        <span>Q${i + 1}. ${q}</span>
        <button type="button" class=${() => "mk-btn" + (mastered().has(i) ? " on" : "")} @click=${e => { e.stopPropagation(); tog(mastered, i, setM); }}>${() => (mastered().has(i) ? "Got it ✓" : "Mark as known")}</button></div>
      <div class="try-a"><div><p>${a}</p></div></div></div>`)}</div>`] })}
  <div class="foot"><b>Sources</b> Board runs at 4 Mbaud · <code>bench_decide</code> on the Pi 5 (Numba off) · <code>ml/evaluate.py</code> on 418 images · other bauds and your own images use a model fitted to the 10 measured transfers.</div>`;
}

/* ---------- shell ---------- */
const app = router({ "/": PipelinePage, "/icap": IcapPage, "/baud": BaudPage, "/ml": MlPage, "/cli": CliPage, "/results": ResultsPage, "*": PipelinePage });
effect(() => {
  const path = route().path;
  window.scrollTo(0, 0);
  // a corrupted slot from the ICAP fault lab is repaired when you leave that page
  if (path !== "/icap" && untrack(hw.fault)) { hw.fault.set(false); hw.iso.set(false); hw.busy.set(false); }
});
mount(() => html`
  <header class="top"><div class="top-in">
    <div class="brand-row"><div class="brand">Lab 9 simulator</div>${Nav()}</div>
    ${Board()}</div></header>
  <main class="shell">${app.view}</main>`, "#app");
