// Worker side: runs DSP jobs. Also usable on the main thread as a fallback via handle().
var __cache = [], __hits = new Map(), __notes = new Map();
function __get(key) { const i = __cache.findIndex((c) => c.key === key); if (i < 0) return null; const c = __cache.splice(i, 1)[0]; __cache.unshift(c); return c.val; }
function __put(key, val) { __cache.unshift({ key, val }); while (__cache.length > 2) __cache.pop(); }
function __memo(map, key, fn) { if (map.has(key)) return map.get(key); const v = fn(); map.set(key, v); if (map.size > 6) map.delete(map.keys().next().value); return v; }
function __process(a, prog) {
  const { sid, chs, sr, P, kit } = a, n = chs[0].length, U = (d) => (d <= -59.5 ? 0 : DSP.undb(d));
  const ck = sid + '|' + JSON.stringify([P.clean, P.trans]);
  let base = __get(ck);
  if (!base) { base = DSP.transient(DSP.clean(chs, sr, P.clean, (f) => prog(f * 0.85)), sr, P.trans); __put(ck, base); }
  const out = [base[0].slice(), base[1].slice()];
  let hits = null, notes = null;
  if (P.drums.on) {
    const d = P.drums, dk = sid + '|' + JSON.stringify([d.kick, d.snare, d.hat, d.hatIgnoresSnare]);
    hits = __memo(__hits, dk, () => DSP.detectDrums(chs, sr, d));
    const lanes = {}; for (const l of ['kick', 'snare', 'hat']) lanes[l] = d[l].on ? hits[l] : [];
    const rep = DSP.renderDrums(lanes, kit, n, sr, d), og = U(d.origDb), rg = U(d.replDb);
    for (let c = 0; c < 2; c++) { const o = out[c], r = rep[c]; for (let i = 0; i < n; i++) o[i] = o[i] * og + r[i] * rg; }
  }
  if (P.notes.on) {
    const q = P.notes, nk = sid + '|' + JSON.stringify([q.fmin, q.fmax, q.gateDb, q.minNoteMs]);
    notes = __memo(__notes, nk, () => DSP.pitchNotes(chs, sr, q));
    const og = U(q.origDb), sg = U(q.synthDb);
    const syn = sg > 0 ? DSP.renderNotes(notes, n, sr, q) : null;
    for (let c = 0; c < 2; c++) { const o = out[c]; for (let i = 0; i < n; i++) o[i] = o[i] * og + (syn ? syn[i] * sg : 0); }
  }
  prog(0.95);
  return { chs: out, hits, notes, analysis: DSP.analyse(out, sr) };
}
// MP3 via lamejs (bundled in the worker source for the desktop app)
function __mp3(chs, sr, kbps) {
  if (typeof lamejs === 'undefined') throw new Error('MP3 encoder not available');
  const enc = new lamejs.Mp3Encoder(2, sr, kbps || 320), n = chs[0].length, B = 1152, out = [];
  const L = new Int16Array(B), R = new Int16Array(B), q = (v) => (v < -1 ? -32768 : v > 1 ? 32767 : Math.round(v * 32767));
  for (let i = 0; i < n; i += B) {
    const m = Math.min(B, n - i);
    for (let j = 0; j < m; j++) { L[j] = q(chs[0][i + j]); R[j] = q(chs[1][i + j]); }
    const buf = enc.encodeBuffer(m < B ? L.subarray(0, m) : L, m < B ? R.subarray(0, m) : R); if (buf.length) out.push(new Uint8Array(buf));
  }
  const end = enc.flush(); if (end.length) out.push(new Uint8Array(end));
  let len = 0; for (const b of out) len += b.length; const r = new Uint8Array(len); let o = 0; for (const b of out) { r.set(b, o); o += b.length; }
  return r;
}
function __encode(chs, sr, a) { return a.format === 'mp3' ? __mp3(chs, sr, a.kbps) : DSP.wav(chs, sr, a.bits); }
function handle(d, post) {
  const { id, cmd, a } = d, prog = (f) => post({ id, progress: f });
  try {
    let r, tr = [];
    if (cmd === 'ping') r = 'pong';
    else if (cmd === 'demo') { r = DSP.demo(a.sr, a.seconds); const o = {}; for (const k in r) { o[k] = r[k]; tr.push(r[k][0].buffer, r[k][1].buffer); } r = o; }
    else if (cmd === 'process') { r = __process(a, prog); tr = [r.chs[0].buffer, r.chs[1].buffer]; }
    else if (cmd === 'spectro') { r = DSP.spectrogram(a.chs, a.sr, a.cols, a.rows, a.t0, a.t1); tr = [r.buffer]; }
    else if (cmd === 'analyse') r = DSP.analyse(a.chs, a.sr);
    else if (cmd === 'tempo') r = DSP.tempo(a.chs, a.sr);
    else if (cmd === 'master') { const m = DSP.master(a.chs, a.sr, a.target, a.ceiling); r = { wav: __encode(m.chs, a.sr, a), lufs: m.lufs, peakDb: m.peakDb, analysis: DSP.analyse(m.chs, a.sr) }; tr = [r.wav.buffer]; }
    else if (cmd === 'wav') { r = __encode(a.chs, a.sr, a); tr = [r.buffer]; }
    else if (cmd === 'midi') { r = DSP.midi(a.tracks, a.bpm); tr = [r.buffer]; }
    else if (cmd === 'forget') { __cache.length = 0; __hits.clear(); __notes.clear(); r = true; }
    else throw new Error('Unknown job ' + cmd);
    post({ id, ok: true, r }, tr);
  } catch (err) { post({ id, ok: false, err: String((err && err.message) || err) }); }
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = (e) => handle(e.data, (m, t) => self.postMessage(m, t || []));
