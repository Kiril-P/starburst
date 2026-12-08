// The player ship: inertial movement (v1 lerp feel, made frame-rate independent), hold-to-fire, HP with
// i-frames, and ONE defensive module (dash / forcefield / phase, levelled along branches: systems/upgrades.js). Ships never rotate: bank frames 1/2 show left/right motion.
// Visual juice that involves other systems (fx, sound, HUD) is requested through `hooks` so this class
// stays about the ship itself.
import { moduleKey, onInputChange } from '../systems/lastInput.js';
import Phaser from 'phaser';
import { W, H, DEPTH } from '../config.js';
import { PLAYER, SHIPS, ABILITIES, SPEED_SCALE, DIAGONAL_FACTOR } from '../systems/tuning.js';
import { COLORS } from '../art/palette.js';
import { GameInput } from '../systems/bindings.js';
import { save } from '../systems/Save.js';
import { DEFENSES, MODULE_IDS, parseBranch } from '../systems/upgrades.js';

// v1 lerped velocity by pct/100 every frame at 60fps; convert to a per-second exponential rate
const rate = (pct) => -Math.log(1 - Math.min(pct, 99) / 100) * 60;
const GHOSTS = 10;

export default class Player {
    /** hooks: { onFire(x,y), onDash(), onForcefield(), onPhase(on), onShock(x, y, r), onAbilityDenied(name) } */
    constructor(scene, x, y, shipType, hooks) {
        this.scene = scene;
        this.hooks = hooks;
        this.shipType = SHIPS[shipType] ? shipType : 'normal';
        const st = SHIPS[this.shipType];
        this.stats = st;
        this.maxHp = st.hp;
        this.hp = st.hp;
        this.speedBonus = 0;
        this.x = x; this.y = y; this.vx = 0; this.vy = 0;
        this.alive = true;
        this.controllable = true;
        this.fireTimer = 0;
        this.fireRateMul = 1;             // weapon / rapid-fire multiplier, set every step by the Arsenal
        this.invuln = 0;
        this.levels = { dash: 0, forcefield: 0, phase: 0, thrusters: 0 };
        this.cd = { dash: 0, forcefield: 0, phase: 0 };            // ms until ready
        this.cdMax = { dash: 1, forcefield: 1, phase: 1 };
        this.module = null;               // the one defensive module held (or null)
        this.branches = [];               // picked branch ids for it, e.g. ['dash:2a', 'dash:3b']
        this.mp = null;                   // its current params (moduleParams)
        this.charges = 0;                 // dash charges ready (TWIN DASH holds two)
        this.uses = { dash: 0, forcefield: 0, phase: 0 };   // activations this run (telemetry)
        this.dashT = 0; this.phaseT = 0; this.shieldT = 0;
        this.dashDir = { x: 0, y: -1 };
        this.aim = -Math.PI / 2;          // fixed: the ship always faces and fires straight up
        this.aimVis = this.aim;           // smoothed, step-snapped angle used for drawing
        this.ghostT = 0;
        this.hudAbilities = {
            dash: { unlocked: false, cooldown01: 0, active: false, key: 'SHIFT' },
            forcefield: { unlocked: false, cooldown01: 0, active: false, key: 'Z' },
            phase: { unlocked: false, cooldown01: 0, active: false, key: 'X' }
        };
        this.createSprites(scene);
        // rebindable keys (Settings > CONTROLS) + gamepad / touch by action, see systems/bindings.js
        this.input = new GameInput();
        this.keys = this.input.keys;   // { left, right, up, down, fire, ... }.isDown
        // one module, one key: the HUD shows the primary ABILITY key; the two alternates (old Z / X) fire it too
        // the label under the HUD ring follows the input in use: bound key / LB / nothing on touch (systems/lastInput.js)
        const setKey = () => { for (const id of MODULE_IDS) this.hudAbilities[id].key = moduleKey(this.input); };
        setKey();
        this.offInput = onInputChange(setKey);
        // presses are queued from key events (not polled with JustDown) so a tap shorter than a frame still counts
        this.queued = { ability: false, fire: false };
        for (const action of ['dash', 'shield', 'phase']) this.input.onPress(action, () => { this.queued.ability = true; });
        this.input.onPress('fire', () => { this.queued.fire = true; });
    }

