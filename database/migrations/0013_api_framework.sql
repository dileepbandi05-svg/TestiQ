-- The Rest Assured framework of a project: Java files below api/, the endpoints of the application and what the runs really asked it.

ALTER TABLE automation_files DROP CONSTRAINT automation_files_path_check,
  ADD CONSTRAINT automation_files_path_check CHECK (length(path) <= 200 AND (
    path ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv|feature)$'
    OR path ~ '^api/(pom\.xml|(src/test|suites)(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(java|xml|properties|ITestNGListener))$')),
  -- Which program runs a file. Neither gets the files of the other.
  ADD COLUMN engine text NOT NULL GENERATED ALWAYS AS (CASE WHEN path ~ '^api/(pom\.xml$|suites/|src/test/)' THEN 'java' ELSE 'playwright' END) STORED,
  ALTER COLUMN is_test SET EXPRESSION AS (path ~ '\.spec\.ts$' OR path ~ '^api/src/test/java/tests/(.+/)?[A-Za-z0-9_]+Test\.java$');

CREATE TABLE api_frameworks (
  project_id uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  -- Feature files. TestNG runs them, so a project never needs Cucumber.
  cucumber   boolean NOT NULL DEFAULT false,
  -- Test classes that run at the same time.
  threads    integer NOT NULL DEFAULT 4 CHECK (threads BETWEEN 1 AND 8),
  updated_by uuid NOT NULL REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER api_frameworks_touch BEFORE UPDATE ON api_frameworks FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- What the OpenAPI document of the application says.
CREATE TABLE api_endpoints (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  method     text NOT NULL CHECK (method IN ('GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path       text NOT NULL CHECK (path ~ '^/' AND length(path) <= 500),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  area       text NOT NULL CHECK (length(area) BETWEEN 1 AND 100),
  secured    boolean NOT NULL,
  statuses   integer[] NOT NULL DEFAULT '{}',
  -- Parameters, body and answers with every reference filled in.
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When the definition last became another one.
  changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, method, path)
);

-- Every request that a test really sent. The path is the one with placeholders, so it holds no data.
CREATE TABLE api_calls (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id  uuid NOT NULL,
  job_id      uuid NOT NULL,
  result_id   uuid NOT NULL REFERENCES automation_results (id) ON DELETE CASCADE,
  method      text NOT NULL,
  path        text NOT NULL,
  status      integer NOT NULL,
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE
);
CREATE INDEX api_calls_endpoint_idx ON api_calls (project_id, method, path);
CREATE INDEX api_calls_result_idx ON api_calls (result_id);
CREATE INDEX api_calls_job_idx ON api_calls (job_id);

-- The automated result that a defect was reported from. Later failures of the same test show the defect as well.
ALTER TABLE defects ADD COLUMN automation_result_id uuid REFERENCES automation_results (id) ON DELETE SET NULL;
CREATE INDEX defects_automation_result_idx ON defects (automation_result_id) WHERE automation_result_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON api_frameworks TO qorvex_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON api_endpoints, api_calls TO qorvex_app;
DO $$
DECLARE t text; p text;
BEGIN
  FOR t, p IN SELECT * FROM (VALUES ('api_frameworks', 'automation.manage'), ('api_endpoints', 'automation.manage'), ('api_calls', 'automation.run')) v LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app.has_permission(''automation.view'') AND app.can_access_project(project_id))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))', t || '_write', t, p);
  END LOOP;
END $$;

ALTER TABLE test_plans DROP CONSTRAINT test_plans_kind_check, ADD CONSTRAINT test_plans_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'negative', 'release'));
ALTER TABLE test_executions DROP CONSTRAINT test_executions_kind_check, ADD CONSTRAINT test_executions_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'negative', 'release', 'retest'));
ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_kind_check, ADD CONSTRAINT automation_jobs_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'negative', 'release', 'retest'));
ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_type_check,
  ADD CONSTRAINT automation_jobs_type_check CHECK (type IN ('browser.run', 'browser.record', 'browser.explore', 'api.run', 'database.run', 'performance.run', 'visual.run', 'android.run', 'java.run'));
ALTER TABLE ai_analysis DROP CONSTRAINT ai_analysis_task_check,
  ADD CONSTRAINT ai_analysis_task_check CHECK (task IN ('requirement_analysis', 'test_generation', 'failure_analysis', 'defect_triage', 'script_generation', 'assistant', 'command', 'api_scenarios'));
-- 'generator' marks files that TEST IQ wrote from an OpenAPI document.
ALTER TABLE automation_files DROP CONSTRAINT automation_files_source_check,
  ADD CONSTRAINT automation_files_source_check CHECK (source IN ('manual', 'recorder', 'editor', 'ai', 'framework', 'generator'));
