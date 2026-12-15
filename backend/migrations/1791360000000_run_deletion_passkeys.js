export const up = (pgm) => pgm.sql(`
SET LOCAL lock_timeout = '3s';
CREATE ROLE sbkb_run_deletion_auth_api NOLOGIN NOINHERIT;
CREATE ROLE sbkb_run_deletion_auth_admin NOLOGIN NOINHERIT;
DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid IN ('sbkb_run_deletion_auth_api'::regrole, 'sbkb_run_deletion_auth_admin'::regrole)
  ) THEN RAISE EXCEPTION 'run_deletion_auth_role_membership_not_allowed'; END IF;
END
$guard$;
CREATE SCHEMA run_deletion_auth AUTHORIZATION sbkb_run_deletion_owner;
SET LOCAL ROLE sbkb_run_deletion_owner;
REVOKE ALL ON SCHEMA run_deletion_auth FROM PUBLIC;

CREATE TABLE run_deletion_auth.issuers (
  id uuid PRIMARY KEY,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['DELETE','LOOKUP','TERMINATE','HISTORY']::text[]),
  stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE run_deletion_auth.keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer_id uuid NOT NULL REFERENCES run_deletion_auth.issuers,
  slot text NOT NULL CHECK (slot IN ('PRIMARY','BACKUP')),
  webauthn_id text NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL CHECK (counter BETWEEN 0 AND 4294967295),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX auth_live_key_slot ON run_deletion_auth.keys(issuer_id, slot) WHERE revoked_at IS NULL;
CREATE TABLE run_deletion_auth.invites (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  issuer_id uuid NOT NULL REFERENCES run_deletion_auth.issuers,
  slot text NOT NULL CHECK (slot IN ('PRIMARY','BACKUP')),
  generation uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE TABLE run_deletion_auth.tabs (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  revoked_at timestamptz
);
CREATE TABLE run_deletion_auth.challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tab text NOT NULL REFERENCES run_deletion_auth.tabs,
  issuer_id uuid NOT NULL REFERENCES run_deletion_auth.issuers,
  generation uuid NOT NULL,
  challenge text NOT NULL UNIQUE,
  invite text REFERENCES run_deletion_auth.invites,
  scope text NOT NULL CHECK (scope IN ('ENROLL','DELETE','LOOKUP','TERMINATE','HISTORY')),
  target uuid,
  selection jsonb NOT NULL CHECK (jsonb_typeof(selection) = 'object'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK ((scope = 'ENROLL') = (invite IS NOT NULL)),
  CHECK ((scope IN ('ENROLL','HISTORY')) = (target IS NULL))
);
CREATE TABLE run_deletion_auth.bindings (
  id uuid PRIMARY KEY,
  approval_id uuid UNIQUE REFERENCES run_deletion.approvals,
  issue_challenge uuid NOT NULL UNIQUE REFERENCES run_deletion_auth.challenges,
  key_id uuid NOT NULL REFERENCES run_deletion_auth.keys,
  grant_digest text UNIQUE CHECK (grant_digest ~ '^[0-9a-f]{64}$'),
  grant_expires_at timestamptz,
  CHECK ((grant_digest IS NULL) = (grant_expires_at IS NULL))
);
CREATE TABLE run_deletion_auth.audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp timestamptz NOT NULL DEFAULT clock_timestamp(),
  issuer_id uuid REFERENCES run_deletion_auth.issuers,
  target uuid,
  action text NOT NULL CHECK (action IN ('PROVISION','INVITE','STOP','REVOKE_KEY','ENROLL','AUTHENTICATE','EXCHANGE','LOGOUT','HISTORY','LOOKUP','TERMINATE')),
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS','DENIED')),
  admin_role name
);
CREATE INDEX auth_challenges_tab ON run_deletion_auth.challenges(tab);
CREATE INDEX auth_challenges_issuer ON run_deletion_auth.challenges(issuer_id);
CREATE INDEX auth_bindings_key ON run_deletion_auth.bindings(key_id);

CREATE FUNCTION run_deletion_auth.check_generation(expected uuid, require_enabled boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
  SELECT run_deletion.control_generation(expected, require_enabled);
$f$;

CREATE FUNCTION run_deletion_auth.revoke_tab(revoked_tab text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
BEGIN
  INSERT INTO run_deletion_auth.tabs(digest, revoked_at) VALUES(revoked_tab, clock_timestamp())
    ON CONFLICT (digest) DO UPDATE SET revoked_at = coalesce(tabs.revoked_at, EXCLUDED.revoked_at);
  UPDATE run_deletion.approvals a SET revoked_at = clock_timestamp()
    FROM run_deletion_auth.bindings b JOIN run_deletion_auth.challenges c ON c.id = b.issue_challenge
    WHERE a.id = b.approval_id AND c.tab = revoked_tab AND a.revoked_at IS NULL;
  INSERT INTO run_deletion_auth.audit(action,outcome) VALUES('LOGOUT','SUCCESS');
END;
$f$;

CREATE FUNCTION run_deletion_auth.provision(issuer uuid, allowed text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
BEGIN
  INSERT INTO run_deletion_auth.issuers(id, scopes) VALUES(issuer, allowed);
  INSERT INTO run_deletion_auth.audit(issuer_id,action,outcome,admin_role)
    VALUES(issuer,'PROVISION','SUCCESS',session_user);
END;
$f$;

CREATE FUNCTION run_deletion_auth.invite(issuer uuid, key_slot text, secret_digest text, expected uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
BEGIN
  PERFORM run_deletion.control_generation(expected, false);
  PERFORM 1 FROM run_deletion_auth.issuers WHERE id = issuer AND stopped_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_delete_auth_denied'; END IF;
  UPDATE run_deletion_auth.invites SET consumed_at = clock_timestamp()
    WHERE issuer_id = issuer AND slot = key_slot AND consumed_at IS NULL;
  INSERT INTO run_deletion_auth.invites(digest, issuer_id, slot, generation, expires_at)
    VALUES(secret_digest, issuer, key_slot, expected, clock_timestamp() + interval '10 minutes');
  INSERT INTO run_deletion_auth.audit(issuer_id,action,outcome,admin_role)
    VALUES(issuer,'INVITE','SUCCESS',session_user);
END;
$f$;

CREATE FUNCTION run_deletion_auth.disable(issuer uuid, key_ref uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
BEGIN
  PERFORM 1 FROM run_deletion_auth.issuers WHERE id = issuer FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_delete_auth_denied'; END IF;
  IF key_ref IS NULL THEN
    UPDATE run_deletion_auth.issuers SET stopped_at = coalesce(stopped_at, clock_timestamp()) WHERE id = issuer;
  ELSE
    UPDATE run_deletion_auth.keys SET revoked_at = coalesce(revoked_at, clock_timestamp())
      WHERE issuer_id = issuer AND id = key_ref;
    IF NOT FOUND THEN RAISE EXCEPTION 'run_delete_auth_denied'; END IF;
  END IF;
  UPDATE run_deletion_auth.invites i SET consumed_at = clock_timestamp()
    WHERE i.issuer_id = issuer AND i.consumed_at IS NULL
      AND (key_ref IS NULL OR i.slot = (SELECT k.slot FROM run_deletion_auth.keys k WHERE k.id = key_ref));
  UPDATE run_deletion.approvals a SET revoked_at = clock_timestamp()
    FROM run_deletion_auth.bindings b JOIN run_deletion_auth.challenges c ON c.id = b.issue_challenge
    WHERE a.id = b.approval_id AND c.issuer_id = issuer AND a.revoked_at IS NULL
      AND (key_ref IS NULL OR b.key_id = key_ref);
  INSERT INTO run_deletion_auth.audit(issuer_id,action,outcome,admin_role)
    VALUES(issuer,CASE WHEN key_ref IS NULL THEN 'STOP' ELSE 'REVOKE_KEY' END,'SUCCESS',session_user);
END;
$f$;

REVOKE ALL ON ALL TABLES IN SCHEMA run_deletion_auth FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA run_deletion_auth FROM PUBLIC;
GRANT USAGE ON SCHEMA run_deletion_auth TO sbkb_run_deletion_auth_api, sbkb_run_deletion_auth_admin;
GRANT SELECT ON run_deletion_auth.issuers, run_deletion_auth.keys, run_deletion_auth.invites,
  run_deletion_auth.tabs, run_deletion_auth.challenges, run_deletion_auth.bindings TO sbkb_run_deletion_auth_api;
-- PostgreSQL requires UPDATE privilege for SELECT FOR UPDATE. These account identifiers are never changed.
GRANT UPDATE(id) ON run_deletion_auth.issuers TO sbkb_run_deletion_auth_api;
GRANT UPDATE(counter), INSERT ON run_deletion_auth.keys TO sbkb_run_deletion_auth_api;
GRANT UPDATE(consumed_at) ON run_deletion_auth.invites, run_deletion_auth.challenges TO sbkb_run_deletion_auth_api;
GRANT INSERT(digest), UPDATE(digest) ON run_deletion_auth.tabs TO sbkb_run_deletion_auth_api;
GRANT INSERT ON run_deletion_auth.challenges, run_deletion_auth.bindings, run_deletion_auth.audit TO sbkb_run_deletion_auth_api;
GRANT UPDATE(grant_digest, grant_expires_at) ON run_deletion_auth.bindings TO sbkb_run_deletion_auth_api;
GRANT EXECUTE ON FUNCTION run_deletion_auth.check_generation(uuid,boolean), run_deletion_auth.revoke_tab(text)
  TO sbkb_run_deletion_auth_api;
GRANT EXECUTE ON FUNCTION run_deletion_auth.provision(uuid,text[]),run_deletion_auth.invite(uuid,text,text,uuid),
  run_deletion_auth.disable(uuid,uuid) TO sbkb_run_deletion_auth_admin;
GRANT SELECT ON run_deletion_auth.issuers, run_deletion_auth.audit TO sbkb_run_deletion_auth_admin;
GRANT SELECT(id,issuer_id,slot,revoked_at,created_at) ON run_deletion_auth.keys TO sbkb_run_deletion_auth_admin;

-- Definer functions and regular objects must have only the explicit grants above.
DO $acl$
BEGIN
 IF EXISTS (
   SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
     LATERAL aclexplode(coalesce(c.relacl, acldefault('r',c.relowner))) a
   WHERE n.nspname='run_deletion_auth' AND a.grantee NOT IN(c.relowner,'sbkb_run_deletion_auth_api'::regrole,'sbkb_run_deletion_auth_admin'::regrole)
 ) OR EXISTS (
   SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace,
     LATERAL aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
   WHERE n.nspname='run_deletion_auth' AND a.grantee <> p.proowner AND NOT (
     (p.proname IN ('check_generation','revoke_tab') AND a.grantee='sbkb_run_deletion_auth_api'::regrole AND NOT a.is_grantable)
     OR (p.proname IN ('provision','invite','disable') AND a.grantee='sbkb_run_deletion_auth_admin'::regrole AND NOT a.is_grantable)
   )
 ) THEN RAISE EXCEPTION 'unexpected_run_deletion_auth_acl'; END IF;
END
$acl$;
RESET ROLE;
`);

export const down = () => {
  throw new Error("Preserve passkeys, issuer revocations, authorization audits and receipts. Roll forward.");
};
