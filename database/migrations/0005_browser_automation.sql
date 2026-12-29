-- Browser automation: scripts, jobs, results, logs, recorder sessions, Application Explorer.

INSERT INTO permissions VALUES
  ('automation.view',       'Read scripts, automated runs and application maps'),
  ('automation.manage',     'Create, edit and approve automation scripts and browser configurations'),
  ('automation.run',        'Start and cancel automated runs, recordings and explorations'),
  ('automation.production', 'Start automated runs against a production environment');

INSERT INTO role_permissions
SELECT r, p FROM unnest(ARRAY['admin_tester', 'senior_tester']) r,
  unnest(ARRAY['automation.view', 'automation.manage', 'automation.run']) p
UNION ALL SELECT 'admin_tester', 'automation.production';

CREATE TABLE browser_configurations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  browsers    text[] NOT NULL DEFAULT '{chromium}'
              CHECK (cardinality(browsers) > 0 AND browsers <@ ARRAY['chromium', 'firefox', 'webkit']),
  width       integer NOT NULL DEFAULT 1280 CHECK (width BETWEEN 320 AND 3840),
  height      integer NOT NULL DEFAULT 720 CHECK (height BETWEEN 320 AND 2160),
  timeout_ms  integer NOT NULL DEFAULT 30000 CHECK (timeout_ms BETWEEN 1000 AND 600000),
  retries     integer NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 5),
  workers     integer NOT NULL DEFAULT 1 CHECK (workers BETWEEN 1 AND 8),
  screenshot  text NOT NULL DEFAULT 'on' CHECK (screenshot IN ('off', 'on', 'only-on-failure')),
  video       text NOT NULL DEFAULT 'retain-on-failure' CHECK (video IN ('off', 'on', 'retain-on-failure')),
  trace       text NOT NULL DEFAULT 'retain-on-failure' CHECK (trace IN ('off', 'on', 'retain-on-failure')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);
CREATE UNIQUE INDEX browser_configurations_name_key ON browser_configurations (project_id, lower(name));
CREATE TRIGGER browser_configurations_touch BEFORE UPDATE ON browser_configurations
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The project's Playwright files. Every content change keeps a version.
CREATE TABLE automation_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  path         text NOT NULL CHECK (length(path) <= 200 AND path ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv)$'),
  is_test      boolean GENERATED ALWAYS AS (path ~ '\.spec\.ts$') STORED,
  content      text NOT NULL CHECK (length(content) <= 500000),
  version      integer NOT NULL DEFAULT 1,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
  tags         text[] NOT NULL DEFAULT '{}',
  source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'recorder', 'editor', 'ai')),
  test_case_id uuid,
  updated_by   uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id),
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE SET NULL (test_case_id)
);
-- Case-insensitive, because Windows and macOS cannot hold two paths that differ only in case.
CREATE UNIQUE INDEX automation_files_path_key ON automation_files (project_id, lower(path));
CREATE INDEX automation_files_case_idx ON automation_files (test_case_id);

CREATE TABLE automation_file_versions (
  file_id    uuid NOT NULL,
  project_id uuid NOT NULL,
  version    integer NOT NULL,
  content    text NOT NULL,
  changed_by uuid NOT NULL REFERENCES users (id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, version),
  FOREIGN KEY (file_id, project_id) REFERENCES automation_files (id, project_id) ON DELETE CASCADE
);
-- New content is a new version, and an approval covers only the content that was approved.
CREATE FUNCTION app.bump_automation_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version;
  IF NEW.content IS DISTINCT FROM OLD.content THEN
    NEW.version := OLD.version + 1;
    IF OLD.status = 'approved' THEN NEW.status := 'draft'; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE FUNCTION app.keep_automation_file_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.version <> OLD.version THEN
    INSERT INTO public.automation_file_versions VALUES (NEW.id, NEW.project_id, NEW.version, NEW.content, NEW.updated_by, now());
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER automation_files_bump BEFORE UPDATE ON automation_files FOR EACH ROW EXECUTE FUNCTION app.bump_automation_file();
CREATE TRIGGER automation_files_keep AFTER INSERT OR UPDATE ON automation_files FOR EACH ROW EXECUTE FUNCTION app.keep_automation_file_version();