    createSprites(scene) {
        const t = this.shipType;
        this.flame = scene.add.sprite(this.x, this.y, `flame_${t}`, 0).setOrigin(0.5, 0).setDepth(DEPTH.PLAYER - 1);
        if (scene.anims.exists(`flame_${t}`)) this.flame.play(`flame_${t}`);
        this.ship = scene.add.sprite(this.x, this.y, `ship_${t}`, 0).setDepth(DEPTH.PLAYER);
        this.canBank = scene.textures.get(`ship_${t}`).frameTotal > 3;   // frames 0/1/2 (+ __BASE)
        this.shield = scene.add.sprite(this.x, this.y, 'shield_ring', 0).setDepth(DEPTH.PLAYER + 2).setVisible(false);
        this.dot = scene.add.sprite(this.x, this.y, 'hitbox_dot', 0).setDepth(DEPTH.PLAYER + 3);
        if (scene.anims.exists('hitbox_dot')) this.dot.play('hitbox_dot');
        // afterimages for dash / phase: pooled, faded manually so they freeze with the simulation
        this.ghosts = [];
        for (let i = 0; i < GHOSTS; i++) {
            this.ghosts.push(scene.add.image(0, 0, `ship_${t}`, 0).setDepth(DEPTH.PLAYER - 2).setVisible(false).setBlendMode(Phaser.BlendModes.ADD));
        }
        this.ghostIdx = 0;
    }

    get speed() { return (this.stats.speed + this.speedBonus) * SPEED_SCALE; }
    get dashing() { return this.dashT > 0; }
    get phasing() { return this.phaseT > 0; }
    get shielded() { return this.shieldT > 0; }
    /** can bullets / ramming hurt us right now? */
    get hittable() { return this.alive && this.invuln <= 0 && !this.dashing && !this.phasing && !this.shielded; }
    get fireRate() { return this.stats.fireRate * PLAYER.fireRateScale * this.fireRateMul; }

    /** apply a picked upgrade id (see systems/upgrades.js) */
    applyUpgrade(id) {
        if (id === 'heal') { this.hp = this.maxHp; return; }
        // HULL PLATING: +15% of the ship's starting hull per plate (additive, not compounding) and only the new plate
        // arrives whole, so REPAIR stays the pick when damaged (it used to be x1.2 + full repair: strictly better)
        if (id === 'hull') { const add = Math.round((this.baseMaxHp ??= this.maxHp) * 0.15); this.maxHp += add; this.hp += add; return; }
        if (id === 'thrusters') { const lv = ++this.levels.thrusters; this.speedBonus += ABILITIES.thrusters.bonus[lv - 1] ?? 0; return; }
        const br = parseBranch(id);
        if (br) {
            if (br.module !== this.module) return;
            this.levels[br.module] = br.level;
            this.branches.push(id);
        } else if (MODULE_IDS.includes(id)) {
            // a new module, or a SWAP: the ship holds one, so the old one goes
            for (const m of MODULE_IDS) { this.levels[m] = 0; this.hudAbilities[m].unlocked = false; this.cd[m] = 0; }
            if (this.phasing) this.endPhase();
            this.module = id;
            this.branches = [];
            this.levels[id] = 1;
            this.hudAbilities[id].unlocked = true;
        } else return;
        this.mp = this.moduleParams();
        this.cd[this.module] = 0;
        this.charges = this.mp.charges ?? 1;
    }

    /** base params of the held module with every picked branch applied */
    moduleParams() {
        if (!this.module) return null;
        const p = { ...DEFENSES[this.module].base };
        for (const id of this.branches) Object.assign(p, parseBranch(id).def.mod);
        return p;
    }

