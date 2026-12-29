-- Git repositories, CI/CD pipelines and schedules.

-- A repository that TEST IQ reads. Its files are never copied: only commits, pull requests and names of changed files.
CREATE TABLE git_repositories (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('github', 'gitlab', 'azure')),
  api_url      text NOT NULL CHECK (api_url ~* '^https?://' AND length(api_url) <= 300),
  -- owner/name, group/subgroup/name, or organisation/project/name
  path         text NOT NULL CHECK (length(path) BETWEEN 3 AND 300),
  branch       text NOT NULL CHECK (length(btrim(branch)) BETWEEN 1 AND 200),
  -- AES-256-GCM envelope produced by the API. The plain value never reaches the database.
  token_enc    bytea,
  -- Which tests belong to which files: [{"pattern": "src/login/**", "tag": "login"}]
  areas        jsonb NOT NULL DEFAULT '[]',
  connected_by uuid NOT NULL REFERENCES users (id),
  -- The first check only learns what is there. Later ones start pipelines.
  checked_at   timestamptz,
  tried_at     timestamptz,
  check_error  text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);
CREATE UNIQUE INDEX git_repositories_path_key ON git_repositories (project_id, provider, lower(api_url), lower(path));
CREATE TRIGGER git_repositories_touch BEFORE UPDATE ON git_repositories FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE git_commits (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL,
  project_id    uuid NOT NULL,
  sha           text NOT NULL CHECK (sha ~ '^[0-9a-f]{40,64}$'),
  message       text NOT NULL,
  author        text NOT NULL,
  committed_at  timestamptz NOT NULL,
  url           text NOT NULL DEFAULT '',
  -- [{"path", "status"}], read when someone opens the commit.
  files         jsonb,
  UNIQUE (repository_id, sha),
  FOREIGN KEY (repository_id, project_id) REFERENCES git_repositories (id, project_id) ON DELETE CASCADE
);
CREATE INDEX git_commits_time_idx ON git_commits (project_id, committed_at DESC);

CREATE TABLE git_pull_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL,
  project_id    uuid NOT NULL,
  number        integer NOT NULL,
  title         text NOT NULL,
  author        text NOT NULL,
  state         text NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
  source_branch text NOT NULL,
  target_branch text NOT NULL,
  head_sha      text NOT NULL,
  url           text NOT NULL DEFAULT '',
  changed_at    timestamptz NOT NULL,
  -- As for commits, for the version `files_sha`.
  files         jsonb,
  files_sha     text,
  UNIQUE (repository_id, number),
  FOREIGN KEY (repository_id, project_id) REFERENCES git_repositories (id, project_id) ON DELETE CASCADE
);
CREATE INDEX git_pull_requests_time_idx ON git_pull_requests (project_id, changed_at DESC);

