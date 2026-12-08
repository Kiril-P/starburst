// Last-used input (systems/lastInput.js): hints follow whichever of keyboard / gamepad / touch was used last.
import test from 'node:test';
import assert from 'node:assert/strict';
const { lastInput, markInput, onInputChange, word, moduleKey } = await import('../src/systems/lastInput.js');

test('starts on the keyboard outside a browser, switches on markInput and notifies once per change', () => {
    assert.equal(lastInput(), 'keyboard');
    const seen = [];
    const off = onInputChange((k) => seen.push(k));
    markInput('gamepad'); markInput('gamepad'); markInput('touch'); markInput('keyboard');
    off();
    markInput('touch');
    assert.deepEqual(seen, ['gamepad', 'touch', 'keyboard']);
    markInput('keyboard');
});

test('words and the module key follow the input', () => {
    const input = { label: () => 'Q' };   // a rebound module key
    assert.deepEqual(['keyboard', 'gamepad', 'touch'].map((k) => word('confirm', k)), ['ENTER', 'A', 'TAP']);
    assert.deepEqual(['keyboard', 'gamepad', 'touch'].map((k) => moduleKey(input, k)), ['Q', 'LB', '']);
    markInput('gamepad');
    assert.equal(word('back'), 'B');
    markInput('keyboard');
});

test('system, media and volume keys do not count as playing on a keyboard', async () => {
    const { NOT_PLAY } = await import('../src/systems/lastInput.js');
    for (const k of ['AudioVolumeDown', 'MediaPlayPause', 'Meta', 'Alt', 'Tab', 'F5', 'Unidentified']) assert.ok(NOT_PLAY.test(k), k);
    for (const k of ['Shift', 'Enter', 'Escape', 'a', 'f', 'ArrowUp', ' ']) assert.ok(!NOT_PLAY.test(k), k);
});