    update(dt) {
        if (!this.alive) return;
        const s = dt / 1000;
        for (const k in this.cd) if (this.cd[k] > 0) this.cd[k] = Math.max(0, this.cd[k] - dt);
        if (this.invuln > 0) this.invuln -= dt;
        if (this.shieldT > 0) this.shieldT -= dt;
        if (this.phaseT > 0 && (this.phaseT -= dt) <= 0) this.endPhase();
        if (this.dashT > 0 && (this.dashT -= dt) <= 0) this.endDash();
        // TWIN DASH: the cooldown refills one charge at a time
        if (this.module && this.cd[this.module] <= 0 && this.charges < (this.mp.charges ?? 1)) {
            this.charges++;
            if (this.charges < this.mp.charges) this.cd[this.module] = this.cdMax[this.module];
        }

        const q = this.queued;
        if (this.controllable) {
            if (q.ability) { q.ability = false; this.tryAbility(); }
        } else q.ability = q.fire = false;
        this.move(s);
        this.fireTimer -= dt;
        if (this.controllable && (this.keys.fire.isDown || q.fire) && this.fireTimer <= 0) {
            q.fire = false;
            this.fireTimer = this.fireRate;
            const nose = this.ship.height / 2 - 1;
            this.hooks.onFire(this.x + Math.cos(this.aim) * nose, this.y + Math.sin(this.aim) * nose, this.aim);
        }
        this.updateVisuals(dt);
    }

    /** fire the held module (any ability key) */
    tryAbility(id = this.module) {
        if (!id || id !== this.module) return;
        const P = this.mp;
        if (this.charges <= 0 || this.dashing || this.phasing) { this.hooks.onAbilityDenied(id); return; }
        this.charges--;
        if (this.cd[id] <= 0) this.cd[id] = this.cdMax[id] = P.cooldown;
        this.uses[id]++;
        if (id === 'dash') {
            const m = Math.hypot(this.vx, this.vy);
            if (m > 20) { this.dashDir.x = this.vx / m; this.dashDir.y = this.vy / m; } else { this.dashDir.x = Math.cos(this.aim); this.dashDir.y = Math.sin(this.aim); }
            this.dashT = P.duration;
            this.hooks.onDash();
        } else if (id === 'forcefield') {
            this.shieldT = P.bubbleMs;
            if (P.repair) this.hp = Math.min(this.maxHp, this.hp + P.repair);
            this.hooks.onForcefield(P);
        } else {
            this.phaseT = P.duration;
            this.ship.setTint(COLORS.q);
            this.hooks.onPhase(true);
        }
    }

    /** extra shot damage from the module right now (PHASE STRIKE) */
    get damageMul() { return this.phasing ? this.mp?.dmgMul ?? 1 : 1; }

    endDash() {
        this.dashT = 0;
        const P = this.mp;
        if (!P || this.module !== 'dash') return;
        if (P.afterInvuln) this.invuln = Math.max(this.invuln, P.afterInvuln);
        if (P.shockR) this.hooks.onShock?.(this.x, this.y, P.shockR);
    }

    endPhase() {
        this.phaseT = 0;
        this.ship.clearTint();
        this.hooks.onPhase(false);
        if (this.mp?.afterR && this.alive) this.hooks.onShock?.(this.x, this.y, this.mp.afterR);
    }

    move(s) {
        const k = this.keys;
        if (this.dashing) {
            const ds = ABILITIES.dash.speed;   // speed is shared; duration comes from the module params
            this.vx = this.dashDir.x * ds;
            this.vy = this.dashDir.y * ds;
        } else {
            const ctl = this.controllable;
            let tx = ctl ? (k.left.isDown ? -1 : k.right.isDown ? 1 : 0) : 0;
            let ty = ctl ? (k.up.isDown ? -1 : k.down.isDown ? 1 : 0) : 0;
                        const sp = this.speed * (tx && ty ? DIAGONAL_FACTOR * Math.SQRT1_2 : 1);
            this.vx = this.approach(this.vx, tx * sp, s);
            this.vy = this.approach(this.vy, ty * sp, s);
        }
        this.x += this.vx * s;
        this.y += this.vy * s;
        const hw = this.ship.width / 2, hh = this.ship.height / 2;
        const minX = hw + PLAYER.marginX, maxX = W - hw - PLAYER.marginX;
        const minY = hh + PLAYER.marginTop, maxY = H - hh - PLAYER.marginBottom;
        if (this.x < minX) { this.x = minX; this.vx = 0; } else if (this.x > maxX) { this.x = maxX; this.vx = 0; }
        if (this.y < minY) { this.y = minY; this.vy = 0; } else if (this.y > maxY) { this.y = maxY; this.vy = 0; }
    }

