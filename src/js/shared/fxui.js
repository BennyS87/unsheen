// Effect chain + effect cards. FxChain is Spiders' engine.js class; the cards, EQ curve and trance-gate
// step editor are Spiders' panels.js, adapted to Unsheen (SP.app.before / touch / commit hooks).
(function () {
  const SP = (window.Spiders = window.Spiders || {});

  class FxChain {
    constructor(ctx, input, output) { this.ctx = ctx; this.input = input; this.output = output; this.fx = []; this.sig = null; }
    update(effects, bpm) {
      const active = (effects || []).filter(f => f.on);
      const sig = active.map(f => f.id).join('|');
      if (sig !== this.sig) this.rebuild(active, bpm);
      else for (let i = 0; i < active.length; i++) this.fx[i].update(active[i].p, bpm);
    }
    rebuild(active, bpm) {
      const old = this.fx;
      const byId = new Map(old.map(n => [n.id, n]));
      try { this.input.disconnect(); } catch (e) { }
      for (const n of old) { try { n.output.disconnect(); } catch (e) { } }
      const next = [];
      for (const f of active) {
        let node = byId.get(f.id);
        if (node) { byId.delete(f.id); node.update(f.p, bpm); }
        else node = SP.FX.build(this.ctx, f, bpm);
        next.push(node);
      }
      for (const [, n] of byId) { try { n.input.disconnect(); } catch (e) { } n.dispose && n.dispose(); }
      let prev = this.input;
      for (const n of next) { prev.connect(n.input); prev = n.output; }
      prev.connect(this.output);
      this.fx = next; this.sig = active.map(f => f.id).join('|');
    }
    schedule(t0, b0, b1, spb) { for (const n of this.fx) if (n.schedule) n.schedule(t0, b0, b1, spb); }
    reset(t) { for (const n of this.fx) if (n.reset) n.reset(t); }
    dispose() { try { this.input.disconnect(); } catch (e) { } for (const n of this.fx) n.dispose && n.dispose(); this.fx = []; }
  }

  // ---------- small DOM helpers ----------
  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function select(options, value, onChange, label) {
    const s = document.createElement('select'); if (label) s.setAttribute('aria-label', label);
    for (const o of options) { const [v, l] = Array.isArray(o) ? o : [o, o]; const op = document.createElement('option'); op.value = v; op.textContent = l; if (String(v) === String(value)) op.selected = true; s.appendChild(op); }
    s.addEventListener('change', () => onChange(s.value)); return s;
  }
  function knobFor(def, get, set, commit, color) { return new SP.Knob({ def, get, set: (v) => { SP.app.before(); set(v); }, commit, color }).el; }

  // ---------- effect card ----------
  function fxCard(list, fx, idx, rerender) {
    const app = SP.app, T = SP.FX.TYPES[fx.type];
    const card = el('div', 'fxcard' + (fx.on ? '' : ' off'));
    const head = el('div', 'fxhead');
    const sw = el('button', 'switch' + (fx.on ? ' on' : '')); sw.setAttribute('aria-pressed', fx.on); sw.setAttribute('aria-label', (fx.on ? 'Switch off ' : 'Switch on ') + T.name);
    sw.onclick = () => { app.before(); fx.on = !fx.on; app.commit(); rerender(); };
    const nm = el('b'); nm.textContent = T.name;
    const up = el('button', 'ghost', '↑'); up.title = 'Earlier in the chain'; up.disabled = idx === 0;
    up.onclick = () => { app.before(); list.splice(idx - 1, 0, list.splice(idx, 1)[0]); app.commit(); rerender(); };
    const dn = el('button', 'ghost', '↓'); dn.title = 'Later in the chain'; dn.disabled = idx === list.length - 1;
    dn.onclick = () => { app.before(); list.splice(idx + 1, 0, list.splice(idx, 1)[0]); app.commit(); rerender(); };
    const rm = el('button', 'ghost', '×'); rm.title = 'Remove';
    rm.onclick = () => { app.before(); list.splice(idx, 1); app.commit(); rerender(); };
    head.append(sw, nm, up, dn, rm);
    card.appendChild(head);
    const body = el('div', 'fxbody');
    const hint = el('p', 'hint'); hint.textContent = T.hint; body.appendChild(hint);
    if (T.choices.length) {
      const ch = el('div', 'choices');
      for (const c of T.choices) {
        const f = el('label', 'field'); const sp = el('span'); sp.textContent = c.label; f.appendChild(sp);
        f.appendChild(select(c.options, fx.p[c.key], v => { app.before(); fx.p[c.key] = v; app.commit(); rerender(); }, c.label));
        ch.appendChild(f);
      }
      body.appendChild(ch);
    }
    let knobs = T.params, redraw = null;
    if (fx.type === 'eq') { const r = eqEditor(fx); body.appendChild(r.canvas); redraw = r.draw; knobs = T.params.filter(q => ['q3', 'q4', 'out'].includes(q.key)); }
    if (fx.type === 'gate') body.appendChild(gateEditor(fx));
    if (fx.type === 'echo' && fx.p.time !== 'Free (ms)') knobs = knobs.filter(q => q.key !== 'ms');
    if ((fx.type === 'filter' || fx.type === 'mod') && fx.p.sync !== 'Free (Hz)') knobs = knobs.filter(q => q.key !== 'rate');
    const k = el('div', 'knobs');
    for (const d of knobs) k.appendChild(knobFor(d, () => fx.p[d.key], v => { fx.p[d.key] = v; app.touch(); if (redraw) redraw(); }, () => app.commit()));
    body.appendChild(k);
    card.appendChild(body);
    return card;
  }

  // ---------- EQ curve editor ----------
  let eqCtx = null;
  function eqEditor(fx) {
    const cv = el('canvas', 'eqcanvas'); cv.setAttribute('aria-label', 'EQ curve: drag the numbered points');
    const p = fx.p, fMin = 20, fMax = 20000, gMax = 18, N = 200;
    const freqs = new Float32Array(N); for (let i = 0; i < N; i++) freqs[i] = fMin * Math.pow(fMax / fMin, i / (N - 1));
    const xOf = (f, W) => Math.log(f / fMin) / Math.log(fMax / fMin) * W;
    const fOf = (x, W) => fMin * Math.pow(fMax / fMin, Math.min(1, Math.max(0, x / W)));
    const yOf = (g, H) => H / 2 - g / (gMax * 1.15) * H / 2;
    const gOf = (y, H) => Math.max(-gMax, Math.min(gMax, (H / 2 - y) / (H / 2) * gMax * 1.15));
    const bands = [{ f: 'f1' }, { f: 'f2', g: 'g2' }, { f: 'f3', g: 'g3', q: 'q3' }, { f: 'f4', g: 'g4', q: 'q4' }, { f: 'f5', g: 'g5' }, { f: 'f6' }];
    const defs = Object.fromEntries(SP.FX.TYPES.eq.params.map(d => [d.key, d]));
    function response() {
      eqCtx = eqCtx || new OfflineAudioContext(1, 128, 44100);
      const mk = (type, f, g, q) => { const b = eqCtx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (g != null) b.gain.value = g; if (q != null) b.Q.value = q; return b; };
      const lc = p.f1 <= 20.5 ? 5 : p.f1, hc = p.f6 >= 19900 ? 22000 : p.f6, twice = p.slope === '24 dB/oct';
      const list = [mk('highpass', lc, null, 0.707), mk('lowshelf', p.f2, p.g2), mk('peaking', p.f3, p.g3, p.q3), mk('peaking', p.f4, p.g4, p.q4), mk('highshelf', p.f5, p.g5), mk('lowpass', Math.min(22000, hc), null, 0.707)];
      const tot = new Float32Array(N).fill(0), mag = new Float32Array(N), ph = new Float32Array(N);
      list.forEach((b, i) => { b.getFrequencyResponse(freqs, mag, ph); for (let q = 0; q < N; q++) tot[q] += 20 * Math.log10(Math.max(1e-6, mag[q])) * (twice && (i === 0 || i === 5) ? 2 : 1); });
      return tot;
    }
    let drag = -1;
    function draw() {
      const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 300, H = cv.clientHeight || 130;
      cv.width = W * dpr; cv.height = H * dpr;
      const g = cv.getContext('2d'); g.scale(dpr, dpr);
      g.fillStyle = '#0c0e11'; g.fillRect(0, 0, W, H);
      g.strokeStyle = '#1e232c'; g.lineWidth = 1; g.beginPath();
      for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = Math.round(xOf(f, W)) + 0.5; g.moveTo(x, 0); g.lineTo(x, H); }
      for (const db of [-12, -6, 0, 6, 12]) { const y = Math.round(yOf(db, H)) + 0.5; g.moveTo(0, y); g.lineTo(W, y); }
      g.stroke();
      const tot = response();
      g.beginPath();
      for (let i = 0; i < N; i++) { const x = xOf(freqs[i], W), y = yOf(Math.max(-30, tot[i] + p.out), H); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.strokeStyle = '#ff4a2a'; g.lineWidth = 2; g.stroke();
      g.lineTo(W, H); g.lineTo(0, H); g.closePath(); g.fillStyle = 'rgba(255,74,42,0.10)'; g.fill();
      g.font = '600 10px Archivo, Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      bands.forEach((b, i) => {
        const x = xOf(p[b.f], W), y = b.g ? yOf(p[b.g], H) : yOf(0, H);
        g.fillStyle = drag === i ? '#fff' : '#e3e6ec'; g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#0c0e11'; g.fillText(String(i + 1), x, y + 0.5);
      });
      g.fillStyle = '#9aa1ad'; g.textAlign = 'left'; g.font = '12px Inter, sans-serif';
      g.fillText(drag >= 0 ? `${SP.fmt.hz(p[bands[drag].f])}${bands[drag].g ? ' · ' + SP.fmt.db(p[bands[drag].g]) : ''}` : 'Drag points · scroll on 3 or 4 for width · double-click resets', 8, H - 10);
    }
    const hitBand = (e) => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = -1, bd = 16 * 16;
      bands.forEach((b, i) => { const bx = xOf(p[b.f], r.width), by = b.g ? yOf(p[b.g], r.height) : yOf(0, r.height); const d = (bx - x) ** 2 + (by - y) ** 2; if (d < bd) { bd = d; best = i; } });
      return { best };
    };
    cv.addEventListener('pointerdown', e => { const h = hitBand(e); if (h.best < 0) return; SP.app.before(); drag = h.best; cv.setPointerCapture(e.pointerId); draw(); });
    cv.addEventListener('pointermove', e => {
      if (drag < 0) return;
      const r = cv.getBoundingClientRect(), b = bands[drag], df = defs[b.f];
      p[b.f] = Math.min(df.max, Math.max(df.min, fOf(e.clientX - r.left, r.width)));
      if (b.g) p[b.g] = Math.round(gOf(e.clientY - r.top, r.height) * 10) / 10;
      SP.app.touch(); draw();
    });
    const up = () => { if (drag >= 0) { drag = -1; SP.app.commit(); draw(); } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('dblclick', e => { const h = hitBand(e); if (h.best < 0) return; SP.app.before(); const b = bands[h.best]; for (const k of [b.f, b.g, b.q]) if (k) p[k] = defs[k].def; SP.app.touch(); SP.app.commit(); draw(); });
    cv.addEventListener('wheel', e => {
      const h = hitBand(e); if (h.best < 0 || !bands[h.best].q) return;
      e.preventDefault(); SP.app.before(); const k = bands[h.best].q, d = defs[k];
      p[k] = Math.min(d.max, Math.max(d.min, p[k] * Math.exp(-e.deltaY * 0.004)));
      SP.app.touch(); draw(); clearTimeout(cv._wt); cv._wt = setTimeout(() => SP.app.commit(), 300);
    }, { passive: false });
    requestAnimationFrame(draw);
    return { canvas: cv, draw };
  }

  // ---------- step editor (trance gate) ----------
  function barEditor(cls, count, get, setv, label, toggle) {
    const cv = el('canvas', cls); cv.setAttribute('aria-label', label);
    function draw() {
      const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 300, H = cv.clientHeight || 70;
      cv.width = W * dpr; cv.height = H * dpr;
      const g = cv.getContext('2d'); g.scale(dpr, dpr);
      g.fillStyle = '#0c0e11'; g.fillRect(0, 0, W, H);
      const N = count(), w = W / N;
      for (let i = 0; i < N; i++) {
        const v = get(i) || 0;
        g.fillStyle = i % 4 === 0 ? '#20252f' : '#171b23'; g.fillRect(i * w + 1, 2, w - 2, H - 4);
        if (v > 0) { g.fillStyle = `rgba(255,74,42,${0.35 + 0.65 * v})`; g.fillRect(i * w + 1, 2 + (H - 4) * (1 - v), w - 2, (H - 4) * v); }
      }
    }
    let painting = null;
    const stepAt = (e) => { const r = cv.getBoundingClientRect(); return { i: Math.floor((e.clientX - r.left) / r.width * count()), v: Math.max(toggle ? 0.1 : 0, Math.min(1, 1 - (e.clientY - r.top) / r.height)) }; };
    cv.addEventListener('pointerdown', e => {
      const s = stepAt(e); if (s.i < 0 || s.i >= count()) return;
      SP.app.before(); cv.setPointerCapture(e.pointerId);
      if (toggle) { const on = (get(s.i) || 0) <= 0; painting = { on, startY: e.clientY, i0: s.i, moved: false }; setv(s.i, on ? 1 : 0); }
      else { painting = { on: true, moved: true }; setv(s.i, s.v); }
      SP.app.touch(); draw();
    });
    cv.addEventListener('pointermove', e => {
      if (!painting) return;
      const s = stepAt(e); if (s.i < 0 || s.i >= count()) return;
      if (Math.abs(e.clientY - (painting.startY || 0)) > 4) painting.moved = true;
      if (painting.moved && painting.on) setv(s.i, s.v);
      else if (s.i !== painting.i0) setv(s.i, painting.on ? 1 : 0);
      SP.app.touch(); draw();
    });
    const up = () => { if (painting) { painting = null; SP.app.commit(); } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    requestAnimationFrame(draw);
    return cv;
  }
  function gateEditor(fx) {
    const p = fx.p;
    return barEditor('gatecanvas', () => parseInt(p.steps, 10) || 16, (i) => p.pattern[i], (i, v) => { p.pattern[i] = v; }, 'Gate steps: click to switch, drag up or down to set level', true);
  }

  // ---------- chain presets: whole-chain starting points for dramatic changes ----------
  const mk = (type, p) => { const f = SP.FX.create(type); Object.assign(f.p, p || {}); return f; };
  const CHAINS = {
    'Grit bass': () => [mk('sat', { type: 'Tape', drive: 14, colour: 0.2 }), mk('filter', { cutoff: 1900, reso: 1.6, slope: '24 dB/oct' }), mk('comp', { threshold: -22, ratio: 4, makeup: 4 })],
    'Acid squelch': () => [mk('filter', { cutoff: 520, reso: 9, depth: 2.2, sync: '1/4', slope: '24 dB/oct' }), mk('dist', { type: 'Overdrive', drive: 0.45, mix: 0.6 }), mk('echo', { time: '1/8D', mix: 0.18, feedback: 0.35 })],
    'Wobble': () => [mk('filter', { cutoff: 380, reso: 4, depth: 3, sync: '1/2', slope: '24 dB/oct' }), mk('sat', { type: 'Tube', drive: 18 }), mk('comp', { threshold: -20, ratio: 6, makeup: 5 })],
    'Wide and lush': () => [mk('mod', { mode: 'Chorus', depth: 0.6, mix: 0.5, rate: 0.35 }), mk('reverb', { size: 0.7, decay: 3.5, mix: 0.32 })],
    'Lo-fi tape': () => [mk('sat', { type: 'Tape', drive: 10 }), mk('dist', { type: 'Bit crush', drive: 0.5, mix: 0.35, tone: 0.55 }), mk('filter', { cutoff: 3600, reso: 0.8 }), mk('mod', { mode: 'Chorus', rate: 0.3, depth: 0.3, mix: 0.3 })],
    'Trance chop': () => [mk('gate', {}), mk('echo', { time: '1/8D', mode: 'Ping-pong', mix: 0.28 }), mk('reverb', { size: 0.6, decay: 2.8, mix: 0.25 })],
    'Phase-out': () => [mk('mod', { mode: 'Phaser', stages: '8', depth: 0.85, feedback: 0.7, mix: 0.6, sync: '2 bars' }), mk('echo', { time: '1/4', mode: 'Ping-pong', mix: 0.25 })],
    'Robot': () => [mk('vocoder', { carrier: 'Chord', note: 'C3' }), mk('reverb', { size: 0.3, decay: 1.2, mix: 0.18 })],
    'Fuzz wall': () => [mk('dist', { type: 'Fuzz', drive: 0.7, mix: 0.85, tone: 0.5 }), mk('eq', { f1: 60, g5: -4 }), mk('comp', { threshold: -26, ratio: 8, makeup: 6 })],
  };

  SP.UI = { FxChain, el, select, knobFor, fxCard, eqEditor, gateEditor, barEditor, CHAINS };
})();
