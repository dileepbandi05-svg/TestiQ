-- Android tests. They are collections like those of 0008_api_database_testing.sql. `connection` then names the app.

ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_type_check,
  ADD CONSTRAINT automation_jobs_type_check CHECK (type IN ('browser.run', 'browser.record', 'browser.explore', 'api.run', 'database.run', 'performance.run', 'visual.run', 'android.run'));
ALTER TABLE service_collections DROP CONSTRAINT service_collections_kind_check,
  ADD CONSTRAINT service_collections_kind_check CHECK (kind IN ('api', 'database', 'performance', 'visual', 'android'));
ALTER TABLE service_collections DROP CONSTRAINT service_collections_check,
  ADD CONSTRAINT service_collections_check CHECK ((kind IN ('database', 'android')) = (connection IS NOT NULL));

-- Builds of an app. Collections name the app and always run its newest build.
CREATE TABLE android_apps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- An app that is already on the device. Empty for an uploaded file.
  package     text CHECK (package ~ '^[A-Za-z]\w*(\.[A-Za-z]\w*)+$' AND length(package) <= 200),
  file_name   text,
  size_bytes  bigint,
  sha256      text,
  uploaded_by uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((package IS NULL) = (file_name IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL))
);
CREATE INDEX android_apps_name_idx ON android_apps (project_id, lower(name), created_at DESC);
GRANT SELECT, INSERT, DELETE ON android_apps TO qorvex_app;
ALTER TABLE android_apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY android_apps_read ON android_apps FOR SELECT USING (app.has_permission('automation.view') AND app.can_access_project(project_id));
CREATE POLICY android_apps_write ON android_apps USING (app.has_permission('automation.manage') AND app.can_access_project(project_id));
