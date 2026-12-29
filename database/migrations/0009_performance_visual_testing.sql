-- Performance, visual and accessibility tests. They are collections like those of 0008_api_database_testing.sql.

ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_type_check,
  ADD CONSTRAINT automation_jobs_type_check CHECK (type IN ('browser.run', 'browser.record', 'browser.explore', 'api.run', 'database.run', 'performance.run', 'visual.run'));
ALTER TABLE service_collections DROP CONSTRAINT service_collections_kind_check,
  ADD CONSTRAINT service_collections_kind_check CHECK (kind IN ('api', 'database', 'performance', 'visual'));

-- The figures of a load test: totals, percentiles and their course over time.
ALTER TABLE automation_results ADD COLUMN metrics jsonb;

ALTER TABLE test_evidence ADD CONSTRAINT test_evidence_id_project_key UNIQUE (id, project_id);
ALTER TABLE service_tests ADD CONSTRAINT service_tests_id_project_key UNIQUE (id, project_id);

-- The picture of a page that a person approved. Each environment has its own, because their data differs.
CREATE TABLE visual_baselines (
  test_id        uuid NOT NULL,
  environment_id uuid NOT NULL,
  project_id     uuid NOT NULL,
  evidence_id    uuid NOT NULL,
  approved_by    uuid NOT NULL REFERENCES users (id),
  approved_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (test_id, environment_id),
  FOREIGN KEY (test_id, project_id) REFERENCES service_tests (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (evidence_id, project_id) REFERENCES test_evidence (id, project_id) ON DELETE CASCADE
);
CREATE INDEX visual_baselines_project_idx ON visual_baselines (project_id);
CREATE INDEX visual_baselines_evidence_idx ON visual_baselines (evidence_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON visual_baselines TO qorvex_app;
ALTER TABLE visual_baselines ENABLE ROW LEVEL SECURITY;
CREATE POLICY visual_baselines_read ON visual_baselines FOR SELECT USING (app.has_permission('automation.view') AND app.can_access_project(project_id));
CREATE POLICY visual_baselines_write ON visual_baselines USING (app.has_permission('automation.manage') AND app.can_access_project(project_id))
  WITH CHECK (app.has_permission('automation.manage') AND app.can_access_project(project_id) AND approved_by = app.current_user_id());
