\set ON_ERROR_STOP on
\if :{?expected_database}
\else
  \echo 'expected_database is required'
  SELECT 1/0;
\endif
\if :{?app_role}
\else
  \echo 'app_role is required'
  SELECT 1/0;
\endif
\if :{?apply_acl}
\else
  \set apply_acl 0
\endif
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SELECT current_database() = :'expected_database' AND EXISTS (
  SELECT 1 FROM pg_roles
  WHERE rolname = :'app_role' AND rolcanlogin
    AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)
) AS target_matches \gset
\if :target_matches
\else
  \echo 'unexpected database or application role'
  SELECT 1/0;
\endif
SELECT EXISTS (
  SELECT 1 FROM public.pgmigrations
  WHERE name = '1791340000000_separate_integration_duration'
) AND NOT has_column_privilege(:'app_role', 'public.r05_execution', 'integration_seconds', 'UPDATE')
  AS prerequisites_met \gset
\if :prerequisites_met
\else
  \echo 'unexpected migration history or effective duration UPDATE privilege'
  SELECT 1/0;
\endif
\if :apply_acl
  SELECT format('GRANT SELECT (integration_seconds), INSERT (integration_seconds) ON public.r05_execution TO %I', :'app_role')
  \gexec
\endif
SELECT has_column_privilege(:'app_role', 'public.r05_execution', 'integration_seconds', 'SELECT')
   AND has_column_privilege(:'app_role', 'public.r05_execution', 'integration_seconds', 'INSERT')
   AND NOT has_column_privilege(:'app_role', 'public.r05_execution', 'integration_seconds', 'UPDATE')
   AS duration_acl_matches \gset
\if :duration_acl_matches
  COMMIT;
  \echo 'R05 duration ACL verified'
\else
  \echo 'R05 duration ACL differs'
  SELECT 1/0;
\endif
