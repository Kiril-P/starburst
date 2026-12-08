// Gamepad support via the standard mapping, polled each frame and turned into virtual key presses (virtualKeys.js).
//   D-pad / left stick: arrows      A, RT: fire / confirm (SPACE)      B, START, BACK: ESC (back / pause)
//   LB, RB, LT, X, Y: the defensive module (one at a time; any of them fires it)
import { setVirtualKey, releaseSource } from './virtualKeys.js';
import { markInput } from './lastInput.js';

const PUSH = 0.75;   // stick deflection that counts as someone using the pad (lastInput)
const DEAD = 0.4;   // stick dead zone; digital output keeps menus and the ship on the same code path
const BUTTONS = [
    [0, 'fire'], [7, 'fire'], [1, 'back'], [9, 'back'], [8, 'back'],
    [4, 'dash'], [5, 'dash'], [6, 'dash'], [2, 'shield'], [3, 'phase'],
    [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']
];

// set at module load, so a pad connected while the game was still loading counts too
let padSeen = false;
if (typeof window !== 'undefined') {
    window.addEventListener('gamepadconnected', () => { padSeen = true; });
    window.addEventListener('gamepaddisconnected', () => { padSeen = !!navigator.getGamepads?.().some((p) => p && p.connected); });
}

export default class GamepadBridge {
    constructor() {
        this.known = new Set();
        this.held = {};   // src -> action -> pressed last poll
        this.want = { up: false, down: false, left: false, right: false, fire: false, back: false, dash: false, shield: false, phase: false };
    }

    poll() {
        // navigator.getGamepads() is not free: until a pad has connected, look every 30th frame (the connect event is the
        // fast path; the slow poll covers browsers that only expose a pad on its first press)
        if (!this.known.size && !padSeen && (this.skip = ((this.skip || 0) + 1) % 30) !== 0) return;
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const seen = new Set();
        for (const pad of pads) {
            if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
            const src = `pad${pad.index}`;
            seen.add(src);
            this.known.add(src);
            const b = (i) => !!(pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.5));
            // per action: any of its buttons (sources are per pad, so OR them here first)
            const want = this.want;
            for (const a in want) want[a] = false;
            for (const [i, a] of BUTTONS) if (b(i)) want[a] = true;
            const [ax, ay] = pad.axes;
            if (ax < -DEAD) want.left = true; else if (ax > DEAD) want.right = true;
            if (ay < -DEAD) want.up = true; else if (ay > DEAD) want.down = true;
            // a new button press or a firm stick push switches the hints to the pad; a held button or a stick drifting
            // around the dead zone does not
            const held = this.held[src] || (this.held[src] = {});
            for (const a in want) setVirtualKey(a, src, want[a]);
            const push = Math.max(Math.abs(ax), Math.abs(ay)) > PUSH;
            if (push && !held.stick) markInput('gamepad');
            held.stick = push;
            for (const [i] of BUTTONS) { const on = b(i); if (on && !held[i]) markInput('gamepad'); held[i] = on; }
        }
        for (const src of this.known) if (!seen.has(src)) { releaseSource(src); this.known.delete(src); delete this.held[src]; }
    }
}
