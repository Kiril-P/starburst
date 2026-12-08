// One pooled enemy sprite; its behaviour comes from ENEMY_TYPES. The WaveManager reuses dead instances.
// Hit radius is from the type table (not the sprite size) so art can change without changing gameplay.
// Optional type hooks (enemyTypes2.js): init(e, opts) after spawn, think(e, dt, c) replaces the default
// move + fire step, armor(e, shot) -> damage multiplier (0 = deflected). Formation paths (formations.js) set
// e.path = fn(e, ms) which drives x/y until it returns false; then the enemy carries on straight down.
import Phaser from 'phaser';
import { W, H, DEPTH } from '../config.js';
import { ENEMY_TYPES } from './enemyTypes.js';
import { ring, style } from './patterns.js';
import { COLORS } from '../art/palette.js';

const ELITE_ORB = style('orbS', 'amber');

import { rngStream } from '../systems/rng.js';

const rnd = rngStream('enemies');   // seeded in Daily Runs (systems/rng.js), Math.random otherwise
const rand = (a, b) => a + rnd() * (b - a);
const FLASH_MS = 70;
const POINT_BLANK = 56;   // px: v1-style enemies hold fire this close to the player

function pickWeighted(weights) {
    let total = 0;
    for (const w of weights) total += w;
    let r = rnd() * total;
    for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r < 0) return i; }
    return 0;
}

export default class Enemy extends Phaser.GameObjects.Sprite {
    constructor(scene) {
        super(scene, -99, -99, 'enemy_basic', 0);
        scene.add.existing(this);
        this.setDepth(DEPTH.ENEMY);
        this.alive = false;
        this.setActive(false).setVisible(false);
    }

    /** opts: { hpMod, tier, firstAttackMs, canHover } */
    spawn(typeName, x, y, opts) {
        const t = ENEMY_TYPES[typeName];
        this.type = t;
        this.typeName = typeName;
        this.alive = true;
        this.hp = t.hp * opts.hpMod;
        this.r = t.radius;
        this.tier = opts.tier;
        this.gen = (this.gen || 0) + 1;   // lets delayed effects tell a pooled enemy's lives apart
        this.volatile = false;            // chain-explodes neighbours when killed (formations 'fuse')
        this.elite = false;               // tougher, extra ring bursts, guaranteed reward (makeElite)
        if (this.halo) this.halo.setVisible(false);
        this._vt = 0;
        this.age = 0;
        this.shots = 0;
        this.flash = 0;
        this.startX = x;
        this.path = null;
        this.frameMs = 0;
        this.vx = 0; this.vy = 0;
        this.setPosition(x, y).setActive(true).setVisible(true).setAlpha(1).setRotation(0).clearTint();

        if (t.meteor) {
            const key = `meteor_${t.meteor}_${Math.random() < 0.5 ? 0 : 1}`;
            this.setTexture(key);
            const a = Math.PI / 2 + rand(-0.45, 0.45);
            this.vx = Math.cos(a) * t.speed * rand(0.8, 1.25);
            this.vy = Math.sin(a) * t.speed * rand(0.8, 1.25);
            this.spin = rand(-2, 2);
            this.move = -1;
            this.nextFire = Infinity;
            return this;
        }
        this.setTexture(t.key, 0);
        if (this.scene.anims.exists(t.key)) this.play({ key: t.key, startFrame: Math.floor(Math.random() * 2) });
        else this.stop();
        this.speed = t.speed;
        // think-driven types (enemyTypes2/3) have no v1 move weights
        this.move = t.moves ? pickWeighted(t.moves) : 0;
        this.amplitude = t.amplitude ? rand(t.amplitude[0], t.amplitude[1]) : 0;
        this.freq = t.frequency ? rand(t.frequency[0], t.frequency[1]) : 1;
        this.nextFire = opts.firstAttackMs;
        // hover: enter, park in the upper third and paint patterns, then leave
        this.hover = opts.canHover && t.hoverFromTier !== undefined && opts.tier >= t.hoverFromTier;
        if (this.hover) { this.hoverY = rand(40, H * 0.38); this.hoverMs = 7000; this.nextFire = 900; }
        if (t.init) t.init(this, opts);
        return this;
    }

