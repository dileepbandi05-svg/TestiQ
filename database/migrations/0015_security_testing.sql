-- Security scans and what they find. A scan is a job like every other run; its findings have a life of their own.

INSERT INTO permissions VALUES
  ('security.view',    'Read security scans, findings and components'),
  ('security.scan',    'Start security scans that only look, request the others, and judge findings'),
  ('security.approve', 'Permit targets, approve scans that attack, accept risks and set the security policy');
INSERT INTO role_permissions
SELECT r, p FROM unnest(ARRAY['admin_tester', 'senior_tester']) r, unnest(ARRAY['security.view', 'security.scan']) p
UNION ALL SELECT 'admin_tester', 'security.approve';

ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_type_check,
  ADD CONSTRAINT automation_jobs_type_check CHECK (type IN ('browser.run', 'browser.record', 'browser.explore', 'api.run', 'database.run', 'performance.run', 'visual.run', 'android.run', 'java.run', 'security.run'));

-- What fails a scan and with it a release gate.
CREATE TABLE security_policies (
  project_id uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  fail_on    text NOT NULL DEFAULT 'high' CHECK (fail_on IN ('low', 'medium', 'high', 'critical')),
  updated_by uuid NOT NULL REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER security_policies_touch BEFORE UPDATE ON security_policies FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- An Admin Tester states that this address may be scanned, how far, and until when. Without one there is no scan of a website.
CREATE TABLE security_permits (
  environment_id uuid PRIMARY KEY,
  project_id     uuid NOT NULL,
  -- The address the permit was given for. Another address needs another permit.
  base_url       text NOT NULL,
  active         boolean NOT NULL DEFAULT false,
  -- Who allowed it at the owner of the application.
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  valid_until    date NOT NULL,
  permitted_by   uuid NOT NULL REFERENCES users (id),
  permitted_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
CREATE INDEX security_permits_project_idx ON security_permits (project_id);

CREATE TABLE security_scans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  -- web only looks at pages, web_active and api attack, repository and image read files.
  kind           text NOT NULL CHECK (kind IN ('web', 'web_active', 'api', 'repository', 'image')),
  active         boolean NOT NULL GENERATED ALWAYS AS (kind IN ('web_active', 'api')) STORED,
  environment_id uuid,
  repository_id  uuid,
  -- What was scanned, in words that stay when the environment is deleted.
  target         text NOT NULL CHECK (length(target) BETWEEN 1 AND 500),
  settings       jsonb NOT NULL DEFAULT '{}',
  state          text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'rejected', 'started')),
  requested_by   uuid NOT NULL REFERENCES users (id),
  decided_by     uuid REFERENCES users (id),
  decision       text NOT NULL DEFAULT '',
  job_id         uuid UNIQUE,
  -- Written when the scan has ended: tools with versions, numbers of findings and of what was looked at.
  summary        jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id),
  FOREIGN KEY (repository_id, project_id) REFERENCES git_repositories (id, project_id) ON DELETE SET NULL (repository_id),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id),
  CHECK ((state = 'started') = (job_id IS NOT NULL))
);
CREATE TRIGGER security_scans_number BEFORE INSERT ON security_scans FOR EACH ROW EXECUTE FUNCTION app.assign_number();

