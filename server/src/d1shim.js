// A just-enough D1 look-alike over node:sqlite (Node 22.13+), for the local dev server and the tests. Only the calls
// handler.js / summary.js use: prepare(sql).bind(...).run() / .all() / .first(). Numbered parameters (?1, ?2) are native.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

// Applies migrations/*.sql in name order. Each is a list of ALTER TABLE ... ADD COLUMN; a column that already exists
// (fresh databases get it from schema.sql) is skipped, so this is safe to run on every open, like the dev server does.
export function migrate(db) {
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
        const sql = readFileSync(new URL(f, MIGRATIONS), 'utf8').replace(/--.*$/gm, '');
        for (const stmt of sql.split(';').map((x) => x.trim()).filter(Boolean)) {
            try { db.exec(stmt); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
        }
    }
}

export function openDb(file = ':memory:', schema = new URL('../schema.sql', import.meta.url)) {
    const db = new DatabaseSync(file);
    db.exec(readFileSync(schema, 'utf8'));
    migrate(db);   // an older local tmp/server-dev.sqlite gets the 2.2 columns too
    return {
        raw: db,
        prepare(sql) {
            const st = db.prepare(sql);
            const make = (args) => ({
                bind: (...a) => make(a),
                run: async () => { const r = st.run(...args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
                all: async () => ({ results: st.all(...args).map((r) => ({ ...r })), success: true }),
                first: async () => { const r = st.get(...args); return r ? { ...r } : null; }
            });
            return make([]);
        }
    };
}
