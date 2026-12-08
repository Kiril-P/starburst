// npm run build:online: the itch build, with the online API (world boards + anonymous run stats, docs/PRIVACY.md).
// A node script rather than `VITE_API_URL=... vite build`, which only works in a POSIX shell (npm runs scripts in
// cmd.exe on Windows). It always builds against the production API: a VITE_API_URL left exported from local or staging
// testing is ignored. Another API only with an explicit `--api https://...` (npm run build:online -- --api URL).
import { build } from 'vite';

const PROD = 'https://starburst-api.kirilp.workers.dev';
const a = process.argv.slice(2);
const i = a.indexOf('--api');
const api = i >= 0 ? a[i + 1] : PROD;
const rest = a.filter((x, j) => j !== i && j !== i + 1 || i < 0);
if (i >= 0 && !/^https:\/\//.test(api || '')) { console.error('--api needs an https:// URL'); process.exit(2); }
if (i < 0 ? a.length : rest.length) { console.error(`build:online takes only --api URL (got: ${(i < 0 ? a : rest).join(' ')})`); process.exit(2); }
if (process.env.VITE_API_URL && process.env.VITE_API_URL !== api) console.log(`build:online: ignoring VITE_API_URL=${process.env.VITE_API_URL}`);
process.env.VITE_API_URL = api;
console.log(`build:online -> ${api}`);
await build();