-- Worker containers. Not project data: a worker serves every project, one job at a time.
CREATE TABLE automation_workers (
  id           text PRIMARY KEY CHECK (length(id) <= 100),
  kind         text NOT NULL,
  version      text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}',
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE automation_jobs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number              integer NOT NULL,
  type                text NOT NULL CHECK (type IN ('browser.run', 'browser.record', 'browser.explore')),
  title               text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  kind                text NOT NULL DEFAULT 'functional' CHECK (kind IN ('smoke', 'regression', 'functional', 'release', 'retest')),
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'initializing', 'running', 'passed', 'failed', 'cancelled', 'error')),
  -- 'worker' runs in a worker container, 'local' on the requester's own computer.
  runner              text NOT NULL DEFAULT 'worker' CHECK (runner IN ('worker', 'local')),
  origin              text NOT NULL DEFAULT 'dashboard' CHECK (origin IN ('dashboard', 'editor')),
  environment_id      uuid,
  -- Settings and file versions as they were when the job was requested. Never contains secrets.
  settings            jsonb NOT NULL,
  worker_id           text,
  token_hash          bytea,
  error               text NOT NULL DEFAULT '',
  cancel_requested_at timestamptz,
  heartbeat_at        timestamptz,
  created_by          uuid NOT NULL REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  finished_at         timestamptz,
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id),
  CHECK ((finished_at IS NULL) = (status IN ('queued', 'initializing', 'running')))
);
CREATE INDEX automation_jobs_open_idx ON automation_jobs (status) WHERE finished_at IS NULL;
CREATE TRIGGER automation_jobs_number BEFORE INSERT ON automation_jobs FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE FUNCTION app.protect_finished_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Deleting an environment clears the reference, which is not a change of the result.
  IF OLD.finished_at IS NOT NULL AND to_jsonb(NEW) - 'environment_id' <> to_jsonb(OLD) - 'environment_id' THEN
    RAISE EXCEPTION 'a finished job cannot be changed' USING ERRCODE = 'QX001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automation_jobs_protect BEFORE UPDATE ON automation_jobs FOR EACH ROW EXECUTE FUNCTION app.protect_finished_job();

-- The status history of a job, written by the database.
CREATE TABLE test_execution_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id     uuid NOT NULL,
  project_id uuid NOT NULL,
  status     text NOT NULL,
  worker_id  text,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE
);
CREATE INDEX test_execution_events_job_idx ON test_execution_events (job_id);
CREATE FUNCTION app.keep_job_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status <> OLD.status THEN
    INSERT INTO public.test_execution_events (job_id, project_id, status, worker_id) VALUES (NEW.id, NEW.project_id, NEW.status, NEW.worker_id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER automation_jobs_event AFTER INSERT OR UPDATE ON automation_jobs FOR EACH ROW EXECUTE FUNCTION app.keep_job_event();

CREATE TABLE automation_results (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL,
  project_id    uuid NOT NULL,
  -- Identifies the test within the job, for one browser.
  key           text NOT NULL CHECK (length(key) <= 200),
  file_id       uuid,
  file_path     text NOT NULL,
  title         text NOT NULL,
  browser       text NOT NULL,
  status        text NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'timed_out', 'skipped', 'interrupted')),
  attempts      integer NOT NULL DEFAULT 1,
  duration_ms   integer NOT NULL DEFAULT 0,
  error_message text NOT NULL DEFAULT '',
  error_stack   text NOT NULL DEFAULT '',
  steps         jsonb NOT NULL DEFAULT '[]',
  UNIQUE (job_id, key),
  UNIQUE (id, job_id),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, project_id) REFERENCES automation_files (id, project_id) ON DELETE SET NULL (file_id)
);
CREATE INDEX automation_results_file_idx ON automation_results (file_id);

CREATE TABLE execution_logs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id     uuid NOT NULL,
  project_id uuid NOT NULL,
  at         timestamptz NOT NULL,
  stream     text NOT NULL CHECK (stream IN ('system', 'stdout', 'stderr', 'console', 'network')),
  message    text NOT NULL,
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE
);
CREATE INDEX execution_logs_job_idx ON execution_logs (job_id, id);

-- Evidence of an automated run uses the same store as manual evidence.
ALTER TABLE test_evidence
  ADD COLUMN job_id uuid,
  ADD COLUMN result_id uuid,
  DROP CONSTRAINT test_evidence_check,
  ADD CONSTRAINT test_evidence_one_target CHECK (num_nonnulls(execution_id, defect_id, job_id) = 1),
  ADD CHECK (result_id IS NULL OR job_id IS NOT NULL),
  ADD FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (result_id, job_id) REFERENCES automation_results (id, job_id);
CREATE INDEX test_evidence_job_idx ON test_evidence (job_id);

-- A linked test case gets a test execution from the run, so history and reports cover both kinds.
ALTER TABLE test_executions ADD COLUMN job_id uuid,
  ADD FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE SET NULL (job_id);