-- A set of tests that runs together against one environment, and the gate that decides whether the result is good enough.
CREATE TABLE ci_cd_pipelines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  environment_id       uuid,
  configuration_id     uuid REFERENCES browser_configurations (id) ON DELETE SET NULL,
  -- [{"type": "browser", "tag"?}, {"type": "collection", "collectionId"}]
  steps                jsonb NOT NULL,
  min_pass_rate        integer NOT NULL DEFAULT 100 CHECK (min_pass_rate BETWEEN 1 AND 100),
  block_on_critical    boolean NOT NULL DEFAULT false,
  repository_id        uuid,
  on_commit            boolean NOT NULL DEFAULT false,
  on_pull_request      boolean NOT NULL DEFAULT false,
  report_status        boolean NOT NULL DEFAULT false,
  -- An Admin Tester agreed that it runs against production without asking each time.
  confirmed_production boolean NOT NULL DEFAULT false,
  -- Of the token with which a CI system starts it.
  token_hash           bytea UNIQUE,
  archived_at          timestamptz,
  -- Runs that nobody starts by hand use the rights of this person.
  updated_by           uuid NOT NULL REFERENCES users (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id),
  FOREIGN KEY (repository_id, project_id) REFERENCES git_repositories (id, project_id) ON DELETE SET NULL (repository_id)
);
CREATE UNIQUE INDEX ci_cd_pipelines_name_key ON ci_cd_pipelines (project_id, lower(name)) WHERE archived_at IS NULL;
CREATE INDEX ci_cd_pipelines_repository_idx ON ci_cd_pipelines (repository_id);
CREATE TRIGGER ci_cd_pipelines_touch BEFORE UPDATE ON ci_cd_pipelines FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE ci_cd_pipeline_runs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number            integer NOT NULL,
  pipeline_id       uuid NOT NULL,
  -- 'ci' is a call with the pipeline's token.
  trigger           text NOT NULL CHECK (trigger IN ('person', 'ci', 'commit', 'pull_request', 'schedule')),
  commit_sha        text CHECK (commit_sha ~ '^[0-9a-f]{40,64}$'),
  branch            text NOT NULL DEFAULT '',
  pull_number       integer,
  status            text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'passed', 'failed', 'cancelled', 'error')),
  error             text NOT NULL DEFAULT '',
  -- The gate as it was when the run started.
  min_pass_rate     integer NOT NULL,
  block_on_critical boolean NOT NULL,
  -- What the gate found: [{"check", "ok", "limit", "actual"}]
  checks            jsonb NOT NULL DEFAULT '[]',
  -- The state sent to the Git host: '' when not wanted.
  report            text NOT NULL DEFAULT '' CHECK (report IN ('', 'due', 'sent', 'failed')),
  report_error      text NOT NULL DEFAULT '',
  report_tries      integer NOT NULL DEFAULT 0,
  created_by        uuid NOT NULL REFERENCES users (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (pipeline_id, project_id) REFERENCES ci_cd_pipelines (id, project_id) ON DELETE CASCADE,
  CHECK ((finished_at IS NULL) = (status = 'running'))
);
CREATE INDEX ci_cd_pipeline_runs_pipeline_idx ON ci_cd_pipeline_runs (pipeline_id, number DESC);
CREATE INDEX ci_cd_pipeline_runs_report_idx ON ci_cd_pipeline_runs (report) WHERE report = 'due';
CREATE TRIGGER ci_cd_pipeline_runs_number BEFORE INSERT ON ci_cd_pipeline_runs FOR EACH ROW EXECUTE FUNCTION app.assign_number();

ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_origin_check,
  ADD CONSTRAINT automation_jobs_origin_check CHECK (origin IN ('dashboard', 'editor', 'pipeline')),
  ADD COLUMN pipeline_run_id uuid,
  ADD FOREIGN KEY (pipeline_run_id, project_id) REFERENCES ci_cd_pipeline_runs (id, project_id);
CREATE INDEX automation_jobs_pipeline_idx ON automation_jobs (pipeline_run_id) WHERE pipeline_run_id IS NOT NULL;

