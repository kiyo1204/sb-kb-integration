export const up = (pgm) => pgm.sql(`
CREATE SCHEMA researcher_access;
REVOKE ALL ON SCHEMA researcher_access FROM PUBLIC;

CREATE TABLE researcher_access.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('OWNER', 'RESEARCHER')),
  display_name text NOT NULL UNIQUE CHECK (char_length(display_name) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz,
  credential_generation integer NOT NULL DEFAULT 0 CHECK (credential_generation >= 0),
  credential_hash text UNIQUE CHECK (credential_hash ~ '^[0-9a-f]{64}$'),
  CHECK (status = 'ACTIVE' OR credential_hash IS NULL),
  CHECK ((role = 'OWNER') = (id = '00000000-0000-4000-8000-000000000001')),
  CHECK (role <> 'OWNER' OR (status = 'ACTIVE' AND credential_hash IS NULL AND credential_generation = 0))
);
INSERT INTO researcher_access.accounts(id,role,display_name)
  VALUES ('00000000-0000-4000-8000-000000000001','OWNER','主管理者');

CREATE TABLE researcher_access.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  researcher_id uuid NOT NULL REFERENCES researcher_access.accounts(id),
  generation integer NOT NULL CHECK (generation >= 0),
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  CHECK (researcher_id <> '00000000-0000-4000-8000-000000000001'),
  CHECK (consumed_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX one_pending_researcher_invitation ON researcher_access.invitations(researcher_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE researcher_access.audit (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL REFERENCES researcher_access.accounts(id),
  target_id uuid,
  action text NOT NULL CHECK (action IN ('CREATE','SUSPEND','RESUME','INVITE','REISSUE','CANCEL','ENROLL','REQUEST')),
  resource text,
  method text CHECK (method IN ('GET','HEAD','POST','PATCH','PUT','DELETE'))
);
REVOKE ALL ON ALL TABLES IN SCHEMA researcher_access FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA researcher_access FROM PUBLIC;
`);

export const down = (pgm) => pgm.sql(`
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM researcher_access.accounts WHERE role='RESEARCHER')
     OR EXISTS (SELECT 1 FROM researcher_access.audit) THEN
    RAISE EXCEPTION 'researcher_access_has_records';
  END IF;
END
$guard$;
DROP TABLE researcher_access.audit;
DROP TABLE researcher_access.invitations;
DROP TABLE researcher_access.accounts;
DROP SCHEMA researcher_access;
`);
