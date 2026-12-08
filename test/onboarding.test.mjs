// First-run help (scenes/run/Onboarding.js): who gets it, and the words per input.
import test from 'node:test';
import assert from 'node:assert/strict';
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() };
const { wantsOnboarding, helpText, FIRST_RUNS } = await import('../src/scenes/run/onboardingWords.js');
const { DEFAULT_BINDINGS } = await import('../src/systems/bindings.js');

test('only the first runs get the help, and only from wave 1', () => {
    assert.ok(wantsOnboarding(0));
    assert.ok(wantsOnboarding(undefined));
    assert.ok(wantsOnboarding(FIRST_RUNS - 1));
    assert.ok(!wantsOnboarding(FIRST_RUNS));
    assert.ok(!wantsOnboarding(0, 5));
});

test('the words follow the input and the key bindings', () => {
    const k = helpText('keyboard', DEFAULT_BINDINGS);
    assert.equal(k.move, 'ARROWS / WASD');
    assert.equal(k.fire, 'HOLD SPACE');
    assert.deepEqual([k.ship.up, k.ship.left, k.ship.down, k.ship.right], ['W', 'A', 'S', 'D']);
    const rebound = { ...DEFAULT_BINDINGS, up: ['KeyI', null], left: ['KeyJ', null], down: ['KeyK', null], right: ['KeyL', null], fire: ['KeyN', null] };
    assert.equal(helpText('keyboard', rebound).move, 'I J K L');
    assert.equal(helpText('keyboard', rebound).fire, 'HOLD N');
    assert.equal(helpText('gamepad').fire, 'HOLD A');
    assert.equal(helpText('touch').move, 'DRAG LEFT SIDE');
    assert.equal(helpText('touch').fire, 'HOLD BUTTON');   // the card adds '  FIRE': not 'HOLD FIRE  FIRE'
    assert.equal(helpText('touch').ship.up, undefined);   // touch has its own on-screen stick: no key letters by the ship
});
