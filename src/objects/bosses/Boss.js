// Boss base class: a multi-part sprite rig with circular hit targets, HP with phase thresholds, an attack
// scheduler, telegraphs, damage flash and the invulnerable entrance. Concrete bosses (Warden, Hive, Prism)
// only describe their parts, movement and per-phase attack lists.
//
// Scale + armour: every boss sprite is drawn at BOSS_SCALE (integer, so the pixel art stays crisp) and every
// offset a boss uses (parts, hit targets, muzzles, telegraphs) is written as `sprite px * SC`. Most of the hull is
// armour (ARMOUR: chip damage + a grey deflect spark, no white flash); one small weak point (WEAK) takes full damage
// and carries a pulsing glow while it can be hurt. Shots stop at the first circle they touch, so armour circles
// never sit between a weak point and the player's usual angles (straight up and the two diagonals from below).
//
// Everything runs on simulation dt (Game.step) so pause / hit-stop / slow-mo freeze it. Hit targets look like
// enemies to collisions.js + Combat ({x, y, r, alive, damage()}) and route damage to the boss; damage() always
// returns false so Combat never "kills" a target -- the BossDirector owns the death sequence.
import { W, DEPTH } from '../../config.js';
import { COLORS } from '../../art/palette.js';
import { ENEMY_BULLET } from '../../systems/tuning.js';
import Telegraph from './Telegraph.js';

const FLASH_MS = 45, FLASH_GAP = 90;
const DEFLECT_GAP = 120;
export const ENTER_MS = 2600;      // invulnerable entrance (the intro banner plays meanwhile)
export const V = ENEMY_BULLET.speed;
/** pixel scale of every boss rig (sprites, offsets, hit circles). Integer only: pixelArt + roundPixels. */
export const BOSS_SCALE = 2;
export const SC = BOSS_SCALE;
/** damage multipliers: hull armour vs the weak point (balance knobs, docs/BALANCE.md) */
export const ARMOUR = 0.15;
export const WEAK = 1.25;
const ENTER_Y = -60 * SC;
const GLOW_MS = 110;               // weak-point glow: stepped pulse, two alpha levels

export default class Boss {
    /**
     * def: { id, kind: 'mini'|'main'|'final', name, title, hp, phases: [hp01 thresholds where phase 2, 3 start], homeY, bonus, enterMs? }
     * opts: { hpMod, cycle, onPhase(boss, phase), onDefeat(boss), onHit(boss) }
     */
    constructor(game, def, opts) {
        this.g = game;
        this.scene = game;
        this.def = def;
        this.opts = opts;
        this.c = game.enemyCtx;
        this.pool = game.enemyBullets;
        this.cycle = opts.cycle;
        this.maxHp = Math.round(def.hp * opts.hpMod);
        this.hp = this.maxHp;
        this.phase = 0;
        this.alive = true;           // Sequencer owner flag: patterns stop when the boss dies
        this.state = 'enter';
        this.age = 0;
        this.x = W / 2;
        this.y = ENTER_Y;
        this.homeY = def.homeY;
        this.enterMs = this.enterTotal = def.enterMs ?? ENTER_MS;
        this.invulnMs = 0;
        this.flashT = 0; this.flashCd = 0; this.deflectCd = 0;
        this.attackT = 1200;
        this.attackI = 0;
        this.parts = [];
        this.targets = [];
        this.glows = [];             // weak-point glows: { img, t }
        this.timers = [];
        this.props = [];             // live hazards owned by the boss (gravity wells, ...): { update(dt) -> alive, destroy() }
        this.warn = new Telegraph(game);
    }

    // --- rig -----------------------------------------------------------------------------------------------
    /** sprite part at offset (dx,dy) from the boss centre (world px, i.e. sprite px * SC); drawn at SC */
    part(key, dx = 0, dy = 0, depth = DEPTH.ENEMY) {
        const s = this.scene.add.sprite(this.x + dx, this.y + dy, key, 0).setDepth(depth).setScale(SC);
        if (this.scene.anims.exists(key)) s.play(key);
        s.dx = dx; s.dy = dy;
        this.parts.push(s);
        return s;
    }

