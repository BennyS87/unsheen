{
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const undb = (d) => Math.pow(10, d / 20);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getP = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
  const setP = (o, p, v) => { const ks = p.split('.'), last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const store = { get(k, d) { try { const v = localStorage.getItem('unsheen.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('unsheen.' + k, JSON.stringify(v)); } catch (e) {} } };
  let toastT = 0;
  function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms || 3200); }

  // ---------- audio context + worker ----------
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC({ latencyHint: 'interactive' });
  const SR = ctx.sampleRate;
  const N = window.unsheenNative || null; // desktop bridge (Electron); null in a browser
  const wSrc = window.UNSHEEN_WORKER_SRC || ($('#dsp') ? $('#dsp').textContent + '\n' + $('#worker').textContent : '');
  let send = null, seq = 0; const calls = new Map();
  function onMsg(m) { const c = calls.get(m.id); if (!c) return; if (m.progress != null) { c.prog && c.prog(m.progress); return; } calls.delete(m.id); m.ok ? c.res(m.r) : c.rej(new Error(m.err)); }
  function useMainThread() { const handle = typeof window.handle === 'function' ? window.handle : new Function('DSP', wSrc + '\nreturn handle;')(DSP); send = (msg) => setTimeout(() => handle(msg, (m) => onMsg(m)), 0); }
  const ready = new Promise((res) => {
    let w; try { w = new Worker(URL.createObjectURL(new Blob([wSrc], { type: 'text/javascript' }))); } catch (e) { useMainThread(); return res(); }
    const fail = () => { clearTimeout(to); try { w.terminate(); } catch (e) {} useMainThread(); res(); }, to = setTimeout(fail, 3000);
    w.onerror = fail;
    w.onmessage = (e) => { if (e.data && e.data.id === 0) { clearTimeout(to); w.onmessage = (ev) => onMsg(ev.data); send = (m, t) => w.postMessage(m, t || []); res(); } };
    w.postMessage({ id: 0, cmd: 'ping' });
  });
  async function call(cmd, a, tr, prog) {
    await ready;
    return new Promise((res, rej) => { const id = ++seq; calls.set(id, { res, rej, prog }); send({ id, cmd, a }, tr); });
  }

  // ---------- downloads ----------
  let DL = null;
  try { const u = window.claude && window.claude.use && window.claude.use('downloads'); if (u && u.then) u.then((d) => { DL = d; }).catch(() => {}); } catch (e) {}
  const FILTERS = { wav: ['WAV audio', 'wav'], mp3: ['MP3 audio', 'mp3'], mid: ['MIDI file', 'mid'], json: ['Settings', 'json'], zip: ['Zip archive', 'zip'] };
  async function saveFile(name, bytes, mime) {
    if (N) { const ext = name.split('.').pop(), f = FILTERS[ext] || ['File', ext]; return (await N.saveFile({ defaultPath: name, filters: [{ name: f[0], extensions: [f[1]] }], data: bytes, encoding: 'binary' })) || false; }
    const blob = new Blob([bytes], { type: mime });
    if (DL) {
      try { await DL.save({ filename: name, data: blob }); return true; }
      catch (e) {
        if (e && e.name === 'TypeError') { try { await DL.save({ filename: name, data: bytes }); return true; } catch (e2) {} }
        toast('The save was declined or blocked.'); return false;
      }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000); return true;
  }

  // ---------- stem types + defaults ----------
  const TYPES = [['drums', 'Drums'], ['bass', 'Bass'], ['music', 'Instrument'], ['vocal', 'Vocal sample'], ['fx', 'FX'], ['mix', 'Full mix']];
  const tName = (t) => (TYPES.find((x) => x[0] === t) || [, t])[1];
  function guessType(name, count) {
    const n = name.toLowerCase();
    if (/drum|kick|snare|hat|perc|beat|cymbal/.test(n)) return 'drums';
    if (/bass|808|sub\b/.test(n)) return 'bass';
    if (/vocal|vox|voice|choir|sing/.test(n)) return 'vocal';
    if (/\bfx\b|effect|riser|sweep|noise/.test(n)) return 'fx';
    if (count === 1) return 'mix';
    return 'music';
  }
  function defaults(type) {
    const P = {
      clean: { amount: 0.6, fromHz: 5000, smoothing: 5, protect: 0.8, stereoTame: 0.35, lowMonoHz: 140 },
      trans: { attack: 0, sustain: 0 },
      drums: { on: false, kit: 'tight', kick: { on: true, sens: 0.5, level: 0 }, snare: { on: true, sens: 0.5, level: -1 }, hat: { on: true, sens: 0.5, level: -8 }, hatIgnoresSnare: true, origDb: 0, replDb: -9, humanise: 2, velVar: 0.15, hatPan: 0.15, seed: 7 },
      notes: { on: false, fmin: 28, fmax: 400, gateDb: 38, minNoteMs: 60, synthDb: -60, wave: 'sine', octave: 0, drive: 0.3, origDb: 0 },
      tone: { hp: 20, low: 0, midHz: 800, mid: 0, high: 0, air: 0.15, airHz: 9000, thr: 0, ratio: 2, width: 1, pan: 0 },
      mix: { gain: 0, mute: false, solo: false },
      synth: SP.Synth.applyPreset(SP.Synth.base(), type === 'bass' ? 'Sub Bass' : 'Saw Lead'),
      fx: [],
    };
    const c = P.clean, t = P.tone;
    if (type === 'drums') { Object.assign(c, { amount: 0.65, fromHz: 6000, stereoTame: 0.3, lowMonoHz: 120 }); Object.assign(P.trans, { attack: 0.3, sustain: -0.1 }); P.drums.on = true; Object.assign(t, { air: 0.2, thr: -10, ratio: 2.5 }); }
    if (type === 'bass') { Object.assign(c, { amount: 0.3, fromHz: 3000, stereoTame: 0.6, lowMonoHz: 250 }); P.trans.attack = 0.15; P.notes.on = true; Object.assign(P.synth, { on: true, level: -10 }); Object.assign(t, { hp: 28, air: 0 }); }
    if (type === 'music') { Object.assign(c, { amount: 0.6, fromHz: 5000, stereoTame: 0.4, lowMonoHz: 150 }); t.air = 0.25; }
    if (type === 'vocal') { Object.assign(c, { amount: 0.55, fromHz: 4500, stereoTame: 0.5, lowMonoHz: 150 }); Object.assign(t, { hp: 90, air: 0.15 }); }
    if (type === 'fx') { Object.assign(c, { amount: 0.5, stereoTame: 0.3 }); }
    if (type === 'mix') { Object.assign(c, { amount: 0.5, fromHz: 6000, stereoTame: 0.3, lowMonoHz: 120 }); P.trans.attack = 0.15; t.air = 0.2; }
    const saved = store.get('type.' + type, null);
    if (saved) { for (const k of ['clean', 'trans', 'drums', 'notes', 'tone', 'synth']) if (saved[k]) P[k] = Object.assign(P[k], saved[k]); if (Array.isArray(saved.fx)) P.fx = saved.fx.map((f) => Object.assign(SP.FX.create(f.type), { on: f.on, p: Object.assign(SP.FX.defaults(f.type), f.p) })); }
    P.notes.synthDb = -60; P.notes.origDb = 0;
    return P;
  }

  // ---------- state ----------
  const SP = window.Spiders;
  const S = { stems: [], sel: null, ab: 'B', len: SR * 10, demo: true, bpm: 120, downbeat: 0, downbeatSet: false, view: { span: 0, centre: 0 }, title: 'unsheen',
    master: Object.assign({ tilt: 0, glue: 0.3, width: 1, target: -14, ceiling: -1 }, store.get('master', {})), outGainDb: 0, matchDb: 0, mixA: null, mixB: null, clip: null };
  let nextId = 1;
  const kitCache = {};
  function kitFor(st) {
    const k = st.P.drums.kit, base = kitCache[k] || (kitCache[k] = { kick: DSP.oneShot('kick', k, SR), snare: DSP.oneShot('snare', k, SR), hat: DSP.oneShot('hat', k, SR) });
    const o = {}; for (const l of ['kick', 'snare', 'hat']) o[l] = (st.custom[l] || base[l]).slice(); return o;
  }
  const curStem = () => S.stems.find((s) => s.id === S.sel);

  // ---------- audio graph ----------
  function curve(k) { const n = 2048, c = new Float32Array(n), d = Math.tanh(k); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / d; } return c; }
  const shaperCurve = curve(3);
  function widthNodes(c) {
    const sp = c.createChannelSplitter(2), mg = c.createChannelMerger(2), g = [0, 1, 2, 3].map(() => c.createGain());
    sp.connect(g[0], 0); sp.connect(g[1], 0); sp.connect(g[2], 1); sp.connect(g[3], 1);
    g[0].connect(mg, 0, 0); g[1].connect(mg, 0, 1); g[2].connect(mg, 0, 0); g[3].connect(mg, 0, 1);
    return { input: sp, output: mg, set(w) { const a = (1 + w) / 2, b = (1 - w) / 2; g[0].gain.value = a; g[3].gain.value = a; g[1].gain.value = b; g[2].gain.value = b; } };
  }
  const sg2 = (c, v) => { const g = c.createGain(); g.gain.value = v == null ? 1 : v; g.channelCount = 2; g.channelCountMode = 'explicit'; return g; };
  // per stem: (reworked audio → original level) + (resynth voices → synth level) → quick tone → effect chain → width → pan → fader → mute
  function stemChain(c) {
    const og = sg2(c), syn = sg2(c), sl = sg2(c, 0), pre = sg2(c);
    og.connect(pre); syn.connect(sl); sl.connect(pre);
    const hp = c.createBiquadFilter(), ls = c.createBiquadFilter(), pk = c.createBiquadFilter(), hs = c.createBiquadFilter();
    hp.type = 'highpass'; hp.Q.value = 0.707; ls.type = 'lowshelf'; ls.frequency.value = 120; pk.type = 'peaking'; pk.Q.value = 0.9; hs.type = 'highshelf'; hs.frequency.value = 8000;
    const a1 = c.createBiquadFilter(), sh = c.createWaveShaper(), a2 = c.createBiquadFilter(), ag = c.createGain();
    a1.type = 'highpass'; a2.type = 'highpass'; sh.curve = shaperCurve; sh.oversample = '4x';
    const comp = c.createDynamicsCompressor(); comp.knee.value = 6; comp.attack.value = 0.008; comp.release.value = 0.15;
    const fxIn = sg2(c), fxOut = sg2(c), fx = new SP.UI.FxChain(c, fxIn, fxOut);
    const wd = widthNodes(c), pan = c.createStereoPanner(), fader = c.createGain(), mute = c.createGain();
    pre.connect(hp); hp.connect(ls); ls.connect(pk); pk.connect(hs); hs.connect(comp); hs.connect(a1); a1.connect(sh); sh.connect(a2); a2.connect(ag); ag.connect(comp);
    comp.connect(fxIn); fxOut.connect(wd.input); wd.output.connect(pan); pan.connect(fader); fader.connect(mute);
    fx.update([], S.bpm);
    return {
      input: og, synthIn: syn, output: mute, fx, voices: [],
      set(P, on, bpm) {
        const t = P.tone; hp.frequency.value = t.hp; ls.gain.value = t.low; pk.frequency.value = t.midHz; pk.gain.value = t.mid; hs.gain.value = t.high;
        a1.frequency.value = t.airHz; a2.frequency.value = t.airHz * 1.4; ag.gain.value = t.air * 0.6;
        comp.threshold.value = t.thr; comp.ratio.value = t.thr >= 0 ? 1 : t.ratio; wd.set(t.width); pan.pan.value = t.pan;
        const sy = P.synth.on;
        og.gain.value = sy ? (P.synth.origDb <= -59.5 ? 0 : undb(P.synth.origDb)) : 1; sl.gain.value = sy ? undb(P.synth.level) : 0;
        fx.update(P.fx, bpm || S.bpm);
        fader.gain.value = undb(P.mix.gain); mute.gain.value = on ? 1 : 0;
      },
      dispose() { fx.dispose(); for (const v of this.voices) v.stop(0); try { mute.disconnect(); } catch (e) {} },
    };
  }
  function masterChain(c, forExport) {
    const inp = c.createGain(), lo = c.createBiquadFilter(), hi = c.createBiquadFilter(), glue = c.createDynamicsCompressor(), wd = widthNodes(c);
    lo.type = 'lowshelf'; lo.frequency.value = 250; hi.type = 'highshelf'; hi.frequency.value = 2500;
    glue.ratio.value = 2; glue.attack.value = 0.03; glue.release.value = 0.25; glue.knee.value = 8;
    inp.connect(lo); lo.connect(hi); hi.connect(glue); glue.connect(wd.input);
    let out = wd.output, og = null, lim = null;
    if (!forExport) { og = c.createGain(); lim = c.createDynamicsCompressor(); lim.threshold.value = -1; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08; wd.output.connect(og); og.connect(lim); out = lim; }
    return {
      input: inp, output: out,
      set(M, outDb) { lo.gain.value = -M.tilt / 2; hi.gain.value = M.tilt / 2; glue.threshold.value = -M.glue * 24; glue.ratio.value = M.glue > 0 ? 2 : 1; wd.set(M.width); if (og) og.gain.value = undb(outDb || 0); },
    };
  }
  const busA = ctx.createGain(), mB = masterChain(ctx, false), abA = ctx.createGain(), abB = ctx.createGain(), fin = ctx.createGain(), an = ctx.createAnalyser();
  busA.connect(abA); mB.output.connect(abB); abA.connect(fin); abB.connect(fin); fin.connect(an); an.connect(ctx.destination); an.fftSize = 1024;
  abA.gain.value = 0; abB.gain.value = 1;
  const audible = (st) => { const solo = S.stems.some((s) => s.P.mix.solo); return solo ? st.P.mix.solo : !st.P.mix.mute; };
  function applyLive(st) {
    if (!st.chain) { st.chain = stemChain(ctx); st.chain.output.connect(mB.input); st.gA = ctx.createGain(); st.gA.connect(busA); }
    st.chain.set(st.P, audible(st), S.bpm); st.gA.gain.value = audible(st) ? 1 : 0;
  }
  function applyAll() { S.stems.forEach(applyLive); mB.set(S.master, S.outGainDb); busA.gain.value = undb(S.matchDb); }
  function setAB(v) {
    S.ab = v; const t = ctx.currentTime;
    abA.gain.setTargetAtTime(v === 'A' ? 1 : 0, t, 0.012); abB.gain.setTargetAtTime(v === 'B' ? 1 : 0, t, 0.012);
    $('#abA').setAttribute('aria-pressed', v === 'A'); $('#abB').setAttribute('aria-pressed', v === 'B');
  }

  // ---------- transport ----------
  const T = { playing: false, t0: 0, offset: 0 };
  const pos = () => (T.playing ? clamp(ctx.currentTime - T.t0, 0, S.len / SR) : T.offset);
  function srcFor(buf, dest, when, at, fade) {
    const s = ctx.createBufferSource(); s.buffer = buf; const g = ctx.createGain(); s.connect(g); g.connect(dest);
    if (fade) { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(1, when + 0.02); }
    s.start(when, at); return { s, g };
  }
  function stopAll() {
    const now = ctx.currentTime;
    for (const st of S.stems) {
      for (const k of ['lA', 'lB']) if (st[k]) { try { st[k].s.stop(); } catch (e) {} st[k] = null; }
      if (st.chain) { for (const v of st.chain.voices) v.stop(now); st.chain.voices = []; st.chain.fx.reset(now); }
    }
  }
  // look-ahead scheduler: resynth notes and tempo-locked effects (trance gate) follow the transport
  const SCH = { until: 0 };
  const spb = () => 60 / S.bpm;
  function schedRange(st, a, b, t0) { // song time a..b, t0 = ctx time of song time 0
    const ch = st.chain; if (!ch) return;
    if (st.P.synth.on && st.notes) ch.voices.push(...SP.Synth.playNotes(ctx, ch.synthIn, st.P.synth, st.notes, a, b, t0, ctx.currentTime));
    const q = spb(); ch.fx.schedule(t0 + a, (a - S.downbeat) / q, (b - S.downbeat) / q, q);
  }
  function schedTick() {
    if (!T.playing) return;
    const end = S.len / SR, horizon = Math.min(end, pos() + 0.3);
    if (horizon <= SCH.until) return;
    for (const st of S.stems) { schedRange(st, SCH.until, horizon, T.t0); if (st.chain) st.chain.voices = st.chain.voices.filter((v) => v.end > ctx.currentTime); }
    SCH.until = horizon;
  }
  setInterval(schedTick, 25);
  // re-voice the synth from the play position (after a sound change while playing)
  function revoice(st) {
    if (!T.playing || !st.chain) return;
    const now = ctx.currentTime; for (const v of st.chain.voices) v.stop(now); st.chain.voices = [];
    if (!st.P.synth.on || !st.notes) return;
    const at = pos(), when = now + 0.01;
    st.chain.voices.push(...SP.Synth.playHeld(ctx, st.chain.synthIn, st.P.synth, st.notes, at, when));
    st.chain.voices.push(...SP.Synth.playNotes(ctx, st.chain.synthIn, st.P.synth, st.notes, at, SCH.until, T.t0, when));
  }
  function play(at) {
    if (!S.stems.length) return;
    ctx.resume(); stopAll(); applyAll();
    const when = ctx.currentTime + 0.04; at = clamp(at, 0, S.len / SR - 0.01);
    for (const st of S.stems) {
      st.lA = srcFor(st.orig, st.gA, when, at); st.lB = srcFor(st.proc || st.orig, st.chain.input, when, at);
      st.chain.fx.reset(when); if (st.P.synth.on && st.notes) st.chain.voices.push(...SP.Synth.playHeld(ctx, st.chain.synthIn, st.P.synth, st.notes, at, when));
    }
    T.t0 = when - at; T.playing = true; SCH.until = at; setPlayIcon(); schedTick();
  }
  function pause() { T.offset = pos(); T.playing = false; stopAll(); setPlayIcon(); }
  function seek(t) { if (T.playing) play(t); else T.offset = clamp(t, 0, S.len / SR); }
  function swapProc(st) {
    if (!T.playing || !st.chain) return;
    const when = ctx.currentTime + 0.03, at = when - T.t0; if (at >= S.len / SR) return;
    const old = st.lB; st.lB = srcFor(st.proc, st.chain.input, when, at, true);
    if (old) { old.g.gain.setValueAtTime(1, when); old.g.gain.linearRampToValueAtTime(0, when + 0.02); try { old.s.stop(when + 0.03); } catch (e) {} }
  }
  function setPlayIcon() { $('#pi').setAttribute('d', T.playing ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M5 3l12 7-12 7z'); $('#play').setAttribute('aria-label', T.playing ? 'Pause' : 'Play'); }
  const fmtT = (t) => Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0');

  // ---------- buffers ----------
  function toBuf(chs, len) {
    const n = len || chs[0].length, b = ctx.createBuffer(2, n, SR);
    for (let c = 0; c < 2; c++) { const src = chs[Math.min(c, chs.length - 1)]; b.getChannelData(c).set(src.length > n ? src.subarray(0, n) : src); }
    return b;
  }
  const chsOf = (b) => [b.getChannelData(0), b.getChannelData(1)];
  const copyChs = (b) => [b.getChannelData(0).slice(), b.getChannelData(1).slice()];

  // ---------- processing queue ----------
  const queue = new Set(); let running = false;
  function schedule(st, delay) { st.pending = true; clearTimeout(st._t); st._t = setTimeout(() => { queue.add(st.id); pump(); }, delay == null ? 320 : delay); drawStrip(st); if (st.id === S.sel) $('#busy').classList.add('on'); }
  async function pump() {
    if (running || !queue.size) return;
    const id = queue.has(S.sel) ? S.sel : queue.values().next().value; queue.delete(id);
    const st = S.stems.find((s) => s.id === id); if (!st) return pump();
    running = true; st.prog = 0.02; drawStrip(st);
    const P = clone(st.P), chs = copyChs(st.orig), kit = kitFor(st);
    try {
      const r = await call('process', { sid: st.id, chs, sr: SR, P, kit }, [chs[0].buffer, chs[1].buffer], (p) => { st.prog = p; drawStrip(st); });
      if (S.stems.includes(st)) {
        st.proc = toBuf(r.chs, S.len); st.hits = r.hits; st.notes = r.notes; st.aProc = r.analysis; st.ver = (st.ver || 0) + 1;
        swapProc(st); revoice(st); if (st.id === S.sel) { reqSpec('b'); drawOverview(); }
        if (!S.downbeatSet && st.hits && st.hits.kick.length) { S.downbeat = Math.round(st.hits.kick[0].t * 1000) / 1000; S.downbeatSet = 'auto'; $('#down').value = S.downbeat; applyAll(); }
        if (st.id === S.sel && $('#t-synth')) renderSynth(st);
        drawRack(true); scheduleMix(); refreshViewSoon(st, 200);
      }
    } catch (e) { toast('Processing failed: ' + e.message, 6000); }
    st.pending = queue.has(st.id); st.prog = 0; running = false; drawStrip(st); drawReport();
    if (st.id === S.sel && !st.pending) $('#busy').classList.remove('on');
    pump();
  }

  // ---------- mix analysis (offline render) ----------
  let mixT = 0, mixVer = 0;
  function scheduleMix(d) { clearTimeout(mixT); mixT = setTimeout(analyseMix, d == null ? 1500 : d); }
  async function renderMix(kind, only) {
    const oc = new OfflineAudioContext(2, S.len, SR), list = only ? [only] : S.stems.filter(audible);
    if (kind === 'A') { for (const st of list) { const s = oc.createBufferSource(); s.buffer = st.orig; s.connect(oc.destination); s.start(0); } }
    else {
      const m = only ? null : masterChain(oc, true); if (m) { m.set(S.master, 0); m.output.connect(oc.destination); }
      const end = S.len / SR, q = spb();
      for (const st of list) {
        const ch = stemChain(oc); ch.set(st.P, true, S.bpm); ch.output.connect(m ? m.input : oc.destination);
        const s = oc.createBufferSource(); s.buffer = st.proc || st.orig; s.connect(ch.input); s.start(0);
        if (st.P.synth.on && st.notes) SP.Synth.playNotes(oc, ch.synthIn, st.P.synth, st.notes, 0, end, 0, 0);
        ch.fx.reset(0); ch.fx.schedule(0, -S.downbeat / q, (end - S.downbeat) / q, q);
      }
    }
    const b = await oc.startRendering(); return [b.getChannelData(0).slice(), b.getChannelData(1).slice()];
  }
  async function analyseMix() {
    if (!S.stems.length || queue.size || running) { if (S.stems.length) scheduleMix(1200); return; }
    const v = ++mixVer;
    try {
      const [A, B] = [await renderMix('A'), await renderMix('B')];
      const [ra, rb] = [await call('analyse', { chs: A, sr: SR }), await call('analyse', { chs: B, sr: SR })];
      if (v !== mixVer) return;
      S.mixA = ra; S.mixB = rb;
      S.outGainDb = clamp(S.master.target - rb.lufs, -24, 18); S.matchDb = clamp(S.master.target - ra.lufs, -24, 18);
      applyAll(); drawReport();
    } catch (e) { toast('Mix analysis failed: ' + e.message); }
  }

  // ---------- loading ----------
  function padAll(n) {
    if (n <= S.len) return; S.len = n;
    for (const st of S.stems) { st.orig = toBuf(chsOf(st.orig), n); if (st.proc) st.proc = toBuf(chsOf(st.proc), n); }
  }
  async function addStem(name, chs, type, o) {
    o = o || {};
    const st = { id: nextId++, name, type, P: o.P || defaults(type), custom: o.custom || {}, customPath: o.customPath || {}, path: o.path || null, orig: null, proc: null, hits: null, notes: null, aOrig: null, aProc: null };
    padAll(chs[0].length); st.orig = toBuf(chs, S.len); S.stems.push(st); applyLive(st);
    const first = S.sel == null; if (first) S.sel = st.id;
    drawList(); if (first) drawAllSel(); schedule(st, 0);
    call('analyse', { chs: copyChs(st.orig), sr: SR }).then((a) => { st.aOrig = a; drawStrip(st); drawReport(); });
    if (st.id === S.sel) reqSpec();
    if (!o.quiet) markDirty();
    return st;
  }
  async function detectTempo() {
    const st = S.stems.find((s) => s.type === 'drums') || S.stems.find((s) => s.type === 'mix') || S.stems[0]; if (!st) return;
    const n = Math.min(S.len, SR * 60), chs = [st.orig.getChannelData(0).slice(0, n), st.orig.getChannelData(1).slice(0, n)];
    const bpm = await call('tempo', { chs, sr: SR }); S.bpm = bpm; $('#bpm').value = bpm; applyAll();
  }
  function clearAll() {
    pause(); T.offset = 0; for (const st of S.stems) { if (st.chain) st.chain.dispose(); if (st.gA) st.gA.disconnect(); }
    S.stems = []; S.sel = null; S.len = SR * 10; S.mixA = S.mixB = null; queue.clear(); call('forget', {}); drawList(); drawAllSel(); drawReport();
  }
  const asItem = (f) => (typeof Blob !== 'undefined' && f instanceof Blob
    ? { name: f.name, type: f.type || '', path: N ? N.pathFor(f) : null, arrayBuffer: () => f.arrayBuffer() }
    : { name: f.name, type: '', path: f.path || null, arrayBuffer: async () => f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength) });
  async function addFiles(files) {
    files = [...files].map(asItem).filter((f) => /audio|wav|mp3|flac|ogg|m4a|aac|aif/i.test(f.type + f.name)); if (!files.length) return toast('Those don’t look like audio files.');
    loadTok++;
    if (S.demo) { clearAll(); S.demo = false; $('#sampleNote').textContent = N ? 'Stems stay on your Mac. Save a project (⌘S) to keep your settings with links to these files.' : 'Processing happens in your browser; nothing is uploaded.'; }
    toast('Decoding ' + files.length + (files.length > 1 ? ' files…' : ' file…'));
    const decoded = [];
    for (const f of files) {
      try { const b = await ctx.decodeAudioData(await f.arrayBuffer()); decoded.push({ f, chs: b.numberOfChannels > 1 ? [b.getChannelData(0), b.getChannelData(1)] : [b.getChannelData(0), b.getChannelData(0)] }); }
      catch (e) { toast('Couldn’t decode ' + f.name); }
    }
    const total = S.stems.length + decoded.length;
    for (const d of decoded) {
      const base = d.f.name.replace(/\.[^.]+$/, ''), m = base.match(/^(.*?)\s*[\(\[]([^\)\]]+)[\)\]]\s*$/);
      if (m && m[1]) S.title = m[1].trim();
      const name = m ? m[2].trim() : base; await addStem(name, d.chs, guessType(name, total), { path: d.f.path });
    }
    if (S.stems.length && !decoded.some((d) => /\(/.test(d.f.name))) S.title = S.stems[0].name;
    detectTempo();
  }
  let loadTok = 0;
  async function loadDemo() {
    const tok = ++loadTok;
    $('#busy').textContent = 'Building demo stems…'; $('#busy').classList.add('on');
    const d = await call('demo', { sr: SR, seconds: 24 });
    if (tok !== loadTok) return;
    S.demo = true; S.title = 'demo'; $('#busy').textContent = 'Reworking…';
    for (const k of ['Drums', 'Bass', 'Synth']) await addStem(k, d[k], guessType(k, 3), { quiet: true });
    S.bpm = 118; $('#bpm').value = 118;
  }

  // ---------- undo ----------
  const hist = []; let lastPush = 0;
  function pushHist(st) { markDirty(); const now = Date.now(); if (now - lastPush > 700) hist.push({ id: st.id, P: clone(st.P) }); lastPush = now; if (hist.length > 80) hist.shift(); }
  function undo() {
    const h = hist.pop(); if (!h) return toast('Nothing to undo.');
    const st = S.stems.find((s) => s.id === h.id); if (!st) return undo();
    const before = JSON.stringify([st.P.clean, st.P.trans, st.P.drums, st.P.notes]); st.P = h.P; S.sel = st.id;
    applyLive(st); revoice(st); drawAllSel(); if (before !== JSON.stringify([st.P.clean, st.P.trans, st.P.drums, st.P.notes])) schedule(st); toast('Undone.', 1200);
  }

  // ---------- stem list ----------
  function drawList() {
    $('#list').innerHTML = S.stems.map((st) => `<div class="strip" data-id="${st.id}" tabindex="0"><div class="r1"><span class="nm"></span><span class="ty"></span>
      <button class="tog m" data-a="mute" aria-label="Mute">M</button><button class="tog s" data-a="solo" aria-label="Solo">S</button><button class="x" data-a="del" aria-label="Remove stem">×</button></div>
      <div class="r1"><input type="range" min="-24" max="12" step="0.5" data-a="gain" aria-label="Level" style="--cap:var(--ink)"><span class="chip gl"></span></div>
      <div class="r1"><span class="chip sh"></span></div><div class="bar"><i></i></div></div>`).join('');
    S.stems.forEach(drawStrip);
  }
  function sheenTxt(a, b) { const f = (x) => (x && x.sheen != null ? x.sheen : '–'); return a && a.sheen == null && b && b.sheen == null ? 'Sheen n/a (no highs)' : `Sheen ${f(a)} → <b>${f(b)}</b>`; }
  function drawStrip(st) {
    const el = document.querySelector(`.strip[data-id="${st.id}"]`); if (!el) return;
    el.classList.toggle('sel', st.id === S.sel); el.querySelector('.nm').textContent = st.name; el.querySelector('.ty').textContent = tName(st.type);
    el.querySelector('[data-a=mute]').setAttribute('aria-pressed', st.P.mix.mute); el.querySelector('[data-a=solo]').setAttribute('aria-pressed', st.P.mix.solo);
    const g = el.querySelector('[data-a=gain]'); g.value = st.P.mix.gain; g.style.setProperty('--p', ((st.P.mix.gain + 24) / 36 * 100) + '%');
    el.querySelector('.gl').textContent = (st.P.mix.gain > 0 ? '+' : '') + st.P.mix.gain.toFixed(1) + ' dB';
    el.querySelector('.sh').innerHTML = (st.pending ? 'Reworking… ' : '') + sheenTxt(st.aOrig, st.aProc);
    el.querySelector('.bar i').style.width = st.pending ? Math.max(4, st.prog * 100) + '%' : '0';
  }
  $('#list').addEventListener('click', (e) => {
    const el = e.target.closest('.strip'); if (!el) return; const st = S.stems.find((s) => s.id === +el.dataset.id); if (!st) return;
    const a = e.target.dataset.a;
    if (a === 'mute' || a === 'solo') { markDirty(); st.P.mix[a] = !st.P.mix[a]; applyAll(); S.stems.forEach(drawStrip); scheduleMix(); return; }
    if (a === 'del') { markDirty(); if (st.chain) st.chain.dispose(); st.gA.disconnect(); if (st.lA) { try { st.lA.s.stop(); st.lB.s.stop(); } catch (er) {} } S.stems = S.stems.filter((s) => s !== st); if (S.sel === st.id) S.sel = S.stems[0] ? S.stems[0].id : null; drawList(); drawAllSel(); scheduleMix(); return; }
    if (a === 'gain') return;
    if (S.sel !== st.id) { S.sel = st.id; S.stems.forEach(drawStrip); drawAllSel(); }
  });
  $('#list').addEventListener('keydown', (e) => { if ((e.key === 'Enter') && e.target.classList.contains('strip')) e.target.click(); });
  $('#list').addEventListener('input', (e) => {
    if (e.target.dataset.a !== 'gain') return; const st = S.stems.find((s) => s.id === +e.target.closest('.strip').dataset.id);
    pushHist(st); st.P.mix.gain = +e.target.value; applyLive(st); drawStrip(st); scheduleMix();
  });

  // ---------- module rack ----------
  const F = {
    pct: (v) => Math.round(v * 100) + '%', hz: (v) => (v >= 1000 ? (v / 1000).toFixed(1) + ' kHz' : Math.round(v) + ' Hz'), hzoff: (v) => (v <= 0 ? 'Off' : F.hz(v)),
    db: (v) => (v > 0 ? '+' : '') + (+v).toFixed(1) + ' dB', dboff: (v) => (v <= -59.5 ? 'Off' : F.db(v)), ms: (v) => Math.round(v) + ' ms', sig: (v) => (v > 0 ? '+' : '') + Math.round(v * 100),
    fr: (v) => v + ' frames', gate: (v) => '−' + Math.round(v) + ' dB', thr: (v) => (v >= 0 ? 'Off' : v + ' dB'), ratio: (v) => (+v).toFixed(1) + ':1', pan: (v) => (Math.abs(v) < 0.01 ? 'Centre' : (v < 0 ? 'L ' : 'R ') + Math.round(Math.abs(v) * 100)),
  };
  const MODS = [
    { id: 'clean', title: 'Clean', cap: 'var(--blue)', types: 'all', note: 'Pulls fluttering highs back to their short-time median, fills spectral holes and steadies the phasey stereo top end. Then reshapes transients.',
      rows: [['clean.amount', 'De-shimmer', 0, 1, 0.01, 'pct'], ['clean.fromHz', 'Starts at', 2000, 12000, 100, 'hz'], ['clean.smoothing', 'Smoothing', 3, 9, 2, 'fr'], ['clean.protect', 'Protect hits', 0, 1, 0.01, 'pct'],
        ['clean.stereoTame', 'Tame wide highs', 0, 1, 0.01, 'pct'], ['clean.lowMonoHz', 'Mono below', 0, 400, 5, 'hzoff'], ['trans.attack', 'Attack', -1, 1, 0.01, 'sig'], ['trans.sustain', 'Sustain', -1, 1, 0.01, 'sig']] },
    { id: 'drums', title: 'Drum replace', cap: 'var(--yel)', types: ['drums', 'mix'], toggle: 'drums.on', note: 'Finds kick, snare and hat hits and layers clean one-shots on them, with human timing. Turn the original down to fully replace.', lanes: true,
      rows: [{ sel: 'drums.kit', label: 'Kit', opts: [['tight', 'Tight'], ['warm', 'Warm'], ['808', '808']] }, ['drums.origDb', 'Original', -60, 6, 0.5, 'dboff'], ['drums.replDb', 'Replacement', -60, 6, 0.5, 'dboff'], ['drums.humanise', 'Humanise', 0, 12, 0.5, 'ms'], ['drums.velVar', 'Velocity spread', 0, 1, 0.01, 'pct'], ['drums.hatPan', 'Hat pan', -1, 1, 0.05, 'pan'], { chk: 'drums.hatIgnoresSnare', label: 'Ignore hat hits under the snare' }] },
    { id: 'notes', title: 'Notes to MIDI', cap: 'var(--grn)', types: ['bass', 'music', 'vocal', 'fx', 'mix'], toggle: 'notes.on', note: 'Tracks a single-note line (bass, lead, arp). The notes drive the Synth below and export as MIDI.',
      rows: [{ sel: 'notes.range', label: 'Range', opts: [['bass', 'Bass 28–400 Hz'], ['lead', 'Lead 80–1000 Hz'], ['sub', 'Sub 25–120 Hz']] }, ['notes.gateDb', 'Gate', 20, 60, 1, 'gate'], ['notes.minNoteMs', 'Shortest note', 20, 250, 5, 'ms']] },
    { id: 'tone', title: 'Quick tone', cap: 'var(--rec)', types: 'all', live: true, note: 'Real time. Air regenerates a top end above the codec cutoff from the highs that are there.',
      rows: [['tone.hp', 'Low cut', 20, 300, 1, 'hz'], ['tone.low', 'Low 120 Hz', -12, 12, 0.5, 'db'], ['tone.midHz', 'Mid frequency', 200, 5000, 10, 'hz'], ['tone.mid', 'Mid gain', -12, 12, 0.5, 'db'], ['tone.high', 'High 8 kHz', -12, 12, 0.5, 'db'],
        ['tone.air', 'Air', 0, 1, 0.01, 'pct'], ['tone.airHz', 'Air from', 5000, 14000, 100, 'hz'], ['tone.thr', 'Compress', -40, 0, 0.5, 'thr'], ['tone.ratio', 'Ratio', 1, 8, 0.1, 'ratio'], ['tone.width', 'Width', 0, 1.6, 0.01, 'pct'], ['tone.pan', 'Pan', -1, 1, 0.01, 'pan']] },
  ];
  const RANGES = { bass: [28, 400], lead: [80, 1000], sub: [25, 120] };
  const rangeOf = (P) => Object.keys(RANGES).find((k) => RANGES[k][0] === P.notes.fmin && RANGES[k][1] === P.notes.fmax) || 'bass';
  function rowHTML(r) {
    if (Array.isArray(r)) { const [p, l, mn, mx, stp] = r, id = 'c-' + p.replace('.', '-'); return `<div class="row"><label class="lab" for="${id}">${l}</label><input type="range" id="${id}" data-p="${p}" min="${mn}" max="${mx}" step="${stp}"><output data-o="${p}"></output></div>`; }
    if (r.sel) { const id = 'c-' + r.sel.replace('.', '-'); return `<div class="row"><label class="lab" for="${id}">${r.label}</label><select id="${id}" data-p="${r.sel}">${r.opts.map((o) => `<option value="${o[0]}">${o[1]}</option>`).join('')}</select><span></span></div>`; }
    return `<label class="sw"><input type="checkbox" data-p="${r.chk}" id="c-${r.chk.replace('.', '-')}">${r.label}</label>`;
  }
  const LANE_C = { kick: '#f0b400', snare: '#ffffff', hat: '#4fc3f7' };
  function buildRack() {
    $('#rack').innerHTML = MODS.map((m) => `<div class="mod" id="m-${m.id}" style="--cap:${m.cap}"><div class="mh"><h3>${m.title}</h3>${m.toggle ? `<label class="sw"><input type="checkbox" data-p="${m.toggle}" id="t-${m.id}">On</label>` : ''}</div>
      <p class="note">${m.note}</p><div class="rows">${m.lanes ? `<div class="lanes">${['kick', 'snare', 'hat'].map((l) => `<div class="lane"><span class="lab"><input type="checkbox" data-p="drums.${l}.on" aria-label="${l} on"><i style="background:${LANE_C[l]}"></i>${l[0].toUpperCase() + l.slice(1)}</span>
        <div><small>Sensitivity <output data-o="drums.${l}.sens"></output></small><input type="range" data-p="drums.${l}.sens" min="0" max="1" step="0.01" aria-label="${l} sensitivity"></div>
        <div><small>Level <output data-o="drums.${l}.level"></output></small><input type="range" data-p="drums.${l}.level" min="-24" max="6" step="0.5" aria-label="${l} level"></div>
        <button data-load="${l}">Own sample</button></div>`).join('')}<p class="note" id="hitCount"></p></div>` : ''}${m.rows.map(rowHTML).join('')}
      ${m.id === 'drums' ? '<div class="btns"><button id="clearSamples">Use kit samples</button></div>' : ''}${m.id === 'clean' ? '<div class="btns"><button id="saveType">Save as default for this type</button><button id="resetStem">Reset stem</button></div>' : ''}</div></div>`).join('')
      + '<div class="mod wide" id="m-synth" style="--cap:var(--grn)"></div><div class="mod wide" id="m-fx" style="--cap:var(--rec)"></div>';
  }
  const fmtFor = {}; MODS.forEach((m) => m.rows.forEach((r) => { if (Array.isArray(r)) fmtFor[r[0]] = F[r[5]]; })); ['kick', 'snare', 'hat'].forEach((l) => { fmtFor[`drums.${l}.sens`] = F.pct; fmtFor[`drums.${l}.level`] = F.db; });
  function drawRack(countsOnly) {
    const st = curStem(); const rack = $('#rack'); rack.style.display = st ? '' : 'none'; if (!st) return;
    if (!countsOnly) {
      for (const m of MODS) $('#m-' + m.id).style.display = m.types === 'all' || m.types.includes(st.type) ? '' : 'none';
      $('#m-synth').style.display = st.type === 'drums' ? 'none' : '';
      renderSynth(st); renderFx(st);
      for (const el of rack.querySelectorAll('.mod:not(.wide) [data-p]')) {
        const p = el.dataset.p; let v = p === 'notes.range' ? rangeOf(st.P) : getP(st.P, p);
        if (el.type === 'checkbox') el.checked = !!v; else { el.value = v; if (el.type === 'range') el.style.setProperty('--p', ((v - el.min) / (el.max - el.min) * 100) + '%'); }
      }
      for (const o of rack.querySelectorAll('.mod:not(.wide) [data-o]')) o.textContent = (fmtFor[o.dataset.o] || String)(getP(st.P, o.dataset.o));
      for (const m of MODS) if (m.toggle) $('#m-' + m.id).classList.toggle('off', !getP(st.P, m.toggle));
      for (const l of ['kick', 'snare', 'hat']) { const b = rack.querySelector(`[data-load=${l}]`); if (b) b.textContent = st.custom[l] ? 'Own: loaded' : 'Own sample'; }
    }
    const hc = $('#hitCount');
    if (hc) hc.textContent = st.hits ? `Found ${st.hits.kick.length} kicks, ${st.hits.snare.length} snares, ${st.hits.hat.length} hats` + (st.notes ? '' : '.') : st.P.drums.on ? 'Detecting…' : 'Turn on to detect hits.';
    const nn = $('#m-notes .note'); if (nn) nn.textContent = MODS[2].note + (st.notes && st.P.notes.on ? ` Found ${st.notes.length} notes.` : '');
    const ns = $('#synthNotes'); if (ns) ns.textContent = synthStatus(st);
  }
  function onCtl(e) {
    const el = e.target, p = el.dataset && el.dataset.p; const st = curStem(); if (!p || !st || el.closest('.wide')) return;
    pushHist(st);
    let v = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : +el.value;
    if (p === 'notes.range') { const r = RANGES[v]; st.P.notes.fmin = r[0]; st.P.notes.fmax = r[1]; }
    else { if (p === 'notes.octave') v = +v; setP(st.P, p, v); }
    if (el.type === 'range') { el.style.setProperty('--p', ((v - el.min) / (el.max - el.min) * 100) + '%'); const o = $('#rack').querySelector(`[data-o="${p}"]`); if (o) o.textContent = fmtFor[p](v); }
    for (const m of MODS) if (m.toggle === p) $('#m-' + m.id).classList.toggle('off', !v);
    if (p === 'notes.on' && !v && st.P.synth.on) { st.P.synth.on = false; renderSynth(st); }
    if (p.startsWith('tone.') || p.startsWith('mix.')) { applyLive(st); scheduleMix(); refreshViewSoon(st); } else schedule(st);
  }
  $('#rack').addEventListener('input', (e) => { if (e.target.type === 'range') onCtl(e); }); $('#rack').addEventListener('change', (e) => { if (e.target.type !== 'range') onCtl(e); });
  $('#rack').addEventListener('dblclick', (e) => {
    const el = e.target; if (el.type !== 'range') return; const st = curStem(); const d = getP(defaults(st.type), el.dataset.p);
    if (d == null) return; el.value = d; onCtl({ target: el });
  });
  $('#rack').addEventListener('click', (e) => {
    const st = curStem(); if (!st) return;
    if (e.target.dataset.load) { pickSample(st, e.target.dataset.load); }
    else if (e.target.id === 'clearSamples') { st.custom = {}; st.customPath = {}; markDirty(); drawRack(); schedule(st); }
    else if (e.target.id === 'saveType') { const P = clone(st.P); delete P.mix; store.set('type.' + st.type, P); toast('Saved as the starting point for new ' + tName(st.type).toLowerCase() + ' stems.'); }
    else if (e.target.id === 'resetStem') { pushHist(st); lastPush = 0; const mix = st.P.mix; store.set('type.' + st.type, null); st.P = defaults(st.type); st.P.mix = mix; applyLive(st); revoice(st); drawRack(); schedule(st); }
  });
  const sampleInput = document.createElement('input'); sampleInput.type = 'file'; sampleInput.accept = 'audio/*,.wav,.aif,.aiff,.mp3,.flac';
  function pickSample(st, lane) {
    sampleInput.onchange = async () => {
      const f = sampleInput.files[0]; sampleInput.value = ''; if (!f) return;
      try { const b = await ctx.decodeAudioData(await f.arrayBuffer()); const m = DSP.mono(b.numberOfChannels > 1 ? [b.getChannelData(0), b.getChannelData(1)] : [b.getChannelData(0)]); const pk = DSP.peak([m]) || 1; st.custom[lane] = m.map((v) => v / pk).subarray(0, Math.min(m.length, SR * 3)); st.customPath[lane] = N ? N.pathFor(f) : null; markDirty(); drawRack(); schedule(st); toast('Using ' + f.name + ' for ' + lane + '.'); }
      catch (e) { toast('Couldn’t read that sample.'); }
    };
    sampleInput.click();
  }
  $('#selType').innerHTML = TYPES.map((t) => `<option value="${t[0]}">${t[1]}</option>`).join('');
  $('#selType').addEventListener('change', (e) => { const st = curStem(); if (!st) return; pushHist(st); const mix = st.P.mix, fx = st.P.fx; st.type = e.target.value; st.P = defaults(st.type); st.P.mix = mix; st.P.fx = fx; applyLive(st); revoice(st); drawStrip(st); drawRack(); schedule(st); });
  $('#presetBtns').addEventListener('click', (e) => {
    const k = +e.target.dataset.strength; const st = curStem(); if (!k || !st) return; pushHist(st); lastPush = 0;
    const d = defaults(st.type); const c = st.P.clean;
    c.amount = clamp(d.clean.amount * k, 0, 1); c.stereoTame = clamp(d.clean.stereoTame * k, 0, 1); c.protect = clamp(d.clean.protect / Math.sqrt(k), 0, 1);
    st.P.trans.attack = clamp(d.trans.attack * k, -1, 1); st.P.tone.air = clamp(d.tone.air * k, 0, 1);
    applyLive(st); drawRack(); schedule(st); toast(e.target.textContent + ' strength applied.', 1500);
  });
  let clip = null;
  $('#copySet').addEventListener('click', () => { const st = curStem(); if (!st) return; clip = clone(st.P); delete clip.mix; toast('Settings copied from ' + st.name + '.'); try { navigator.clipboard.writeText(JSON.stringify(clip)); } catch (e) {} });
  $('#pasteSet').addEventListener('click', () => { const st = curStem(); if (!st || !clip) return toast('Copy settings from a stem first.'); pushHist(st); lastPush = 0; const mix = st.P.mix; st.P = clone(clip); st.P.mix = mix; applyLive(st); drawRack(); schedule(st); toast('Pasted onto ' + st.name + '.'); });

  // ---------- synth + effects panels (shared design with Orbit / Spiders / Reel Studio) ----------
  const UI = SP.UI, SY = SP.Synth;
  function synthStatus(st) {
    if (!st.P.synth.on) return 'Off. Turn on to play the detected notes with this synth, then blend it against the original.';
    if (!st.notes) return st.pending ? 'Detecting notes…' : 'Waiting for notes…';
    if (!st.notes.length) return 'No notes found: try another Range or a lower Gate in Notes to MIDI.';
    return `Playing ${st.notes.length} detected notes.`;
  }
  let revT = 0, revLast = 0;
  function revoiceSoon(st) { const now = Date.now(); clearTimeout(revT); if (now - revLast > 180) { revLast = now; revoice(st); } else revT = setTimeout(() => { revLast = Date.now(); revoice(st); }, 180); }
  SP.app = {
    before() { const st = curStem(); if (st) pushHist(st); },
    touch() { const st = curStem(); if (!st) return; applyLive(st); revoiceSoon(st); },
    commit() { const st = curStem(); if (!st) return; applyLive(st); revoiceSoon(st); scheduleMix(); refreshViewSoon(st); },
  };
  function field(label, control) { const f = UI.el('label', 'field'); const sp = UI.el('span'); sp.textContent = label; f.append(sp, control); return f; }
  function renderSynth(st) {
    const box = $('#m-synth'), s = st.P.synth; box.innerHTML = '';
    const head = UI.el('div', 'mh'); const h = UI.el('h3'); h.textContent = 'Synth';
    const sw = UI.el('label', 'sw'); const cb = UI.el('input'); cb.type = 'checkbox'; cb.checked = s.on; cb.id = 't-synth'; sw.append(cb, document.createTextNode('On'));
    cb.addEventListener('change', () => { SP.app.before(); s.on = cb.checked; if (s.on && !st.P.notes.on) { st.P.notes.on = true; schedule(st); } SP.app.commit(); drawRack(); });
    head.append(h, sw); box.appendChild(head);
    const note = UI.el('p', 'note'); note.textContent = 'Rebuilds the line from its detected notes with a full synth: the Orbit engine, plus glide, sub, drive and key tracking for basslines. Everything here is live. Turn Original down to replace the stem outright.'; box.appendChild(note);
    const st2 = UI.el('p', 'note strong'); st2.id = 'synthNotes'; st2.textContent = synthStatus(st); box.appendChild(st2);
    const body = UI.el('div', 'rows' + (s.on ? '' : ' dim'));
    const ch = UI.el('div', 'choices');
    const re = () => { SP.app.commit(); renderSynth(st); };
    const presetOpts = Object.keys(SY.PRESETS).map((k) => [k, k]); if (!(s.preset in SY.PRESETS)) presetOpts.unshift([s.preset, s.preset]);
    ch.append(field('Preset', UI.select(presetOpts, s.preset, (v) => { SP.app.before(); SY.applyPreset(s, v); re(); }, 'Synth preset')),
      field('Wave', UI.select(SY.WAVES, s.wave, (v) => { SP.app.before(); s.wave = v; if (v !== 'custom') s.harmonics = SY.harmonics(v); s.preset = 'Custom'; re(); }, 'Wave')),
      field('Osc 2 wave', UI.select(SY.WAVES.slice(0, 4), s.osc2Wave, (v) => { SP.app.before(); s.osc2Wave = v; s.preset = 'Custom'; re(); }, 'Osc 2 wave')),
      field('Filter', UI.select(SY.FILTERS, s.filterType, (v) => { SP.app.before(); s.filterType = v; s.preset = 'Custom'; re(); }, 'Filter type')));
    body.appendChild(ch);
    if (s.wave === 'custom') {
      const hh = UI.el('p', 'hint'); hh.textContent = 'Harmonics 1 to 16: drag across the bars to draw the wave.'; body.appendChild(hh);
      body.appendChild(UI.barEditor('harmcanvas', () => 16, (i) => s.harmonics[i], (i, v) => { s.harmonics[i] = Math.round(v * 100) / 100; s.preset = 'Custom'; }, 'Harmonic levels', false));
    }
    const groups = UI.el('div', 'sgroups');
    for (const [title, keys] of SY.GROUPS) {
      const g = UI.el('div', 'sgroup'); const t = UI.el('h4'); t.textContent = title; g.appendChild(t);
      const k = UI.el('div', 'knobs');
      for (const key of keys) k.appendChild(UI.knobFor(SY.PARAMS[key], () => s[key], (v) => { s[key] = v; if (!['level', 'origDb', 'vel'].includes(key) && s.preset !== 'Custom') { s.preset = 'Custom'; const sel = box.querySelector('select'); if (sel && ![...sel.options].some((o) => o.value === 'Custom')) { const o = document.createElement('option'); o.value = o.textContent = 'Custom'; sel.prepend(o); } if (sel) sel.value = 'Custom'; } SP.app.touch(); }, () => SP.app.commit()));
      g.appendChild(k); groups.appendChild(g);
    }
    body.appendChild(groups); box.appendChild(body);
  }
  function renderFx(st) {
    const box = $('#m-fx'), list = st.P.fx; box.innerHTML = '';
    const head = UI.el('div', 'mh'); const h = UI.el('h3'); h.textContent = 'Effects'; head.appendChild(h);
    const ctl = UI.el('div', 'btns');
    const add = UI.select([['', '+ Add effect…']].concat(SP.FX.ORDER.map((t) => [t, SP.FX.TYPES[t].name])), '', (v) => { if (!v) return; SP.app.before(); list.push(SP.FX.create(v)); SP.app.commit(); renderFx(st); }, 'Add effect');
    const pre = UI.select([['', 'Chain preset…']].concat(Object.keys(UI.CHAINS).map((k) => [k, k])), '', (v) => { if (!v) return; SP.app.before(); st.P.fx = UI.CHAINS[v](); SP.app.commit(); renderFx(st); toast(v + ' loaded on ' + st.name + '.', 1500); }, 'Chain preset');
    const clr = UI.el('button', '', 'Clear'); clr.disabled = !list.length; clr.onclick = () => { SP.app.before(); st.P.fx = []; SP.app.commit(); renderFx(st); };
    ctl.append(add, pre, clr); head.appendChild(ctl); box.appendChild(head);
    const note = UI.el('p', 'note'); note.textContent = 'The same effects as Reel Studio, Orbit and Spiders, running top to bottom after Quick tone. Trance gate, synced echo and sweeps lock to the BPM and downbeat at the top of the page.'; box.appendChild(note);
    const grid = UI.el('div', 'fxgrid');
    if (!list.length) { const e = UI.el('p', 'empty'); e.textContent = 'No effects on this stem yet. Add one, or start from a chain preset such as Grit bass or Acid squelch.'; grid.appendChild(e); }
    list.forEach((fx, i) => grid.appendChild(UI.fxCard(list, fx, i, () => renderFx(st))));
    box.appendChild(grid);
  }

  // ---------- rendered view of B (includes synth + effects) ----------
  S.rview = null;
  function refreshViewSoon(st, d) { if (!st) return; clearTimeout(st._vt); st._vt = setTimeout(() => refreshView(st), d == null ? 700 : d); }
  async function refreshView(st) {
    if (!S.stems.includes(st) || !st.proc) return;
    if (running || queue.has(st.id)) return refreshViewSoon(st, 800);
    const v = st._vv = (st._vv || 0) + 1;
    const chs = await renderMix('B', st); if (v !== st._vv) return;
    if (st.id === S.sel) { S.rview = { id: st.id, ver: v, chs }; reqSpec('b'); ovData = null; drawOverview(); }
    const a = await call('analyse', { chs, sr: SR }); if (v !== st._vv) return;
    st.aProc = a; drawStrip(st); drawReport();
  }

  // ---------- master module ----------
  const MROWS = [['tilt', 'Tilt', -6, 6, 0.1, 'db'], ['glue', 'Glue', 0, 1, 0.01, 'pct'], ['width', 'Width', 0, 1.5, 0.01, 'pct'], ['target', 'Loudness', -20, -7, 0.5, 'lufs'], ['ceiling', 'Ceiling', -3, -0.1, 0.1, 'dbtp']];
  F.lufs = (v) => v.toFixed(1) + ' LUFS'; F.dbtp = (v) => v.toFixed(1) + ' dBTP';
  $('#masterMod').innerHTML = MROWS.map(([k, l, mn, mx, s]) => `<div class="row"><label class="lab" for="mm-${k}">${l}</label><input type="range" id="mm-${k}" data-m="${k}" min="${mn}" max="${mx}" step="${s}"><output data-mo="${k}"></output></div>`).join('');
  function drawMaster() { for (const [k, , mn, mx, , f] of MROWS) { const el = $('#mm-' + k), v = S.master[k]; el.value = v; el.style.setProperty('--p', ((v - mn) / (mx - mn) * 100) + '%'); $(`[data-mo=${k}]`).textContent = F[f](v); } }
  $('#masterMod').addEventListener('input', (e) => {
    const k = e.target.dataset.m; if (!k) return; S.master[k] = +e.target.value; drawMaster(); store.set('master', S.master); markDirty();
    if (k === 'target' && S.mixA) { S.outGainDb = clamp(S.master.target - S.mixB.lufs, -24, 18); S.matchDb = clamp(S.master.target - S.mixA.lufs, -24, 18); }
    applyAll(); if (k !== 'target' && k !== 'ceiling') scheduleMix();
  });
  $('#masterMod').addEventListener('dblclick', (e) => { const k = e.target.dataset.m; if (!k) return; S.master[k] = { tilt: 0, glue: 0.3, width: 1, target: -14, ceiling: -1 }[k]; drawMaster(); applyAll(); scheduleMix(); });

  // ---------- spectrogram + overlay ----------
  const CM = (() => { const st = [[0, [12, 14, 17]], [0.3, [30, 40, 100]], [0.55, [150, 40, 120]], [0.75, [255, 74, 42]], [0.9, [255, 190, 90]], [1, [255, 248, 220]]], o = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) { const x = i / 255; let j = 0; while (j < st.length - 2 && x > st[j + 1][0]) j++; const [a, ca] = st[j], [b, cb] = st[j + 1], t = clamp((x - a) / (b - a), 0, 1); for (let k = 0; k < 3; k++) o[i * 3 + k] = ca[k] + (cb[k] - ca[k]) * t; } return o; })();
  const specImg = { a: null, b: null }; let specKey = { a: '', b: '' };
  const spec = $('#spec'), over = $('#over'), ovc = $('#ovc');
  function viewRange() { const dur = S.len / SR, span = S.view.span > 0 ? Math.min(S.view.span, dur) : dur; let t0 = clamp(S.view.centre - span / 2, 0, Math.max(0, dur - span)); return [t0, t0 + span]; }
  function fit(c) { const r = c.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1), w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d)); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return [w, h, d]; }
  let specSeq = 0;
  async function reqSpec(which) {
    const st = curStem(); if (!st) return; const [w] = fit(spec); const cols = Math.min(1400, Math.max(200, Math.round(w / 1.5))), rows = 170, [t0, t1] = viewRange();
    for (const k of which === 'b' ? ['b'] : ['a', 'b']) {
      const vw = k === 'b' && S.rview && S.rview.id === st.id ? S.rview : null, src = k === 'a' ? chsOf(st.orig) : vw ? vw.chs : st.proc ? chsOf(st.proc) : null;
      if (!src) { specImg[k] = null; drawSpec(); continue; }
      const key = [st.id, k === 'b' ? (vw ? 'v' + vw.ver : st.ver) : 0, cols, t0.toFixed(2), t1.toFixed(2)].join('|'); if (specKey[k] === key && specImg[k]) continue;
      const my = ++specSeq, a0 = Math.max(0, Math.floor(t0 * SR) - 2048), a1 = Math.min(S.len, Math.ceil(t1 * SR) + 2048);
      const chs = [src[0].slice(a0, a1), src[1].slice(a0, a1)];
      const img = await call('spectro', { chs, sr: SR, cols, rows, t0: t0 - a0 / SR, t1: t1 - a0 / SR }, [chs[0].buffer, chs[1].buffer]);
      if (curStem() !== st) return; specImg[k] = { img, cols, rows }; specKey[k] = key; drawSpec(); void my;
    }
  }
  const fLo = 30, fHi = () => Math.min(20000, SR / 2);
  const yOfF = (f, top, h) => top + h * (1 - Math.log(f / fLo) / Math.log(fHi() / fLo));
  function drawSpec() {
    const [W, H, d] = fit(spec), g = spec.getContext('2d'), half = Math.floor(H / 2);
    g.fillStyle = '#0c0e11'; g.fillRect(0, 0, W, H);
    for (const [k, top] of [['a', 0], ['b', half]]) {
      const s = specImg[k]; if (!s) continue;
      const id = new ImageData(s.cols, s.rows); for (let i = 0; i < s.cols * s.rows; i++) { const v = s.img[i] * 3; id.data[i * 4] = CM[v]; id.data[i * 4 + 1] = CM[v + 1]; id.data[i * 4 + 2] = CM[v + 2]; id.data[i * 4 + 3] = 255; }
      const tmp = document.createElement('canvas'); tmp.width = s.cols; tmp.height = s.rows; tmp.getContext('2d').putImageData(id, 0, 0);
      g.imageSmoothingEnabled = true; g.drawImage(tmp, 0, top, W, half - (k === 'a' ? 1 * d : 0));
    }
    g.fillStyle = '#000'; g.fillRect(0, half - d, W, 2 * d);
    g.font = `${12 * d}px Archivo, Inter, sans-serif`; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const [top] of [[0], [half]]) for (const [f, l] of [[100, '100'], [1000, '1k'], [5000, '5k'], [10000, '10k'], [16000, '16k']]) {
      const y = yOfF(f, top, half); if (y < top + 36 * d || y > top + half - 6 * d) continue;
      g.strokeStyle = 'rgba(255,255,255,.13)'; g.lineWidth = d; g.beginPath(); g.moveTo(40 * d, y); g.lineTo(W, y); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.7)'; g.fillText(l, 34 * d, y);
    }
    drawOver();
  }
  function drawOver() {
    const [W, H, d] = fit(over), g = over.getContext('2d'), half = Math.floor(H / 2), st = curStem(); g.clearRect(0, 0, W, H); if (!st) return;
    const [t0, t1] = viewRange(), x = (t) => (t - t0) / (t1 - t0) * W;
    if (st.P.notes.on && st.notes) {
      g.strokeStyle = '#2be39a'; g.lineWidth = 3 * d; g.lineCap = 'round';
      for (const n of st.notes) { if (n.t + n.d < t0 || n.t > t1) continue; const f = 440 * Math.pow(2, (n.n - 69) / 12), y = yOfF(f, half, half); g.globalAlpha = 0.45 + 0.55 * n.v; g.beginPath(); g.moveTo(x(n.t), y); g.lineTo(Math.max(x(n.t) + 2 * d, x(n.t + n.d)), y); g.stroke(); }
      g.globalAlpha = 1;
    }
    if (st.P.drums.on && st.hits) {
      const lanes = [['kick', 3], ['snare', 2], ['hat', 1]];
      for (const [l, row] of lanes) { if (!st.P.drums[l].on) continue; g.fillStyle = LANE_C[l]; for (const h of st.hits[l]) { if (h.t < t0 || h.t > t1) continue; const hh = (5 + 9 * h.v) * d; g.fillRect(Math.round(x(h.t)), H - row * 16 * d - hh + 6 * d, Math.max(1.5 * d, 2 * d), hh); } }
    }
    const p = pos(); if (p >= t0 && p <= t1) { g.fillStyle = '#fff'; g.fillRect(Math.round(x(p)) - d / 2, 0, 1.5 * d, H); }
  }
  let ovData = null;
  function drawOverview() {
    const st = curStem(); const [W, H, d] = fit(ovc), g = ovc.getContext('2d'); g.clearRect(0, 0, W, H); if (!st) return;
    const cols = Math.max(50, Math.round(W / d / 1.5));
    const vw = S.rview && S.rview.id === st.id ? S.rview : null, okey = st.id + '|' + st.ver + '|' + (vw ? vw.ver : '') + '|' + cols;
    if (!ovData || ovData.key !== okey) ovData = { key: okey, a: DSP.waveform(chsOf(st.orig), cols), b: vw ? DSP.waveform(vw.chs, cols) : st.proc ? DSP.waveform(chsOf(st.proc), cols) : null, cols };
    const cs = getComputedStyle(document.body), cw = W / ovData.cols, mid = H / 2;
    const paint = (wf, col, alpha) => { g.fillStyle = col; g.globalAlpha = alpha; for (let i = 0; i < ovData.cols; i++) { const y0 = mid - wf.mx[i] * mid * 0.95, y1 = mid - wf.mn[i] * mid * 0.95; g.fillRect(i * cw, y0, Math.max(1, cw - 0.5 * d), Math.max(d, y1 - y0)); } g.globalAlpha = 1; };
    paint(ovData.a, cs.getPropertyValue('--orig').trim() || '#888', 0.55); if (ovData.b) paint(ovData.b, '#ff4a2a', 0.45);
    const [t0, t1] = viewRange(), dur = S.len / SR; if (S.view.span > 0) { g.strokeStyle = cs.color; g.lineWidth = 1.5 * d; g.strokeRect(t0 / dur * W + d, d, (t1 - t0) / dur * W - 2 * d, H - 2 * d); }
    g.fillStyle = cs.color; g.fillRect(Math.round(pos() / dur * W), 0, 1.5 * d, H);
  }
  $('#ov').addEventListener('click', (e) => { const r = ovc.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * S.len / SR; S.view.centre = t; seek(t); reqSpec(); drawOverview(); });
  $('#fig').addEventListener('click', (e) => { const r = spec.getBoundingClientRect(), [t0, t1] = viewRange(); seek(t0 + (e.clientX - r.left) / r.width * (t1 - t0)); });
  $('#zoom').addEventListener('change', (e) => { S.view.span = +e.target.value; S.view.centre = pos(); reqSpec(); drawOverview(); });
  let roT = 0; const ro = new ResizeObserver(() => { clearTimeout(roT); roT = setTimeout(() => { drawSpec(); drawOverview(); reqSpec(); }, 120); }); ro.observe($('#fig')); ro.observe($('#ov'));

  // ---------- report ----------
  const MET = [['sheen', 'Sheen index', (v) => v, 0, true], ['flutter', 'High-frequency flutter', (v) => v.toFixed(2) + ' dB', 2, true], ['bandwidth', 'Top end reaches', (v) => (v / 1000).toFixed(1) + ' kHz', 0, false], ['drift', 'HF phase drift', (v) => v.toFixed(2), 2, true], ['crest', 'Punch (crest)', (v) => v.toFixed(1) + ' dB', 1, false], ['lufs', 'Loudness', (v) => v.toFixed(1) + ' LUFS', 1, null], ['peakDb', 'Peak', (v) => v.toFixed(1) + ' dBFS', 1, null]];
  function drawReport() {
    $('#bigA').textContent = S.mixA && S.mixA.sheen != null ? S.mixA.sheen : '–'; $('#bigB').textContent = S.mixB && S.mixB.sheen != null ? S.mixB.sheen : '–';
    const rows = [{ name: 'Full mix', a: S.mixA, b: S.mixB }, ...S.stems.map((s) => ({ name: s.name, a: s.aOrig, b: s.aProc }))];
    $('#dumb').innerHTML = rows.map((r) => {
      const a = r.a && r.a.sheen, b = r.b && r.b.sheen, ok = a != null && b != null;
      return `<div class="dr"><span class="nm">${esc(r.name)}</span><div class="tr">${ok ? `<i class="ln" style="left:${Math.min(a, b)}%;width:${Math.abs(a - b)}%"></i><i class="d a" style="left:${a}%"></i><i class="d b" style="left:${b}%"></i>` : ''}</div><span class="v">${ok ? a + ' → ' + b : r.a && r.a.sheen === null ? 'no highs' : '…'}</span></div>`;
    }).join('') + '<div class="dr ax"><span></span><div class="tr"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div><span></span></div>';
    const st = curStem(), cols = [['Full mix', S.mixA, S.mixB]]; if (st) cols.push([st.name, st.aOrig, st.aProc]);
    $('#metrics').innerHTML = `<thead><tr><th>Measure</th>${cols.map((c) => `<th>${esc(c[0])} A</th><th>${esc(c[0])} B</th>`).join('')}</tr></thead><tbody>` + MET.map(([k, l, f, , lowerBetter]) => `<tr><td>${l}</td>${cols.map(([, a, b]) => {
      const va = a && a[k], vb = b && b[k], fa = va == null ? '–' : f(va), fb = vb == null ? '–' : f(vb);
      const worse = lowerBetter != null && va != null && vb != null && (lowerBetter ? vb > va + 0.001 : vb < va - 0.001);
      return `<td>${fa}</td><td class="${worse ? 'up' : ''}">${fb}</td>`;
    }).join('')}</tr>`).join('') + '</tbody>';
    $('#bigNote').textContent = S.mixB ? `Full mix. B previews at ${S.master.target} LUFS; A is level-matched to it.` : 'Full mix. Analysing…';
  }
  $('#reanalyse').addEventListener('click', () => { toast('Analysing the mix…', 1500); analyseMix(); });

  // ---------- selection redraw ----------
  function drawAllSel() {
    const st = curStem(); $('#selName').textContent = st ? st.name : 'No stems'; $('#selType').value = st ? st.type : 'mix'; $('#selType').disabled = !st;
    if (S.rview && (!st || S.rview.id !== st.id)) S.rview = null;
    specImg.a = specImg.b = null; specKey = { a: '', b: '' }; ovData = null; drawSpec(); drawOverview(); drawRack(); drawReport(); reqSpec(); if (st) refreshViewSoon(st, 60);
    $('#busy').classList.toggle('on', !!(st && st.pending));
  }

  // ---------- export ----------
  const dlg = $('#exportDlg'), exS = $('#exStatus');
  const fname = (s) => (S.title || 'unsheen').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '-' + s;
  function showExport() { exS.textContent = ''; try { if (!dlg.open) dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); } }
  $('#exportBtn').addEventListener('click', () => { if (N) return showExport(); exS.textContent = DL || !window.claude ? '' : 'Saving files needs the page’s download permission; if a save does nothing, open the page on its own.'; try { dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); } });
  $('#exClose').addEventListener('click', () => dlg.close());
  // export format from the dialog: WAV 24 / WAV 16 / MP3 320
  function fmt() { const v = $('#bits').value; return v === 'mp3' ? { format: 'mp3', kbps: 320, ext: 'mp3', mime: 'audio/mpeg' } : { format: 'wav', bits: +v, ext: 'wav', mime: 'audio/wav' }; }
  function done(saved, msg) {
    if (!saved) { exS.textContent = ''; return; }
    exS.textContent = 'Saved. ' + msg;
    if (N && typeof saved === 'string') { const b = document.createElement('button'); b.className = 'reveal'; b.textContent = 'Show in Finder'; b.onclick = () => N.reveal(saved); exS.append(' ', b); }
  }
  async function busy(label, fn) { const bs = dlg.querySelectorAll('button'); bs.forEach((b) => (b.disabled = true)); exS.textContent = label; try { await fn(); } catch (e) { exS.textContent = 'Failed: ' + e.message; } bs.forEach((b) => (b.disabled = false)); }
  $('#exMix').addEventListener('click', () => busy('Rendering the mix…', async () => {
    if (queue.size || running) { exS.textContent = 'Waiting for processing to finish…'; while (queue.size || running) await new Promise((r) => setTimeout(r, 300)); }
    const chs = await renderMix('B'); exS.textContent = 'Mastering…';
    const F = fmt(), r = await call('master', Object.assign({ chs, sr: SR, target: S.master.target, ceiling: S.master.ceiling }, F), [chs[0].buffer, chs[1].buffer]);
    const ok = await saveFile(fname('reworked.' + F.ext), r.wav, F.mime);
    done(ok, `Mastered to ${r.lufs.toFixed(1)} LUFS, peak ${r.peakDb.toFixed(1)} dBFS, sheen index ${r.analysis.sheen ?? '–'}.`);
  }));
  $('#exStems').addEventListener('click', () => busy('Rendering stems…', async () => {
    while (queue.size || running) await new Promise((r) => setTimeout(r, 300));
    const F = fmt(), files = [];
    let folder = null; if (N) { folder = await N.chooseFolder({ title: 'Export reworked stems to…' }); if (!folder) { exS.textContent = ''; return; } }
    for (const st of S.stems) {
      exS.textContent = 'Rendering ' + st.name + '…'; const chs = await renderMix('B', st);
      const name = fname(st.name.toLowerCase().replace(/\s+/g, '-') + '.' + F.ext), bytes = await call('wav', Object.assign({ chs, sr: SR }, F), [chs[0].buffer, chs[1].buffer]);
      if (folder) files.push(await N.writeInFolder({ folder, name, data: bytes })); else files.push([name, bytes]);
    }
    if (folder) { done(files[0], `Saved ${files.length} stem(s) to the folder.`); return; }
    if (window.JSZip && files.length > 1) { exS.textContent = 'Zipping…'; const z = new JSZip(); for (const [n, b] of files) z.file(n, b); const zb = await z.generateAsync({ type: 'uint8array', compression: 'STORE' }); const ok = await saveFile(fname('stems.zip'), zb, 'application/zip'); exS.textContent = ok ? `Saved ${files.length} stems in one zip.` : ''; }
    else { for (const [n, b] of files) await saveFile(n, b, 'audio/wav'); exS.textContent = 'Saved ' + files.length + ' stem(s).'; }
  }));
  $('#exMidi').addEventListener('click', () => busy('Writing MIDI…', async () => {
    const tracks = []; let ch = 0;
    for (const st of S.stems) {
      if (st.hits && st.P.drums.on) tracks.push({ name: st.name + ' hits', channel: 9, notes: ['kick', 'snare', 'hat'].flatMap((l) => (st.P.drums[l].on ? st.hits[l] : []).map((h) => ({ t: h.t, d: 0.08, n: { kick: 36, snare: 38, hat: 42 }[l], v: h.v }))) });
      if (st.notes && st.P.notes.on) { tracks.push({ name: st.name + ' notes', channel: ch, notes: st.notes }); ch = (ch + 1) % 9; }
    }
    if (!tracks.length) { exS.textContent = 'Nothing to export yet: turn on Drum replace or Notes to MIDI on a stem.'; return; }
    const m = await call('midi', { tracks, bpm: S.bpm }); const ok = await saveFile(fname('midi.mid'), m, 'audio/midi');
    done(ok, `${tracks.length} MIDI track(s) at ${S.bpm} BPM.`);
  }));
  $('#exSettings').addEventListener('click', () => busy('Saving settings…', async () => {
    const data = { app: 'unsheen', version: 1, master: S.master, bpm: S.bpm, stems: S.stems.map((s) => ({ name: s.name, type: s.type, P: s.P })) };
    const txt = JSON.stringify(data, null, 2); try { await navigator.clipboard.writeText(txt); } catch (e) {}
    const ok = await saveFile(fname('settings.json'), new TextEncoder().encode(txt), 'application/json');
    exS.textContent = (ok ? 'Saved' : 'Copied') + '. Drop the settings file on the stems column to re-apply it by stem name.';
  }));
  async function applySettings(f) {
    try { const d = JSON.parse(await f.text()); if (d.app !== 'unsheen') throw 0; if (d.master) { Object.assign(S.master, d.master); drawMaster(); } if (d.bpm) { S.bpm = d.bpm; $('#bpm').value = d.bpm; }
      let n = 0; for (const s of d.stems || []) { const st = S.stems.find((x) => x.name.toLowerCase() === String(s.name).toLowerCase()); if (st) { pushHist(st); lastPush = 0; st.type = s.type; st.P = mergeP(s.type, s.P); applyLive(st); schedule(st); n++; } }
      drawList(); drawAllSel(); applyAll(); toast('Applied settings to ' + n + ' stem(s).'); }
    catch (e) { toast('That isn’t an Unsheen settings file.'); }
  }

  // ---------- inputs ----------
  $('#play').addEventListener('click', () => (T.playing ? pause() : play(T.offset)));
  $('#abA').addEventListener('click', () => setAB('A')); $('#abB').addEventListener('click', () => setAB('B'));
  $('#undo').addEventListener('click', undo);
  $('#clear').addEventListener('click', () => { clearAll(); S.demo = false; $('#sampleNote').textContent = 'Drop stems to start. Processing happens in your browser; nothing is uploaded.'; });
  $('#bpm').addEventListener('change', (e) => { markDirty(); S.bpm = clamp(+e.target.value || 120, 40, 240); e.target.value = S.bpm; applyAll(); scheduleMix(); const st = curStem(); if (st) refreshViewSoon(st); });
  $('#down').addEventListener('change', (e) => { markDirty(); S.downbeat = clamp(+e.target.value || 0, 0, 30); S.downbeatSet = true; applyAll(); scheduleMix(); const st = curStem(); if (st) refreshViewSoon(st); });
  $('#files').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('#drop');
  window.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('on'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('on'); });
  window.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('on'); const fs = [...e.dataTransfer.files];
    const pj = N && fs.find((f) => /\.unsheen$/i.test(f.name)); if (pj) { const p = N.pathFor(pj); okToDiscard().then(async (ok) => { if (ok) openProject({ path: p, content: await pj.text() }); }); return; }
    const js = fs.find((f) => /\.json$/i.test(f.name)); if (js) applySettings(js); const au = fs.filter((f) => f !== js); if (au.length) addFiles(au); });
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input[type=number],input[type=text],textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
    else if (e.key === 'Home') { e.preventDefault(); seek(0); }
    else if (e.key === 'b' || e.key === 'B') setAB(S.ab === 'A' ? 'B' : 'A');
    else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
  });

  // ---------- projects (.unsheen) and the desktop menu ----------
  // A project keeps settings plus links to the stem files on disk (absolute and relative to the project).
  // Stems that never came from a file (demo stems) are embedded as 16-bit WAV.
  const proj = { path: null };
  const baseName = (p) => String(p || '').split(/[\\/]/).pop();
  function updateTitle() {
    if (!N) return;
    const name = proj.path ? baseName(proj.path).replace(/\.unsheen$/i, '') : S.demo && S.stems.length ? 'Demo stems' : 'Untitled';
    N.setTitle(name + (S.dirty ? ' (edited)' : '') + ' — Unsheen');
  }
  function markDirty() { if (S.dirty) return; S.dirty = true; if (N) { N.setDirty(true); updateTitle(); } }
  function setClean() { S.dirty = false; if (N) { N.setDirty(false); N.setRepresented(proj.path); updateTitle(); } }
  function mergeP(type, P) {
    const d = defaults(type), out = Object.assign(d, clone(P || {}));
    for (const k of ['clean', 'trans', 'drums', 'notes', 'tone', 'mix', 'synth']) out[k] = Object.assign(defaults(type)[k], (P || {})[k] || {});
    for (const l of ['kick', 'snare', 'hat']) out.drums[l] = Object.assign(defaults(type).drums[l], ((P || {}).drums || {})[l] || {});
    out.fx = ((P || {}).fx || []).filter((f) => f && SP.FX.TYPES[f.type]).map((f) => ({ id: f.id || SP.uid('fx'), type: f.type, on: f.on !== false, p: Object.assign(SP.FX.defaults(f.type), f.p || {}) }));
    out.notes.synthDb = -60; out.notes.origDb = 0;
    return out;
  }
  async function okToDiscard() {
    if (!N || !S.dirty || S.demo && !proj.path) return true;
    const r = await N.confirm({ message: 'Save changes to this project first?', detail: 'Your stem settings will be lost if you don’t save them.', buttons: ['Save', 'Don’t Save', 'Cancel'] });
    if (r === 2) return false; if (r === 0) return saveProject(false); return true;
  }
  const b64 = (bytes) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(new Blob([bytes])); });
  const unb64 = (s) => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  async function projectData() {
    const stems = [];
    for (const st of S.stems) {
      const o = { name: st.name, type: st.type, P: st.P, path: st.path || null, custom: {} };
      for (const l in st.customPath || {}) if (st.customPath[l]) o.custom[l] = { path: st.customPath[l] };
      if (!st.path) o.embed = await b64(DSP.wav(chsOf(st.orig), SR, 16));
      stems.push(o);
    }
    return { app: 'unsheen', version: 2, title: S.title, master: S.master, bpm: S.bpm, downbeat: S.downbeat, downbeatSet: !!S.downbeatSet, selected: S.stems.findIndex((s) => s.id === S.sel), stems };
  }
  async function saveProject(as) {
    if (!N) { $('#exSettings').click(); return false; }
    if (!S.stems.length) { toast('Add some stems before saving a project.'); return false; }
    const project = await projectData();
    const target = await N.saveProject({ project, path: as ? null : proj.path, defaultPath: (S.title && S.title !== 'demo' ? S.title : 'Untitled') + '.unsheen' });
    if (!target) return false;
    proj.path = target; S.demo = false; setClean(); toast('Saved ' + baseName(target) + '.', 1800); return true;
  }
  async function decodeItem(item) {
    const b = await ctx.decodeAudioData(item.data.buffer.slice(item.data.byteOffset, item.data.byteOffset + item.data.byteLength));
    return b.numberOfChannels > 1 ? [b.getChannelData(0), b.getChannelData(1)] : [b.getChannelData(0), b.getChannelData(0)];
  }
  async function openProject(pl) {
    let d; try { d = JSON.parse(pl.content); } catch (e) { d = null; }
    if (!d || d.app !== 'unsheen' || !Array.isArray(d.stems)) { toast('That isn’t an Unsheen project.'); return; }
    loadTok++; clearAll(); S.demo = false; hist.length = 0;
    proj.path = pl.path || null; S.title = d.title || baseName(pl.path).replace(/\.unsheen$/i, '');
    if (d.master) { Object.assign(S.master, d.master); drawMaster(); }
    if (d.bpm) { S.bpm = d.bpm; $('#bpm').value = d.bpm; }
    S.downbeat = d.downbeat || 0; S.downbeatSet = d.downbeatSet ? true : false; $('#down').value = S.downbeat;
    $('#sampleNote').textContent = 'Stems are linked from your Mac. Moving them? Keep them next to the project file and Unsheen will find them.';
    let relinked = false; const missing = [];
    for (const s of d.stems) {
      let item = null;
      if (N && (s.path || s.rel)) item = await N.loadLinked({ projectPath: pl.path, abs: s.path, rel: s.rel });
      if (!item && s.embed) item = { path: null, data: unb64(s.embed) };
      if (!item && N && (s.path || s.rel)) {
        const r = await N.confirm({ message: `Can’t find the “${s.name}” stem`, detail: (s.path || s.rel) + '\n\nLocate the file, or skip this stem.', buttons: ['Locate…', 'Skip'] });
        if (r === 0) { const a = await N.openAudio({ single: true, title: 'Locate ' + s.name }); if (a && a[0]) { item = a[0]; relinked = true; } }
      }
      if (!item) { missing.push(s.name); continue; }
      let chs; try { chs = await decodeItem(item); } catch (e) { missing.push(s.name); continue; }
      const custom = {}, customPath = {};
      for (const l in s.custom || {}) {
        const c = s.custom[l]; const it = N && c ? await N.loadLinked({ projectPath: pl.path, abs: c.path, rel: c.rel }) : null; if (!it) continue;
        try { const ch = await decodeItem(it), m = DSP.mono(ch), pk = DSP.peak([m]) || 1; custom[l] = m.map((v) => v / pk).subarray(0, Math.min(m.length, SR * 3)); customPath[l] = it.path; } catch (e) {}
      }
      await addStem(s.name, chs, s.type, { P: mergeP(s.type, s.P), path: item.path, custom, customPath, quiet: true });
    }
    const sel = S.stems[d.selected] || S.stems[0]; if (sel) { S.sel = sel.id; S.stems.forEach(drawStrip); drawAllSel(); }
    applyAll(); setClean(); if (relinked) markDirty();
    if (missing.length) toast('Opened without: ' + missing.join(', ') + '.', 6000); else toast('Opened ' + baseName(pl.path) + '.', 1800);
  }
  if (N) {
    N.onOpenProject(async (pl) => { if (await okToDiscard()) openProject(pl); });
    N.onMenu(async (cmd) => {
      if (cmd === 'new') { if (await okToDiscard()) { loadTok++; clearAll(); S.demo = false; proj.path = null; S.title = 'unsheen'; S.downbeatSet = false; setClean(); $('#sampleNote').textContent = 'Import stems (⌘I) or drop them here to start.'; } }
      else if (cmd === 'open') { if (await okToDiscard()) { const pl = await N.openProject(); if (pl) openProject(pl); } }
      else if (cmd === 'import') { const items = await N.openAudio(); if (items && items.length) addFiles(items); }
      else if (cmd === 'demo') { if (await okToDiscard()) { clearAll(); proj.path = null; await loadDemo(); setClean(); } }
      else if (cmd === 'save') saveProject(false);
      else if (cmd === 'save-as') saveProject(true);
      else if (cmd === 'save-then-close') { if (await saveProject(false)) N.closeNow(); }
      else if (cmd === 'export') showExport();
      else if (cmd === 'export-mix') { showExport(); $('#exMix').click(); }
      else if (cmd === 'export-stems') { showExport(); $('#exStems').click(); }
      else if (cmd === 'export-midi') { showExport(); $('#exMidi').click(); }
      else if (cmd === 'undo') undo();
      else if (cmd === 'copy-settings') $('#copySet').click();
      else if (cmd === 'paste-settings') $('#pasteSet').click();
      else if (cmd === 'toggle-play') $('#play').click();
      else if (cmd === 'home') seek(0);
      else if (cmd === 'ab') setAB(S.ab === 'A' ? 'B' : 'A');
      else if (cmd === 'analyse') { toast('Analysing the mix…', 1500); analyseMix(); }
    });
  }

  // ---------- frame loop ----------
  let lastOv = 0;
  function frame(ts) {
    const p = pos(); $('#time').textContent = fmtT(p);
    if (T.playing && p >= S.len / SR - 0.02) { pause(); T.offset = 0; }
    if (T.playing && S.view.span > 0) { const [t0, t1] = viewRange(); if (p > t1 - (t1 - t0) * 0.05 || p < t0) { S.view.centre = p + (t1 - t0) * 0.45; reqSpec(); } }
    drawOver(); if (ts - lastOv > 120) { lastOv = ts; drawOverview(); }
    requestAnimationFrame(frame);
  }

  // ---------- boot ----------
  window.__unsheen = { S, renderMix, applyAll, curStem, play, pause, pos, call, projectData, openProject, addFiles, mergeP }; // test hook
  buildRack(); drawMaster(); drawList(); drawAllSel(); setAB('B'); requestAnimationFrame(frame);
  if (N) { document.documentElement.classList.add('native'); updateTitle(); }
  loadDemo().catch((e) => toast('Demo failed to build: ' + e.message, 6000));
}
