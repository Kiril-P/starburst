// Unit tests for the pure game logic (no Phaser, no browser): npm run test:unit (also run by npm run check, so CI runs it).
import test from 'node:test';
import assert from 'node:assert/strict';

// Save.js / leaderboard.js read localStorage: give them an in-memory one before they load
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() };

const { nextWaveIntel } = await import('../src/objects/waveIntel.js');
const { scriptFor, waveTip, applyScript } = await import('../src/objects/waveScripts.js');
const { isMainBossWave, isMidBossWave, isFinalWave, isBossWave } = await import('../src/objects/waves.js');
const { submitRun, topRuns, BOARD_SIZE } = await import('../src/systems/leaderboard.js');
const { dateKey } = await import('../src/systems/rng.js');
const { rollOptions, ownedModule, parseBranch, MAX_MODULE_LEVEL } = await import('../src/systems/upgrades.js');
const { default: Combo } = await import('../src/systems/combo.js');
const COMBO_MAX_WINDOW = (await import('../src/systems/tuning.js')).COMBO.windowMs + 1;   // longer than any window

test('wave kinds: mid-bosses on 3/8/13/18, main bosses every 5th, the final every 20th', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 8, 10, 13, 18, 20, 23, 40].map((w) => (isFinalWave(w) ? 'F' : isMainBossWave(w) ? 'M' : isMidBossWave(w) ? 'm' : '.')).join(''), '..m.MmMmmFmF');
    assert.equal(isBossWave(7), false);
});

test('waveIntel names the next wave, boss waves and the final', () => {
    assert.equal(nextWaveIntel(3), 'NEXT  WAVE 3  //  MID-BOSS');
    assert.equal(nextWaveIntel(10), 'NEXT  WAVE 10  //  SECTOR BOSS');
    assert.equal(nextWaveIntel(20), 'NEXT  WAVE 20  //  FINAL BOSS');
    assert.equal(nextWaveIntel(40), 'NEXT  WAVE 40  //  FINAL BOSS');
    assert.equal(nextWaveIntel(2), `NEXT  WAVE 2  ${scriptFor(2).name}  //  ${scriptFor(2).sub}`);
});

test('endless waves reuse the scripts but not the first-loop tutorial tips', () => {
    assert.equal(scriptFor(21), scriptFor(1));
    assert.equal(waveTip(1), 'YOUR SHOT FIRES STRAIGHT UP');
    assert.equal(waveTip(21), 'ENDLESS  LOOP 2');
    assert.equal(waveTip(41), 'ENDLESS  LOOP 3');
    assert.ok(!nextWaveIntel(21).includes('STRAIGHT UP'));
    const cfg = (w) => applyScript({ duration: 30000, max: 8, opener: null, spawns: [] }, w, 1);
    assert.ok(cfg(1).events.some((e) => e.tip));
    assert.ok(!cfg(21).events.some((e) => e.tip));
    assert.equal(cfg(21).events.length, cfg(1).events.length - 1);   // wave 1's tip is a bare toast: dropped
    assert.ok(cfg(34).events.some((e) => e.form === 'escort' && !e.toast));   // wave 14's tip rides a formation: kept, silent
    for (let w = 1; w <= 20; w++) if (!isBossWave(w)) assert.ok(scriptFor(w), `wave ${w} has a script`);
});

test('local board: ranks, ties keep the older run ahead, capped at BOARD_SIZE', () => {
    store.clear();
    assert.equal(submitRun('normal', { score: 500, wave: 3, ship: 'normal' }, 1), 1);
    assert.equal(submitRun('normal', { score: 900, wave: 4, ship: 'tank' }, 2), 1);
    assert.equal(submitRun('normal', { score: 500, wave: 3, ship: 'speedy' }, 3), 3);   // tie with at=1: older stays ahead
    assert.equal(submitRun('normal', { score: 0, wave: 1, ship: 'normal' }, 4), 0);
    for (let i = 0; i < 20; i++) submitRun('normal', { score: 1000 + i, wave: 5, ship: 'normal' }, 10 + i);
    assert.equal(topRuns('normal').length, BOARD_SIZE);
    assert.equal(topRuns('normal')[0].score, 1019);
});

test('local daily board: a run on an older seed (started before midnight) is not filed under today', () => {
    store.clear();
    assert.equal(submitRun('daily', { score: 800, wave: 6, ship: 'normal' }, 1, '2000-01-01'), 0);
    assert.equal(topRuns('daily').length, 0);
    const today = dateKey();
    const rank = submitRun('daily', { score: 700, wave: 5, ship: 'normal' }, 2, today);
    if (dateKey() !== today) return;   // the test itself straddled midnight
    assert.equal(rank, 1);
    assert.deepEqual(topRuns('daily').map((e) => e.score), [700]);
});

test('upgrade offers: never past LV3, SWAP only while the module is LV1, a branch pair is both variants of the next level', () => {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const own of ['dash', 'forcefield', 'phase']) {
        for (let lv = 0; lv <= MAX_MODULE_LEVEL; lv++) {
            for (const thrusters of [0, 2]) {
                for (let i = 0; i < 200; i++) {
                    const levels = { dash: 0, forcefield: 0, phase: 0, thrusters, [own]: lv };
                    const opts = rollOptions(levels, rnd);
                    assert.ok(opts.some((o) => o.id === 'heal'), 'always a REPAIR card');
                    const branches = opts.map((o) => parseBranch(o.id)).filter(Boolean);
                    if (branches.length) {
                        assert.equal(branches.length, 2);
                        assert.deepEqual(branches.map((b) => [b.module, b.level]), [[own, lv + 1], [own, lv + 1]]);
                        assert.ok(lv >= 1 && lv < MAX_MODULE_LEVEL);
                    }
                    const swap = opts.find((o) => o.tag === 'SWAP');
                    if (swap) { assert.equal(lv, 1); assert.notEqual(swap.id, own); }
                    if (lv === 0) assert.ok(!opts.some((o) => o.tag === 'SWAP' || parseBranch(o.id)));
                    if (thrusters === 2) assert.ok(!opts.some((o) => o.id === 'thrusters'), 'thrusters maxed');
                    if (thrusters === 2 && lv === MAX_MODULE_LEVEL) assert.ok(opts.some((o) => o.id === 'hull'));
                    assert.equal(ownedModule(levels), lv ? own : null);
                }
            }
        }
    }
});

test('combo: energy raises the multiplier, the window steps it down one level at a time', () => {
    const c = new Combo();
    c.add(2.5);
    assert.equal(c.mult, 3);
    assert.equal(c.max, 3);
    c.update(COMBO_MAX_WINDOW);
    assert.equal(c.mult, 2);
    c.update(COMBO_MAX_WINDOW);
    c.update(COMBO_MAX_WINDOW);
    assert.equal(c.mult, 1);
    assert.equal(c.max, 3);
});
