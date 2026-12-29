-- The Playwright framework of a project: which approach it follows, and what its files may be.

CREATE TABLE automation_frameworks (
  project_id uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  approach   text NOT NULL CHECK (approach IN ('plain', 'page_objects', 'data_driven', 'keyword_driven', 'hybrid')),
  -- Feature files with Cucumber's language. Playwright Test runs them.
  bdd        boolean NOT NULL DEFAULT false,
  reports    text[] NOT NULL DEFAULT '{html,allure}' CHECK (reports <@ ARRAY['html', 'allure']),
  updated_by uuid NOT NULL REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (approach <> 'plain' OR NOT bdd)
);
CREATE TRIGGER automation_frameworks_touch BEFORE UPDATE ON automation_frameworks FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON automation_frameworks TO qorvex_app;
ALTER TABLE automation_frameworks ENABLE ROW LEVEL SECURITY;
CREATE POLICY automation_frameworks_read ON automation_frameworks FOR SELECT USING (app.has_permission('automation.view') AND app.can_access_project(project_id));
CREATE POLICY automation_frameworks_write ON automation_frameworks USING (app.has_permission('automation.manage') AND app.can_access_project(project_id));

ALTER TABLE automation_files DROP CONSTRAINT automation_files_path_check,
  ADD CONSTRAINT automation_files_path_check CHECK (length(path) <= 200 AND path ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.(ts|json|csv|feature)$');
-- 'framework' marks the shared files that TEST IQ keeps up to date.
ALTER TABLE automation_files DROP CONSTRAINT automation_files_source_check,
  ADD CONSTRAINT automation_files_source_check CHECK (source IN ('manual', 'recorder', 'editor', 'ai', 'framework'));

ALTER TABLE browser_configurations
  ADD COLUMN device text CHECK (length(device) BETWEEN 1 AND 60),
  ADD COLUMN fully_parallel boolean NOT NULL DEFAULT false;

ALTER TABLE test_plans DROP CONSTRAINT test_plans_kind_check, ADD CONSTRAINT test_plans_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'release'));
ALTER TABLE test_executions DROP CONSTRAINT test_executions_kind_check, ADD CONSTRAINT test_executions_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'release', 'retest'));
ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_kind_check, ADD CONSTRAINT automation_jobs_kind_check CHECK (kind IN ('smoke', 'sanity', 'regression', 'functional', 'release', 'retest'));
