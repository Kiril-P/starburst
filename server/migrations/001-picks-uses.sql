-- 2.2.0: upgrade picks + defensive-module use per run. Apply once to an existing database:
--   cd server && npx wrangler d1 execute starburst --remote --file=migrations/001-picks-uses.sql
-- (schema.sql already has these columns for fresh databases.)
ALTER TABLE runs ADD COLUMN picks TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN uses TEXT NOT NULL DEFAULT '{}';
