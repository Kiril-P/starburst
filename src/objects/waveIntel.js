// One line about the coming wave for the upgrade screen (its name and tip, or the boss warning): the calm moment to read
// what the mid-fight banners only flash.
import { scriptFor, waveTip } from './waveScripts.js';
import { isMidBossWave, isMainBossWave, isFinalWave } from './waves.js';

export function nextWaveIntel(w) {
    if (isFinalWave(w)) return `NEXT  WAVE ${w}  //  FINAL BOSS`;
    if (isMainBossWave(w)) return `NEXT  WAVE ${w}  //  SECTOR BOSS`;
    if (isMidBossWave(w)) return `NEXT  WAVE ${w}  //  MID-BOSS`;
    const sc = scriptFor(w);
    return sc ? `NEXT  WAVE ${w}  ${sc.name}  //  ${waveTip(w, sc)}` : `NEXT  WAVE ${w}`;
}
