// Between-wave upgrades. v1 offered "full heal" + one random not-yet-owned upgrade (dash, phase shift, forcefield,
// improved thrusters). v2 gave each ability three linear levels. v3 (jam feedback: three cooldown abilities on three
// keys were hard to choose between in a tight spot) makes them DEFENSIVE MODULES: the ship holds ONE at a time, on one
// key (any of the old SHIFT / Z / X keys fires it), and it levels up along branches: at LV2 and at LV3 the upgrade
// screen deals both variants side by side and the player picks one. While a module is still LV1 a different module can
// turn up as a SWAP card. Values live in DEFENSES below (tuning.ABILITIES keeps the legacy linear tables for the docs).
// Weapon cards (ids 'w:*' / 'syn:*') come from the run's Arsenal and are applied by it, not by Player.

const sec = (ms) => `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)}S`;

export const MODULE_IDS = ['dash', 'forcefield', 'phase'];

/**
 * Per module: base params at LV1 and the two branch choices at LV2 / LV3. A branch's `mod` overrides params
 * (Player.moduleParams applies base + every picked branch). Branch card ids are `<module>:<level><a|b>` ('dash:2a').
 */
export const DEFENSES = {
    dash: {
        title: 'DASH', icon: 'card_dash', hudIcon: 'icon_dash', ramp: 'cyan',
        base: { cooldown: 5000, duration: 200, charges: 1, shockR: 0, afterInvuln: 0 },
        desc: 'Invulnerable burst dash in the direction you move. CD 5S',
        branches: {
            2: { a: { title: 'QUICK DASH', desc: 'Dash cooldown 5S > 3S', mod: { cooldown: 3000 } },
                b: { title: 'SHOCK DASH', desc: 'Each dash ends in a pulse that erases nearby bullets', mod: { shockR: 60 } } },
            3: { a: { title: 'TWIN DASH', desc: 'Two dash charges: dash twice in a row', mod: { charges: 2 } },
                b: { title: 'LONG DASH', desc: 'Longer dash, then 0.6S more invulnerable', mod: { duration: 290, afterInvuln: 600 } } }
        }
    },
    forcefield: {
        title: 'FORCEFIELD', icon: 'card_forcefield', hudIcon: 'icon_forcefield', ramp: 'cyan',
        base: { cooldown: 18000, bubbleMs: 900, shockDmg: 0, repair: 0 },
        desc: 'Erase every enemy bullet + a brief shield. CD 18S',
        branches: {
            2: { a: { title: 'RAPID FIELD', desc: 'Forcefield cooldown 18S > 12S', mod: { cooldown: 12000 } },
                b: { title: 'LONG FIELD', desc: 'The shield lasts 0.9S > 2.4S', mod: { bubbleMs: 2400 } } },
            3: { a: { title: 'SHOCK FIELD', desc: 'The blast also hits every enemy on screen', mod: { shockDmg: 40 } },
                b: { title: 'REPAIR FIELD', desc: 'Each forcefield repairs 15 hull', mod: { repair: 15 } } }
        }
    },
    phase: {
        title: 'PHASE SHIFT', icon: 'card_phase', hudIcon: 'icon_phase', ramp: 'magenta',
        base: { cooldown: 16000, duration: 2500, dmgMul: 1, afterR: 0 },
        desc: 'Pass through bullets and ships for 2.5S. CD 16S',
        branches: {
            2: { a: { title: 'LONG PHASE', desc: 'Phase lasts 2.5S > 3.8S', mod: { duration: 3800 } },
                b: { title: 'QUICK PHASE', desc: 'Phase cooldown 16S > 10S', mod: { cooldown: 10000 } } },
            3: { a: { title: 'PHASE STRIKE', desc: 'Your shots deal +60% damage while phased', mod: { dmgMul: 1.6 } },
                b: { title: 'AFTERSHOCK', desc: 'Leaving phase erases every bullet near you', mod: { afterR: 90 } } }
        }
    }
};
export const MAX_MODULE_LEVEL = 3;

/** the non-module upgrade, still linear */
export const UPGRADES = {
    thrusters: { title: 'THRUSTERS', icon: 'card_speed', levels: ['Permanently boost ship speed', 'Even faster engines'] }
};
for (const id of MODULE_IDS) UPGRADES[id] = { title: DEFENSES[id].title, icon: DEFENSES[id].icon };   // title lookups (toasts)