CREATE INDEX test_executions_job_idx ON test_executions (job_id);

-- Suggested replacements for locators that stopped matching. Applied only when a person approves.
CREATE TABLE locator_recommendations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  job_id       uuid NOT NULL,
  result_id    uuid NOT NULL,
  file_id      uuid NOT NULL,
  file_version integer NOT NULL,
  line         integer NOT NULL,
  old_locator  text NOT NULL,
  new_locator  text NOT NULL,
  score        real NOT NULL CHECK (score BETWEEN 0 AND 1),
  reason       text NOT NULL,
  in_assertion boolean NOT NULL,
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  decided_by   uuid REFERENCES users (id),
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'proposed') = (decided_by IS NULL)),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (result_id, job_id) REFERENCES automation_results (id, job_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, project_id) REFERENCES automation_files (id, project_id) ON DELETE CASCADE
);
CREATE INDEX locator_recommendations_job_idx ON locator_recommendations (job_id);

-- What the recorder captured. The person decides whether it becomes a script.
CREATE TABLE browser_sessions (
  job_id     uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  start_url  text NOT NULL,
  code       text NOT NULL DEFAULT '',
  actions    jsonb NOT NULL DEFAULT '[]',
  file_id    uuid,
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, project_id) REFERENCES automation_files (id, project_id) ON DELETE SET NULL (file_id)
);

-- Application Intelligence Graph: pages are nodes, routes are edges, one map per exploration.
CREATE TABLE application_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  job_id         uuid NOT NULL UNIQUE,
  environment_id uuid,
  label          text NOT NULL DEFAULT '',
  signed_in      boolean NOT NULL,
  truncated      boolean NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id)
);
CREATE TRIGGER application_versions_number BEFORE INSERT ON application_versions FOR EACH ROW EXECUTE FUNCTION app.assign_number();

CREATE TABLE application_pages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id     uuid NOT NULL,
  project_id     uuid NOT NULL,
  -- The path with changing parts replaced, e.g. /members/:id
  route          text NOT NULL,
  url            text NOT NULL,
  title          text NOT NULL,
  http_status    integer,
  depth          integer NOT NULL,
  requires_login boolean NOT NULL DEFAULT false,
  requests       jsonb NOT NULL DEFAULT '[]',
  console_errors jsonb NOT NULL DEFAULT '[]',
  UNIQUE (version_id, route),
  UNIQUE (id, version_id),
  FOREIGN KEY (version_id, project_id) REFERENCES application_versions (id, project_id) ON DELETE CASCADE
);

CREATE TABLE application_components (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  page_id    uuid NOT NULL,
  version_id uuid NOT NULL,
  project_id uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('heading', 'navigation', 'form', 'input', 'dropdown', 'button', 'link', 'table', 'message')),
  name       text NOT NULL,
  locator    text NOT NULL DEFAULT '',
  details    jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY (page_id, version_id) REFERENCES application_pages (id, version_id) ON DELETE CASCADE,
  FOREIGN KEY (version_id, project_id) REFERENCES application_versions (id, project_id) ON DELETE CASCADE
);
CREATE INDEX application_components_page_idx ON application_components (page_id);

CREATE TABLE application_routes (
  version_id uuid NOT NULL,
  project_id uuid NOT NULL,
  from_page  uuid NOT NULL,
  to_page    uuid NOT NULL,
  label      text NOT NULL DEFAULT '',
  PRIMARY KEY (from_page, to_page),
  FOREIGN KEY (from_page, version_id) REFERENCES application_pages (id, version_id) ON DELETE CASCADE,
  FOREIGN KEY (to_page, version_id) REFERENCES application_pages (id, version_id) ON DELETE CASCADE,
  FOREIGN KEY (version_id, project_id) REFERENCES application_versions (id, project_id) ON DELETE CASCADE
);

