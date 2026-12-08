// The playfield. Wires the systems together and runs the fixed simulation order each frame:
// player -> waves/enemies -> pattern sequencer -> bullets -> collisions -> combo.
// Everything gameplay advances on *simulation* dt = frame dt x scene clock timeScale, so Fx.hitStop /
// Fx.slowmo (which act on the scene clock) and the pause menu freeze or slow the whole playfield.
import Phaser from 'phaser';
import { W, H, DEPTH } from '../config.js';
import Background from '../fx/Background.js';
import Fx from '../fx/Fx.js';
import Hud from '../ui/Hud.js';
import UpgradeScreen from '../ui/UpgradeScreen.js';
import { moduleKey } from '../systems/lastInput.js';
import PauseMenu from '../ui/PauseMenu.js';
import { save } from '../systems/Save.js';
import { COLORS } from '../art/palette.js';
import { ENEMY_BULLET, JUICE, TIER_BULLET_SPEED, sectorFire } from '../systems/tuning.js';
import { currentDifficulty } from '../systems/difficulty.js';
import { rollOptions, UPGRADES, parseBranch } from '../systems/upgrades.js';
import { nextWaveIntel } from '../objects/waveIntel.js';
import { waveTip } from '../objects/waveScripts.js';
import Combo from '../systems/combo.js';
import GameAudio from '../systems/gameAudio.js';
import { freeze, thaw } from '../systems/scenePause.js';
import { installDebug } from '../systems/debug.js';
import RunMeta from './run/RunMeta.js';
import Onboarding from './run/Onboarding.js';
import { uiDelay } from '../ui/anim.js';
import { wipeTo } from './cine/wipe.js';
import { applyRunAccess } from '../systems/access.js';
import RunLog from '../systems/runlog.js';
import { submitRun, trackRun } from '../systems/telemetry.js';
import { settleRun } from '../systems/runResult.js';
import { online } from '../systems/net.js';
import { openSubPanel } from './menu/accessRows.js';
import Player from '../objects/Player.js';
import Beams from '../objects/beams.js';
import BulletPool from '../objects/BulletPool.js';
import WaveManager from '../objects/WaveManager.js';
import Combat from '../objects/Combat.js';
import Impacts from '../objects/Impacts.js';
import BossDirector from '../objects/bosses/BossDirector.js';
import { Sequencer } from '../objects/patterns.js';
import { bulletsVsPlayer, shotsVsEnemies, playerVsEnemies } from '../objects/collisions.js';
import Arsenal from '../objects/weapons/Arsenal.js';
import Loot from '../objects/pickups/Loot.js';
import PowerUps from '../objects/pickups/PowerUps.js';

const STEP_MS = 17;   // max simulation sub-step: keeps fast bullets from tunnelling on slow frames

export default class Game extends Phaser.Scene {
    constructor() { super('Game'); }

