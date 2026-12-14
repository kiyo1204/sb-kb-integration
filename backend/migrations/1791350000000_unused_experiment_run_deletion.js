// Phase 1 installs the storage and transaction boundary. No existing role is
// made a member of a capability role and the control row starts disabled.
const owner = "sbkb_run_deletion_owner";
const roles = {
  issue: "sbkb_run_deletion_issuer",
  remove: "sbkb_run_deletion_operator",
  lookup: "sbkb_run_deletion_reader",
  terminate: "sbkb_run_deletion_terminator",
};
const schema = "run_deletion";
const callers = [roles.remove, roles.lookup, roles.terminate];

const functions = [
  ["candidate(uuid)", []],
  ["control_generation(uuid,boolean)", []],
  ["lock_target(uuid)", []],
  ["authorized(uuid,uuid,text,text,text)", []],
  ["require_candidate(uuid,text,text,timestamptz)", []],
  ["guard_delete()", []],
  ["guard_audit()", []],
  ["guard_create()", []],
  ["request_approval(uuid,uuid,text,text)", callers],
  ["approve(uuid,uuid,uuid)", [roles.issue]],
  ["revoke_approval(uuid,uuid)", [roles.issue]],
  ["approval_history(uuid,timestamptz)", [roles.issue]],
  ["exchange(uuid,uuid,text,text)", callers],
  ["preview(uuid,uuid,text,text)", [roles.remove]],
  [
    "reserve(uuid,uuid,uuid,text,text,uuid,text,text,text,timestamptz)",
    [roles.remove],
  ],
  [
    "confirm(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,timestamptz)",
    [roles.remove],
  ],
  ["lookup(uuid,uuid,text,text)", [roles.lookup]],
  ["terminate(uuid,uuid,text,text,uuid,uuid,uuid)", [roles.terminate]],
];