export const HEAL = { id: 'heal', title: 'REPAIR', desc: 'Restore the hull to full health', icon: 'card_heal', tag: 'HEAL' };
export const HULL = { id: 'hull', title: 'HULL PLATING', desc: '+15% of your starting hull. Does not repair', icon: 'card_heal', tag: 'UPGRADE' };

/** 'dash:2a' -> { module: 'dash', level: 2, branch: 'a', def } ; null for anything else */
export function parseBranch(id) {
    const m = /^(dash|forcefield|phase):([23])([ab])$/.exec(id || '');
    if (!m) return null;
    return { module: m[1], level: +m[2], branch: m[3], def: DEFENSES[m[1]].branches[m[2]][m[3]] };
}

/** the module this levels object holds (or null) */
export const ownedModule = (levels) => MODULE_IDS.find((id) => (levels[id] || 0) > 0) ?? null;

const moduleCard = (id, swapFrom) => {
    const d = DEFENSES[id];
    return swapFrom
        ? { id, title: d.title, desc: `Replaces ${DEFENSES[swapFrom].title}. ${d.desc}`, icon: d.icon, tag: 'SWAP' }
        : { id, title: d.title, desc: d.desc, icon: d.icon, tag: 'NEW' };
};
const branchCards = (id, level) => ['a', 'b'].map((k) => {
    const b = DEFENSES[id].branches[level][k];
    return { id: `${id}:${level}${k}`, title: b.title, desc: b.desc, icon: DEFENSES[id].icon, tag: `LV${level}` };
});

/**
 * levels: { dash, forcefield, phase, thrusters } -> UpgradeScreen options. Always a REPAIR card; the ability slot is
 * a new module (none owned), both branches of the next module level (shown as a pair), a SWAP card (module still LV1)
 * or thrusters; plus weapon cards from the arsenal (two after a boss, unless a branch pair already fills the row).
 * Synergies are rare: offered 35% of the time when one is unlocked (always after a boss).
 * arsenal / opts are optional so the v1 call shape rollOptions(levels) still works.
 */
export function rollOptions(levels, rnd = Math.random, arsenal = null, opts = {}) {
    const own = ownedModule(levels);
    const lv = own ? levels[own] : 0;
    const thrusters = (levels.thrusters || 0) < UPGRADES.thrusters.levels.length
        ? { id: 'thrusters', title: (levels.thrusters || 0) ? 'THRUSTERS LV2' : 'THRUSTERS', desc: UPGRADES.thrusters.levels[levels.thrusters || 0], icon: 'card_speed', tag: (levels.thrusters || 0) ? 'UPGRADE' : 'NEW' }
        : null;
    let ability;
    if (!own) ability = [thrusters && rnd() < 0.25 ? thrusters : moduleCard(MODULE_IDS[Math.floor(rnd() * MODULE_IDS.length)])];
    else if (lv < MAX_MODULE_LEVEL && rnd() < 0.6) ability = branchCards(own, lv + 1);
    else if (lv === 1 && rnd() < 0.35) { const other = MODULE_IDS.filter((m) => m !== own); ability = [moduleCard(other[Math.floor(rnd() * other.length)], own)]; }
    else if (thrusters) ability = [thrusters];
    else if (lv < MAX_MODULE_LEVEL) ability = branchCards(own, lv + 1);
    else ability = [HULL];
    const options = [HEAL, ...ability];
    const weapons = arsenal ? arsenal.offers() : [];
    const nWeapon = ability.length > 1 ? 1 : opts.boss ? 2 : 1;
    for (let i = 0; i < nWeapon && weapons.length; i++) options.push(pickWeapon(weapons, rnd, opts.boss || i > 0));
    // a branch pair stays side by side (it is one choice between two variants); everything else is shuffled
    if (ability.length > 1) { const rest = shuffle(options.filter((o) => !ability.includes(o)), rnd); rest.splice(Math.floor(rnd() * (rest.length + 1)), 0, ...ability); return rest; }
    return shuffle(options, rnd);
}

/** weighted weapon pick (removes it from `list`); synergies win outright on a lucky roll */
function pickWeapon(list, rnd, rich) {
    const syn = list.filter((o) => o.rare);
    let o;
    if (syn.length && rnd() < (rich ? 1 : 0.35)) o = syn[Math.floor(rnd() * syn.length)];
    else {
        const normal = list.filter((x) => !x.rare);
        const src = normal.length ? normal : list;
        let r = rnd() * src.reduce((t, x) => t + x.weight, 0);
        o = src.find((x) => (r -= x.weight) < 0) || src[0];
    }
    list.splice(list.indexOf(o), 1);
    return o;
}

function shuffle(a, rnd) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}