    create() {
        // a previous run's slow-mo / hit-stop must not leak into this one
        this.time.timeScale = 1;
        this.time.paused = false;
        this.tweens.timeScale = 1;
        this.run = new RunMeta(this);   // meta layer: run mode/seed, hangar upgrades, achievements, cinematics
        this.diff = this.run.diff ?? currentDifficulty();
        this.bg = new Background(this, { biome: 0 });
        this.fx = new Fx(this);
        this.hud = new Hud(this);
        this.audio = new GameAudio(this);
        this.combo = new Combo();
        this.seq = new Sequencer();
        this.enemyBullets = new BulletPool(this, { size: 1200, depth: DEPTH.PLAYER + 1 });  // above the ship: never hide a bullet
        this.shots = new BulletPool(this, { size: 160, depth: DEPTH.PLAYER_BULLET, cullMargin: 12 });
        this.impacts = new Impacts(this);
        this.beams = new Beams(this);
        this.combat = new Combat(this);
        this.runlog = new RunLog(this);   // per-wave / damage-by-source record for telemetry (systems/runlog.js)
        trackRun(this);   // run-start event + report the run if the tab is closed mid-run (systems/telemetry.js)
        this.player = new Player(this, W / 2, H - 76, save.ship, this.playerHooks());
        this.waves = new WaveManager(this, this.diff, this.waveHooks());
        this.bosses = new BossDirector(this);
        this.arsenal = new Arsenal(this, this.player);   // weapons (objects/weapons)
        this.loot = new Loot(this);                      // drops + pickups (objects/pickups)
        this.powerups = new PowerUps(this);
        this.enemyCtx = {
            pool: this.enemyBullets, seq: this.seq, px: 0, py: 0, speed: 1, density: this.diff.patternDensity,
            damage: ENEMY_BULLET.damage * this.diff.enemyDamage, fireRateMod: 1,
            onShoot: () => this.audio.throttled('enemy-shoot', JUICE.sfxThrottleMs, { vol: 0.3, jitter: 200 })
        };
        this.hudState = { hp: 0, maxHp: 0, score: 0, combo: 1, comboT01: 0, wave: 1, waveTimeLeft: null, abilities: null };
        this.intensity = 1;
        this.lowHpT = 0;
        this.dying = false;
        this.god = false;
        this.paused = false;
        this.leaving = false;   // scene instances are reused across RETRY
        this.pauseMenu = new PauseMenu(this, { onResume: () => this.setPaused(false), onQuit: () => this.quit() });
        this.lastPauseToggle = 0;
        this.input.keyboard.on('keydown-ESC', () => this.setPaused(!this.paused));
        this.events.once('shutdown', () => this.cleanup());
        applyRunAccess(this);   // assist mode (before the first wave reads diff.bulletSpeed)
        this.onboarding = new Onboarding(this);   // first runs: how to move / fire, and a grace start (scenes/run/Onboarding.js)
        this.waves.start(1);
        installDebug(this);
    }

    playerHooks() {
        return {
            onFire: (x, y, angle) => {
                this.arsenal.fire(x, y, angle);
            },
            onDash: () => {
                this.intensity = JUICE.dashIntensity;
                this.bg.pulse(0.3);
                this.fx.flash(this.player.stats.accent, 0.12, 60);
                this.audio.play(Math.random() < 0.5 ? 'dash' : 'dash-alt', { vol: 0.6 });
            },
            onForcefield: (P) => {
                const p = this.player;
                this.combat.cancelBullets(true);
                if (P?.shockDmg) this.combat.shockAll(P.shockDmg);
                if (P?.repair) this.fx.floatText(Math.round(p.x), Math.round(p.y - 24), `+${P.repair} HULL`, '#b7ff4a', 8);
                this.fx.shockwave(p.x, p.y, COLORS.C, 3);
                this.fx.flash(COLORS.C, 0.3, 250);
                this.fx.shake(2, 200);
                this.bg.pulse(0.6);
                this.audio.play('forcefield', { vol: 0.8 });
            },
            onPhase: (on) => {
                if (on) { this.fx.flash(COLORS.M, 0.18, 200); this.audio.play('phase-shift', { vol: 0.7 }); }
                else this.fx.shockwave(this.player.x, this.player.y, COLORS.M, 0.4);
            },
            onShock: (x, y, r) => {
                this.combat.cancelNear(x, y, r);
                this.fx.shockwave(Math.round(x), Math.round(y), COLORS.C, r / 40);
                this.audio.play('shield-hit', { vol: 0.5 });
            },
            onAbilityDenied: () => {}
        };
    }

