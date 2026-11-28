# Starts the real Electron app under a virtual display and drives it over the DevTools protocol.
# Needs: xvfb-run, python playwright, and stems in /tmp/stems (see test/README in the repo).
import asyncio, subprocess, time, json, os, signal, shutil
from playwright.async_api import async_playwright
async def until(pg, expr, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        try:
            if await pg.evaluate('() => !!(' + expr + ')'): return
        except Exception: pass
        await asyncio.sleep(0.25)
    raise TimeoutError(expr)
async def main():
    env = dict(os.environ, ELECTRON_DISABLE_SANDBOX='1')
    proc = subprocess.Popen(['xvfb-run', '-a', '-s', '-screen 0 1600x1000x24', 'node_modules/electron/dist/electron', '.', '--no-sandbox', '--remote-debugging-port=9334'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, preexec_fn=os.setsid)
    try:
        async with async_playwright() as p:
            br = None
            for _ in range(80):
                try: br = await p.chromium.connect_over_cdp('http://127.0.0.1:9334'); break
                except Exception: time.sleep(0.5)
            pg = None
            for _ in range(60):
                pages = [x for c in br.contexts for x in c.pages]
                if pages: pg = pages[0]; break
                await asyncio.sleep(0.25)
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            await until(pg, 'window.__unsheen && window.__unsheen.S.stems.length === 3 && window.__unsheen.S.mixB', 60)
            out = {}
            out['native'] = await pg.evaluate('!!window.unsheenNative && document.documentElement.classList.contains("native")')
            out['fonts'] = await pg.evaluate('document.fonts.check("16px Archivo") && document.fonts.check("16px Inter")')
            out['demo'] = await pg.evaluate('window.__unsheen.S.stems.map(s => s.name + ":" + (s.aProc ? s.aProc.sheen : "-")).join(" ")')
            # import real files through the native bridge (as the Import menu does)
            await pg.evaluate('''async () => { const N = window.unsheenNative, items = [];
                for (const n of ['Drums', 'Bass', 'Synth']) items.push(await N.loadLinked({ abs: '/tmp/stems/Night Drive (' + n + ').wav' }));
                await window.__unsheen.addFiles(items); }''')
            await until(pg, 'window.__unsheen.S.stems.length === 3 && window.__unsheen.S.stems.every(s => s.path && s.proc && s.aProc) && !document.querySelector(".strip .bar i[style*=\'%\']:not([style*=\'width: 0\'])")', 90)
            out['imported'] = await pg.evaluate('window.__unsheen.S.stems.map(s => s.name + " " + s.type).join(", ") + " | title " + window.__unsheen.S.title + " | bpm " + window.__unsheen.S.bpm')
            # sound design on the bass: preset + effect chain, then save a project
            await pg.evaluate('''() => { const U = window.__unsheen, SP = window.Spiders, st = U.S.stems.find(s => s.name === 'Bass');
                SP.Synth.applyPreset(st.P.synth, 'Reese'); st.P.synth.origDb = -60; st.P.fx = SP.UI.CHAINS['Grit bass'](); U.applyAll(); }''')
            shutil.rmtree('/tmp/proj', ignore_errors=True); os.makedirs('/tmp/proj')
            saved = await pg.evaluate('''async () => { const project = await window.__unsheen.projectData();
                return window.unsheenNative.saveProject({ project, path: '/tmp/proj/Night Drive.unsheen' }); }''')
            pj = json.load(open(saved))
            out['saved'] = {'path': saved, 'stems': [(s['name'], s['rel'], len(s['P']['fx']), s['P']['synth']['preset']) for s in pj['stems']]}
            # play 2 s with the resynth + effects running
            await pg.keyboard.press('Space'); await asyncio.sleep(2.2); await pg.keyboard.press('Space')
            out['played'] = await pg.evaluate('window.__unsheen.pos().toFixed(1)')
            # reopen the project: stems relinked from disk, settings restored
            content = open(saved).read()
            await pg.evaluate('async (c) => { await window.__unsheen.openProject({ path: "/tmp/proj/Night Drive.unsheen", content: c }); }', content)
            await until(pg, 'window.__unsheen.S.stems.length === 3 && window.__unsheen.S.stems.every(s => s.proc)', 90)
            out['reopened'] = await pg.evaluate('''() => window.__unsheen.S.stems.map(s => s.name + " fx=" + s.P.fx.length + " synth=" + (s.P.synth.on ? s.P.synth.preset : "off") + " path=" + (s.path || "").split("/").pop()).join(" | ")''')
            # exports: mastered MP3 mix through the worker and the native file writer
            exp = await pg.evaluate('''async () => { const U = window.__unsheen; const chs = await U.renderMix('B');
                const r = await U.call('master', { chs, sr: U.S.stems[0].orig.sampleRate, target: -14, ceiling: -1, format: 'mp3', kbps: 320 });
                const p = await window.unsheenNative.saveFile({ path: '/tmp/proj/mix.mp3', data: r.wav, encoding: 'binary' });
                const st = U.S.stems.find(s => s.name === 'Bass'), c2 = await U.renderMix('B', st), w = await U.call('wav', { chs: c2, sr: 44100, format: 'wav', bits: 24 });
                const q = await window.unsheenNative.writeInFolder({ folder: '/tmp/proj', name: 'bass.wav', data: w });
                return { mp3: p, lufs: r.lufs.toFixed(1), wav: q }; }''')
            out['export'] = exp
            await pg.screenshot(path='/tmp/u_electron.png')
            print(json.dumps(out, indent=1)); print('errors:', errs or 'none')
            await br.close()
    finally:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
asyncio.run(main())
