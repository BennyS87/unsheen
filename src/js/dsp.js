// Unsheen DSP core — pure functions on Float32Arrays. No DOM.
// Runs in the page's Web Worker, on the main thread, and in Node (for tests).
var DSP = (function () {
  'use strict';

  // ---------------- utilities ----------------
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));
  const undb = (d) => Math.pow(10, d / 20);
  function smoothstep(a, b, x) { if (b <= a) return x >= b ? 1 : 0; const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function rng(seed) { let s = (seed | 0) % 2147483647; if (s <= 0) s += 2147483646; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
  function gauss(r) { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function median(arr, n) { // in-place insertion sort of first n
    for (let i = 1; i < n; i++) { const x = arr[i]; let j = i - 1; while (j >= 0 && arr[j] > x) { arr[j + 1] = arr[j]; j--; } arr[j + 1] = x; }
    return n & 1 ? arr[n >> 1] : 0.5 * (arr[n / 2 - 1] + arr[n / 2]);
  }
  function mono(chs) { if (chs.length === 1) return chs[0]; const n = chs[0].length, o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = 0.5 * (chs[0][i] + chs[1][i]); return o; }
  function stereo(chs) { return chs.length >= 2 ? [chs[0], chs[1]] : [chs[0], chs[0].slice()]; }

  // ---------------- FFT ----------------
  const plans = new Map();
  function plan(n) {
    let p = plans.get(n); if (p) return p;
    const lv = Math.round(Math.log2(n)), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0, x = i; for (let b = 0; b < lv; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { c[i] = Math.cos(2 * Math.PI * i / n); s[i] = Math.sin(2 * Math.PI * i / n); }
    p = { rev, c, s }; plans.set(n, p); return p;
  }
  function fft(re, im, inverse) {
    const n = re.length, p = plan(n), rev = p.rev, sg = inverse ? 1 : -1;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = p.c[k], wi = sg * p.s[k], a = i + j, b = a + half;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  const wins = new Map();
  function hann(n) { let w = wins.get(n); if (w) return w; w = new Float64Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); wins.set(n, w); return w; }

  // Stereo STFT with a look-ahead window of frames. fn(frames, centreIndex, B, N) edits frames[centre] in place
  // (lr/li/rr/ri complex half-spectra). Each frame also carries unmodified mid/side magnitudes mm/sm for neighbours.
  function spectralStereo(L, R, N, hop, la, fn, onProgress) {
    const B = N / 2 + 1, len = L.length, pad = N, total = len + 2 * pad, T = Math.ceil((len + pad) / hop);
    const win = hann(N), oL = new Float64Array(total), oR = new Float64Array(total), ws = new Float64Array(total);
    const re = new Float64Array(N), im = new Float64Array(N), size = 2 * la + 1, ring = new Array(size).fill(null);
    function analyse(t) {
      const s = t * hop - pad;
      for (let i = 0; i < N; i++) { const j = s + i, w = win[i]; if (j >= 0 && j < len) { re[i] = L[j] * w; im[i] = R[j] * w; } else { re[i] = 0; im[i] = 0; } }
      fft(re, im, false);
      const f = { t, hfe: 0, lr: new Float64Array(B), li: new Float64Array(B), rr: new Float64Array(B), ri: new Float64Array(B), mm: new Float32Array(B), sm: new Float32Array(B) };
      for (let k = 0; k < B; k++) {
        const nk = (N - k) % N, zr = re[k], zi = im[k], cr = re[nk], ci = -im[nk];
        const lr = (zr + cr) / 2, li = (zi + ci) / 2, dr = (zr - cr) / 2, di = (zi - ci) / 2;
        f.lr[k] = lr; f.li[k] = li; f.rr[k] = di; f.ri[k] = -dr;
        const mr = (lr + di) / 2, mi = (li - dr) / 2, sr_ = (lr - di) / 2, si = (li + dr) / 2;
        f.mm[k] = Math.hypot(mr, mi); f.sm[k] = Math.hypot(sr_, si);
        if (k > B / 5) f.hfe += f.mm[k] * f.mm[k] + f.sm[k] * f.sm[k];
      }
      return f;
    }
    function synth(f) {
      for (let k = 0; k < B; k++) { re[k] = f.lr[k] - f.ri[k]; im[k] = f.li[k] + f.rr[k]; }
      for (let k = B; k < N; k++) { const m = N - k; re[k] = f.lr[m] + f.ri[m]; im[k] = f.rr[m] - f.li[m]; }
      fft(re, im, true);
      const s = f.t * hop;
      for (let i = 0; i < N; i++) { const w = win[i]; oL[s + i] += re[i] * w; oR[s + i] += im[i] * w; ws[s + i] += w * w; }
    }
    const frames = new Array(size);
    for (let t = 0; t < T + la; t++) {
      ring[t % size] = t < T ? analyse(t) : null;
      const c = t - la; if (c < 0) continue;
      for (let d = -la; d <= la; d++) { const tt = c + d; frames[d + la] = tt >= 0 && tt < T ? ring[tt % size] : null; }
      fn(frames, la, B, N);
      synth(frames[la]);
      if (onProgress && (c & 255) === 0) onProgress(c / T);
    }
    const yL = new Float32Array(len), yR = new Float32Array(len);
    for (let j = 0; j < len; j++) { const w = ws[j + pad]; if (w > 1e-9) { yL[j] = oL[j + pad] / w; yR[j] = oR[j + pad] / w; } }
    return [yL, yR];
  }

  // ---------------- biquads (RBJ) ----------------
  function biquad(type, f, q, gainDb, sr) {
    const A = Math.pow(10, (gainDb || 0) / 40), w = 2 * Math.PI * Math.min(f, sr * 0.49) / sr, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
    else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
    else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
    else if (type === 'peak') { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
    else if (type === 'hs') { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s); a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; }
    else if (type === 'ls') { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s); a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function filt(x, c) { const y = new Float32Array(x.length); let z1 = 0, z2 = 0; for (let i = 0; i < x.length; i++) { const v = x[i], o = c.b0 * v + z1; z1 = c.b1 * v - c.a1 * o + z2; z2 = c.b2 * v - c.a2 * o; y[i] = o; } return y; }
  function filtChain(x, list) { let y = x; for (const c of list) y = filt(y, c); return y; }

  // ---------------- de-shimmer / stereo clean ----------------
  // amount 0..1: pull HF magnitudes toward their short-time median (removes codec flutter and spectral holes)
  // fromHz: where treatment starts; stereoTame 0..1: shrink phasey side signal in that band; lowMono: side removed below this
  function clean(chs, sr, p, onProgress) {
    const [L, R] = stereo(chs);
    const amount = clamp(p.amount ?? 0.5, 0, 1), from = p.fromHz ?? 5000, tame = clamp(p.stereoTame ?? 0, 0, 1), lowMono = p.lowMonoHz ?? 0;
    const width = Math.max(3, (p.smoothing ?? 5) | 1), la = (width - 1) >> 1, N = 2048, hop = 512;
    if (amount === 0 && tame === 0 && lowMono <= 0) return [L.slice(), R.slice()];
    const B = N / 2 + 1, wHF = new Float32Array(B), wSide = new Float32Array(B);
    for (let k = 0; k < B; k++) {
      const f = k * sr / N; wHF[k] = smoothstep(from * 0.7, from, f);
      wSide[k] = (lowMono > 0 ? smoothstep(lowMono * 0.7, lowMono, f) : 1) * (1 - tame * wHF[k]);
    }
    const tmp = new Float64Array(9), tmp2 = new Float64Array(9);
    const guard = clamp(p.protect ?? 0.8, 0, 1);
    return spectralStereo(L, R, N, hop, la, (fr, c, B) => {
      const f = fr[c], pv = fr[c - 1], pv2 = fr[c - 2];
      // transient guard: back off on frames where HF energy jumps (hits), so attacks stay sharp
      let base = pv ? Math.max(pv.hfe, pv2 ? pv2.hfe : 0) : f.hfe;
      const rise = base > 0 ? f.hfe / base : 1, amt = amount * (1 - guard * smoothstep(1.6, 4, rise));
      for (let k = 0; k < B; k++) {
        const w = wHF[k], sw = wSide[k];
        if (w === 0 && sw === 1) continue;
        let n = 0;
        for (let d = 0; d < fr.length; d++) { const g = fr[d]; if (g) { tmp[n] = g.mm[k]; tmp2[n] = g.sm[k]; n++; } }
        const m = f.mm[k], s = f.sm[k];
        let gm = 1, gs = sw;
        if (w > 0 && amt > 0) {
          const medM = median(tmp, n), medS = median(tmp2, n);
          const tm = m + amt * w * (medM - m), ts = s + amt * w * (medS - s);
          gm = m > 1e-12 ? tm / m : 1; gs = (s > 1e-12 ? ts / s : 1) * sw;
        }
        const lr = f.lr[k], li = f.li[k], rr = f.rr[k], ri = f.ri[k];
        const mr = (lr + rr) / 2 * gm, mi = (li + ri) / 2 * gm, sr_ = (lr - rr) / 2 * gs, si = (li - ri) / 2 * gs;
        f.lr[k] = mr + sr_; f.li[k] = mi + si; f.rr[k] = mr - sr_; f.ri[k] = mi - si;
      }
    }, onProgress);
  }

  // ---------------- transient shaper ----------------
  function transient(chs, sr, p) {
    const atk = clamp(p.attack ?? 0, -1, 1), sus = clamp(p.sustain ?? 0, -1, 1);
    if (atk === 0 && sus === 0) return chs.map((c) => c.slice());
    const n = chs[0].length, co = (ms) => Math.exp(-1 / (sr * ms / 1000));
    const aF = co(0.5), aS = co(25), rel = co(120), rS = co(40), rL = co(400), gsm = co(1);
    let eF = 0, eS = 0, eA = 0, eB = 0, g = 0; const gain = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let x = 0; for (const c of chs) { const v = Math.abs(c[i]); if (v > x) x = v; }
      eF = x > eF ? aF * eF + (1 - aF) * x : rel * eF + (1 - rel) * x;
      eS = x > eS ? aS * eS + (1 - aS) * x : rel * eS + (1 - rel) * x;
      eA = x > eA ? aF * eA + (1 - aF) * x : rS * eA + (1 - rS) * x;
      eB = x > eB ? aF * eB + (1 - aF) * x : rL * eB + (1 - rL) * x;
      const ga = db((eF + 1e-6) / (eS + 1e-6)), gb = db((eB + 1e-6) / (eA + 1e-6));
      const target = clamp(atk * Math.min(Math.max(0, ga), 18) * 0.5 + sus * Math.min(Math.max(0, gb), 18) * 0.5, -12, 9);
      g = gsm * g + (1 - gsm) * target; gain[i] = undb(g);
    }
    return chs.map((c) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = c[i] * gain[i]; return o; });
  }

  // ---------------- onset detection (drums) ----------------
  const HOP = 128, WIN = 512;
  function bandEnergy(x) {
    const T = Math.floor(x.length / HOP), e = new Float32Array(T);
    let acc = 0; const sq = new Float32Array(x.length); for (let i = 0; i < x.length; i++) sq[i] = x[i] * x[i];
    // sliding window sum centred on frame
    const cs = new Float64Array(x.length + 1); for (let i = 0; i < x.length; i++) cs[i + 1] = cs[i] + sq[i];
    for (let t = 0; t < T; t++) { const c = t * HOP, a = Math.max(0, c - WIN / 2), b = Math.min(x.length, c + WIN / 2); acc = (cs[b] - cs[a]) / (b - a); e[t] = 10 * Math.log10(acc + 1e-12); }
    return e;
  }
  const LANES = {
    kick: { bands: (sr) => [biquad('lp', 110, 0.707, 0, sr), biquad('lp', 110, 0.707, 0, sr)], minGap: 0.09, meas: 8, note: 36 },
    snare: { bands: (sr) => [biquad('hp', 1200, 0.707, 0, sr), biquad('hp', 1200, 0.707, 0, sr), biquad('lp', 5000, 0.707, 0, sr)], minGap: 0.09, meas: 14, note: 38 },
    hat: { bands: (sr) => [biquad('hp', 7500, 0.707, 0, sr), biquad('hp', 7500, 0.707, 0, sr)], minGap: 0.045, meas: 4, note: 42 },
  };
  function detectLane(x, sr, lane, sens) {
    sens = clamp(sens, 0, 1);
    const L = LANES[lane], y = filtChain(x, L.bands(sr)), e = bandEnergy(y), T = e.length;
    const odf = new Float32Array(T); for (let t = 4; t < T; t++) odf[t] = Math.max(0, e[t] - Math.min(e[t - 4], e[t - 3], e[t - 2] + 0.5));
    const thr = 11 - 8 * sens, range = 6 + 24 * sens, M = L.meas, cand = [];
    for (let t = 4; t < T - M; t++) {
      if (odf[t] < thr) continue;
      let pk = true; for (let d = -2; d <= 2; d++) if (d && odf[t + d] > odf[t]) { pk = false; break; }
      if (!pk) continue;
      let acc = 0; for (let d = 0; d < M; d++) acc += Math.pow(10, e[t + d] / 10); cand.push({ f: t, lvl: 10 * Math.log10(acc / M) });
    }
    const lv = cand.map((h) => h.lvl).sort((a, b) => a - b), ref = lv.length ? lv[Math.floor(lv.length * 0.92)] : 0;
    const gap = Math.round(L.minGap * sr / HOP), hits = [];
    for (const h of cand) {
      if (h.lvl < ref - range) continue;
      const pr = hits[hits.length - 1];
      if (pr && h.f - pr.f < gap) { if (h.lvl > pr.lvl + 3) { pr.f = h.f; pr.lvl = h.lvl; } continue; }
      hits.push(h);
    }
    for (const h of hits) { // sample-accurate onset: first sample over 30% of the local peak
      const c = h.f * HOP, a = Math.max(0, c - 640), b = Math.min(y.length, c + 640);
      let pk = 0; for (let i = a; i < b; i++) { const v = Math.abs(y[i]); if (v > pk) pk = v; }
      let s0 = a; for (let i = a; i < b; i++) if (Math.abs(y[i]) >= pk * 0.3) { s0 = i; break; }
      h.t = s0 / sr;
    }
    return hits.map((h) => ({ t: h.t, v: clamp(undb(h.lvl - ref), 0.15, 1), lane, rel: h.lvl - ref }));
  }
  function detectDrums(chs, sr, p) {
    const x = mono(chs), out = {};
    for (const lane of ['kick', 'snare', 'hat']) out[lane] = p[lane]?.on === false ? [] : detectLane(x, sr, lane, p[lane]?.sens ?? 0.5);
    const near = (list, t, w) => list.some((h) => Math.abs(h.t - t) < w);
    // a snare-band blip that lands on a kick is the beater click unless it is loud in its own band
    out.snare = out.snare.filter((h) => !near(out.kick, h.t, 0.015) || h.rel > -6);
    if (p.hatIgnoresSnare !== false) out.hat = out.hat.filter((h) => !near(out.snare, h.t, 0.025));
    for (const l in out) out[l].forEach((h) => delete h.rel);
    return out;
  }

  // ---------------- drum kits (synthesised one-shots) ----------------
  function oneShot(kind, flavour, sr) {
    const r = rng(kind.length * 977 + flavour.length * 131);
    const F = { tight: { kd: 0.22, kf0: 170, kf1: 52, sd: 0.14, hd: 0.035 }, warm: { kd: 0.38, kf0: 120, kf1: 46, sd: 0.22, hd: 0.06 }, '808': { kd: 0.9, kf0: 95, kf1: 44, sd: 0.18, hd: 0.05 } }[flavour] || {};
    const dur = kind === 'kick' ? F.kd * 2.2 : kind === 'snare' ? F.sd * 2.5 : F.hd * 4;
    const n = Math.ceil(dur * sr), o = new Float32Array(n);
    if (kind === 'kick') {
      let ph = 0;
      for (let i = 0; i < n; i++) { const t = i / sr, f = F.kf1 + (F.kf0 - F.kf1) * Math.exp(-t / 0.035); ph += 2 * Math.PI * f / sr; const env = Math.exp(-t / F.kd) * Math.min(1, t / 0.0015); o[i] = Math.tanh(1.6 * Math.sin(ph) * env) * 0.9; }
      const click = filt(Float32Array.from({ length: Math.ceil(0.004 * sr) }, () => r() * 2 - 1), biquad('hp', 2500, 0.7, 0, sr));
      for (let i = 0; i < click.length; i++) o[i] += click[i] * 0.35 * (1 - i / click.length);
    } else if (kind === 'snare') {
      const noise = filt(filt(Float32Array.from({ length: n }, () => r() * 2 - 1), biquad('hp', 1800, 0.7, 0, sr)), biquad('peak', 5000, 1, 4, sr));
      for (let i = 0; i < n; i++) { const t = i / sr, e1 = Math.exp(-t / 0.05), e2 = Math.exp(-t / F.sd); o[i] = 0.5 * e1 * (Math.sin(2 * Math.PI * 185 * t) + 0.6 * Math.sin(2 * Math.PI * 330 * t)) + 0.55 * noise[i] * e2; o[i] *= Math.min(1, t / 0.001); }
    } else {
      const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21], base = 330, src = new Float32Array(n);
      for (let i = 0; i < n; i++) { const t = i / sr; let s = 0; for (const q of ratios) s += Math.sign(Math.sin(2 * Math.PI * base * q * t)); src[i] = s / 6 * 0.5 + (r() * 2 - 1) * 0.5; }
      const y = filt(filt(src, biquad('hp', 7000, 0.7, 0, sr)), biquad('hp', 7000, 0.7, 0, sr));
      for (let i = 0; i < n; i++) { const t = i / sr; o[i] = y[i] * Math.exp(-t / F.hd) * 1.2; }
    }
    let pk = 0; for (const v of o) pk = Math.max(pk, Math.abs(v)); for (let i = 0; i < n; i++) o[i] /= pk || 1;
    return o;
  }
  // hits: {kick:[...],snare:[...],hat:[...]}; samples: {kick:Float32Array,...}; p: humanise ms, velVar 0..1, level per lane (dB), seed
  function renderDrums(hits, samples, len, sr, p) {
    const L = new Float32Array(len), R = new Float32Array(len), r = rng(p.seed || 7);
    const pan = { kick: 0, snare: 0, hat: p.hatPan ?? 0.15 };
    for (const lane of ['kick', 'snare', 'hat']) {
      const s = samples[lane]; if (!s || !hits[lane]) continue;
      const g0 = undb(p[lane]?.level ?? 0), pl = Math.cos((pan[lane] + 1) * Math.PI / 4), pr = Math.sin((pan[lane] + 1) * Math.PI / 4);
      for (const h of hits[lane]) {
        const jit = (p.humanise || 0) / 1000 * gauss(r) * 0.6, v = clamp(h.v * (1 + (p.velVar || 0) * (r() * 2 - 1) * 0.5), 0.05, 1);
        const st = Math.round((h.t + jit) * sr), g = g0 * Math.pow(v, 1.4);
        for (let i = 0; i < s.length; i++) { const j = st + i; if (j < 0) continue; if (j >= len) break; L[j] += s[i] * g * pl * 1.414; R[j] += s[i] * g * pr * 1.414; }
      }
    }
    return [L, R];
  }

  // ---------------- tempo ----------------
  function tempo(chs, sr) {
    const x = mono(chs), e = bandEnergy(filt(x, biquad('hp', 40, 0.7, 0, sr))), T = e.length, odf = new Float32Array(T);
    for (let t = 2; t < T; t++) odf[t] = Math.max(0, e[t] - e[t - 2]);
    const fr = sr / HOP; let best = 120, bs = -1;
    for (let bpm = 70; bpm <= 180; bpm += 0.25) {
      const lag = fr * 60 / bpm; let s = 0;
      for (let m = 1; m <= 4; m++) { const l = lag * m, li = Math.floor(l), fr_ = l - li; for (let t = 0; t + li + 1 < T; t += 2) s += odf[t] * (odf[t + li] * (1 - fr_) + odf[t + li + 1] * fr_) / m; }
      s *= Math.exp(-0.5 * (Math.log2(bpm / 118) / 0.6) ** 2);
      if (s > bs) { bs = s; best = bpm; }
    }
    return Math.round(best * 10) / 10;
  }

  // ---------------- monophonic pitch → notes (YIN) ----------------
  function pitchNotes(chs, sr, p) {
    const fmin = p.fmin || 35, fmax = p.fmax || 500, D = Math.max(1, Math.round(sr / (fmax * 11)));
    const lpHz = Math.min(fmax * 1.6, sr / D * 0.42);
    const x0 = filtChain(mono(chs), [biquad('lp', lpHz, 0.707, 0, sr), biquad('lp', lpHz, 0.707, 0, sr), biquad('hp', fmin * 0.7, 0.707, 0, sr)]);
    const fs = sr / D, n = Math.floor(x0.length / D), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = x0[i * D];
    const tauMax = Math.ceil(fs / fmin), tauMin = Math.max(2, Math.floor(fs / fmax)), W = Math.max(tauMax * 2, Math.round(fs * 0.045)), hop = Math.max(1, Math.round(fs * 0.0116));
    const F = Math.max(0, Math.floor((n - W - tauMax) / hop)), f0 = new Float32Array(F), rms = new Float32Array(F), d = new Float32Array(tauMax + 2);
    let rmax = 0;
    for (let fi = 0; fi < F; fi++) {
      const s = fi * hop; let e = 0; for (let j = 0; j < W; j++) e += x[s + j] * x[s + j]; rms[fi] = Math.sqrt(e / W); if (rms[fi] > rmax) rmax = rms[fi];
    }
    const gate = rmax * undb(-(p.gateDb ?? 38)), thr = p.yinThr ?? 0.15;
    for (let fi = 0; fi < F; fi++) {
      if (rms[fi] < gate) { f0[fi] = 0; continue; }
      const s = fi * hop; let run = 0; d[0] = 1;
      for (let tau = 1; tau <= tauMax; tau++) { let acc = 0; for (let j = 0; j < W; j++) { const v = x[s + j] - x[s + j + tau]; acc += v * v; } run += acc; d[tau] = run > 0 ? acc * tau / run : 1; }
      let tau = -1;
      for (let t = tauMin; t < tauMax; t++) if (d[t] < thr) { while (t + 1 < tauMax && d[t + 1] < d[t]) t++; tau = t; break; }
      if (tau < 0) { let mn = 1e9, mt = -1; for (let t = tauMin; t < tauMax; t++) if (d[t] < mn) { mn = d[t]; mt = t; } if (mn > 0.35) { f0[fi] = 0; continue; } tau = mt; }
      const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c, off = Math.abs(den) > 1e-12 ? 0.5 * (a - c) / den : 0;
      f0[fi] = fs / (tau + clamp(off, -1, 1));
    }
    const midi = new Float32Array(F), buf = new Float64Array(9);
    for (let i = 0; i < F; i++) midi[i] = f0[i] > 0 ? 69 + 12 * Math.log2(f0[i] / 440) : 0;
    const med = new Float32Array(F);
    for (let i = 0; i < F; i++) { if (!midi[i]) continue; let k = 0; for (let d2 = -2; d2 <= 2; d2++) { const j = i + d2; if (j >= 0 && j < F && midi[j]) buf[k++] = midi[j]; } med[i] = median(buf, k); }
    const ft = hop / fs, notes = [], minLen = (p.minNoteMs ?? 60) / 1000;
    let cur = null;
    const close = () => { if (cur && cur.e - cur.s >= minLen) { const ps = cur.ps.slice().sort((a, b) => a - b); notes.push({ t: cur.s, d: cur.e - cur.s, n: Math.round(ps[ps.length >> 1]), v: clamp(cur.pk / rmax * 1.3, 0.2, 1) }); } cur = null; };
    for (let i = 0; i < F; i++) {
      const m = med[i], t = i * ft + W / 2 / fs;
      const onset = i >= 3 && rms[i] > rms[i - 3] * undb(5);
      if (!m) { close(); continue; }
      if (cur && (Math.abs(m - cur.ref) > 0.65 || onset && t - cur.s > 0.08)) close();
      if (!cur) cur = { s: t, e: t, ref: m, ps: [], pk: 0 };
      cur.e = t + ft; cur.ps.push(m); cur.pk = Math.max(cur.pk, rms[i]); if (cur.ps.length <= 4) cur.ref = m;
    }
    close();
    // merge tiny gaps on same pitch
    const merged = [];
    for (const nt of notes) { const pr = merged[merged.length - 1]; if (pr && pr.n === nt.n && nt.t - (pr.t + pr.d) < 0.02) pr.d = nt.t + nt.d - pr.t; else merged.push(nt); }
    return merged;
  }
  // simple sub/bass synth from notes
  function renderNotes(notes, len, sr, p) {
    const o = new Float32Array(len), oct = p.octave || 0, drive = p.drive ?? 0.3, wave = p.wave || 'sine';
    for (const nt of notes) {
      const f = 440 * Math.pow(2, (nt.n + 12 * oct - 69) / 12), st = Math.round(nt.t * sr), n = Math.round((nt.d + 0.06) * sr), g = Math.pow(nt.v, 0.7) * 0.6;
      let ph = 0;
      for (let i = 0; i < n; i++) {
        const j = st + i; if (j >= len) break; const t = i / sr;
        const env = Math.min(1, t / 0.004) * (t > nt.d ? Math.exp(-(t - nt.d) / 0.018) : 1);
        ph += f / sr; const ph1 = ph - Math.floor(ph);
        let s = wave === 'tri' ? 1 - 4 * Math.abs(ph1 - 0.5) : Math.sin(2 * Math.PI * ph1);
        if (drive > 0) s = Math.tanh(s * (1 + drive * 4)) / Math.tanh(1 + drive * 4);
        o[j] += s * env * g;
      }
    }
    return o;
  }

  // ---------------- loudness (BS.1770) ----------------
  function kweight(sr) {
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196, K = Math.tan(Math.PI * f0 / sr), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
    const s1 = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr); a0 = 1 + K / Q + K * K;
    const s2 = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
    return [s1, s2];
  }
  function lufs(chs, sr) {
    const kw = kweight(sr), ys = chs.map((c) => filtChain(c, kw)), blk = Math.round(0.4 * sr), step = Math.round(0.1 * sr), z = [];
    const n = chs[0].length; if (n < blk) return -70;
    const cs = ys.map((y) => { const c = new Float64Array(n + 1); for (let i = 0; i < n; i++) c[i + 1] = c[i] + y[i] * y[i]; return c; });
    for (let s = 0; s + blk <= n; s += step) { let e = 0; for (const c of cs) e += (c[s + blk] - c[s]) / blk; z.push(e); }
    const L = (e) => -0.691 + 10 * Math.log10(e + 1e-20);
    let g = z.filter((e) => L(e) > -70); if (!g.length) return -70;
    const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10; g = g.filter((e) => L(e) > rel);
    return g.length ? L(g.reduce((a, b) => a + b, 0) / g.length) : -70;
  }
  function peak(chs) { let p = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > p) p = v; } return p; }
  // 4x interpolated peak estimate (catches inter-sample peaks closely enough for -1 dBTP ceilings)
  function interPeak(c, i) { const a = c[i - 1] ?? 0, b = c[i], d = c[i + 1] ?? 0, e = c[i + 2] ?? 0; let m = Math.abs(b); for (const t of [0.25, 0.5, 0.75]) { const v = b + 0.5 * t * (d - a + t * (2 * a - 5 * b + 4 * d - e + t * (3 * (b - d) + e - a))); if (Math.abs(v) > m) m = Math.abs(v); } return m; }
  function limit(chs, sr, ceilingDb, releaseMs) {
    const c = undb(ceilingDb), n = chs[0].length, La = Math.max(8, Math.round(0.004 * sr)), g = new Float32Array(n);
    for (let i = 0; i < n; i++) { let p = 0; for (const ch of chs) { const v = interPeak(ch, i); if (v > p) p = v; } g[i] = p > c ? c / p : 1; }
    // sliding min over [i, i+La)
    const h = new Float32Array(n), dq = new Int32Array(n); let qh = 0, qt = 0;
    for (let i = n - 1; i >= 0; i--) { while (qt > qh && g[dq[qt - 1]] >= g[i]) qt--; dq[qt++] = i; while (dq[qh] >= i + La) qh++; h[i] = g[dq[qh]]; }
    const rc = 1 - Math.exp(-1 / (sr * (releaseMs || 80) / 1000)); let r = 1; const rr = new Float32Array(n);
    for (let i = 0; i < n; i++) { r = h[i] < r ? h[i] : r + (h[i] - r) * rc; rr[i] = r; }
    let acc = 0; const out = chs.map(() => new Float32Array(n)); const q = [];
    for (let i = 0; i < n; i++) { acc += rr[i]; if (i >= La) acc -= rr[i - La]; const a = acc / Math.min(i + 1, La); for (let k = 0; k < chs.length; k++) out[k][i] = chs[k][i] * Math.min(a, rr[i]); }
    return out;
  }
  // normalise to target LUFS with limiter; returns {chs, lufs, peakDb}
  function master(chs, sr, targetLufs, ceilingDb) {
    let cur = chs, gainDb = targetLufs - lufs(chs, sr);
    for (let it = 0; it < 3; it++) {
      const g = undb(gainDb), pre = chs.map((c) => { const o = new Float32Array(c.length); for (let i = 0; i < c.length; i++) o[i] = c[i] * g; return o; });
      cur = limit(pre, sr, ceilingDb, 80);
      const l = lufs(cur, sr); if (Math.abs(l - targetLufs) < 0.15) break; gainDb += targetLufs - l;
    }
    const clip = undb(ceilingDb); for (const c of cur) for (let i = 0; i < c.length; i++) c[i] = clamp(c[i], -clip, clip);
    return { chs: cur, lufs: lufs(cur, sr), peakDb: db(peak(cur)) };
  }

  // ---------------- analysis: sheen indicators ----------------
  function analyse(chs, sr) {
    const [L, R] = stereo(chs), N = 2048, hop = 1024, B = N / 2 + 1, n = L.length, win = hann(N);
    const re = new Float64Array(N), im = new Float64Array(N), lt = new Float64Array(B); let cM = 0, mL = 0, mR = 0;
    const k1 = Math.round(1000 * N / sr), k4 = Math.round(4000 * N / sr), k8 = Math.round(8000 * N / sr), k16 = Math.min(B - 1, Math.round(16000 * N / sr)), k6 = Math.round(6000 * N / sr), G = 8;
    const groups = Math.floor((k16 - k8) / G); let prev = null, cross = 0, eL = 0, eR = 0, frames = 0;
    const hfLv = [], res = [];
    for (let s = 0; s + N <= n; s += hop) {
      for (let i = 0; i < N; i++) { re[i] = L[s + i] * win[i]; im[i] = R[s + i] * win[i]; }
      fft(re, im, false);
      const gdb = new Float32Array(groups); let hfE = 0;
      for (let k = 1; k < B; k++) {
        const nk = N - k, zr = re[k], zi = im[k], cr = re[nk], ci = -im[nk];
        const lr = (zr + cr) / 2, li = (zi + ci) / 2, rr = (zi - ci) / 2, ri = -(zr - cr) / 2;
        const pl = lr * lr + li * li, pr = rr * rr + ri * ri; lt[k] += pl + pr;
        if (k >= k6) { cross += lr * rr + li * ri; eL += pl; eR += pr; } else if (k >= k1 && k < k4) { cM += lr * rr + li * ri; mL += pl; mR += pr; }
        if (k >= k8 && k < k8 + groups * G) { gdb[((k - k8) / G) | 0] += pl + pr; hfE += pl + pr; }
      }
      for (let g = 0; g < groups; g++) gdb[g] = 10 * Math.log10(gdb[g] + 1e-12);
      hfLv.push(10 * Math.log10(hfE + 1e-12));
      // residual band-to-band level change between frames, with the common (transient) movement removed
      if (prev && groups > 1) { let m = 0; const dd = new Float32Array(groups); for (let g = 0; g < groups; g++) { dd[g] = gdb[g] - prev[g]; m += dd[g]; } m /= groups; let r = 0; for (let g = 0; g < groups; g++) r += Math.abs(dd[g] - m); res.push(r / groups); } else res.push(-1);
      prev = gdb; frames++;
    }
    // flutter gated to frames that carry real HF content
    let mxHF = -200; for (const v of hfLv) if (v > mxHF) mxHF = v;
    let flSum = 0, flN = 0; for (let i = 1; i < res.length; i++) if (res[i] >= 0 && hfLv[i] > mxHF - 40 && hfLv[i - 1] > mxHF - 40) { flSum += res[i]; flN++; }
    const flutter = flN ? flSum / flN : 0;
    // bandwidth: highest frequency within 38 dB of the 2–8 kHz median level
    const ldb = Array.from(lt, (v) => 10 * Math.log10(v / Math.max(frames, 1) + 1e-20));
    const ref = ldb.slice(Math.round(2000 * N / sr), Math.round(8000 * N / sr)).sort((a, b) => a - b); const rmed = ref[ref.length >> 1] ?? -100;
    let bwk = 1; for (let k = B - 1; k > 0; k--) { let m = 0; for (let j = Math.max(1, k - 3); j <= k; j++) m += ldb[j]; if (m / Math.min(4, k) > rmed - 38) { bwk = k; break; } }
    let lmax = -200; for (const v of ldb) if (v > lmax) lmax = v;
    const hasHF = rmed > lmax - 60 && mxHF > -60;
    const bandwidth = hasHF ? bwk * sr / N : null;
    const coherence = eL > 0 && eR > 0 ? cross / Math.sqrt(eL * eR) : 1, cohMid = mL > 0 && mR > 0 ? cM / Math.sqrt(mL * mR) : 1;
    const drift = hasHF ? Math.max(0, cohMid - coherence) : null;
    const p = peak([L, R]); let e = 0; for (let i = 0; i < n; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2; const rms = Math.sqrt(e / Math.max(n, 1));
    const crest = db(p) - db(rms), loud = lufs([L, R], sr);
    // sheen index 0..100 (heuristic, for before/after comparison only)
    const parts = [];
    if (hasHF) { parts.push([0.45, clamp((flutter - 1.9) / 1.2, 0, 1)], [0.2, clamp((18500 - bandwidth) / 3500, 0, 1)], [0.25, clamp(drift / 0.3, 0, 1)]); }
    parts.push([0.1, clamp((13 - crest) / 8, 0, 1)]);
    const wsum = parts.reduce((a, q) => a + q[0], 0), sheen = !hasHF ? null : Math.round(100 * parts.reduce((a, q) => a + q[0] * q[1], 0) / wsum);
    return { flutter: hasHF ? flutter : null, bandwidth, drift, coherence, crest, lufs: loud, peakDb: db(p), sheen };
  }

  // ---------------- display data ----------------
  function waveform(chs, cols) {
    const x = mono(chs), n = x.length, mn = new Float32Array(cols), mx = new Float32Array(cols);
    for (let c = 0; c < cols; c++) { const a = Math.floor(c * n / cols), b = Math.max(a + 1, Math.floor((c + 1) * n / cols)); let lo = 0, hi = 0; for (let i = a; i < b && i < n; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; } mn[c] = lo; mx[c] = hi; }
    return { mn, mx };
  }
  // log-frequency spectrogram as Uint8 rows (row 0 = top = 20 kHz)
  function spectrogram(chs, sr, cols, rows, t0, t1) {
    const x = mono(chs), N = 2048, B = N / 2 + 1, win = hann(N), re = new Float64Array(N), im = new Float64Array(N), out = new Uint8Array(cols * rows);
    const a = Math.floor((t0 || 0) * sr), b = Math.min(x.length, Math.floor((t1 || x.length / sr) * sr));
    const fLo = 30, fHi = Math.min(20000, sr / 2), lg = Math.log(fHi / fLo);
    const rowBin = new Float32Array(rows + 1); for (let r = 0; r <= rows; r++) rowBin[r] = fLo * Math.exp(lg * (1 - r / rows)) * N / sr;
    for (let c = 0; c < cols; c++) {
      const s = Math.floor(a + (c + 0.5) * (b - a) / cols) - N / 2;
      for (let i = 0; i < N; i++) { const j = s + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; im[i] = 0; }
      fft(re, im, false);
      for (let r = 0; r < rows; r++) {
        const k1 = rowBin[r + 1], k0 = rowBin[r]; let m = 0, cnt = 0;
        for (let k = Math.floor(k1); k <= Math.ceil(k0) && k < B; k++) { m += re[k] * re[k] + im[k] * im[k]; cnt++; }
        const v = 10 * Math.log10(m / Math.max(cnt, 1) + 1e-20) - 54; // 0 ≈ full-scale sine
        out[r * cols + c] = clamp(Math.round((v + 108) / 100 * 255), 0, 255);
      }
    }
    return out;
  }

  // ---------------- file formats ----------------
  function wav(chs, sr, bits) {
    bits = bits === 16 ? 16 : 24; const nc = chs.length, n = chs[0].length, bps = bits / 8, size = n * nc * bps, buf = new ArrayBuffer(44 + size), v = new DataView(buf), r = rng(99);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + size, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * nc * bps, true); v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true); w(36, 'data'); v.setUint32(40, size, true);
    let o = 44; const full = bits === 16 ? 32767 : 8388607;
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      let s = chs[c][i]; if (bits === 16) s += (r() - r()) / 32768; s = Math.round(clamp(s, -1, 1) * full);
      if (bits === 16) { v.setInt16(o, s, true); o += 2; } else { v.setUint8(o, s & 255); v.setUint8(o + 1, (s >> 8) & 255); v.setUint8(o + 2, (s >> 16) & 255); o += 3; }
    }
    return new Uint8Array(buf);
  }
  function midi(tracks, bpm, ppq) {
    ppq = ppq || 480; const tick = (t) => Math.max(0, Math.round(t * bpm / 60 * ppq));
    const vlq = (x) => { const b = [x & 127]; while ((x >>= 7)) b.unshift((x & 127) | 128); return b; };
    const chunk = (id, data) => [...id].map((ch) => ch.charCodeAt(0)).concat([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255], data);
    const us = Math.round(60e6 / bpm), tempoTrk = [0, 255, 81, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255, 0, 255, 47, 0];
    const out = chunk('MThd', [0, 1, 0, tracks.length + 1, (ppq >> 8) & 255, ppq & 255]).concat(chunk('MTrk', tempoTrk));
    for (const tr of tracks) {
      const ch = tr.channel || 0, ev = [];
      for (const n of tr.notes) { const a = tick(n.t), b = Math.max(a + 1, tick(n.t + n.d)); ev.push([a, 1, 0x90 | ch, n.n, Math.max(1, Math.round(n.v * 127))]); ev.push([b, 0, 0x80 | ch, n.n, 0]); }
      ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const name = [...(tr.name || 'Track')].map((c) => c.charCodeAt(0) & 127), data = [0, 255, 3, ...vlq(name.length), ...name]; let last = 0;
      for (const e of ev) { data.push(...vlq(e[0] - last), e[2], e[3], e[4]); last = e[0]; }
      data.push(0, 255, 47, 0); out.push(...chunk('MTrk', data));
    }
    return new Uint8Array(out);
  }

  // ---------------- demo material + artifact simulator ----------------
  // Lossy-codec-style damage: HF band flutter, spectral holes, decorrelated (phasey) highs, 16 kHz shelf
  function sunoify(chs, sr, seed) {
    const r = rng(seed || 3), [L, R] = stereo(chs), N = 2048, hop = 512, B = N / 2 + 1, G = 12;
    const lfo = new Float32Array(Math.ceil(B / G) + 1);
    return spectralStereo(L, R, N, hop, 0, (fr, c, B) => {
      const f = fr[0]; for (let g = 0; g < lfo.length; g++) lfo[g] = 0.55 * lfo[g] + 0.45 * gauss(r);
      for (let k = 0; k < B; k++) {
        const hz = k * sr / N, w = smoothstep(3500, 7000, hz);
        if (w === 0) continue;
        let gain = undb(w * 5.5 * lfo[(k / G) | 0]); if (r() < 0.06 * w) gain *= 0.12; if (hz > 16000) gain *= 0.03;
        const ang = w * 1.1 * gauss(r), ca = Math.cos(ang), sa = Math.sin(ang);
        // rotate R relative to L for phasey highs
        const rr = f.rr[k] * ca - f.ri[k] * sa, ri = f.rr[k] * sa + f.ri[k] * ca;
        f.lr[k] *= gain; f.li[k] *= gain; f.rr[k] = rr * gain; f.ri[k] = ri * gain;
      }
    });
  }
  function demo(sr, seconds, raw) {
    const n = Math.round(sr * seconds), bpm = 118, beat = 60 / bpm, r = rng(11);
    const kit = { kick: oneShot('kick', 'warm', sr), snare: oneShot('snare', 'warm', sr), hat: oneShot('hat', 'tight', sr) };
    const hits = { kick: [], snare: [], hat: [] };
    for (let b = 0; b * beat < seconds - 0.5; b++) {
      const t = b * beat, bar = b % 4;
      if (bar === 0 || bar === 2) hits.kick.push({ t, v: 0.95 }); if (bar === 2 && b % 8 === 6) hits.kick.push({ t: t + beat * 0.5, v: 0.7 });
      if (bar === 1 || bar === 3) hits.snare.push({ t, v: 0.9 });
      hits.hat.push({ t, v: 0.75 }, { t: t + beat / 2, v: 0.5 });
    }
    const drums = renderDrums(hits, kit, n, sr, { humanise: 3, velVar: 0.2, hatPan: 0.25, kick: { level: 0 }, snare: { level: -2 }, hat: { level: -9 } });
    // crude room tail to smear drums like a generated mix
    for (const c of drums) { let z = 0; for (let i = 0; i < n; i++) { z = 0.9993 * z + 0.02 * c[i] * (r() * 2 - 1); c[i] += z * 0.4; } }
    const prog = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]], bassNotes = [];
    for (let b = 0; b * beat < seconds; b += 0.5) { const ch = prog[Math.floor(b / 4) % 4]; bassNotes.push({ t: b * beat, d: beat * 0.42, n: ch[0] - 24 + (b % 2 === 1.5 ? 12 : 0), v: b % 1 ? 0.7 : 0.95 }); }
    const bassM = filt(renderNotes(bassNotes, n, sr, { wave: 'tri', drive: 0.6 }), biquad('lp', 900, 0.8, 0, sr));
    const sL = new Float32Array(n), sR = new Float32Array(n);
    for (let b = 0; b * beat * 4 < seconds; b++) {
      const ch = prog[b % 4], st = Math.round(b * 4 * beat * sr), len = Math.round(4 * beat * sr);
      for (const m of ch) for (const det of [-0.08, 0.08]) {
        const f = 440 * Math.pow(2, (m + det - 69) / 12); let ph = r();
        for (let i = 0; i < len && st + i < n; i++) { ph += f / sr; const s = 2 * (ph - Math.floor(ph)) - 1, env = Math.min(1, i / (0.08 * sr)) * Math.min(1, (len - i) / (0.05 * sr)) * 0.06; if (det < 0) sL[st + i] += s * env; else sR[st + i] += s * env; }
      }
    }
    const lead = renderNotes(Array.from({ length: Math.floor(seconds / beat * 2) }, (_, i) => ({ t: i * beat / 2, d: beat * 0.3, n: prog[Math.floor(i / 8) % 4][i % 3] + 12, v: 0.5 })), n, sr, { wave: 'tri', drive: 0.2 });
    for (let i = 0; i < n; i++) { sL[i] += lead[i] * 0.35; sR[i] += lead[i] * 0.3; }
    const synth = [filt(sL, biquad('lp', 5200, 0.7, 0, sr)), filt(sR, biquad('lp', 5200, 0.7, 0, sr))];
    // add HF "air" to synth so the codec damage has something to chew
    const air = filt(Float32Array.from({ length: n }, () => r() * 2 - 1), biquad('hp', 7000, 0.7, 0, sr));
    for (let i = 0; i < n; i++) { const e = 0.012 * (0.6 + 0.4 * Math.sin(i / sr * 1.3)); synth[0][i] += air[i] * e; synth[1][i] += air[(i + 37) % n] * e; }
    const truth = hits;
    const out = raw ? { Drums: drums, Bass: [bassM, bassM.slice()], Synth: synth } : { Drums: sunoify(drums, sr, 5), Bass: sunoify([bassM, bassM.slice()], sr, 6), Synth: sunoify(synth, sr, 7) };
    for (const k in out) { const p = peak(out[k]); for (const c of out[k]) for (let i = 0; i < n; i++) c[i] *= 0.42 / (p || 1); }
    Object.defineProperty(out, 'truth', { value: truth, enumerable: false });
    return out;
  }

  return { clamp, db, undb, mono, stereo, fft, biquad, filt, filtChain, clean, transient, detectDrums, oneShot, renderDrums, tempo, pitchNotes, renderNotes, lufs, limit, master, analyse, waveform, spectrogram, wav, midi, sunoify, demo, peak };
})();
if (typeof module !== 'undefined') module.exports = DSP;