    waveHooks() {
        return {
            onIntro: (wave, cfg) => {
                this.combat.waveHits = 0;
                this.runlog.wave(wave);
                this.bg.setBiome(this.waves.biome);
                if (wave === 1) this.onboarding?.intro();
                this.enemyCtx.speed = TIER_BULLET_SPEED[this.waves.tier] * cfg.bulletSpeed * this.diff.bulletSpeed;
                this.enemyCtx.fireRateMod = sectorFire(cfg.sector ?? 0);
                if (!this.bosses.intro(wave)) {
                    const sc = cfg.script;   // scripted waves get a name + hint (objects/waveScripts.js)
                    this.hud.announce(sc ? sc.name : `WAVE ${wave}`, sc ? `WAVE ${wave}  //  ${waveTip(wave, sc)}` : `SURVIVE ${Math.round(cfg.duration / 1000)}S`);
                }
            },
            onStart: (wave) => { if (wave === 1) this.onboarding?.start(); },
            onClear: (wave) => {
                this.audio.waveClear();
                this.waves.clearEnemies((e) => this.combat.killEnemy(e, false));
                this.combat.cancelBullets(false);
                this.beams.clear();
                this.loot.vacuum();
                this.fx.flash(COLORS.A, 0.25, 400);
                if (!this.waves.isBoss) this.hud.announce(`WAVE ${wave} CLEAR`, this.waves.cfg?.script?.clear ?? 'NICE FLYING');   // bosses get their own banner
                if (this.combat.waveHits === 0 && !this.dying) {   // FLAWLESS: not a single hull hit this wave
                    const pts = this.combat.addScore(300 + wave * 60, false);
                    this.hud.toast(`FLAWLESS  +${pts}`, '#b7ff4a');
                    this.combat.stats.flawless = (this.combat.stats.flawless || 0) + 1;
                }
                if (wave > save.highestWaveCompleted) save.highestWaveCompleted = wave;
            },
            onUpgrade: (wave, done) => {
                if (this.dying) return;
                this.player.controllable = false;
                this.upgradeScreen = new UpgradeScreen(this, rollOptions(this.player.levels, this.run.upgradeRng, this.arsenal, { boss: this.waves.isBoss }), (opt) => {
                    this.upgradeScreen = null;
                    if (!this.arsenal.apply(opt.id)) this.player.applyUpgrade(opt.id);
                    if (this.player.module) save.lastModule = this.player.module;
                    this.runlog.pick(wave, opt.id);
                    this.player.controllable = true;
                    this.announceUpgrade(opt);
                    done();
                }, { title: this.waves.isBoss ? 'BOSS DESTROYED' : undefined, next: nextWaveIntel(wave + 1) });
            },
            onEscape: () => {}
        };
    }

    /** the picked card, said twice: a toast at the top, and a ring + the name rising off the ship (where the eyes are) */
    announceUpgrade(opt) {
        const said = upgradeWords(opt, moduleKey(this.player.input));
        if (!said) return;
        this.hud.toast(said.toast, said.color);
        // after the pick screen has flown out (ui/UpgradeScreen.js: ~520 ms), so the pulse isn't drawn under its dim
        const pulse = () => {
            if (this.paused) { uiDelay(this, 100, pulse); return; }   // uiDelay runs on while paused; Fx does not
            const p = this.player;
            if (!p || this.dying) return;
            this.fx.shockwave(Math.round(p.x), Math.round(p.y), Phaser.Display.Color.HexStringToColor(said.color).color, 1.2);
            // 16 px names run 100-200 px wide: keep them on screen when the ship hugs a wall
            const half = Math.ceil(said.name.length * 5.5);
            this.fx.floatText(Math.round(Phaser.Math.Clamp(p.x, half, W - half)), Math.round(p.y - 30), said.name, said.color, 16);
        };
        uiDelay(this, 500, pulse);
    }

    update(time, delta) {
        const raw = Math.min(delta, 50);
        if (this.paused) return;
        this.run.update(raw);
        this.fx.update(raw);
        const sim = raw * (this.time.paused ? 0 : this.time.timeScale);
        const n = Math.ceil(sim / STEP_MS);
        for (let i = 0; i < n; i++) this.step(sim / n);
        this.impacts.update(sim);
        this.intensity = Math.max(1, this.intensity - (JUICE.intensityDecay * raw) / 1000);
        this.bg.update(raw, this.intensity);
        this.updateFeedback(raw);
        this.updateHud();
        if (this.dying && this.game.loop.time >= this.deathAt) this.gameOver();   // real time: unaffected by slow-mo or frame clamping
    }