    approach(v, target, s) {
        const st = this.stats;
        let pct;
        if (target === 0) pct = st.decel;
        else if (v * target < 0) pct = st.decel * 2;     // v1: reversing brakes harder
        else pct = st.accel;
        const out = target + (v - target) * Math.exp(-rate(pct) * s);
        return target === 0 && Math.abs(out) < 5 ? 0 : out;
    }

    updateVisuals(dt) {
        const x = Math.round(this.x), y = Math.round(this.y);
        // turn toward the aim by the shortest way, then snap to 16 steps so the pixels stay crisp
        const d = Math.atan2(Math.sin(this.aim - this.aimVis), Math.cos(this.aim - this.aimVis));
        this.aimVis += d * Math.min(1, dt / 55);
        const STEP = Math.PI / 8;
        const rot = Math.round((this.aimVis + Math.PI / 2) / STEP) * STEP;   // 0 = ship nose up
        const up = Math.abs(rot) < 0.01;
        const bank = !this.canBank || !up ? 0 : this.vx < -PLAYER.bankThreshold ? 1 : this.vx > PLAYER.bankThreshold ? 2 : 0;
        if (this.ship.frame.name !== bank) this.ship.setFrame(bank);
        this.ship.setPosition(x, y).setRotation(rot);
        // flame tucked under the tail; hidden while coasting backwards against the facing
        const tail = Math.floor(this.ship.height / 2) - 3;
        this.flame.setPosition(Math.round(x - Math.sin(rot) * tail), Math.round(y + Math.cos(rot) * tail)).setRotation(rot);
        this.flame.setVisible(this.vx * Math.cos(this.aim) + this.vy * Math.sin(this.aim) > -this.speed * 0.6);
        this.dot.setPosition(x, y);
        this.shield.setPosition(x, y).setVisible(this.shielded);
        if (this.shielded && !this.shield.anims.isPlaying && this.scene.anims.exists('shield_ring')) this.shield.play('shield_ring');

        // i-frames blink; phase = translucent magenta ghost
        const blink = this.invuln > 0 && !this.phasing && Math.floor(this.invuln / 70) % 2 === 0;
        this.ship.setAlpha(this.phasing ? 0.45 : blink ? 0.25 : 1);
        this.flame.setAlpha(this.ship.alpha);

        if (this.dashing || this.phasing) {
            this.ghostT -= dt;
            if (this.ghostT <= 0) {
                this.ghostT = this.dashing ? 22 : 90;
                const g = this.ghosts[this.ghostIdx++ % GHOSTS];
                g.setPosition(x, y).setFrame(bank).setRotation(rot).setVisible(true).setAlpha(this.dashing ? 0.7 : 0.45);
                g.setTint(this.dashing ? this.stats.accent : COLORS.M);
                g.life = this.dashing ? 260 : 420;
                g.maxLife = g.life;
            }
        }
        for (const g of this.ghosts) {
            if (!g.visible) continue;
            g.life -= dt;
            if (g.life <= 0) g.setVisible(false); else g.setAlpha((g.life / g.maxLife) * 0.6);
        }
    }

    /** Returns true if the damage killed the ship. */
    damage(amount) {
        if (!this.hittable) return false;
        this.hp = Math.max(0, this.hp - amount);
        this.invuln = PLAYER.invulnMs;
        if (this.hp <= 0) { this.die(); return true; }
        return false;
    }

    die() {
        this.alive = false;
        this.vx = this.vy = 0;
        for (const o of [this.ship, this.flame, this.dot, this.shield]) o.setVisible(false);
        for (const g of this.ghosts) g.setVisible(false);
    }

    /** HUD ability state (same objects every frame, no allocation) */
    abilityState() {
        for (const id of MODULE_IDS) {
            const a = this.hudAbilities[id];
            a.cooldown01 = id === this.module && this.charges > 0 ? 0 : this.cd[id] / this.cdMax[id];
            a.charges = id === this.module ? this.charges : 0;
            a.active = id === 'dash' ? this.dashing : id === 'phase' ? this.phasing : this.shielded;
        }
        return this.hudAbilities;
    }

    destroy() {
        this.offInput?.();
        this.input.destroy();
        for (const o of [this.ship, this.flame, this.dot, this.shield, ...this.ghosts]) o.destroy();
    }
}