    update(dt, c) {
        const s = dt / 1000;
        this.age += dt;
        if (this.flash > 0 && (this.flash -= dt) <= 0) { this.clearTint(); this._vt = 0; }
        if (this.volatile && this.flash <= 0) {   // amber blink = warning: this one blows up when shot
            const on = ((this.age / 220) | 0) & 1;
            if (on !== this._vt) { this._vt = on; if (on) this.setTintFill(0xffb547); else this.clearTint(); }
        }
        if (this.frameMs > 0 && (this.frameMs -= dt) <= 0) this.setFrame(0);   // e.g. shield flash -> idle
        if (this.halo && this.elite) this.halo.setPosition(Math.round(this.x), Math.round(this.y)).setAlpha(0.7 + 0.3 * Math.sin(this.age / 160));
        if (this.type.think) {
            this.type.think(this, dt, c);
        } else if (this.type.meteor) {
            this.x += this.vx * s;
            this.y += this.vy * s;
            this.rotation += this.spin * s;
        } else {
            this.moveStep(s);
            // only shoot while fully on screen and not in the bottom quarter (would be unfair point-blank)
            if (this.y > 6 && this.y < H * 0.78 && this.x > 4 && this.x < W - 4) {
                this.nextFire -= dt;
                // ...and hold fire while right next to the ship: an aimed shot from 40 px can't be read in time
                const dx = c.px - this.x, dy = c.py - this.y;
                if (this.nextFire <= 0 && dx * dx + dy * dy < POINT_BLANK * POINT_BLANK) this.nextFire = 250;
                // first-run grace start (scenes/run/Onboarding.js): hold, and spread the timers so the end of the grace isn't one volley
                if (this.nextFire <= 0 && c.holdFire) this.nextFire = 250 + (Math.abs(Math.sin(this.x * 12.9898 + this.y * 78.233)) % 1) * this.type.fireRate * c.fireRateMod;
                if (this.nextFire <= 0) {
                    this.nextFire += this.type.fireRate * c.fireRateMod;
                    this.type.attack(this, c, this.tier);
                    this.shots++;
                    if (this.elite && (this.shots & 1)) ring(c.pool, this.x, this.y, { speed: 34 * c.speed, style: ELITE_ORB, damage: c.damage, count: Math.max(4, Math.round(8 * c.density)), offset: this.shots * 0.4 });
                    c.onShoot(this);
                }
            }
        }
        if (this.path) return true;   // formation paths may start off-screen; they always end (formations.js)
        return this.y < H + 30 && this.y > -60 && this.x > -40 && this.x < W + 40;   // false = escaped
    }

    moveStep(s) {
        if (this.path) {
            // scripted formation flight; may start off-screen at the sides, so no edge clamp while on the path
            if (this.path(this, this.age) !== false) return;
            this.path = null;
            this.move = 0; this.hover = false; this.startX = this.x;
        }
        const t = this.age / 1000;
        if (this.hover && this.hoverMs > 0) {
            if (this.y < this.hoverY) this.y += Math.max(18, this.speed * 2.2 * (1 - this.y / this.hoverY)) * s;   // ease in
            else this.hoverMs -= s * 1000;
            this.x = this.startX + Math.sin(t * 0.8) * 24;
        } else {
            this.y += this.speed * (this.hover ? 1.6 : 1) * s;
            if (this.hover) { /* leaving: keep x */ } else if (this.move === 1) this.x = this.startX + Math.sin(t * this.freq) * this.amplitude;
            else if (this.move === 2) this.x = this.startX + (Math.abs(((t * this.freq) % 2) - 1) * 2 - 1) * this.amplitude;
        }
        const half = this.width / 2;
        if (this.x < half) this.x = half; else if (this.x > W - half) this.x = W - half;
    }

    /** Promote to an ELITE: 2.6x hull, an amber halo, a ring burst on every other volley, and a guaranteed reward when it falls. */
    makeElite() {
        this.elite = true;
        this.hp *= 2.6;
        if (!this.halo) this.halo = this.scene.add.image(0, 0, 'glow_l').setBlendMode(Phaser.BlendModes.ADD).setTint(COLORS.A).setDepth(DEPTH.ENEMY - 1);
        this.halo.setVisible(true).setPosition(Math.round(this.x), Math.round(this.y));
    }

    /** Returns true if this hit killed it. src = the player shot (lets armoured types deflect by hit angle). */
    damage(amount, src) {
        if (!this.alive) return false;
        if (src && this.type.armor) {
            const m = this.type.armor(this, src);
            if (m === 0) return false;
            amount *= m;
        }
        this.hp -= amount;
        this.flash = FLASH_MS;
        this.setTintFill(0xffffff);
        return this.hp <= 0;
    }

    despawn() {
        this.alive = false;
        this.stop();
        this.setActive(false).setVisible(false);
        if (this.gfx) this.gfx.clear();   // sniper laser
        if (this.halo) this.halo.setVisible(false);
    }

    destroy(fromScene) {
        if (this.gfx) { this.gfx.destroy(); this.gfx = null; }
        if (this.halo) { this.halo.destroy(); this.halo = null; }
        super.destroy(fromScene);
    }
}
