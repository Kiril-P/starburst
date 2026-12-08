// npm run build:online: the itch build, with the online API (world boards + anonymous run stats, docs/PRIVACY.md).
// A node script rather than `VITE_API_URL=... vite build`, which only works in a POSIX shell (npm runs scripts in
// cmd.exe on Windows). An already-set VITE_API_URL wins, so a staging API can still be used.
import { build } from 'vite';

process.env.VITE_API_URL ||= 'https://starburst-api.kirilp.workers.dev';
console.log(`build:online -> ${process.env.VITE_API_URL}`);
await build();
