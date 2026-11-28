// Resynth voice. Built on Orbit's playSynth (two oscillators, unison, custom harmonics, noise, FM, wavefold,
// filter + filter envelope, pitch envelope, vibrato), extended for basslines with glide, sub, drive and key tracking.
(function () {
  const SP = (window.Spiders = window.Spiders || {});
  const F = SP.fmt;
  const D = (label, min, max, def, fmt, curve, step) => ({ label, min, max, def, fmt, curve: curve || 'lin', step });
  const sgn = (v) => (v > 0 ? '+' : '') + Math.round(v);
  const PARAMS = {
    level: D('Synth level', -36, 12, -6, F.db), origDb: D('Original', -60, 6, 0, (v) => (v <= -59.5 ? 'Off' : F.db(v))), vel: D('Velocity', 0, 1, 0.5, F.pct),
    unison: D('Voices', 1, 7, 1, F.int, 'lin', 1), spread: D('Spread', 0, 60, 12, (v) => Math.round(v) + 'c'), sub: D('Sub', 0, 1, 0, F.pct),
    osc2Mix: D('Osc 2', 0, 1, 0, F.pct), osc2Oct: D('Osc 2 oct', -2, 2, 0, sgn, 'lin', 1), osc2Semi: D('Osc 2 semi', -12, 12, 7, sgn, 'lin', 1), osc2Detune: D('Osc 2 detune', -50, 50, 6, (v) => Math.round(v) + 'c'),
    noise: D('Noise', 0, 1, 0, F.pct, 'pow'), fmAmt: D('FM', 0, 1, 0, F.pct, 'pow'), fmRatio: D('FM ratio', 0.25, 8, 2, (v) => v.toFixed(2) + '×', 'lin', 0.25), shape: D('Fold', 0, 1, 0, F.pct),
    cutoff: D('Cutoff', 30, 20000, 2400, F.hz, 'log'), resonance: D('Resonance', 0.1, 24, 1, (v) => v.toFixed(1), 'log'), filterEnv: D('Env amount', -5, 5, 1.5, F.oct), keyTrack: D('Key track', 0, 1, 0.5, F.pct), drive: D('Drive', 0, 1, 0, F.pct),
    attack: D('Attack', 0.001, 4, 0.003, F.ms, 'log'), decay: D('Decay', 0.01, 4, 0.25, F.ms, 'log'), sustain: D('Sustain', 0, 1, 0.6, F.pct), release: D('Release', 0.01, 6, 0.12, F.ms, 'log'),
    glide: D('Glide', 0, 0.5, 0, (v) => (v < 0.0005 ? 'Off' : Math.round(v * 1000) + ' ms')), lenScale: D('Note length', 0.25, 2, 1, F.pct, 'log'),
    octave: D('Octave', -3, 3, 0, (v) => sgn(v) + ' oct', 'lin', 1), fine: D('Fine', -100, 100, 0, F.cents),
    pitchEnv: D('Pitch env', -24, 24, 0, F.st), pitchEnvTime: D('Pitch time', 0.005, 1, 0.08, F.ms, 'log'), vibRate: D('Vibrato rate', 0.1, 14, 5, F.hzLfo, 'log'), vibDepth: D('Vibrato depth', 0, 100, 0, (v) => Math.round(v) + 'c', 'pow'),
  };
  const GROUPS = [['Mix', ['level', 'origDb', 'vel']], ['Oscillators', ['unison', 'spread', 'sub', 'osc2Mix', 'osc2Oct', 'osc2Semi', 'osc2Detune', 'noise', 'fmAmt', 'fmRatio', 'shape']],
    ['Filter and drive', ['cutoff', 'resonance', 'filterEnv', 'keyTrack', 'drive']], ['Envelope', ['attack', 'decay', 'sustain', 'release', 'glide', 'lenScale']], ['Pitch', ['octave', 'fine', 'pitchEnv', 'pitchEnvTime', 'vibRate', 'vibDepth']]];
  const WAVES = [['sine', 'Sine'], ['triangle', 'Triangle'], ['sawtooth', 'Saw'], ['square', 'Square'], ['custom', 'Custom harmonics']];
  const FILTERS = [['lowpass', 'Low pass'], ['highpass', 'High pass'], ['bandpass', 'Band pass'], ['notch', 'Notch']];
  function harmonics(wave) { const h = new Array(16).fill(0); for (let n = 1; n <= 16; n++) h[n - 1] = wave === 'sine' ? (n === 1 ? 1 : 0) : wave === 'square' ? (n % 2 ? 1 / n : 0) : wave === 'triangle' ? (n % 2 ? 1 / (n * n) : 0) : 1 / n; return h; }
  function base() { const s = { on: false, preset: 'Sub Bass', wave: 'sawtooth', osc2Wave: 'square', filterType: 'lowpass', harmonics: harmonics('sawtooth') }; for (const k in PARAMS) s[k] = PARAMS[k].def; return s; }
  // Presets: Orbit's synths (pitch, volume and send effects left out) plus basslines
  const PRESETS = {
    'Sub Bass': { wave: 'sine', osc2Wave: 'triangle', osc2Mix: 0.3, osc2Oct: 1, osc2Semi: 0, osc2Detune: 0, cutoff: 900, filterEnv: 0.5, attack: 0.003, decay: 0.3, sustain: 0.7, release: 0.12, drive: 0.2 },
    'Moog Bass': { wave: 'sawtooth', osc2Wave: 'square', osc2Mix: 0.6, osc2Oct: -1, osc2Semi: 0, osc2Detune: 4, cutoff: 520, resonance: 3.5, filterEnv: 2.6, keyTrack: 0.4, attack: 0.002, decay: 0.28, sustain: 0.35, release: 0.1, drive: 0.3 },
    'Acid Bass': { wave: 'sawtooth', cutoff: 380, resonance: 14, filterEnv: 3.8, attack: 0.002, decay: 0.18, sustain: 0.2, release: 0.08, drive: 0.45, glide: 0.06 },
    'Reese': { wave: 'sawtooth', unison: 5, spread: 28, osc2Wave: 'sawtooth', osc2Mix: 0.7, osc2Semi: 0, osc2Oct: 0, osc2Detune: 14, cutoff: 1100, resonance: 1.5, filterEnv: 0.4, attack: 0.005, decay: 0.5, sustain: 0.85, release: 0.15, sub: 0.4, drive: 0.25 },
    'Pluck Bass': { wave: 'square', cutoff: 700, resonance: 5, filterEnv: 3.2, attack: 0.001, decay: 0.14, sustain: 0.05, release: 0.1, sub: 0.3 },
    '808 Glide': { wave: 'sine', drive: 0.35, shape: 0.1, glide: 0.08, attack: 0.002, decay: 1.2, sustain: 0.5, release: 0.2, cutoff: 6000, filterEnv: 0, keyTrack: 0 },
    'FM Growl': { wave: 'sine', fmAmt: 0.55, fmRatio: 1, cutoff: 1600, resonance: 4, filterEnv: 2, drive: 0.4, attack: 0.002, decay: 0.4, sustain: 0.5, release: 0.1, sub: 0.4 },
    'Wobble Fold': { wave: 'sine', shape: 0.6, vibRate: 3, cutoff: 3000, filterEnv: 0, attack: 0.01, decay: 0.5, sustain: 0.8, release: 0.2, drive: 0.3 },
    'Saw Lead': { wave: 'sawtooth', unison: 3, spread: 14, osc2Mix: 0.4, osc2Oct: 1, osc2Semi: 0, cutoff: 5000, resonance: 2, filterEnv: 1, attack: 0.01, decay: 0.3, sustain: 0.6, release: 0.2, vibDepth: 12 },
    'Glass Pluck': { wave: 'sawtooth', cutoff: 2400, resonance: 4, filterEnv: 2.5, attack: 0.002, decay: 0.22, sustain: 0.15, release: 0.3 },
    'Soft Pad': { wave: 'sawtooth', unison: 5, spread: 22, cutoff: 1800, resonance: 0.8, filterEnv: 0.6, attack: 0.6, decay: 1, sustain: 0.8, release: 1.8 },
    'FM Bell': { wave: 'sine', fmAmt: 0.45, fmRatio: 3.5, cutoff: 12000, filterEnv: 0, attack: 0.001, decay: 1.2, sustain: 0, release: 1.2 },
    'Chip Square': { wave: 'square', cutoff: 14000, filterEnv: 0, attack: 0.001, decay: 0.1, sustain: 0.6, release: 0.05, pitchEnv: 12, pitchEnvTime: 0.02 },
    'Hollow Keys': { wave: 'triangle', osc2Wave: 'sine', osc2Mix: 0.5, osc2Oct: 1, osc2Semi: 0, cutoff: 4000, attack: 0.004, decay: 0.6, sustain: 0.3, release: 0.6 },
    'Organ': { wave: 'custom', harmonics: [1, 0.8, 0, 0.6, 0, 0.3, 0, 0.5, 0, 0, 0, 0.2, 0, 0, 0, 0.15], cutoff: 9000, filterEnv: 0, attack: 0.01, decay: 0.1, sustain: 0.9, release: 0.15, vibDepth: 10, vibRate: 6 },
  };
  // apply a preset over the sound-design keys only; level, original, velocity, octave and on/off are kept
  function applyPreset(s, name) {
    const keep = { on: s.on, level: s.level, origDb: s.origDb, vel: s.vel, octave: s.octave };
    const b = base(); Object.assign(s, b, PRESETS[name] || {}, keep, { preset: name });
    if (s.wave !== 'custom' || !PRESETS[name] || !PRESETS[name].harmonics) s.harmonics = harmonics(s.wave === 'custom' ? 'sawtooth' : s.wave);
    return s;
  }

  // ---------- voice ----------
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const caches = new WeakMap();
  const cache = (ctx) => { let c = caches.get(ctx); if (!c) { c = { waves: new Map(), curves: new Map() }; caches.set(ctx, c); } return c; };
  function noise(ctx) { const c = cache(ctx); if (!c.noise) { const len = ctx.sampleRate * 2, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0); let s = 12345; for (let i = 0; i < len; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; d[i] = s / 0x3fffffff - 1; } c.noise = b; } return c.noise; }
  function pwave(ctx, h) { const c = cache(ctx), key = h.map((x) => (+x).toFixed(3)).join(','); let w = c.waves.get(key); if (!w) { const n = h.length + 1, re = new Float32Array(n), im = new Float32Array(n); for (let i = 1; i < n; i++) im[i] = h[i - 1]; if (h.every((x) => !x)) im[1] = 1e-4; w = ctx.createPeriodicWave(re, im); c.waves.set(key, w); } return w; }
  function setWave(ctx, o, wave, h) { if (wave === 'custom') o.setPeriodicWave(pwave(ctx, h || harmonics('sawtooth'))); else o.type = wave; }
  function shaper(ctx, kind, amt) {
    const c = cache(ctx), key = kind + Math.round(amt * 200); let cv = c.curves.get(key); if (cv) return cv;
    const n = 2048; cv = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; cv[i] = kind === 'fold' ? Math.sin(x * (1 + amt * 4) * Math.PI / 2) : Math.tanh(x * (1 + amt * amt * 18)) / Math.tanh(1 + amt * amt * 18); }
    c.curves.set(key, cv); return cv;
  }
  const clampF = (f, ctx) => Math.min(ctx.sampleRate * 0.49, Math.max(20, f));
  const filterQ = (type, reso) => (type === 'lowpass' || type === 'highpass' ? Math.min(26, 20 * Math.log10(Math.max(0.3, reso)) * 1.05) : Math.max(0.1, reso));

  // plays one note into dest; returns { end, stop(at) }
  function voice(ctx, dest, s, midi, t, gate, vel, fromMidi) {
    const tr = Math.round(s.octave) * 12 + s.fine / 100, f = mtof(midi + tr), f0 = fromMidi != null ? mtof(fromMidi + tr) : f, gl = fromMidi != null && s.glide > 0.0005 ? s.glide : 0;
    const a = Math.max(0.001, s.attack), d = Math.max(0.005, s.decay), r = Math.max(0.01, s.release);
    gate = Math.max(0.02, gate * s.lenScale);
    const tOff = t + Math.max(gate, a + 0.002), tEnd = tOff + r * 1.2 + 0.05, nodes = [];
    const src = ctx.createGain(); src.gain.value = 0.42;
    const filter = ctx.createBiquadFilter(); filter.type = s.filterType; filter.Q.value = filterQ(s.filterType, s.resonance);
    const amp = ctx.createGain(); amp.gain.value = 0;
    let head = src;
    if (s.shape > 0.01) { const fold = ctx.createWaveShaper(); fold.curve = shaper(ctx, 'fold', s.shape); src.connect(fold); head = fold; }
    head.connect(filter);
    let tail = filter;
    if (s.drive > 0.01) { const ws = ctx.createWaveShaper(); ws.curve = shaper(ctx, 'drive', s.drive); ws.oversample = '2x'; const comp = ctx.createGain(); comp.gain.value = 1 / (1 + s.drive * 0.8); filter.connect(ws).connect(comp); tail = comp; }
    tail.connect(amp).connect(dest);
    const kt = Math.pow(f / 130.81, s.keyTrack);
    const baseF = clampF(s.cutoff * kt, ctx), peak = clampF(s.cutoff * kt * Math.pow(2, s.filterEnv), ctx), sus = clampF(s.cutoff * kt * Math.pow(2, s.filterEnv * s.sustain), ctx);
    filter.frequency.setValueAtTime(baseF, t); filter.frequency.exponentialRampToValueAtTime(peak, t + a);
    filter.frequency.setTargetAtTime(sus, t + a, d / 3); filter.frequency.setTargetAtTime(baseF, tOff, r / 4);
    const pk = Math.max(0.0001, vel);
    amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(pk, t + a);
    amp.gain.setTargetAtTime(pk * s.sustain, t + a, d / 3); amp.gain.setTargetAtTime(0, tOff, r / 6);
    let vib = null, fm = null;
    if (s.vibDepth > 0.5) { const l = ctx.createOscillator(); l.frequency.value = s.vibRate; vib = ctx.createGain(); vib.gain.value = s.vibDepth; l.connect(vib); nodes.push(l); }
    if (s.fmAmt > 0.001) { const m = ctx.createOscillator(); m.frequency.value = f * s.fmRatio; fm = ctx.createGain(); const dp = s.fmAmt * 7 * f * s.fmRatio; fm.gain.setValueAtTime(dp, t); fm.gain.setTargetAtTime(dp * (0.25 + 0.75 * s.sustain), t + a, d / 2); m.connect(fm); nodes.push(m); }
    const freq = (o, ratio) => { if (gl) { o.frequency.setValueAtTime(f0 * ratio, t); o.frequency.exponentialRampToValueAtTime(f * ratio, t + gl); } else o.frequency.setValueAtTime(f * ratio, t); };
    const pitch = (o, cents) => { if (Math.abs(s.pitchEnv) > 0.01) { o.detune.setValueAtTime(cents + s.pitchEnv * 100, t); o.detune.setTargetAtTime(cents, t, s.pitchEnvTime / 3); } else o.detune.value = cents; if (vib) vib.connect(o.detune); };
    const n = Math.max(1, Math.round(s.unison)), vg = 1 / Math.sqrt(n);
    for (let i = 0; i < n; i++) {
      const o = ctx.createOscillator(); setWave(ctx, o, s.wave, s.harmonics); freq(o, 1); pitch(o, n > 1 ? (i / (n - 1) - 0.5) * s.spread : 0); if (fm) fm.connect(o.frequency);
      const og = ctx.createGain(); og.gain.value = vg;
      if (n > 1) { const p = ctx.createStereoPanner(); p.pan.value = (i / (n - 1) - 0.5) * 1.2; o.connect(og).connect(p).connect(src); } else o.connect(og).connect(src);
      nodes.push(o);
    }
    if (s.osc2Mix > 0.001) { const o = ctx.createOscillator(); o.type = s.osc2Wave; freq(o, Math.pow(2, s.osc2Oct + s.osc2Semi / 12)); pitch(o, s.osc2Detune); const g = ctx.createGain(); g.gain.value = s.osc2Mix; o.connect(g).connect(src); nodes.push(o); }
    if (s.sub > 0.001) { const o = ctx.createOscillator(); o.type = 'sine'; freq(o, 0.5); pitch(o, 0); const g = ctx.createGain(); g.gain.value = s.sub * 0.9; o.connect(g).connect(src); nodes.push(o); }
    if (s.noise > 0.001) { const z = ctx.createBufferSource(); z.buffer = noise(ctx); z.loop = true; const g = ctx.createGain(); g.gain.value = s.noise * 0.8; z.connect(g).connect(src); nodes.push(z); }
    for (const nd of nodes) { if (nd.buffer) nd.start(t, Math.random() * 1.5); else nd.start(t); nd.stop(tEnd); }
    if (nodes.length) nodes[nodes.length - 1].onended = () => { try { amp.disconnect(); } catch (e) { } };
    return {
      end: tEnd,
      stop(at) { try { amp.gain.cancelScheduledValues(at); amp.gain.setTargetAtTime(0, at, 0.008); } catch (e) { } for (const nd of nodes) { try { nd.stop(Math.max(at + 0.05, 0)); } catch (e) { } } },
    };
  }
  // schedule notes n.t in [from, to) song time; t0 = ctx time of song time 0. Glide comes from the previous note when they touch.
  function playNotes(ctx, dest, s, notes, from, to, t0, minStart) {
    const out = [];
    for (let i = 0; i < notes.length; i++) {
      const nt = notes[i]; if (nt.t < from || nt.t >= to) continue;
      const prev = notes[i - 1], glideFrom = prev && nt.t - (prev.t + prev.d) < 0.04 ? prev.n : null;
      const v = 1 - s.vel + s.vel * nt.v;
      out.push(voice(ctx, dest, s, nt.n, Math.max(minStart || 0, t0 + nt.t), nt.d, v, glideFrom));
    }
    return out;
  }
  // notes already sounding at song time `at`: start them now with what is left of their length
  function playHeld(ctx, dest, s, notes, at, when) {
    const out = [];
    for (const nt of notes) if (nt.t < at && nt.t + nt.d * s.lenScale > at + 0.03) out.push(voice(ctx, dest, Object.assign({}, s, { attack: Math.min(s.attack, 0.01), lenScale: 1 }), nt.n, when, nt.t + nt.d * s.lenScale - at, 1 - s.vel + s.vel * nt.v, null));
    return out;
  }

  SP.Synth = { PARAMS, GROUPS, WAVES, FILTERS, PRESETS, base, applyPreset, harmonics, voice, playNotes, playHeld };
})();