export const up = (pgm) =>
  pgm.sql(`
SET LOCAL lock_timeout = '3s';
${[owner, ...Object.values(roles)].map((role) => `CREATE ROLE ${role} NOLOGIN NOINHERIT;`).join("\n")}

-- PostgreSQL automatically grants newly created roles back to a non-superuser
-- role creator. Do not install a capability with implicit membership.
DO $role_guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_auth_members WHERE roleid IN (
      ${[owner, ...Object.values(roles)].map((role) => `'${role}'::regrole`).join(", ")}
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'run_deletion_role_membership_not_allowed';
  END IF;
END
$role_guard$;

CREATE SCHEMA ${schema} AUTHORIZATION ${owner};
REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;
GRANT USAGE ON SCHEMA ${schema} TO ${Object.values(roles).join(", ")};

CREATE TABLE run_deletion.control (
  singleton boolean PRIMARY KEY CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  generation uuid,
  CHECK (NOT enabled OR generation IS NOT NULL)
);
INSERT INTO run_deletion.control(singleton) VALUES (true);

CREATE TABLE run_deletion.approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  generation uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('DELETE', 'LOOKUP', 'TERMINATE')),
  tab_digest text NOT NULL CHECK (tab_digest ~ '^[0-9a-f]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issuer_id uuid,
  approved_at timestamptz,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  CHECK ((issuer_id IS NULL) = (approved_at IS NULL)),
  CHECK (redeemed_at IS NULL OR approved_at IS NOT NULL)
);
CREATE INDEX run_deletion_approval_time_idx ON run_deletion.approvals (approved_at DESC);

CREATE TABLE run_deletion.grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_id uuid NOT NULL UNIQUE REFERENCES run_deletion.approvals ON DELETE RESTRICT,
  credential_digest text NOT NULL UNIQUE CHECK (credential_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);

-- Run IDs remain addressable after deletion. Do not point a destructive FK at
-- the run, or store the typed name, raw credential, or confirmation proof.
CREATE TABLE run_deletion.attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  run_id uuid NOT NULL,
  generation uuid NOT NULL,
  grant_id uuid NOT NULL UNIQUE REFERENCES run_deletion.grants ON DELETE RESTRICT,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (reason IN ('created_by_mistake', 'no_longer_needed')),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'CONFIRMED', 'TERMINATED')),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  terminated_at timestamptz,
  terminated_by uuid REFERENCES run_deletion.grants ON DELETE RESTRICT,
  CHECK ((state = 'TERMINATED') = (terminated_at IS NOT NULL)),
  CHECK ((state = 'TERMINATED') = (terminated_by IS NOT NULL))
);
CREATE UNIQUE INDEX run_deletion_open_attempt_idx ON run_deletion.attempts(run_id)
  WHERE state IN ('PENDING', 'CONFIRMED');
CREATE INDEX run_deletion_attempt_history_idx ON run_deletion.attempts(run_id, received_at DESC);

-- The permanent create_key produces the same denial even after application
-- restart. The receipt and audit ID are cross-checked independently at lookup.
CREATE TABLE run_deletion.receipts (
  attempt_id uuid PRIMARY KEY REFERENCES run_deletion.attempts ON DELETE RESTRICT,
  run_id uuid NOT NULL UNIQUE,
  create_key uuid NOT NULL UNIQUE,
  audit_id uuid NOT NULL UNIQUE,
  deletion_tx bigint NOT NULL DEFAULT txid_current(),
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER run_deletion_receipt_immutable BEFORE UPDATE OR DELETE ON run_deletion.receipts
  FOR EACH ROW EXECUTE FUNCTION public.experiment_immutable();
CREATE TRIGGER run_deletion_no_truncate BEFORE TRUNCATE ON run_deletion.receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.experiment_immutable();

ALTER TABLE public.experiment_run_audit DROP CONSTRAINT experiment_run_audit_action_check;
ALTER TABLE public.experiment_run_audit ADD CONSTRAINT experiment_run_audit_action_check
  CHECK (action IN ('CREATE','READ','LIST','MATERIALS','HIDE','RESTORE','DELETE'));
ALTER TABLE public.experiment_run_audit DROP CONSTRAINT experiment_run_audit_reason_code_check;
ALTER TABLE public.experiment_run_audit ADD CONSTRAINT experiment_run_audit_reason_code_check
  CHECK (reason_code IN ('ok','not_found','run_invalid_request','run_material_unavailable',
    'run_sensitive_text','run_request_conflict','run_storage_unavailable','safety_budget_exceeded',
    'safety_lookup_unavailable','research_data_inconsistent','research_unavailable',
    'run_visibility_ineligible','run_visibility_conflict','run_creation_key_retired',
    'run_delete_created_by_mistake','run_delete_no_longer_needed'));
CREATE INDEX experiment_run_success_audit_idx ON public.experiment_run_audit(target_id, action)
  WHERE outcome = 'SUCCESS';
CREATE UNIQUE INDEX experiment_run_delete_success_idx ON public.experiment_run_audit(target_id)
  WHERE outcome = 'SUCCESS' AND action = 'DELETE';
CREATE INDEX experiment_run_delete_access_audit_idx ON public.experiment_access_audit(run_id)
  WHERE outcome = 'SUCCESS' AND action <> 'VIEW';
CREATE INDEX experiment_run_delete_access_operation_idx ON public.experiment_access_operations(run_id);
CREATE INDEX experiment_run_delete_withdrawal_audit_idx ON public.experiment_session_withdrawal_audit(run_id)
  WHERE outcome = 'SUCCESS';

CREATE FUNCTION run_deletion.candidate(target uuid) RETURNS jsonb
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $body$
  SELECT jsonb_build_object(
    'id', r.id, 'name', x.name, 'runKind', x.run_kind,
    'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'deadlineMode', x.integration_deadline_mode, 'integrationSeconds', v.integration_seconds,
    'materialVersionId', r.material_version_id, 'catalogVersionId', x.catalog_version_id,
    'materialTitle', v.title, 'materialVersion', m.version_number,
    'kitId', k.id, 'goalMapId', g.id,
    'blocker', CASE
      WHEN r.state <> 'PREPARING' OR r.started_at IS NOT NULL OR r.ended_at IS NOT NULL
        THEN 'run_delete_started'
      WHEN EXISTS (SELECT 1 FROM public.experiment_run_sessions p WHERE p.run_id = r.id)
        THEN 'run_delete_has_registration'
      WHEN EXISTS (SELECT 1 FROM public.experiment_run_visibility a WHERE a.run_id = r.id)
        OR EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.outcome = 'SUCCESS' AND a.action IN ('HIDE', 'RESTORE'))
        THEN 'run_delete_has_visibility'
      WHEN m.state IS DISTINCT FROM 'PUBLISHED'
        OR m.foundation_version_id IS DISTINCT FROM r.material_version_id
        OR v.id IS NULL OR k.id IS NULL OR g.type IS DISTINCT FROM 'GOAL'
        OR x.run_kind NOT IN ('normal', 'rehearsal')
        OR x.integration_deadline_mode NOT IN ('timed', 'manual_only')
        OR (x.integration_deadline_mode = 'timed' AND coalesce(v.integration_seconds, 0) <= 0)
        OR r.request_hash !~ '^[0-9a-f]{64}$'
        OR (SELECT count(*) FROM public.experiment_run_audit a
          WHERE a.target_id = r.id AND a.outcome = 'SUCCESS' AND a.action = 'CREATE') <> 1
        OR NOT EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.action = 'CREATE' AND a.outcome = 'SUCCESS' AND a.http_status = 201 AND a.reason_code = 'ok')
        OR EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.outcome = 'SUCCESS' AND a.action = 'DELETE')
        OR EXISTS (SELECT 1 FROM public.experiment_start_receipts a WHERE a.run_id = r.id)
        OR EXISTS (SELECT 1 FROM public.experiment_end_receipts a WHERE a.run_id = r.id)
        OR EXISTS (SELECT 1 FROM public.experiment_start_audit a WHERE a.run_id = r.id AND a.outcome = 'SUCCESS')
        OR EXISTS (SELECT 1 FROM public.experiment_end_audit a WHERE a.run_id = r.id AND a.outcome = 'SUCCESS')
        OR EXISTS (SELECT 1 FROM public.experiment_access_operations a WHERE a.run_id = r.id)
        OR EXISTS (SELECT 1 FROM public.experiment_access_audit a WHERE a.run_id = r.id
          AND a.outcome = 'SUCCESS' AND a.action <> 'VIEW')
        OR EXISTS (SELECT 1 FROM public.experiment_session_withdrawal_audit a
          WHERE a.run_id = r.id AND a.outcome = 'SUCCESS')
        THEN 'run_delete_records_protected'
      END
  )
  FROM public.experiment_runs r
  JOIN public.experiment_run_catalog x ON x.run_id = r.id
  LEFT JOIN public.material_catalog_versions m ON m.id = x.catalog_version_id
  LEFT JOIN public.experiment_material_versions v ON v.id = r.material_version_id
  LEFT JOIN public.kit_definitions k ON k.id = v.kit_id
  LEFT JOIN public.maps g ON g.id = k.goal_map_id
  WHERE r.id = target;
$body$;

CREATE FUNCTION run_deletion.control_generation(expected uuid, write_enabled boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE settings run_deletion.control%ROWTYPE;
BEGIN
  SELECT * INTO STRICT settings FROM run_deletion.control WHERE singleton FOR SHARE;
  IF write_enabled AND NOT settings.enabled THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_disabled';
  END IF;
  IF expected IS NULL OR settings.generation IS DISTINCT FROM expected THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable';
  END IF;
END
$body$;

CREATE FUNCTION run_deletion.lock_target(target uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE creation_key uuid;
BEGIN
  IF target IS NULL OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('run-deletion:' || target::text, 0));
  SELECT request_key INTO creation_key FROM public.experiment_runs WHERE id = target;
  IF FOUND THEN
    -- Same order as creation, then the same row used by lifecycle/registration.
    PERFORM pg_advisory_xact_lock(hashtextextended('foundation:experiment_runs:' || creation_key::text, 0));
    SELECT request_key INTO creation_key FROM public.experiment_runs WHERE id = target FOR UPDATE;
  END IF;
  RETURN creation_key;
END
$body$;

CREATE FUNCTION run_deletion.authorized(expected uuid, target uuid, credential text, tab text, scope text)
RETURNS run_deletion.grants
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE approval run_deletion.approvals%ROWTYPE;
DECLARE qualification run_deletion.grants%ROWTYPE;
BEGIN
  PERFORM run_deletion.control_generation(expected, scope = 'DELETE');
  SELECT a.* INTO approval FROM run_deletion.approvals a
    JOIN run_deletion.grants q ON q.approval_id = a.id
    WHERE q.credential_digest = credential AND a.tab_digest = tab
      AND a.run_id = target AND a.purpose = scope AND a.generation = expected
    FOR UPDATE OF a;
  IF NOT FOUND OR approval.revoked_at IS NOT NULL OR approval.redeemed_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_permission_required';
  END IF;
  SELECT * INTO STRICT qualification FROM run_deletion.grants WHERE approval_id = approval.id;
  IF qualification.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_permission_required';
  END IF;
  RETURN qualification;
END
$body$;

CREATE FUNCTION run_deletion.require_candidate(target uuid, fingerprint text, entered_name text, expires timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE facts jsonb;
BEGIN
  facts := run_deletion.candidate(target);
  IF facts IS NULL THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'not_found'; END IF;
  IF facts->>'blocker' IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = facts->>'blocker';
  END IF;
  IF expires IS NULL OR expires <= clock_timestamp()
    OR fingerprint IS DISTINCT FROM encode(sha256(convert_to(facts::text, 'UTF8')), 'hex')
    OR convert_to(entered_name, 'UTF8') IS DISTINCT FROM convert_to(facts->>'name', 'UTF8') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale';
  END IF;
END
$body$;

CREATE FUNCTION run_deletion.guard_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE target uuid;
BEGIN
  IF current_user <> '${owner}' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'experiment_record_immutable';
  END IF;
  IF TG_RELID = 'public.experiment_runs'::regclass THEN target := OLD.id;
  ELSE target := OLD.run_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM run_deletion.receipts r
    WHERE r.run_id = target AND r.deletion_tx = txid_current()) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'experiment_record_immutable';
  END IF;
  RETURN OLD;
END
$body$;

CREATE FUNCTION run_deletion.guard_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  IF current_user <> '${owner}' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'experiment_record_immutable';
  END IF;
  IF NEW.outcome <> 'SUCCESS' OR NEW.http_status <> 200 OR NOT EXISTS (
    SELECT 1 FROM run_deletion.receipts r JOIN run_deletion.attempts a ON a.id = r.attempt_id
    WHERE r.run_id = NEW.target_id AND r.audit_id = NEW.id AND r.deletion_tx = txid_current()
      AND NEW.reason_code = 'run_delete_' || a.reason
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable';
  END IF;
  RETURN NEW;
END
$body$;

CREATE FUNCTION run_deletion.guard_create() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  -- A stale transaction snapshot must not miss a tombstone committed while waiting.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_create_requires_read_committed';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('foundation:experiment_runs:' || NEW.request_key::text, 0));
  IF EXISTS (SELECT 1 FROM run_deletion.receipts WHERE create_key = NEW.request_key OR run_id = NEW.id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_creation_key_retired';
  END IF;
  RETURN NEW;
END
$body$;

DROP TRIGGER experiment_run_immutable ON public.experiment_runs;
CREATE TRIGGER experiment_run_immutable BEFORE UPDATE ON public.experiment_runs
  FOR EACH ROW EXECUTE FUNCTION public.experiment_run_transition();
CREATE TRIGGER experiment_run_delete_guard BEFORE DELETE ON public.experiment_runs
  FOR EACH ROW EXECUTE FUNCTION run_deletion.guard_delete();
DROP TRIGGER experiment_run_catalog_immutable ON public.experiment_run_catalog;
CREATE TRIGGER experiment_run_catalog_immutable BEFORE UPDATE ON public.experiment_run_catalog
  FOR EACH ROW EXECUTE FUNCTION public.experiment_immutable();
CREATE TRIGGER experiment_run_catalog_delete_guard BEFORE DELETE ON public.experiment_run_catalog
  FOR EACH ROW EXECUTE FUNCTION run_deletion.guard_delete();
CREATE TRIGGER experiment_run_retired_creation BEFORE INSERT ON public.experiment_runs
  FOR EACH ROW EXECUTE FUNCTION run_deletion.guard_create();
CREATE TRIGGER experiment_run_delete_audit_guard BEFORE INSERT ON public.experiment_run_audit
  FOR EACH ROW WHEN (NEW.action = 'DELETE') EXECUTE FUNCTION run_deletion.guard_audit();

CREATE FUNCTION run_deletion.request_approval(expected uuid, target uuid, scope text, tab text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE approval_ref uuid;
BEGIN
  PERFORM run_deletion.control_generation(expected, scope = 'DELETE');
  INSERT INTO run_deletion.approvals(run_id, generation, purpose, tab_digest)
    VALUES(target, expected, scope, tab) RETURNING id INTO approval_ref;
  RETURN approval_ref;
END
$body$;

-- Only the future independent issuer can call this function. The approval is
-- attached to the original request, so neither a target nor a purpose can be substituted.
CREATE FUNCTION run_deletion.approve(expected uuid, approval_ref uuid, issuer uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE requested_scope text;
BEGIN
  SELECT purpose INTO requested_scope FROM run_deletion.approvals WHERE id = approval_ref;
  PERFORM run_deletion.control_generation(expected, requested_scope = 'DELETE');
  UPDATE run_deletion.approvals SET approved_at = clock_timestamp(), issuer_id = issuer
    WHERE id = approval_ref AND generation = expected AND issuer IS NOT NULL
      AND requested_at + interval '10 minutes' > clock_timestamp()
      AND approved_at IS NULL AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_permission_required'; END IF;
END
$body$;

CREATE FUNCTION run_deletion.revoke_approval(expected uuid, approval_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  PERFORM run_deletion.control_generation(expected, false);
  UPDATE run_deletion.approvals SET revoked_at = clock_timestamp()
    WHERE id = approval_ref AND generation = expected AND revoked_at IS NULL;
END
$body$;

CREATE FUNCTION run_deletion.approval_history(expected uuid, since timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  PERFORM run_deletion.control_generation(expected, false);
  RETURN (
    SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.approved_at DESC, a.id), '[]'::jsonb)
    FROM (SELECT id, run_id, purpose, approved_at, issuer_id, redeemed_at, revoked_at
      FROM run_deletion.approvals WHERE approved_at >= since
      ORDER BY approved_at DESC, id LIMIT 100) a
  );
END
$body$;

CREATE FUNCTION run_deletion.exchange(expected uuid, approval_ref uuid, tab text, credential text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE approval run_deletion.approvals%ROWTYPE;
DECLARE exchange_time timestamptz;
DECLARE grant_expiry timestamptz;
BEGIN
  SELECT * INTO approval FROM run_deletion.approvals WHERE id = approval_ref;
  PERFORM run_deletion.control_generation(expected, approval.purpose = 'DELETE');
  SELECT * INTO approval FROM run_deletion.approvals
    WHERE id = approval_ref AND generation = expected AND tab_digest = tab FOR UPDATE;
  exchange_time := clock_timestamp();
  IF NOT FOUND OR approval.approved_at IS NULL OR approval.revoked_at IS NOT NULL
    OR approval.redeemed_at IS NOT NULL OR approval.approved_at + interval '10 minutes' <= exchange_time THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_permission_required';
  END IF;
  grant_expiry := exchange_time + CASE WHEN approval.purpose = 'LOOKUP'
    THEN interval '30 minutes' ELSE interval '5 minutes' END;
  UPDATE run_deletion.approvals SET redeemed_at = exchange_time WHERE id = approval_ref;
  INSERT INTO run_deletion.grants(approval_id, credential_digest, expires_at)
    VALUES(approval_ref, credential, grant_expiry);
  RETURN grant_expiry;
END
$body$;

CREATE FUNCTION run_deletion.preview(expected uuid, target uuid, credential text, tab text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE facts jsonb;
BEGIN
  PERFORM run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'DELETE');
  IF EXISTS (SELECT 1 FROM run_deletion.attempts WHERE run_id = target
      AND (state = 'CONFIRMED' OR (state = 'PENDING' AND grant_id <> qualification.id))) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending';
  END IF;
  facts := run_deletion.candidate(target);
  IF facts IS NULL THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'not_found'; END IF;
  IF facts->>'blocker' IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = facts->>'blocker';
  END IF;
  RETURN jsonb_build_object(
    'target', facts - 'blocker', 'issuanceId', qualification.approval_id,
    'fingerprint', encode(sha256(convert_to(facts::text, 'UTF8')), 'hex'),
    'expiresAt', least(qualification.expires_at, clock_timestamp() + interval '5 minutes')
  );
END
$body$;

CREATE FUNCTION run_deletion.reserve(expected uuid, target uuid, operation uuid, credential text, tab text,
  issuance uuid, proof_fingerprint text, entered_name text, deletion_reason text, expires timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE attempt run_deletion.attempts%ROWTYPE;
BEGIN
  PERFORM run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'DELETE');
  IF issuance IS DISTINCT FROM qualification.approval_id OR expires > qualification.expires_at THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale';
  END IF;
  SELECT * INTO attempt FROM run_deletion.attempts WHERE operation_id = operation;
  IF FOUND THEN
    IF attempt.state <> 'PENDING' OR attempt.run_id <> target OR attempt.generation <> expected
      OR attempt.grant_id <> qualification.id OR attempt.fingerprint IS DISTINCT FROM proof_fingerprint
      OR attempt.reason IS DISTINCT FROM deletion_reason THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM run_deletion.attempts WHERE run_id = target AND state IN ('PENDING','CONFIRMED')) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending';
  END IF;
  PERFORM run_deletion.require_candidate(target, proof_fingerprint, entered_name, expires);
  IF attempt.id IS NULL THEN
    INSERT INTO run_deletion.attempts(run_id, operation_id, generation, grant_id, fingerprint, reason)
      VALUES(target, operation, expected, qualification.id, proof_fingerprint, deletion_reason) RETURNING * INTO attempt;
  END IF;
  RETURN jsonb_build_object('state', attempt.state, 'id', target, 'receiptId', attempt.id,
    'operationId', operation, 'generation', expected);
END
$body$;

CREATE FUNCTION run_deletion.confirm(expected uuid, target uuid, receipt_ref uuid, operation uuid,
  credential text, tab text, issuance uuid, proof_fingerprint text, entered_name text,
  deletion_reason text, expires timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE attempt run_deletion.attempts%ROWTYPE;
DECLARE receipt run_deletion.receipts%ROWTYPE;
DECLARE creation_key uuid;
DECLARE affected integer;
BEGIN
  creation_key := run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'DELETE');
  IF issuance IS DISTINCT FROM qualification.approval_id OR expires > qualification.expires_at THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale';
  END IF;
  SELECT * INTO attempt FROM run_deletion.attempts a WHERE a.id = receipt_ref AND a.operation_id = operation
    AND a.run_id = target AND a.generation = expected AND a.state = 'PENDING' AND a.grant_id = qualification.id
    AND a.reason = deletion_reason AND a.fingerprint = proof_fingerprint;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending'; END IF;
  PERFORM run_deletion.require_candidate(target, proof_fingerprint, entered_name, expires);

  -- Do not allow a future referencing FK to silently delete or detach rows.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f'
    AND confrelid IN ('public.experiment_runs'::regclass, 'public.experiment_run_catalog'::regclass)
    AND confdeltype NOT IN ('a', 'r')) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_records_protected';
  END IF;
  INSERT INTO run_deletion.receipts(attempt_id, run_id, create_key, audit_id)
    VALUES(attempt.id, target, creation_key, gen_random_uuid()) RETURNING * INTO receipt;

  DELETE FROM public.experiment_run_catalog WHERE run_id = target;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable'; END IF;
  DELETE FROM public.experiment_runs WHERE id = target;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable'; END IF;

  INSERT INTO public.experiment_run_audit(id, action, target_id, http_status, outcome, reason_code)
    VALUES(receipt.audit_id, 'DELETE', target, 200, 'SUCCESS', 'run_delete_' || attempt.reason);
  UPDATE run_deletion.attempts SET state = 'CONFIRMED' WHERE id = attempt.id;
  RETURN jsonb_build_object('state', 'CONFIRMED', 'id', target, 'receiptId', receipt.attempt_id,
    'operationId', operation, 'generation', expected, 'deletedAt', receipt.deleted_at);
END
$body$;

CREATE FUNCTION run_deletion.lookup(expected uuid, target uuid, credential text, tab text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE attempt run_deletion.attempts%ROWTYPE;
DECLARE receipt run_deletion.receipts%ROWTYPE;
DECLARE result jsonb;
BEGIN
  PERFORM run_deletion.lock_target(target);
  PERFORM run_deletion.authorized(expected, target, credential, tab, 'LOOKUP');
  SELECT * INTO attempt FROM run_deletion.attempts WHERE run_id = target
    ORDER BY (state <> 'TERMINATED') DESC, received_at DESC, id LIMIT 1;
  SELECT * INTO receipt FROM run_deletion.receipts WHERE run_id = target;
  result := jsonb_build_object('id', target, 'state', coalesce(attempt.state, 'UNKNOWN'),
    'receiptId', attempt.id, 'operationId', attempt.operation_id, 'generation', attempt.generation);
  IF attempt.state = 'CONFIRMED' THEN
    IF receipt.attempt_id IS DISTINCT FROM attempt.id OR NOT EXISTS (
      SELECT 1 FROM public.experiment_run_audit a WHERE a.id = receipt.audit_id AND a.target_id = target
        AND a.actor_type = 'RESEARCHER' AND a.http_status = 200 AND a.outcome = 'SUCCESS'
        AND a.action = 'DELETE' AND a.reason_code = 'run_delete_' || attempt.reason
    ) OR EXISTS (SELECT 1 FROM public.experiment_runs r WHERE r.id = target OR r.request_key = receipt.create_key)
      OR EXISTS (SELECT 1 FROM public.experiment_run_catalog c WHERE c.run_id = target) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_evidence_mismatch';
    END IF;
    RETURN result || jsonb_build_object('deletedAt', receipt.deleted_at);
  END IF;
  IF receipt.attempt_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.experiment_run_audit a
    WHERE a.target_id = target AND a.action = 'DELETE' AND a.outcome = 'SUCCESS') OR (
      attempt.id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.experiment_runs r JOIN public.experiment_run_catalog x ON x.run_id = r.id WHERE r.id = target
      )
    ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_evidence_mismatch';
  END IF;
  RETURN result;
END
$body$;

CREATE FUNCTION run_deletion.terminate(expected uuid, target uuid, credential text, tab text,
  receipt_ref uuid, operation uuid, attempt_generation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE attempt run_deletion.attempts%ROWTYPE;
BEGIN
  PERFORM run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'TERMINATE');
  SELECT * INTO attempt FROM run_deletion.attempts a WHERE a.id = receipt_ref AND a.operation_id = operation
    AND a.run_id = target AND a.generation = attempt_generation AND a.state = 'PENDING';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale'; END IF;
  IF EXISTS (SELECT 1 FROM run_deletion.receipts WHERE run_id = target)
    OR EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = target
      AND a.outcome = 'SUCCESS' AND a.action = 'DELETE')
    OR NOT EXISTS (SELECT 1 FROM public.experiment_runs r JOIN public.experiment_run_catalog x
      ON x.run_id = r.id WHERE r.id = target) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_evidence_mismatch';
  END IF;
  UPDATE run_deletion.approvals a SET revoked_at = coalesce(a.revoked_at, clock_timestamp())
    FROM run_deletion.grants g WHERE g.id = attempt.grant_id AND a.id = g.approval_id;
  UPDATE run_deletion.attempts SET state = 'TERMINATED', terminated_at = clock_timestamp(),
    terminated_by = qualification.id WHERE id = attempt.id;
  RETURN jsonb_build_object('id', target, 'state', 'TERMINATED', 'receiptId', attempt.id,
    'operationId', operation, 'generation', attempt_generation);
END
$body$;

GRANT SELECT ON public.experiment_runs, public.experiment_run_catalog, public.material_catalog_versions,
  public.experiment_material_versions, public.kit_definitions, public.maps, public.experiment_run_sessions,
  public.experiment_run_visibility, public.experiment_run_audit, public.experiment_start_receipts,
  public.experiment_end_receipts, public.experiment_start_audit, public.experiment_end_audit,
  public.experiment_access_operations, public.experiment_access_audit, public.experiment_session_withdrawal_audit
  TO ${owner};
-- SELECT FOR UPDATE needs UPDATE on a column. The existing transition guard
-- continues to forbid changes to the immutable id.
GRANT UPDATE(id) ON public.experiment_runs TO ${owner};
GRANT DELETE ON public.experiment_runs, public.experiment_run_catalog TO ${owner};
GRANT INSERT(id, action, target_id, http_status, outcome, reason_code) ON public.experiment_run_audit TO ${owner};

${["control", "approvals", "grants", "attempts", "receipts"]
  .map(
    (table) => `
REVOKE ALL ON run_deletion.${table} FROM PUBLIC;
ALTER TABLE run_deletion.${table} OWNER TO ${owner};`,
  )
  .join("")}
${functions
  .map(
    ([signature, grantees]) => `
REVOKE ALL ON FUNCTION run_deletion.${signature} FROM PUBLIC;
${grantees.length ? `GRANT EXECUTE ON FUNCTION run_deletion.${signature} TO ${grantees.join(", ")};` : ""}
ALTER FUNCTION run_deletion.${signature} OWNER TO ${owner};`,
  )
  .join("")}

-- Fail the migration if cluster or owner defaults supplied extra rights.
DO $acl$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
      LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      WHERE n.nspname = 'run_deletion' AND a.grantee <> c.relowner
  ) THEN RAISE EXCEPTION 'unexpected_run_deletion_table_acl'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace,
      LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE n.nspname = 'run_deletion' AND a.grantee <> p.proowner AND NOT (
        ${functions
          .flatMap(([signature, grantees]) =>
            grantees.map(
              (role) =>
                `(p.oid = 'run_deletion.${signature}'::regprocedure AND a.grantee = '${role}'::regrole AND NOT a.is_grantable)`,
            ),
          )
          .join(" OR\n        ")}
      )
  ) THEN RAISE EXCEPTION 'unexpected_run_deletion_function_acl'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
      WHERE n.nspname = 'run_deletion' AND a.grantee <> n.nspowner
        AND (a.privilege_type <> 'USAGE' OR a.is_grantable OR a.grantee NOT IN
          (${Object.values(roles)
            .map((role) => `'${role}'::regrole`)
            .join(", ")}))
  ) THEN RAISE EXCEPTION 'unexpected_run_deletion_schema_acl'; END IF;
END
$acl$;
`);

export const down = () => {
  throw new Error(
    "Preserve run deletion receipts, audits, and retired creation keys. Roll forward.",
  );
};
