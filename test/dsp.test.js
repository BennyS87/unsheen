// DSP checks on synthetic stems with simulated codec damage. Run: node test/dsp.test.js
const D = require('../src/js/dsp.js');
const sr = 44100, T = 20;
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };
const t0 = Date.now();
const raw = D.demo(sr, T, true), dmg = D.demo(sr, T), truth = dmg.truth;

// STFT round trip is transparent
const id = D.clean(raw.Synth, sr, { amount: 0.0001, fromHz: 21000, stereoTame: 0, lowMonoHz: 0 });
let err = 0; for (let i = 0; i < id[0].length; i++) err = Math.max(err, Math.abs(id[0][i] - raw.Synth[0][i]));
ok(err < 1e-4, `STFT round trip max error ${err.toExponential(1)}`);

// de-shimmer lowers flutter and phase drift on damaged stems
for (const k of ['Drums', 'Synth']) {
  const a = D.analyse(dmg[k], sr), c = D.analyse(D.clean(dmg[k], sr, { amount: 0.8, fromHz: 5000, stereoTame: 0.5, lowMonoHz: 120 }), sr);
  ok(c.flutter < a.flutter - 0.2, `${k}: flutter ${a.flutter.toFixed(2)} → ${c.flutter.toFixed(2)} dB`);
  ok(c.drift <= a.drift, `${k}: HF phase drift ${a.drift.toFixed(2)} → ${c.drift.toFixed(2)}`);
  ok(c.sheen < a.sheen, `${k}: sheen index ${a.sheen} → ${c.sheen}`);
}

// drum detection against the demo's ground truth
const hits = D.detectDrums(dmg.Drums, sr, {});
for (const [lane, minP, minR] of [['kick', 0.8, 0.8], ['snare', 0.9, 0.9]]) {
  const tr = truth[lane].map((h) => h.t), used = new Set(); let tp = 0;
  for (const h of hits[lane]) { const j = tr.findIndex((x, i) => !used.has(i) && Math.abs(x - h.t) < 0.03); if (j >= 0) { used.add(j); tp++; } }
  const P = tp / Math.max(1, hits[lane].length), R = tp / tr.length;
  ok(P >= minP && R >= minR, `${lane}: precision ${P.toFixed(2)}, recall ${R.toFixed(2)}`);
}

// tempo
const bpm = D.tempo(dmg.Drums, sr); ok(Math.abs(bpm - 118) < 1.5, `tempo ${bpm} (expected 118)`);

// bass line roots: A F C G (MIDI 33 29 24 31), octave jumps allowed
const notes = D.pitchNotes(dmg.Bass, sr, { fmin: 28, fmax: 400 });
const pcs = new Set(notes.map((n) => n.n % 12));
ok(notes.length > 40 && [9, 5, 0, 7].every((p) => pcs.has(p)) && notes.every((n) => [9, 5, 0, 7].includes(n.n % 12)), `bass notes: ${notes.length}, pitch classes ${[...pcs].sort((a, b) => a - b).join(',')}`);

// mastering hits the loudness target under the ceiling
const m = D.master(dmg.Drums, sr, -14, -1);
ok(Math.abs(m.lufs + 14) < 0.3 && m.peakDb <= -0.95, `master: ${m.lufs.toFixed(2)} LUFS, peak ${m.peakDb.toFixed(2)} dBFS`);

// file formats
const w = D.wav(dmg.Drums, sr, 24), mid = D.midi([{ name: 'Bass', notes }], 118);
ok(String.fromCharCode(...w.slice(0, 4)) === 'RIFF' && w.length === 44 + dmg.Drums[0].length * 6, 'WAV 24-bit header and size');
ok(String.fromCharCode(...mid.slice(0, 4)) === 'MThd', 'MIDI header');

console.log(`${fails ? fails + ' failed' : 'all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(fails ? 1 : 0);