-- Workers have no user. These functions are the only way for them to reach a job, and after the
-- claim everything a job writes is written as the person who requested it, under that person's policies.
CREATE FUNCTION app.worker_seen(p_id text, p_kind text, p_version text, p_capabilities jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.automation_workers (id, kind, version, capabilities) VALUES (p_id, p_kind, p_version, p_capabilities)
  ON CONFLICT (id) DO UPDATE SET version = excluded.version, capabilities = excluded.capabilities, last_seen_at = now()
$$;
-- Hands a queued job to one worker. Returns nothing when it was cancelled or already taken.
CREATE FUNCTION app.claim_job(p_job uuid, p_worker text, p_token_hash bytea)
RETURNS TABLE (id uuid, project_id uuid, created_by uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.automation_jobs j
  SET status = 'initializing', worker_id = p_worker, token_hash = p_token_hash, started_at = now(), heartbeat_at = now()
  WHERE j.id = p_job AND j.status = 'queued' AND j.runner = 'worker'
  RETURNING j.id, j.project_id, j.created_by
$$;
CREATE FUNCTION app.job_by_token(p_job uuid, p_token_hash bytea)
RETURNS TABLE (id uuid, project_id uuid, created_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT j.id, j.project_id, j.created_by FROM public.automation_jobs j
  WHERE j.id = p_job AND j.token_hash = p_token_hash AND j.finished_at IS NULL
$$;
-- Ends jobs whose runner went silent, and lists the waiting ones so the queue can be repaired.
CREATE FUNCTION app.sweep_jobs(lost_after interval)
RETURNS TABLE (id uuid, project_id uuid, type text, lost boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH lost AS (
    UPDATE public.automation_jobs j SET status = 'error', finished_at = now(),
      error = 'The runner stopped responding, so this job was ended. Start it again.'
    WHERE j.status IN ('initializing', 'running') AND j.heartbeat_at < now() - lost_after
    RETURNING j.id, j.project_id, j.type)
  SELECT l.id, l.project_id, l.type, true FROM lost l
  UNION ALL
  SELECT j.id, j.project_id, j.type, false FROM public.automation_jobs j WHERE j.status = 'queued' AND j.runner = 'worker'
$$;

GRANT SELECT, INSERT, UPDATE ON browser_configurations, automation_files, automation_jobs, automation_results,
  locator_recommendations, browser_sessions TO qorvex_app;
GRANT DELETE ON browser_configurations TO qorvex_app;
GRANT SELECT, INSERT ON execution_logs, application_versions, application_pages, application_components, application_routes TO qorvex_app;
GRANT SELECT ON automation_file_versions, automation_workers, test_execution_events TO qorvex_app;

DO $$
DECLARE t text; p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['browser_configurations', 'automation_files', 'automation_file_versions', 'automation_workers', 'automation_jobs',
    'test_execution_events', 'automation_results', 'execution_logs', 'locator_recommendations', 'browser_sessions',
    'application_versions', 'application_pages', 'application_components', 'application_routes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app.has_permission(''automation.view'')%s)', t || '_read', t,
                   CASE WHEN t = 'automation_workers' THEN '' ELSE ' AND app.can_access_project(project_id)' END);
  END LOOP;
  FOR t, p IN SELECT * FROM (VALUES
    ('browser_configurations', 'automation.manage'), ('automation_files', 'automation.manage'), ('locator_recommendations', 'automation.run'),
    ('automation_results', 'automation.run'), ('execution_logs', 'automation.run'), ('browser_sessions', 'automation.run'),
    ('application_versions', 'automation.run'), ('application_pages', 'automation.run'), ('application_components', 'automation.run'),
    ('application_routes', 'automation.run')) v LOOP
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))', t || '_write', t, p);
  END LOOP;
END $$;
CREATE POLICY automation_jobs_request ON automation_jobs FOR INSERT WITH CHECK (
  created_by = app.current_user_id() AND app.has_permission('automation.run') AND app.can_access_project(project_id)
  AND environment_id IS NOT NULL AND (app.has_permission('automation.production')
       OR NOT EXISTS (SELECT 1 FROM environments e WHERE e.id = environment_id AND e.kind = 'production')));
CREATE POLICY automation_jobs_update ON automation_jobs FOR UPDATE
  USING (app.has_permission('automation.run') AND app.can_access_project(project_id));

DROP POLICY test_evidence_read ON test_evidence;
DROP POLICY test_evidence_add ON test_evidence;
CREATE POLICY test_evidence_read ON test_evidence FOR SELECT USING (
  CASE WHEN execution_id IS NOT NULL THEN app.can_see_execution(execution_id)
       WHEN job_id IS NOT NULL THEN app.has_permission('automation.view') AND app.can_access_project(project_id)
       ELSE app.can_access_project(project_id) END);
CREATE POLICY test_evidence_add ON test_evidence FOR INSERT WITH CHECK (
  uploaded_by = app.current_user_id() AND
  CASE WHEN execution_id IS NOT NULL THEN app.can_see_execution(execution_id)
       WHEN job_id IS NOT NULL THEN app.has_permission('automation.run') AND app.can_access_project(project_id)
       ELSE app.has_permission('defect.create') AND app.can_access_project(project_id) END);