    /** circular hit target at offset (dx,dy). mult scales damage (weak points > armour). */
    target(dx, dy, r, mult = 1) {
        const boss = this;
        const t = { x: 0, y: 0, dx, dy, r, mult, alive: true, damage(n) { boss.hit(n * this.mult, this); return false; } };
        this.targets.push(t);
        return t;
    }

    /** the weak point: full damage, a pulsing glow over it while the boss can be hurt. Add it before the armour. */
    weak(dx, dy, r, mult = WEAK, depth = DEPTH.ENEMY + 2) {
        const t = this.target(dx, dy, r, mult);
        const img = this.scene.add.image(this.x + dx, this.y + dy, r > 14 ? 'glow_m' : 'glow_s').setScale(SC)
            .setTint(COLORS.M).setBlendMode('ADD').setDepth(depth).setVisible(false);
        this.glows.push({ img, t });
        return t;
    }
    /** hull armour: chip damage only */
    armour(dx, dy, r, mult = ARMOUR) { return this.target(dx, dy, r, mult); }
    /** is this weak point open right now (glow on)? Colossus: not while the core is shut */
    weakOpen(t) { return t.alive && !this.invulnerable; }

    sync() {
        const x = Math.round(this.x), y = Math.round(this.y);
        for (const p of this.parts) p.setPosition(x + p.dx, y + p.dy);
        for (const t of this.targets) { t.x = this.x + t.dx; t.y = this.y + t.dy; }
        if (this.glows.length) {
            const hot = ((this.age / GLOW_MS) | 0) % 3 === 0;
            for (const gl of this.glows) {
                const on = this.state === 'fight' && this.weakOpen(gl.t) && this.parts[0]?.visible !== false;
                gl.img.setVisible(on);
                if (on) gl.img.setPosition(x + gl.t.dx, y + gl.t.dy).setAlpha(hot ? 0.75 : 0.45);
            }
        }
    }

    // --- timing helpers ------------------------------------------------------------------------------------
    /** run fn after ms of simulation time (cleared on phase change / death) */
    after(ms, fn) { this.timers.push({ t: ms, fn }); }
    /** fn(i, x, y) `times` times every `every` ms at the boss position (Sequencer: stops with the boss) */
    repeat(every, times, fn) { return this.c.seq.run(this, every, times, fn); }
    sfx() { this.c.onShoot(this); }
    /** register a hazard object that lives until its update() returns false (or the boss dies) */
    prop(p) { this.props.push(p); return p; }
    clearProps() { for (const p of this.props) p.destroy(); this.props.length = 0; }

    get invulnerable() { return this.state !== 'fight' || this.invulnMs > 0 || this.shut; }
    get hp01() { return this.hp / this.maxHp; }
    /** bullet speed / count helpers that respect difficulty + tier (enemyCtx) and the boss cycle */
    sp(k) { return V * k * this.c.speed * (1 + this.cycle * 0.06); }
    /** def.density (default 1): per-boss pattern density on top of difficulty (balance knob, docs/BALANCE.md) */
    n(count) { return Math.max(1, Math.round(count * this.c.density * (this.def.density ?? 1) * (1 + this.cycle * 0.15))); }
    /** def.damage (default 1): per-boss bullet damage multiplier on top of difficulty */
    get dmg() { return this.c.damage * (this.def.damage ?? 1); }

