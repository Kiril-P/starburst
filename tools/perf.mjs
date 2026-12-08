// Frame-time check on a weak-phone profile: headless Chrome with the CPU throttled (CDP Emulation.setCPUThrottlingRate),
// a phone-sized touch viewport, and a few late-game scenes driven through the dev hooks (window.__dbg, so a dev server).
// For each scene it records rAF frame times and a CPU profile, then prints p50/p95/p99, the share of long frames and
// the functions with the most self time (the "worst offenders").
//   node tools/perf.mjs [--url http://127.0.0.1:5173] [--rate 6] [--secs 12] [--scenes wave18,final,spray] [--gpu swiftshader]
//                       [--quality low|high] [--out tmp/perf/run.json]
// Run it under `heavy` (it is a headless-browser playthrough). The machine must be otherwise idle for the numbers to mean anything.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { findChrome } from './lib/browser.mjs';

const a = process.argv.slice(2);
const get = (k, d) => {
    const i = a.indexOf(k);
    if (i < 0) return d;
    if (a[i + 1] === undefined || a[i + 1].startsWith('--')) { console.error(`${k} needs a value`); process.exit(2); }
    return a[i + 1];
};
const url = get('--url', 'http://127.0.0.1:5173');
const rate = +get('--rate', 6);
const secs = +get('--secs', 12);
const scenes = get('--scenes', 'wave18,final,endless,spray').split(',');
// the real GPU: a throttled CPU should not also have to rasterise WebGL (swiftshader is the fallback where there is none)
const gpu = get('--gpu', { win32: 'd3d11', darwin: 'metal' }[process.platform] ?? 'swiftshader');
const out = get('--out', 'tmp/perf/run.json');
const qual = get('--quality', 'low');   // pinned: AUTO would switch HIGH -> LOW part-way through a measurement
if (!['low', 'high'].includes(qual)) { console.error('--quality must be low or high'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCENES = {
    // a busy late normal wave
    wave18: async (p) => { await p.evaluate(() => { __dbg.godMode(true); __dbg.skipToWave(18); }); await sleep(6000); },
    // the final boss in its last phase (densest patterns)
    final: async (p) => { await p.evaluate(() => { __dbg.godMode(true); __dbg.final(); }); await sleep(7000); await p.evaluate(() => __dbg.bossHp(0.2)); await sleep(3000); },
    // endless loop 2, a late wave (ENDLESS density x1.1, more bullets per pattern)
    endless: async (p) => {
        await p.evaluate(async () => {
            const { applyEndlessStep } = await import('/src/objects/bosses/BossDirector.js');
            if (!applyEndlessStep) throw new Error('BossDirector.applyEndlessStep missing');
            applyEndlessStep(__dbg.scene);   // what Victory -> CONTINUE does
            __dbg.godMode(true); __dbg.skipToWave(39);
        });
        await sleep(8000);
    },
    // worst case: the screen full of bullets
    spray: async (p) => { await p.evaluate(() => { __dbg.godMode(true); __dbg.skipToWave(12); }); await sleep(4000); await p.evaluate(() => __dbg.spray(600)); await sleep(500); }
};

for (const n of scenes) if (!SCENES[n]) { console.error(`unknown scene ${n} (have: ${Object.keys(SCENES).join(', ')})`); process.exit(2); }
const save = () => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(results, null, 1)); };