CREATE TABLE vulnerabilities (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  -- The same finding in the same place is one record, however often it is seen.
  scope          text NOT NULL,
  fingerprint    text NOT NULL CHECK (length(fingerprint) <= 600),
  tool           text NOT NULL CHECK (tool IN ('zap', 'trivy', 'gitleaks')),
  category       text NOT NULL CHECK (category IN ('web', 'dependency', 'configuration', 'secret')),
  rule           text NOT NULL,
  title          text NOT NULL,
  severity       text NOT NULL CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
  -- How sure the scanner is.
  confidence     text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  solution       text NOT NULL DEFAULT '',
  location       text NOT NULL DEFAULT '',
  target         text NOT NULL DEFAULT '',
  -- Tool-specific facts: places with parameter and evidence, package and versions, CWE, links.
  details        jsonb NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'in_progress', 'resolved', 'verified', 'reopened', 'accepted', 'false_positive')),
  accepted_until date,
  assigned_to    uuid REFERENCES users (id),
  first_scan_id  uuid NOT NULL,
  last_scan_id   uuid NOT NULL,
  -- The scan that looked at the same place again and did not find it any more.
  verified_by    uuid,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  UNIQUE (project_id, scope, fingerprint),
  FOREIGN KEY (first_scan_id, project_id) REFERENCES security_scans (id, project_id),
  FOREIGN KEY (last_scan_id, project_id) REFERENCES security_scans (id, project_id),
  FOREIGN KEY (verified_by, project_id) REFERENCES security_scans (id, project_id),
  CHECK ((status = 'accepted') = (accepted_until IS NOT NULL)),
  CHECK ((status = 'verified') = (verified_by IS NOT NULL))
);
CREATE INDEX vulnerabilities_open_idx ON vulnerabilities (project_id, severity) WHERE status IN ('open', 'confirmed', 'in_progress', 'reopened');
CREATE INDEX vulnerabilities_scan_idx ON vulnerabilities (last_scan_id);
CREATE TRIGGER vulnerabilities_number BEFORE INSERT ON vulnerabilities FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE TRIGGER vulnerabilities_touch BEFORE UPDATE ON vulnerabilities FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Every change of a finding, by a person or by a scan. Nobody can change it later.
CREATE TABLE vulnerability_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vulnerability_id uuid NOT NULL,
  project_id       uuid NOT NULL,
  at               timestamptz NOT NULL DEFAULT now(),
  -- Empty for a scan.
  actor_id         uuid REFERENCES users (id),
  scan_id          uuid,
  status           text NOT NULL,
  note             text NOT NULL DEFAULT '' CHECK (length(note) <= 4000),
  FOREIGN KEY (vulnerability_id, project_id) REFERENCES vulnerabilities (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (scan_id, project_id) REFERENCES security_scans (id, project_id),
  CHECK (num_nonnulls(actor_id, scan_id) = 1)
);
CREATE INDEX vulnerability_events_idx ON vulnerability_events (vulnerability_id, id);

-- The software that a repository or image contains, from its newest scan.
CREATE TABLE security_components (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  scope      text NOT NULL,
  scan_id    uuid NOT NULL,
  name       text NOT NULL,
  version    text NOT NULL,
  kind       text NOT NULL,
  licences   text[] NOT NULL DEFAULT '{}',
  purl       text NOT NULL,
  UNIQUE (project_id, scope, purl),
  FOREIGN KEY (scan_id, project_id) REFERENCES security_scans (id, project_id)
);

-- The two decisions that only an Admin Tester takes hold in the database as well, whatever the API does.
CREATE FUNCTION app.guard_security() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'security_scans' THEN
    IF NEW.kind IN ('web_active', 'api') AND NEW.state = 'started' AND (TG_OP = 'INSERT' OR OLD.state <> 'started') AND NOT app.has_permission('security.approve') THEN
      RAISE EXCEPTION 'An active scan needs the approval of an Admin Tester' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.status = 'accepted' AND (TG_OP = 'INSERT' OR OLD.status <> 'accepted' OR OLD.accepted_until <> NEW.accepted_until) AND NOT app.has_permission('security.approve') THEN
    RAISE EXCEPTION 'Only an Admin Tester accepts a risk' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER security_scans_guard BEFORE INSERT OR UPDATE ON security_scans FOR EACH ROW EXECUTE FUNCTION app.guard_security();
CREATE TRIGGER vulnerabilities_guard BEFORE INSERT OR UPDATE ON vulnerabilities FOR EACH ROW EXECUTE FUNCTION app.guard_security();

GRANT SELECT, INSERT, UPDATE ON security_policies, security_scans, vulnerabilities TO qorvex_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON security_permits, security_components TO qorvex_app;
GRANT SELECT, INSERT ON vulnerability_events TO qorvex_app;
DO $$
DECLARE t text; p text;
BEGIN
  FOR t, p IN SELECT * FROM (VALUES ('security_policies', 'security.approve'), ('security_permits', 'security.approve'), ('security_scans', 'security.scan'),
      ('vulnerabilities', 'security.scan'), ('vulnerability_events', 'security.scan'), ('security_components', 'security.scan')) v LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app.has_permission(''security.view'') AND app.can_access_project(project_id))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))', t || '_write', t, p);
  END LOOP;
END $$;

