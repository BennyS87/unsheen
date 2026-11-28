// Shared helpers from Spiders (util.js): ids, parameter maths, formats, tempo divisions.
(function () {
  const SP = (window.Spiders = window.Spiders || {});
  let idCounter = 0;
  SP.uid = (prefix) => (prefix || 'id') + '_' + Date.now().toString(36) + '_' + (idCounter++).toString(36) + Math.random().toString(36).slice(2, 6);
  SP.clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  SP.lerp = (a, b, t) => a + (b - a) * t;
  SP.deepCopy = (o) => JSON.parse(JSON.stringify(o));

  // ---- parameter definitions: {min,max,def,curve:'lin'|'log'|'pow',step,fmt} ----
  SP.toNorm = (d, v) => {
    v = SP.clamp(v, d.min, d.max);
    if (d.curve === 'log') return Math.log(v / d.min) / Math.log(d.max / d.min);
    if (d.curve === 'pow') return Math.pow((v - d.min) / (d.max - d.min), 1 / (d.pow || 2));
    return (v - d.min) / (d.max - d.min);
  };
  SP.fromNorm = (d, n) => {
    n = SP.clamp(n, 0, 1);
    let v;
    if (d.curve === 'log') v = d.min * Math.pow(d.max / d.min, n);
    else if (d.curve === 'pow') v = d.min + Math.pow(n, d.pow || 2) * (d.max - d.min);
    else v = d.min + n * (d.max - d.min);
    if (d.step) v = Math.round(v / d.step) * d.step;
    return SP.clamp(v, d.min, d.max);
  };

  SP.fmt = {
    pct: v => Math.round(v * 100) + '%',
    db: v => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB',
    hz: v => v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz',
    ms: v => v >= 1 ? v.toFixed(2) + ' s' : Math.round(v * 1000) + ' ms',
    msRaw: v => v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms',
    sec: v => v.toFixed(v < 10 ? 2 : 1) + ' s',
    st: v => (v > 0 ? '+' : '') + Math.round(v) + ' st',
    cents: v => (v > 0 ? '+' : '') + Math.round(v) + ' ct',
    ratio: v => v.toFixed(1) + ':1',
    x: v => v.toFixed(2) + '×',
    num: v => v.toFixed(2),
    int: v => String(Math.round(v)),
    pan: v => Math.abs(v) < 0.01 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100),
    oct: v => (v > 0 ? '+' : '') + v.toFixed(1) + ' oct',
    hzLfo: v => v.toFixed(2) + ' Hz'
  };

  SP.SYNC = { '1/32': 0.125, '1/16T': 1 / 6, '1/16': 0.25, '1/16D': 0.375, '1/8T': 1 / 3, '1/8': 0.5, '1/8D': 0.75, '1/4T': 2 / 3, '1/4': 1, '1/4D': 1.5, '1/2': 2, '1 bar': 4, '2 bars': 8, '4 bars': 16 };
})();