    // --- damage --------------------------------------------------------------------------------------------
    hit(n, t) {
        if (!this.alive) return;
        if (this.invulnerable) {
            if (this.deflectCd <= 0) { this.deflectCd = DEFLECT_GAP; this.g.fx.hitSpark(t.x, t.y + t.r * 0.5, COLORS[5]); }
            return;
        }
        this.hp -= n;
        if (t && t.mult < 1) {
            // armour: a grey spark where it glanced off, no white flash (that one means "hurt")
            if (this.deflectCd <= 0) { this.deflectCd = DEFLECT_GAP; this.g.fx.hitSpark(t.x, t.y + t.r * 0.5, COLORS[5]); }
        } else if (this.flashCd <= 0) { this.flashT = FLASH_MS; this.flashCd = FLASH_GAP; for (const p of this.parts) p.setTintFill(0xffffff); }
        this.opts.onHit?.(this);
        if (this.hp <= 0) { this.hp = 0; this.die(); return; }
        const next = this.def.phases.findIndex((f) => this.hp01 > f);   // first threshold we're still above
        const phase = next < 0 ? this.def.phases.length : next;
        if (phase > this.phase) this.shiftPhase(phase);
    }

    shiftPhase(phase) {
        this.phase = phase;
        this.invulnMs = 1400;
        this.attackT = 900;
        this.attackI = 0;
        this.clearPending();
        this.onPhase(phase);
        this.opts.onPhase(this, phase);
    }

    die() {
        this.state = 'dead';
        this.alive = false;
        this.clearPending();
        this.clearProps();
        this.opts.onDefeat(this);
    }

    clearPending() { this.timers.length = 0; this.warn.clear(); }

    // --- frame ---------------------------------------------------------------------------------------------
    update(dt) {
        this.age += dt;
        if (this.flashCd > 0) this.flashCd -= dt;
        if (this.deflectCd > 0) this.deflectCd -= dt;
        if (this.flashT > 0 && (this.flashT -= dt) <= 0) for (const p of this.parts) p.clearTint();
        if (this.state === 'dead') { this.sync(); return; }
        for (let i = this.timers.length - 1; i >= 0; i--) {
            const tm = this.timers[i];
            if ((tm.t -= dt) <= 0) { this.timers.splice(i, 1); tm.fn(); }
        }
        if (this.state === 'enter') {
            // ease in from above the screen; the boss can't be hurt until it has arrived
            this.enterMs -= dt;
            const k = 1 - Math.max(0, this.enterMs) / this.enterTotal;
            this.y = ENTER_Y + (this.homeY - ENTER_Y) * (1 - (1 - k) ** 3);
            if (this.enterMs <= 0) { this.state = 'fight'; this.onArrive(); }
        } else {
            if (this.invulnMs > 0) this.invulnMs -= dt;
            this.move(dt);
            if (this.invulnMs <= 0 && (this.attackT -= dt) <= 0) {
                const list = this.attacks(this.phase);
                const atk = list[this.attackI++ % list.length];
                this.attackT = atk.call(this) ?? 1500;   // each attack returns the pause before the next one
            }
        }
        for (let i = this.props.length - 1; i >= 0; i--) if (!this.props[i].update(dt)) { this.props[i].destroy(); this.props.splice(i, 1); }
        this.animate(dt);
        this.sync();
        this.warn.update(dt);
    }

    // --- overridables --------------------------------------------------------------------------------------
    /** movement once fighting (default: slow figure-eight sway around home) */
    move() {
        const t = this.age / 1000;
        this.x = W / 2 + Math.sin(t * 0.45) * 90;
        this.y = this.homeY + Math.sin(t * 0.9) * 4 * SC;
    }
    animate() {}
    onArrive() {}
    onPhase() {}
    /** list of attack functions for a phase; each fires and returns ms until the next attack */
    attacks() { return [() => 1000]; }

    /** death throes visuals are driven by the director; this hides the rig at the very end */
    hide() { for (const p of this.parts) p.setVisible(false); for (const gl of this.glows) gl.img.setVisible(false); this.warn.clear(); this.clearProps(); }

    destroy() {
        this.alive = false;
        this.timers.length = 0;
        this.clearProps();
        for (const p of this.parts) p.destroy();
        this.parts.length = 0;
        for (const gl of this.glows) gl.img.destroy();
        this.glows.length = 0;
        this.targets.length = 0;
        this.warn.destroy();
    }
}