const browser = await puppeteer.launch({
    executablePath: findChrome(get('--chrome')), headless: 'new',
    args: [`--use-angle=${gpu}`, '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required', '--window-size=915,412',
        // as chromeArgs() in lib/browser.mjs: Linux runners can't use Chrome's user-namespace sandbox
        ...(process.env.CI || process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [])]
});
const results = { rate, secs, gpu, quality: qual, renderer: '', scenes: {} };
try {
    for (const name of scenes) {
        const p = await browser.newPage();
        try {
        // Galaxy S22 landscape: 915x412 CSS px at DPR ~2.6
        await p.setViewport({ width: 915, height: 412, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, isLandscape: true });
        const errs = []; p.on('pageerror', (e) => errs.push(e.message));
        await p.evaluateOnNewDocument((q) => { try { localStorage.setItem('quality', q); } catch (e) { /* */ } }, qual);
        await p.goto(`${url}/?scene=Game&touch=1`);
        let ready = false;
        for (let i = 0; i < 150 && !(ready = await p.evaluate(() => !!window.__dbg?.scene?.player)); i++) await sleep(100);
        if (!ready) throw new Error(`${name}: the game never started (is ${url} a dev server? __dbg exists only in dev builds)`);
        results.renderer ||= await p.evaluate(() => {
            const gl = document.createElement('canvas').getContext('webgl'); const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
            return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
        });
        await SCENES[name](p);
        const cdp = await p.createCDPSession();
        await cdp.send('Emulation.setCPUThrottlingRate', { rate });
        await sleep(1500);   // settle at the throttled rate
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        await cdp.send('Profiler.start');
        const frames = await p.evaluate((ms) => new Promise((done) => {
            const dts = []; let last = performance.now(); const end = last + ms;
            const tick = (t) => { dts.push(t - last); last = t; if (t < end) requestAnimationFrame(tick); else done(dts); };
            requestAnimationFrame(tick);
        }), secs * 1000);
        const { profile } = await cdp.send('Profiler.stop');
        const st = await p.evaluate(() => { const s = __dbg.state(); return { bullets: s.bullets, shots: s.shots, enemies: s.enemies, wave: s.wave, boss: s.boss?.name }; });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        results.scenes[name] = { ...summarise(frames), state: st, top: offenders(profile), game: culprits(profile), errors: errs };
        } catch (e) {
            results.failed = [...(results.failed || []), `${name}: ${e.message}`];
            process.exitCode = 1;
        }
        await p.close();
        save();   // after every scene, so a later failure keeps what was measured
    }
} finally { await browser.close(); }
console.log(`CPU x${rate}, ${secs}s per scene, quality ${qual}, renderer: ${results.renderer}`);
for (const f of results.failed || []) console.log(`FAILED ${f}`);
for (const [n, r] of Object.entries(results.scenes)) {
    console.log(`\n## ${n}  (wave ${r.state.wave}${r.state.boss ? ' ' + r.state.boss : ''}, ${r.state.bullets} bullets, ${r.state.enemies} enemies)`);
    console.log(`frames ${r.n}  avg ${r.avgFps} fps  p50 ${r.p50} ms  p95 ${r.p95} ms  p99 ${r.p99} ms  >20ms ${r.over20}%  >33ms ${r.over33}%`);
    for (const t of r.top.slice(0, 12)) console.log(`  ${String(t.pct).padStart(5)}%  ${t.fn}  ${t.where}`);
    console.log('  game code responsible (self time below it, credited to the nearest src/ frame):');
    for (const t of r.game.slice(0, 12)) console.log(`  ${String(t.pct).padStart(5)}%  ${t.fn}  ${t.where}`);
    if (r.errors.length) console.log('  errors:', r.errors.slice(0, 3));
}

function summarise(dts) {
    dts = dts.slice(1);
    const s = [...dts].sort((x, y) => x - y), q = (f) => +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(1);
    const total = dts.reduce((x, y) => x + y, 0);
    return {
        n: dts.length, avgFps: Math.round(1000 * dts.length / total), p50: q(0.5), p95: q(0.95), p99: q(0.99),
        over20: Math.round(100 * dts.filter((d) => d > 20).length / dts.length), over33: Math.round(100 * dts.filter((d) => d > 33.4).length / dts.length)
    };
}

/** self time per function (url:line), as a share of all non-idle samples */
function offenders(profile) {
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    const dt = profile.timeDeltas;
    let busy = 0;
    profile.samples.forEach((id, i) => {
        const n = byId.get(id), f = n.callFrame;
        if (f.functionName === '(idle)' || f.functionName === '(program)') return;
        const ms = dt[i + 1] || 0;   // timeDeltas[i] is the gap before sample i; sample i lasted until the next one
        const key = `${f.functionName || '(anon)'}|${f.url.replace(/^.*?\/(src|node_modules)\//, '$1/').replace(/\?.*$/, '')}:${f.lineNumber + 1}`;
        self.set(key, (self.get(key) || 0) + ms);
        busy += ms;
    });
    return [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 25)
        .map(([k, v]) => { const [fn, where] = k.split('|'); return { fn, where, pct: +(100 * v / busy).toFixed(1) }; });
}

/** like offenders(), but each sample is credited to the nearest game-code frame (src/) above it: who caused the cost */
function culprits(profile) {
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const parent = new Map();
    for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const tally = new Map();
    let busy = 0;
    profile.samples.forEach((id, i) => {
        const f0 = byId.get(id).callFrame;
        if (f0.functionName === '(idle)' || f0.functionName === '(program)') return;
        const ms = profile.timeDeltas[i + 1] || 0;
        busy += ms;   // GC counts in the total (as in the other table) but is credited to nobody
        for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
            const f = byId.get(cur).callFrame;
            if (!/^https?:\/\/[^/]+\/src\//.test(f.url)) continue;   // the app's own sources, not node_modules/*/src
            const key = `${f.functionName || '(anon)'}|${f.url.replace(/^.*?\/src\//, 'src/').replace(/\?.*$/, '')}:${f.lineNumber + 1}`;
            tally.set(key, (tally.get(key) || 0) + ms);
            return;
        }
    });
    return [...tally.entries()].sort((x, y) => y[1] - x[1]).slice(0, 25)
        .map(([k, v]) => { const [fn, where] = k.split('|'); return { fn, where, pct: +(100 * v / busy).toFixed(1) }; });
}