    step(dt) {
        const p = this.player;
        this.runlog.tick(dt);
        p.update(dt);
        this.onboarding?.update(dt);
        this.arsenal.update(dt);
        this.enemyCtx.px = p.x;
        this.enemyCtx.py = p.y;
        this.waves.update(dt, this.enemyCtx);
        this.bosses.update(dt);
        this.beams.update(dt, this);
        this.seq.update(dt);
        this.enemyBullets.update(dt);
        this.shots.update(dt);
        const enemies = this.waves.live;
        shotsVsEnemies(this.shots, enemies, (s, e) => this.combat.shotHit(s, e));
        if (!this.dying) {
            bulletsVsPlayer(this.enemyBullets, p, this.collideHooks || (this.collideHooks = { onHit: (b) => this.combat.bulletHit(b), onGraze: (b) => this.combat.graze(b) }));
            playerVsEnemies(p, enemies, (e) => this.combat.ram(e));
        }
        const boss = this.bosses.targets;   // boss hit circles behave like enemies that never die from Combat
        if (boss.length) {
            shotsVsEnemies(this.shots, boss, (s, e) => this.combat.shotHit(s, e));
            if (!this.dying) playerVsEnemies(p, boss, (e) => this.combat.ram(e));
        }
        this.loot.update(dt);
        this.powerups.update(dt);
        this.combo.update(dt);
    }

    updateFeedback(raw) {
        const p = this.player;
        const k = p.keys;
        const moving = p.alive && p.controllable && (k.left.isDown || k.right.isDown || k.up.isDown || k.down.isDown);
        this.audio.thrust(moving ? 1 : 0, raw);
        // low hull warning: slow red pulse + one toast when first crossing the threshold
        const low = p.alive && p.hp / p.maxHp <= JUICE.lowHp;
        if (low) {
            if (!this.wasLow) this.hud.toast('HULL CRITICAL', '#ff6a5c');
            if ((this.lowHpT -= raw) <= 0) { this.lowHpT = JUICE.lowHpPulseMs; this.fx.flash(COLORS.r, 0.14, 220); }
        }
        this.wasLow = low;
    }

    updateHud() {
        const s = this.hudState, p = this.player;
        s.hp = p.hp; s.maxHp = p.maxHp;
        s.score = this.combat.score;
        s.combo = this.combo.mult; s.comboT01 = this.combo.t01;
        s.wave = this.waves.wave; s.waveTimeLeft = this.waves.secondsLeft;
        s.abilities = p.abilityState();
        this.hud.update(s);
    }

    setPaused(on) {
        const now = this.game.loop.time;
        // PauseMenu may also react to ESC and call onResume: ignore a second toggle in the same instant
        if (on === this.paused || now - this.lastPauseToggle < 150) return;
        if (on && (this.dying || this.upgradeScreen)) return;
        this.lastPauseToggle = now;
        this.paused = on;
        if (on) {
            this.audio.stopHum();
            this.frozen = freeze(this);
            this.pauseMenu.show();
        } else {
            this.pauseMenu.hide();
            thaw(this, this.frozen);
            this.frozen = null;
        }
    }