-- Applies the gate when the last job of a pipeline run has ended, however it ended. Jobs that end at the same moment
-- wait for each other on the row of the run, so exactly one of them sees that all are done.
CREATE FUNCTION app.settle_pipeline_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  run public.ci_cd_pipeline_runs; open_jobs int; bad int; cancelled int; done int; passed int; critical int; rate numeric; found jsonb;
BEGIN
  SELECT * INTO run FROM public.ci_cd_pipeline_runs WHERE id = NEW.pipeline_run_id FOR UPDATE;
  IF run.status <> 'running' THEN RETURN NULL; END IF;
  SELECT count(*) FILTER (WHERE finished_at IS NULL), count(*) FILTER (WHERE status = 'error'), count(*) FILTER (WHERE status = 'cancelled')
    INTO open_jobs, bad, cancelled FROM public.automation_jobs WHERE pipeline_run_id = run.id;
  IF open_jobs > 0 THEN RETURN NULL; END IF;

  SELECT count(*) FILTER (WHERE r.status <> 'skipped'), count(*) FILTER (WHERE r.status = 'passed') INTO done, passed
    FROM public.automation_results r JOIN public.automation_jobs j ON j.id = r.job_id WHERE j.pipeline_run_id = run.id;
  -- Rounded down, so that 99.96% never shows as 100%.
  rate := CASE WHEN done = 0 THEN 0 ELSE floor(passed * 1000.0 / done) / 10 END;
  found := jsonb_build_array(
    jsonb_build_object('check', 'jobs', 'ok', bad = 0, 'limit', 0, 'actual', bad),
    jsonb_build_object('check', 'pass_rate', 'ok', done > 0 AND passed * 100 >= run.min_pass_rate * done, 'limit', run.min_pass_rate, 'actual', rate));
  IF run.block_on_critical THEN
    SELECT count(*) INTO critical FROM public.defects WHERE project_id = run.project_id AND severity = 'critical' AND status NOT IN ('closed', 'rejected');
    found := found || jsonb_build_object('check', 'critical_defects', 'ok', critical = 0, 'limit', 0, 'actual', critical);
  END IF;
  UPDATE public.ci_cd_pipeline_runs SET finished_at = now(), checks = found,
    status = CASE WHEN cancelled > 0 THEN 'cancelled' WHEN found @> '[{"ok": false}]' THEN 'failed' ELSE 'passed' END,
    report = CASE WHEN report = '' THEN '' ELSE 'due' END, report_tries = 0, report_error = ''
    WHERE id = run.id;
  RETURN NULL;
END $$;
CREATE TRIGGER automation_jobs_settle AFTER UPDATE OF status ON automation_jobs FOR EACH ROW
  WHEN (NEW.pipeline_run_id IS NOT NULL AND NEW.finished_at IS NOT NULL AND OLD.finished_at IS NULL) EXECUTE FUNCTION app.settle_pipeline_run();

-- When a schedule is due next. Clock times are those of the time zone, also when daylight saving changes.
CREATE FUNCTION app.next_run(every_minutes int, days int[], at_time time, zone text, after timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN every_minutes IS NOT NULL THEN after + make_interval(mins => every_minutes)
    ELSE (SELECT min(t) FROM generate_series(0, 8) d, LATERAL (SELECT (after AT TIME ZONE zone)::date + d AS day) x, LATERAL (SELECT (day + at_time) AT TIME ZONE zone AS t) y
          WHERE t > after AND extract(dow FROM day)::int = ANY (days)) END
$$;

CREATE TABLE schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  pipeline_id   uuid NOT NULL,
  -- Either an interval, or weekdays (0 is Sunday) with a clock time.
  every_minutes integer CHECK (every_minutes BETWEEN 15 AND 1440),
  days          integer[] NOT NULL DEFAULT '{}' CHECK (days <@ ARRAY[0, 1, 2, 3, 4, 5, 6]),
  at_time       time,
  timezone      text NOT NULL,
  enabled       boolean NOT NULL DEFAULT true,
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  last_run_id   uuid REFERENCES ci_cd_pipeline_runs (id) ON DELETE SET NULL,
  -- Why the last due time started nothing.
  last_problem  text NOT NULL DEFAULT '',
  updated_by    uuid NOT NULL REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (pipeline_id, project_id) REFERENCES ci_cd_pipelines (id, project_id) ON DELETE CASCADE,
  CHECK ((every_minutes IS NOT NULL) <> (cardinality(days) > 0 AND at_time IS NOT NULL))
);
CREATE UNIQUE INDEX schedules_name_key ON schedules (project_id, lower(name));
CREATE INDEX schedules_pipeline_idx ON schedules (pipeline_id);
CREATE INDEX schedules_due_idx ON schedules (next_run_at) WHERE enabled;
CREATE TRIGGER schedules_touch BEFORE UPDATE ON schedules FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE FUNCTION app.plan_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.next_run_at := CASE WHEN NEW.enabled THEN app.next_run(NEW.every_minutes, NEW.days, NEW.at_time, NEW.timezone, now()) END;
  RETURN NEW;
