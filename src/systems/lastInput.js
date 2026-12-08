// Which input the player used last: 'keyboard' | 'gamepad' | 'touch'. Hints follow it, so an iPad with a keyboard shows
// key names, a pad shows pad buttons and a phone shows nothing it can't press. It starts from the device guess
// (coarse pointer -> touch) and switches on the first real event of another kind:
//   keyboard: a trusted keydown (pads and touch controls send synthetic keys tagged `virtualAction`, see virtualKeys.js)
//   touch:    a pointerdown whose pointerType is 'touch' or 'pen' (a mouse pointerdown counts as keyboard)
//   gamepad:  markInput('gamepad') from systems/gamepad.js when a button or the stick moves
const listeners = new Set();
let current = null;
let installed = false;
let forced = null;

/** ?touch=1 (QA on a desktop): touch from the start and it stays touch, whatever else is pressed */
function forcedTouch() {
    try { return new URLSearchParams(location.search).get('touch') === '1'; } catch (e) { return false; }
}

/** the device guess: a coarse pointer with touch points (or ?touch=1 for testing) */
export function coarse() {
    try {
        if (forcedTouch()) return true;
        return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0);
    } catch (e) { return false; }
}

export function lastInput() {
    if (current === null) current = typeof window === 'undefined' ? 'keyboard' : coarse() ? 'touch' : 'keyboard';
    return current;
}

export function markInput(kind) {
    if (lastInput() === kind) return;
    if (forced === null) forced = typeof window !== 'undefined' && forcedTouch();
    if (forced) return;
    current = kind;
    for (const fn of [...listeners]) fn(kind);
}

/** call fn(kind) whenever the input kind changes; returns the unsubscribe function */
export function onInputChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** keep a text object showing `make(kind)` for the current input, until `scene` shuts down */
export function bindHint(scene, textObj, make, after) {
    const set = (kind) => { if (textObj.active) { textObj.setText(make(kind)); after?.(textObj); } };
    set(lastInput());
    const unsub = onInputChange(set);
    const off = () => { unsub(); scene.events.off('shutdown', off); scene.events.off('destroy', off); };
    scene.events.once('shutdown', off);
    scene.events.once('destroy', off);
    return off;
}


// keys that are not someone playing on a keyboard: system, media and volume keys (phones send these), lone modifiers
// other than Shift (the default module key), alt-tab and screenshots
export const NOT_PLAY = /^(Alt|AltGraph|Control|Meta|OS|Tab|PrintScreen|Unidentified|Dead|Audio.*|Media.*|Volume.*|Browser.*|Launch.*|Power|Sleep|WakeUp|ContextMenu|F\d+)$/;

export function installInputTracking() {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    window.addEventListener('keydown', (e) => { if (!e.virtualAction && e.isTrusted !== false && !e.repeat && !NOT_PLAY.test(e.key || '')) markInput('keyboard'); }, true);
    // a mouse click means a desk setup (keyboard hints); a finger or a pen means touch
    window.addEventListener('pointerdown', (e) => { markInput(e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'keyboard'); }, true);
}

const WORDS = {
    confirm: { keyboard: 'ENTER', gamepad: 'A', touch: 'TAP' },
    back: { keyboard: 'ESC', gamepad: 'B', touch: 'TAP OUTSIDE' },
    skip: { keyboard: 'ANY KEY', gamepad: 'A', touch: 'TAP' },
    move: { keyboard: 'ARROWS', gamepad: 'STICK', touch: 'TAP' },
    choose: { keyboard: 'LEFT / RIGHT', gamepad: 'D-PAD', touch: 'TAP' }
};
/** label for the defensive-module button: the bound key, LB on a pad, nothing on touch (the on-screen button shows it) */
export const moduleKey = (input, kind = lastInput()) => (kind === 'gamepad' ? 'LB' : kind === 'touch' ? '' : input.label('dash'));
/** the word for an action on the current (or given) input, e.g. word('confirm') -> 'ENTER' | 'A' | 'TAP' */
export const word = (action, kind = lastInput()) => WORDS[action][kind];
