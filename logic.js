/* Lab 9 simulator: the numbers. Pure functions over window.LAB9_DATA (data.js), no DOM.
   Everything the pages show is derived from here, so it can be checked headlessly (node logic.test.js). */
"use strict";
(function (root) {
  const D = root.LAB9_DATA;
  const C = D.constants;                       // s_pb_lz77, s_pb_rle, control_bytes, t_swap_fixed
  const LZ = 1, RLE = 2;
  const name = (c) => (c === LZ ? "LZ77" : "RLE");
  const other = (c) => (c === LZ ? RLE : LZ);
  const BAUDS = [115200, 1000000, 2000000, 4000000];          // index = SET_BAUD argument
  const DIVS = [868, 100, 50, 25];                              // 100 MHz / baud
  const CRC = { [LZ]: "C234F2F4", [RLE]: "D677E437" };          // zlib.crc32 of build_lab9/partial_*.bin
  const pbBytes = (c) => (c === LZ ? C.s_pb_lz77 : C.s_pb_rle);

  /* ---- the two predictors, exactly as exported (NumPy MLP and the sklearn tree) ---- */
  function runMlp(x) {
    const m = D.mlp;
    const norm = x.map((v, i) => (v - m.x_mean[i]) / m.x_std[i]);
    const h1 = m.W0.map((row, r) => Math.max(0, row.reduce((s, w, j) => s + w * norm[j], m.b0[r])));
    const h2 = m.W1.map((row, r) => Math.max(0, row.reduce((s, w, j) => s + w * h1[j], m.b1[r])));
    const out = m.W2[0].reduce((s, w, j) => s + w * h2[j], m.b2[0]);
    return { ratio: Math.min(2, Math.max(0, out * m.y_std + m.y_mean)), norm, h1, h2 };
  }
  function runTree(x) {
    const t = D.tree, path = [];
    let node = 0;
    while (t.left[node] !== -1) {
      const f = t.feature[node], thr = t.threshold[node], left = x[f] <= thr;
      const next = left ? t.left[node] : t.right[node];
      path.push({ node, feature: D.feature_names[f], value: x[f], thr, left, next });
      node = next;
    }
    return { ratio: Math.min(2, Math.max(0, t.value[node])), leaf: node, path };
  }

  /* ---- the swap rule ---- */
  // Time to swap the slot to codec c: PREP_SWAP + LOAD_PR (bitstream) + RESUME over the UART, plus a fixed part.
  const swapCost = (c, baud) => (pbBytes(c) + C.control_bytes) * 10 / baud + C.t_swap_fixed;
  // Swap iff the return-trip time the other codec saves beats the swap. Both sides are bytes x 10/baud.
  function decide(cLz, cRle, loaded, baud) {
    const o = other(loaded);
    const cLoaded = loaded === LZ ? cLz : cRle, cOther = o === LZ ? cLz : cRle;
    const gain = (cLoaded - cOther) * 10 / baud, cost = swapCost(o, baud);
    const sw = gain > cost;
    return { target: sw ? o : loaded, sw, gain, cost, other: o,
             reason: sw ? `${name(o)} saves ${gain.toFixed(3)} s > swap ${cost.toFixed(3)} s`
                        : `stay ${name(loaded)}: gain ${gain.toFixed(3)} s <= swap ${cost.toFixed(3)} s` };
  }
  // The byte saving at which a swap to c starts paying off (independent of baud except the tiny fixed part).
  const breakEven = (c, baud) => Math.round(pbBytes(c) + C.control_bytes + C.t_swap_fixed * baud / 10);

  /* ---- deciders: predicted sizes and the decide time each one costs on the Pi ---- */
  const DECIDERS = [
    { value: "mlp", label: "MLP (deployed)" },
    { value: "tree", label: "Decision tree" },
    { value: "exact", label: "Exact (pure Python)" },
    { value: "sampled64", label: "Sampled-64" },
    { value: "stay", label: "Stay (Lab 8)" },
  ];
  function predict(it, decider) {
    const hw = it.hw || {};
    const pick = (k, bench) => (hw[k] !== undefined ? hw[k] : bench / 1000);   // board-run time, else Pi bench
    let lz = it.c_lz77, s = 0;
    if (decider === "mlp") { lz = Math.round(runMlp(it.features).ratio * it.pixels); s = pick("mlp_decide_s", it.bench_ms.mlp); }
    else if (decider === "tree") { lz = Math.round(runTree(it.features).ratio * it.pixels); s = pick("tree_decide_s", it.bench_ms.tree); }
    else if (decider === "exact") { s = pick("exact_decide_s", it.bench_ms.exact); }
    else if (decider === "sampled64") { lz = it.sampled64_lz77; s = it.bench_ms.sampled64 / 1000; }
    return { lz, rle: it.c_rle, s };
  }

  /* ---- transfer time ----
     At 4 Mbaud the board measured every demo image with the codec it used. Everything else uses a model
     fitted to those 10 measurements: wire bytes x 10/baud + 0.31 ms per 256 B chunk (+0.36 ms when LZ77
     compresses) + 1.46 us per returned byte. Within 6 % on the larger images, pessimistic on the 640x480 one. */
  const PER_CHUNK = 0.000311, LZ_CHUNK = 0.000356, PER_OUT = 1.458e-6;
  const outBytes = (it, c) => (c === LZ ? it.c_lz77 : it.c_rle);
  function transfer(it, c, baud) {
    if (baud === 4000000 && it.measured && it.measured[c] !== undefined) return { s: it.measured[c], src: "measured" };
    const chunks = Math.ceil(it.pixels / 256), out = outBytes(it, c);
    const wire = (it.pixels + 22 * chunks + out + 24) * 10 / baud;   // 16 B request + 6 B reply header per chunk
    return { s: wire + chunks * (PER_CHUNK + (c === LZ ? LZ_CHUNK : 0)) + out * PER_OUT, src: "model" };
  }
  // Which codec each demo image used on the board: the grouped run always used the smaller one,
  // the given-order MLP run kept LZ77 for image 1. Attach the measured times per codec.
  (function attachMeasured() {
    let loaded = LZ;
    D.demo.forEach(it => {
      const best = it.c_lz77 < it.c_rle ? LZ : RLE;
      it.measured = { [best]: it.hw.grouped_transfer_s };
      const d = decide(Math.round(runMlp(it.features).ratio * it.pixels), it.c_rle, loaded, 4000000);
      loaded = d.target;
      if (d.target !== best) it.measured[d.target] = it.hw.mlp_transfer_s;
    });
  })();

  /* ---- one image, and a whole run ---- */
  function step(it, decider, loaded, baud, forced) {
    const p = predict(it, decider);
    let d;
    if (forced) d = forced;
    else if (decider === "stay") d = { target: loaded, sw: false, gain: 0, cost: 0, other: other(loaded), reason: `stay ${name(loaded)} (Lab 8: never swaps)`, stay: true };
    else d = decide(p.lz, p.rle, loaded, baud);
    const tr = transfer(it, d.target, baud);
    return { it, loaded, pred: p, dec: d, decideS: decider === "stay" ? 0 : p.s,
             swapS: d.sw ? swapCost(d.target, baud) : 0, tr, out: outBytes(it, d.target),
             chunks: Math.ceil(it.pixels / 256) };
  }
  // Plans the run up front (the animation then just plays the events).
  function planRun(items, decider, order, baud, start = LZ) {
    const notes = [], events = [];
    if (order === "grouped" && decider !== "stay") {
      const preds = items.map(it => ({ it, p: predict(it, decider) }));
      const tPlan = preds.reduce((s, q) => s + q.p.s, 0);
      const o = other(start);
      const gainOf = (q) => ((start === LZ ? q.p.lz : q.p.rle) - (o === LZ ? q.p.lz : q.p.rle)) * 10 / baud;
      const movers = preds.filter(q => gainOf(q) > 0);
      const total = movers.reduce((s, q) => s + gainOf(q), 0), cost = swapCost(o, baud);
      const doSwap = total > cost;
      const stay = doSwap ? preds.filter(q => !movers.includes(q)) : preds, move = doSwap ? movers : [];
      notes.push(`grouped: decision pass over ${preds.length} images took ${tPlan.toFixed(2)} s`);
      notes.push(`grouped: ${move.length} image(s) prefer ${name(o)}, total gain ${total.toFixed(3)} s vs one swap ${cost.toFixed(3)} s -> ${doSwap ? "one swap" : "no swap"}`);
      let loaded = start;
      [...stay, ...move].forEach((q, k) => {
        const want = move.includes(q) ? o : start;
        const forced = { target: want, sw: want !== loaded, gain: total, cost, other: o, grouped: true, reason: `grouped plan: ${name(want)}` };
        const e = step(q.it, decider, loaded, baud, forced);
        e.decideS = tPlan / items.length;
        events.push(e);
        loaded = want;
      });
      return { notes, events, grouped: { total, cost, doSwap, moved: move.length } };
    }
    let loaded = start;
    items.forEach(it => { const e = step(it, decider, loaded, baud); events.push(e); loaded = e.dec.target; });
    return { notes, events };
  }
  const totals = (events) => events.reduce((t, e) => ({
    decide: t.decide + e.decideS, swaps: t.swaps + (e.dec.sw ? 1 : 0), swapS: t.swapS + e.swapS,
    transfer: t.transfer + e.tr.s, total: t.total + e.decideS + e.swapS + e.tr.s, n: t.n + 1 }),
    { decide: 0, swaps: 0, swapS: 0, transfer: 0, total: 0, n: 0 });

  /* ---- the codecs, token by token (host/lz77_ref.py rules: distance 3..16, length 3..min(8, distance),
     smallest distance wins ties; RLE: runs <= 255). Hardware works on 256 B chunks. ---- */
  function rleTokens(a) {
    const t = [];
    for (let i = 0; i < a.length;) {
      let r = 1;
      while (i + r < a.length && a[i + r] === a[i] && r < 255) r++;
      t.push({ at: i, n: r, v: a[i], bytes: 2 });
      i += r;
    }
    return t;
  }
  function lz77Tokens(a) {
    const t = [];
    for (let pos = 0; pos < a.length;) {
      let bd = 0, bl = 0;
      for (let d = 3; d <= Math.min(16, pos); d++) {
        const lim = Math.min(d, 8, a.length - pos);
        let l = 0;
        while (l < lim && a[pos + l] === a[pos - d + l]) l++;
        if (l > bl) { bl = l; bd = d; }
      }
      if (bl >= 3) { t.push({ at: pos, n: bl, d: bd, match: true, bytes: 3 }); pos += bl; }
      else { t.push({ at: pos, n: 1, v: a[pos], match: false, bytes: 2 }); pos += 1; }
    }
    return t;
  }
  const chunked = (u8, f) => { let s = 0; for (let i = 0; i < u8.length; i += 256) s += f(u8.subarray(i, i + 256)); return s; };
  const rleBytes = (u8) => chunked(u8, c => 2 * rleTokens(c).length);
  function lz77Bytes(u8) {           // same as lz77Tokens, without allocating tokens
    return chunked(u8, a => {
      let b = 0;
      for (let pos = 0; pos < a.length;) {
        let bl = 0;
        for (let d = 3; d <= Math.min(16, pos); d++) {
          const lim = Math.min(d, 8, a.length - pos);
          let l = 0;
          while (l < lim && a[pos + l] === a[pos - d + l]) l++;
          if (l > bl) bl = l;
        }
        if (bl >= 3) { b += 3; pos += bl; } else { b += 2; pos += 1; }
      }
      return b;
    });
  }
  // The 10 features of pi/features.py (up to 1024 evenly spaced full chunks for the lag statistics).
  function features(u8) {
    const n = u8.length, hist = new Int32Array(256);
    for (let i = 0; i < n; i++) hist[u8[i]]++;
    let entropy = 0, distinct = 0;
    for (let b = 0; b < 256; b++) if (hist[b]) { distinct++; const p = hist[b] / n; entropy -= p * Math.log2(p); }
    const rle = rleBytes(u8), runs = rle / 2;
    const nFull = Math.floor(n / 256), k = Math.min(nFull, 1024);
    let eq1 = 0, any3 = 0, short3 = 0;
    const lag = new Float64Array(14);
    for (let ci = 0; ci < k; ci++) {
      const base = (nFull <= 1024 ? ci : Math.round(ci * (nFull - 1) / 1023)) * 256;
      for (let j = 1; j < 256; j++) if (u8[base + j] === u8[base + j - 1]) eq1++;
      const anyRow = new Uint8Array(256), shortRow = new Uint8Array(256);
      for (let d = 3; d <= 16; d++) {
        let cnt = 0;
        for (let j = d; j < 256; j++) {
          if (u8[base + j] === u8[base + j - d]) {
            cnt++;
            if (j <= 253 && u8[base + j + 1] === u8[base + j + 1 - d] && u8[base + j + 2] === u8[base + j + 2 - d]) {
              anyRow[j] = 1; if (d <= 8) shortRow[j] = 1;
            }
          }
        }
        lag[d - 3] += cnt / (256 - d);
      }
      for (let j = 0; j < 256; j++) { any3 += anyRow[j]; short3 += shortRow[j]; }
    }
    let lagMax = 0, lagSum = 0;
    for (let i = 0; i < 14; i++) { const v = k ? lag[i] / k : 0; lagMax = Math.max(lagMax, v); lagSum += v; }
    return [Math.log2(n), rle / n, Math.log2(n / Math.max(runs, 1)), entropy / 8, distinct / 256,
            k ? eq1 / (k * 255) : 0, lagMax, lagSum / 14, k ? any3 / (k * 256) : 0, k ? short3 / (k * 256) : 0];
  }

  /* ---- FTDI latency timer: 04_photo_1080x1920 with RLE at 4 Mbaud (8,100 chunks, 13.49 s measured).
     Assumption: a short reply waits on average half the timer; 0.046 ms/chunk of other overhead makes
     1 ms reproduce the measured time. ---- */
  function ftdi(ms) {
    const chunks = 8100, wire = (2073600 + 22 * chunks + 1374522 + 24) * 10 / 4e6;
    const usb = chunks * (0.046 + ms / 2) / 1000;
    return { chunks, wire, usb, total: wire + usb };
  }

  root.LAB9 = { D, C, LZ, RLE, name, other, BAUDS, DIVS, CRC, pbBytes, runMlp, runTree, swapCost, decide, breakEven,
                DECIDERS, predict, transfer, step, planRun, totals, rleTokens, lz77Tokens, rleBytes, lz77Bytes,
                features, ftdi };
})(typeof window !== "undefined" ? window : globalThis);