-- A scan says what it found instead of "0 of 1 tests passed", also to the person who asked an Admin Tester for it.
CREATE OR REPLACE FUNCTION app.tell_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE done int; passed int; what text; asked uuid; heading text; page text := app.job_page(NEW.project_id, NEW.type, NEW.id);
BEGIN
  SELECT count(*) FILTER (WHERE r.status <> 'skipped'), count(*) FILTER (WHERE r.status = 'passed'), max(r.error_message) FILTER (WHERE NEW.type = 'security.run')
    INTO done, passed, what FROM public.automation_results r WHERE r.job_id = NEW.id;
  heading := 'JOB-' || NEW.number || CASE NEW.status WHEN 'passed' THEN ' passed: ' WHEN 'failed' THEN ' failed: ' ELSE ' ended with an error: ' END || NEW.title;
  what := CASE WHEN NEW.error <> '' THEN NEW.error WHEN NEW.type = 'security.run' THEN coalesce(nullif(what, ''), 'Nothing found that fails the security policy') WHEN done > 0 THEN passed || ' of ' || done || ' tests passed' ELSE '' END;
  PERFORM app.notify_user(NEW.created_by, NEW.project_id, 'run', NEW.status <> 'passed', heading, what, page);
  IF NEW.type = 'security.run' THEN
    SELECT s.requested_by INTO asked FROM public.security_scans s WHERE s.job_id = NEW.id AND s.requested_by <> NEW.created_by;
    IF asked IS NOT NULL THEN PERFORM app.notify_user(asked, NEW.project_id, 'run', NEW.status <> 'passed', heading, what, page); END IF;
  END IF;
  RETURN NULL;
END $$;

-- Requests go to the Admin Testers, the answer to the person who asked. A finding tells the person it is assigned to.
CREATE FUNCTION app.tell_security() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE who uuid; me uuid := app.current_user_id(); page text := '/p/' || NEW.project_id || '/security/';
BEGIN
  IF TG_TABLE_NAME = 'security_scans' THEN
    IF TG_OP = 'INSERT' AND NEW.state = 'requested' THEN
      FOR who IN SELECT u.id FROM public.users u WHERE u.role_key = 'admin_tester' AND u.is_active AND u.id <> NEW.requested_by LOOP
        PERFORM app.notify_user(who, NEW.project_id, 'assigned', false, 'SCAN-' || NEW.number || ' waits for your approval', NEW.target, page || 'scans/' || NEW.id);
      END LOOP;
    ELSIF TG_OP = 'UPDATE' AND OLD.state = 'requested' AND NEW.state <> 'requested' AND NEW.requested_by <> NEW.decided_by THEN
      PERFORM app.notify_user(NEW.requested_by, NEW.project_id, 'assigned', NEW.state = 'rejected', 'SCAN-' || NEW.number || CASE NEW.state WHEN 'rejected' THEN ' was rejected' ELSE ' was approved and started' END, NEW.decision, page || 'scans/' || NEW.id);
    END IF;
  ELSIF NEW.assigned_to IS NOT NULL AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to IS DISTINCT FROM me THEN
    PERFORM app.notify_user(NEW.assigned_to, NEW.project_id, 'assigned', NEW.severity IN ('high', 'critical'), 'VUL-' || NEW.number || ' is assigned to you', NEW.title, page || 'findings/' || NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER security_scans_tell AFTER INSERT OR UPDATE OF state ON security_scans FOR EACH ROW EXECUTE FUNCTION app.tell_security();
CREATE TRIGGER vulnerabilities_tell AFTER UPDATE OF assigned_to ON vulnerabilities FOR EACH ROW EXECUTE FUNCTION app.tell_security();

-- Every run belongs to an environment, except for scans of a repository or an image.
DROP POLICY automation_jobs_request ON automation_jobs;
CREATE POLICY automation_jobs_request ON automation_jobs FOR INSERT WITH CHECK (
  created_by = app.current_user_id() AND app.has_permission('automation.run') AND app.can_access_project(project_id)
  AND (environment_id IS NOT NULL OR (type = 'security.run' AND settings->>'scan' IN ('repository', 'image')))
  AND (app.has_permission('automation.production') OR NOT EXISTS (SELECT 1 FROM environments e WHERE e.id = environment_id AND e.kind = 'production')));

-- An explanation by the local AI stays apart from the finding itself.
ALTER TABLE ai_analysis DROP CONSTRAINT ai_analysis_task_check;
ALTER TABLE ai_analysis
  ADD CONSTRAINT ai_analysis_task_check CHECK (task IN ('requirement_analysis', 'test_generation', 'failure_analysis', 'defect_triage', 'script_generation', 'assistant', 'command', 'api_scenarios', 'security_finding')),
  ADD COLUMN vulnerability_id uuid,
  ADD FOREIGN KEY (vulnerability_id, project_id) REFERENCES vulnerabilities (id, project_id) ON DELETE CASCADE;
CREATE INDEX ai_analysis_vulnerability_idx ON ai_analysis (vulnerability_id);