END $$;
CREATE TRIGGER schedules_plan BEFORE INSERT OR UPDATE OF every_minutes, days, at_time, timezone, enabled ON schedules FOR EACH ROW EXECUTE FUNCTION app.plan_schedule();

-- What the server does by itself, across projects and without a signed-in person. Each function hands out ids and the
-- person whose rights apply; everything after that passes the policies below like any other request.
CREATE FUNCTION app.due_schedules() RETURNS TABLE (id uuid, project_id uuid, pipeline_id uuid, user_id uuid, last_run_id uuid, due timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH ready AS (
    SELECT s.id, s.next_run_at AS due FROM public.schedules s JOIN public.projects p ON p.id = s.project_id
    WHERE s.enabled AND s.next_run_at <= now() AND p.status = 'active' ORDER BY s.next_run_at LIMIT 20 FOR UPDATE OF s SKIP LOCKED)
  UPDATE public.schedules s SET next_run_at = app.next_run(s.every_minutes, s.days, s.at_time, s.timezone, now())
  FROM ready WHERE s.id = ready.id
  RETURNING s.id, s.project_id, s.pipeline_id, s.updated_by, s.last_run_id, ready.due
$$;
CREATE FUNCTION app.schedule_done(p_id uuid, p_run uuid, p_problem text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.schedules SET last_run_at = CASE WHEN p_run IS NULL THEN last_run_at ELSE now() END, last_run_id = coalesce(p_run, last_run_id), last_problem = p_problem WHERE id = p_id
$$;
CREATE FUNCTION app.pipeline_by_token(p_token_hash bytea) RETURNS TABLE (id uuid, project_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT l.id, l.project_id, l.updated_by FROM public.ci_cd_pipelines l WHERE l.token_hash = p_token_hash AND l.archived_at IS NULL
$$;
-- The person who connected the repository, or another Admin Tester once that account cannot do it any more.
CREATE FUNCTION app.repository_owner(p_connected_by uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.id FROM public.users u JOIN public.role_permissions rp ON rp.role_key = u.role_key AND rp.permission_key = 'environment.manage'
  WHERE u.is_active ORDER BY u.id = p_connected_by DESC, u.created_at LIMIT 1
$$;
-- With an id, that repository. Without, those whose time has come. Without a token, hosts allow few requests.
CREATE FUNCTION app.repositories_to_check(p_id uuid) RETURNS TABLE (id uuid, project_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.id, r.project_id, app.repository_owner(r.connected_by) FROM public.git_repositories r JOIN public.projects p ON p.id = r.project_id
  WHERE CASE WHEN p_id IS NOT NULL THEN r.id = p_id
    ELSE p.status = 'active' AND (r.tried_at IS NULL OR r.tried_at < now() - CASE WHEN r.token_enc IS NULL THEN interval '5 minutes' ELSE interval '1 minute' END) END
$$;
CREATE FUNCTION app.reports_due() RETURNS TABLE (id uuid, project_id uuid, repository_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.id, x.project_id, r.id, app.repository_owner(r.connected_by) FROM public.ci_cd_pipeline_runs x
    JOIN public.ci_cd_pipelines l ON l.id = x.pipeline_id JOIN public.git_repositories r ON r.id = l.repository_id
  WHERE x.report = 'due' ORDER BY x.created_at LIMIT 20
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON git_repositories, schedules TO qorvex_app;
GRANT SELECT, INSERT, UPDATE ON git_commits, git_pull_requests, ci_cd_pipelines, ci_cd_pipeline_runs TO qorvex_app;

DO $$
DECLARE t text; p text;
BEGIN
  FOR t, p IN SELECT * FROM (VALUES
    ('git_repositories', 'environment.manage'), ('git_commits', 'environment.manage'), ('git_pull_requests', 'environment.manage'),
    ('ci_cd_pipelines', 'automation.manage'), ('ci_cd_pipeline_runs', 'automation.run'), ('schedules', 'automation.manage')) v LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app.has_permission(''automation.view'') AND app.can_access_project(project_id))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))', t || '_write', t, p);
  END LOOP;
END $$;
