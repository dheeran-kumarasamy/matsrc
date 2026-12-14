-- Least-privilege PostgreSQL setup for Matsrc application runtime (`DATABASE_URL`).
-- Run ONCE as database owner / migration user (`DIRECT_URL`), replacing `'REPLACE_WITH_STRONG_PASSWORD'`.
-- After running:
--   - Set `DATABASE_URL` in Vercel (web, admin, supplier, api) to `matsrc_runtime`.
--   - Keep `DIRECT_URL` ONLY for CI / `prisma migrate deploy` as the owner/migration role.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matsrc_runtime') THEN
    CREATE ROLE matsrc_runtime LOGIN PASSWORD 'REPLACE_WITH_STRONG_PASSWORD';
  END IF;
END $$;

-- Allow connecting & resolving objects in public, WITHOUT schema CREATE / DDL rights.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM matsrc_runtime;
GRANT USAGE ON SCHEMA public TO matsrc_runtime;

-- Grant read/write DML only on all existing and future tables & sequences.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO matsrc_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO matsrc_runtime;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO matsrc_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO matsrc_runtime;

-- Append-only enforcement: runtime user may INSERT and SELECT audit entries, never mutate/delete them.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog" FROM matsrc_runtime;

