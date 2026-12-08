// First-run help for wave 1 (a new player who never moves dies in ~15 s without it). Three parts, all on a player's
// first FIRST_RUNS runs and only in wave 1:
//   card   under the wave-1 banner: how to move and fire, in the words of the input in use (systems/lastInput.js)
//   ship   key hints around the ship that follow it; they go once the player has both moved and fired
//   grace  enemies hold fire until the player moves, at most GRACE_MS after the wave starts (enemyCtx.holdFire, Enemy.js)
// Everything follows the last-used input live: press a pad button and the words change to the pad's.
import { W, DEPTH } from '../../config.js';
import { pxText, centerText } from '../../ui/text.js';
import { save } from '../../systems/Save.js';
import { lastInput, onInputChange } from '../../systems/lastInput.js';
import { wantsOnboarding, helpText, GRACE_MS } from './onboardingWords.js';

const CARD_Y = 212;   // centre of the card: under the wave-1 banner, above the W hint over the ship

export default class Onboarding {
    constructor(scene) {
        this.g = scene;
        this.on = wantsOnboarding(save.lifetime.runs);   // created right before waves.start(1): every run starts at wave 1
        this.moved = false; this.fired = false;
        this.graceLeft = 0;
        if (!this.on) return;
        // the grace start: not on a Daily Run, whose scores share one seeded board with everyone's
        this.grace = !scene.run?.daily;
        if (this.grace) scene.enemyCtx.holdFire = true;   // until the wave starts + the player moves (or GRACE_MS)
        // a fire tap shorter than a frame never shows in isDown: hear it from the press edge too (one handler per action)
        const input = scene.player?.input, prev = input?.handlers?.fire;
        if (input) input.onPress('fire', () => { this.fired = true; prev?.(); });
        const d = DEPTH.HUD - 1;
        this.card = scene.add.container(0, 0).setDepth(d).setAlpha(0);
        this.cardBg = scene.add.rectangle(W / 2, CARD_Y, 260, 60, 0x0b1430, 0.88).setStrokeStyle(1, 0x39e7ff);
        this.cardMove = pxText(scene, 0, 0, '', { size: 16, font: 'TITLE', color: '#f4faff' });
        this.cardFire = pxText(scene, 0, 0, '', { size: 16, font: 'TITLE', color: '#f4faff' });
        this.cardSub = pxText(scene, 0, 0, 'DODGE THE ENEMY SHOTS', { size: 8, color: '#39e7ff' });   // no colour: ENEMY BULLETS can be pink, orange or high-contrast
        this.card.add([this.cardBg, this.cardMove, this.cardFire, this.cardSub]);
        this.hints = {};
        for (const k of ['up', 'down', 'left', 'right', 'above', 'below']) {
            this.hints[k] = pxText(scene, 0, 0, '', { size: k === 'above' || k === 'below' ? 8 : 16, font: k === 'above' || k === 'below' ? undefined : 'TITLE', color: k === 'above' ? '#39e7ff' : '#f4faff' }).setDepth(d).setAlpha(0);
        }
        this.offInput = onInputChange(() => this.words());
        scene.events.once('shutdown', () => this.destroy());
        this.words();
    }

    /** (re)write every text for the input in use */
    words() {
        if (!this.on) return;
        const t = helpText(lastInput());
        if (this.hints) {
            for (const [k, o] of Object.entries(this.hints)) o.setText(t.ship[k] ?? '');
            this.follow(this.g.player);
        }
        if (!this.card) return;
        this.cardMove.setText(`${t.move}  MOVE`);
        this.cardFire.setText(`${t.fire}  FIRE`);
        centerText(this.cardMove, W / 2, CARD_Y - 17);
        centerText(this.cardFire, W / 2, CARD_Y + 1);
        centerText(this.cardSub, W / 2, CARD_Y + 19);
        this.cardBg.setSize(Math.max(220, this.cardMove.width + 32, this.cardFire.width + 32), 60);
        this.cardBg.setPosition(W / 2, CARD_Y);
    }

    /** the wave-1 intro is on screen: show the card under the banner, and the ship hints */
    intro() {
        if (!this.on || !this.card) return;
        this.g.tweens.add({ targets: this.card, alpha: 1, duration: 260 });
        this.g.tweens.add({ targets: Object.values(this.hints).filter((h) => h !== this.hints.above), alpha: 0.95, duration: 260 });
    }

    /** wave 1 spawning starts: the grace clock runs from here */
    start() {
        if (!this.on) return;
        this.graceLeft = GRACE_MS;
    }

    update(dt) {
        if (!this.on) return;
        const g = this.g, p = g.player;
        if (!p) return;
        const k = p.keys;
        if (!this.moved && (k.left.isDown || k.right.isDown || k.up.isDown || k.down.isDown || Math.hypot(p.vx, p.vy) > 30)) this.moved = true;
        if (!this.fired && k.fire.isDown) this.fired = true;
        // grace ends on the first move, or GRACE_MS after the wave started, or as soon as wave 1 is over
        if (!this.grace && this.card && this.moved && !this.cardGoing) { this.cardGoing = true; this.fade([this.card]); }
        if (g.enemyCtx.holdFire && (this.moved || (this.graceLeft > 0 && (this.graceLeft -= dt) <= 0) || g.waves.wave > 1)) this.endGrace();
        // the card goes with the grace; the ship hints once the player has both moved and fired (or wave 1 ends)
        if (this.grace && this.card && !g.enemyCtx.holdFire && !this.cardGoing) {
            this.cardGoing = true;
            this.fade([this.card]);
            if (this.hints && !this.fired) this.aboveIn = g.tweens.add({ targets: this.hints.above, alpha: 0.95, duration: 260, delay: 300 });   // the card said it; now the ship does
        }
        const over = g.waves.wave > 1 || g.dying || !p.alive;   // wave 1 done, or the ship is gone
        if (this.card && over && !this.cardGoing) { this.cardGoing = true; this.fade([this.card]); }
        if (this.hints && ((this.moved && this.fired) || over) && !this.hintsGoing) { this.hintsGoing = true; this.fade(Object.values(this.hints)); }
        if (this.hints && !this.hintsGoing) this.follow(p);
        if (this.cardGoing && this.hintsGoing && !this.card && !this.hints) this.on = false;
    }

    endGrace() { this.g.enemyCtx.holdFire = false; }

    follow(p) {
        if (!p || !this.hints) return;
        const h = this.hints, x = Math.round(p.x), y = Math.round(p.y);
        if (h.left.text) centerText(h.left, x - 40, y);
        if (h.right.text) centerText(h.right, x + 40, y);
        if (h.up.text) centerText(h.up, x, y - 30);
        if (h.down.text) centerText(h.down, x, y + 28);
        centerText(h.above, x, y - (h.up.text ? 50 : 34));
        centerText(h.below, x, y + (h.down.text ? 46 : 30));
    }

    fade(objs) {
        if (this.hints && objs.includes(this.hints.above)) this.aboveIn?.stop();   // don't let a late fade-in fight the fade-out
        this.g.tweens.add({
            targets: objs, alpha: 0, duration: 400,
            onComplete: () => {
                for (const o of objs) o.destroy();
                if (objs[0] === this.card) this.card = null; else this.hints = null;
            }
        });
    }

    destroy() {
        this.offInput?.();
        if (this.g.enemyCtx) this.g.enemyCtx.holdFire = false;
    }
}