    quit() {
        if (this.leaving) return;
        this.leaving = true;   // also stops a pending final-boss victory() from opening Victory on the way out
        const end = { score: this.combat.score, wave: this.waves.wave, stats: this.combat.stats };
        if (this.runlog.won) {
            // past the final boss (Victory -> CONTINUE), quitting ends a won run: pay it out like Victory's MAIN MENU does
            save.recordRun(Math.floor(end.score), end.wave);
            settleRun(end);
            const tele = this.runlog.done ? null : this.runlog.finish('win', end);
            // first ranked-eligible run ever: ask for the callsign first, like Victory and GameOver do
            if (tele && online() && !tele.assist && tele.score > 0 && !save.callsign) {
                openSubPanel(this, 'MenuCallsign');
                this.scene.get('MenuCallsign').events.once('shutdown', () => { submitRun(tele, save.callsign); this.leaveToMenu(); });
                return;
            }
            if (tele) submitRun(tele, save.callsign);
        } else if (this.runlog.ms > 5000 && !this.runlog.done) submitRun(this.runlog.finish('quit', end));   // abandoned runs are balance data too
        this.leaveToMenu();
    }

    leaveToMenu() {
        thaw(this, this.frozen);
        this.audio.stop();
        wipeTo(this, 'MainMenu');
    }

    startDeath() {
        const p = this.player;
        this.dying = true;
        this.deathAt = this.game.loop.time + JUICE.deathToGameOverMs;
        this.audio.stopHum();
        this.audio.play('player-death', { vol: 0.9 });
        this.fx.hitStop(90);
        this.fx.slowmo(JUICE.deathSlowmo, 1400);
        this.fx.explosion(p.x, p.y, 'l', 'cyan');
        this.fx.shockwave(p.x, p.y, COLORS.w, 2);
        this.fx.debris(p.x, p.y, 14, p.stats.accent);
        this.fx.flash(COLORS.w, 0.5, 220);
        this.fx.shake(3, 450);
        this.bg.pulse(1);
        this.combo.reset();
    }

    gameOver() {
        this.dying = false;
        this.audio.stop();
        wipeTo(this, 'GameOver', { score: this.combat.score, wave: this.waves.wave, stats: { ...this.combat.stats }, biome: this.waves.biome, build: this.arsenal.summary(), tele: this.runlog.finish('death', { score: this.combat.score, wave: this.waves.wave, stats: this.combat.stats }) }, { edge: COLORS.r });
    }

    cleanup() {
        this.input.keyboard.off('keydown-ESC');
        this.audio.destroy();
        this.run.destroy();
        for (const k of ['bosses', 'beams', 'pauseMenu', 'hud', 'fx', 'bg']) this[k]?.destroy();
        this.upgradeScreen?.destroy();
        this.waves.destroy();
        this.enemyBullets.destroy();
        this.shots.destroy();
        this.impacts.destroy();
        this.player.destroy();
        for (const k of ['arsenal', 'loot', 'powerups']) this[k]?.destroy();
        if (import.meta.env.DEV && window.__dbg?.scene === this) delete window.__dbg;
    }
}


/** what to say for a picked card: { toast, name (short, over the ship), color } (exported for tests) */
export function upgradeWords(opt, key = '') {
    if (opt.id === 'heal' || opt.id === 'hull') { const t = opt.id === 'hull' ? 'HULL PLATED' : 'HULL REPAIRED'; return { toast: t, name: t, color: '#b7ff4a' }; }
    if (opt.id === 'thrusters') return { toast: 'THRUSTERS UPGRADED', name: 'THRUSTERS UP', color: '#b7ff4a' };
    if (opt.tag === 'SYNERGY' || opt.id.startsWith('w:')) {
        const t = `${opt.title} ${opt.tag === 'SYNERGY' ? 'SYNERGY' : 'ONLINE'}`;
        return { toast: t, name: t, color: opt.tag === 'SYNERGY' ? '#ffb547' : '#39e7ff' };
    }
    const br = parseBranch(opt.id);
    if (br) return { toast: `${br.def.title}  ${UPGRADES[br.module].title} LV${br.level}`, name: `${br.def.title} LV${br.level}`, color: '#39e7ff' };
    if (UPGRADES[opt.id]) return { toast: `${UPGRADES[opt.id].title} ONLINE${key ? `  [${key}]` : ''}`, name: `${UPGRADES[opt.id].title} ONLINE`, color: '#39e7ff' };
    return null;
}
