// Runs the generated worker source (lamejs + DSP + job handler) in a sandbox, like the app's blob worker.
const fs = require('fs'), path = require('path'), vm = require('vm');
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const win = {}; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/js/worker-src.js'), 'utf8'), { window: win });
const srcs = ['vendor/lame.min.js', 'js/dsp.js', 'js/worker.js'].map((p) => fs.readFileSync(path.join(__dirname, '../src', p), 'utf8')).join('\n;\n');
ok(win.UNSHEEN_WORKER_SRC === srcs, 'worker-src.js matches the sources');
const ctx = { console, Math, Float32Array, Float64Array, Int16Array, Int32Array, Uint8Array, Uint32Array, Int8Array, Uint16Array, ArrayBuffer, DataView, Array, Object, String, Number, JSON, Error, Map, Set, WeakMap, isNaN, parseInt };
ctx.self = ctx; vm.createContext(ctx); vm.runInContext(win.UNSHEEN_WORKER_SRC + '\n;this.handle = handle; this.DSP = DSP;', ctx);
const run = (cmd, a) => { let out = null; ctx.handle({ id: 1, cmd, a }, (m) => { if (m.progress == null) out = m; }); return out; };
const sr = 44100, demo = ctx.DSP.demo(sr, 6);
const P = { clean: { amount: 0.6, fromHz: 5000 }, trans: { attack: 0.3 }, drums: { on: true, kick: { on: true, sens: 0.5, level: 0 }, snare: { on: true, sens: 0.5 }, hat: { on: true, sens: 0.5 }, origDb: 0, replDb: -9 }, notes: { on: false } };
const kit = { kick: ctx.DSP.oneShot('kick', 'tight', sr), snare: ctx.DSP.oneShot('snare', 'tight', sr), hat: ctx.DSP.oneShot('hat', 'tight', sr) };
const r = run('process', { sid: 1, chs: demo.Drums, sr, P, kit });
ok(r.ok && r.r.chs[0].length === demo.Drums[0].length && r.r.hits.kick.length > 4, `process: ok, ${r.r && r.r.hits.kick.length} kicks`);
const mp3 = run('master', { chs: demo.Synth, sr, target: -14, ceiling: -1, format: 'mp3', kbps: 320 });
const b = mp3.r && mp3.r.wav; ok(mp3.ok && b.length > 100000 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0, `MP3 master: ${b && b.length} bytes, frame sync ok, ${mp3.r && mp3.r.lufs.toFixed(1)} LUFS`);
const wv = run('wav', { chs: demo.Bass, sr, format: 'wav', bits: 16 }); ok(wv.ok && wv.r.length === 44 + demo.Bass[0].length * 4, 'WAV 16-bit stem');
console.log(fails ? fails + ' failed' : 'all passed'); process.exit(fails ? 1 : 0);
