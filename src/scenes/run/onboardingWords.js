// The rules and words of the first-run help (Onboarding.js), kept free of Phaser so the unit tests can load them.
import { getBindings, keyName, DEFAULT_BINDINGS } from '../../systems/bindings.js';

export const FIRST_RUNS = 3;      // runs finished (save.lifetime.runs) before the help stops showing
export const GRACE_MS = 8000;     // enemies hold fire at most this long after wave 1 starts

/** should a run get the help? */
export const wantsOnboarding = (lifetimeRuns, startWave = 1) => (lifetimeRuns ?? 0) < FIRST_RUNS && startWave === 1;

/** a short name for a move key: the letter binding if there is one (W), else the primary (UP) */
function dirKey(b, action) {
    const codes = b[action].filter(Boolean);
    const letter = codes.find((c) => c.startsWith('Key'));
    return keyName(letter || codes[0]);
}

/** the words for the card ({ move, fire }) and the ship hints ({ ship: { up, down, left, right, above, below } }) */
export function helpText(kind, b = getBindings()) {
    if (kind === 'gamepad') return { move: 'STICK', fire: 'HOLD A', ship: { below: 'STICK  MOVE', above: 'HOLD A  FIRE' } };
    if (kind === 'touch') return { move: 'DRAG LEFT SIDE', fire: 'HOLD BUTTON', ship: { below: 'DRAG TO MOVE', above: 'HOLD FIRE TO SHOOT' } };
    const same = ['up', 'down', 'left', 'right'].every((a) => b[a][0] === DEFAULT_BINDINGS[a][0] && b[a][1] === DEFAULT_BINDINGS[a][1]);
    const move = same ? 'ARROWS / WASD' : ['up', 'left', 'down', 'right'].map((a) => dirKey(b, a)).join(' ');
    const fire = `HOLD ${keyName(b.fire[0] || b.fire[1])}`;
    return { move, fire, ship: { up: dirKey(b, 'up'), down: dirKey(b, 'down'), left: dirKey(b, 'left'), right: dirKey(b, 'right'), above: `${fire}  FIRE` } };
}
