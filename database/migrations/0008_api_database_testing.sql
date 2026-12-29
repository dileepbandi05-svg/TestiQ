-- API and database testing: collections of tests, database connections and secrets of an environment.
-- Runs, results, logs and evidence use the tables of 0005_browser_automation.sql.

ALTER TABLE automation_jobs DROP CONSTRAINT automation_jobs_type_check,
  ADD CONSTRAINT automation_jobs_type_check CHECK (type IN ('browser.run', 'browser.record', 'browser.explore', 'api.run', 'database.run'));

-- Values such as API keys, used in tests as {{name}}. Write-only through the API.
CREATE TABLE environment_secrets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  name           text NOT NULL CHECK (name ~ '^[A-Za-z_][A-Za-z0-9_]{0,59}$' AND name NOT IN ('username', 'password', 'uuid', 'timestamp')),
  -- AES-256-GCM envelope produced by the API.
  value_enc      bytea NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (environment_id, name),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
CREATE INDEX environment_secrets_project_idx ON environment_secrets (project_id);
CREATE TRIGGER environment_secrets_touch BEFORE UPDATE ON environment_secrets FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE database_connections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL,
  environment_id uuid NOT NULL,
  -- Collections name a connection, so that the same tests run in every environment.
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  engine         text NOT NULL CHECK (engine IN ('postgresql', 'mysql')),
  host           text NOT NULL CHECK (host ~ '^[A-Za-z0-9._:-]{1,253}$'),
  port           integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database_name  text NOT NULL CHECK (length(database_name) BETWEEN 1 AND 128),
  username       text NOT NULL CHECK (length(username) BETWEEN 1 AND 128),
  password_enc   bytea,
  -- 'require' encrypts without checking the certificate, 'verify' also checks it.
  tls            text NOT NULL DEFAULT 'off' CHECK (tls IN ('off', 'require', 'verify')),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX database_connections_name_key ON database_connections (environment_id, lower(name));
CREATE INDEX database_connections_project_idx ON database_connections (project_id);
CREATE TRIGGER database_connections_touch BEFORE UPDATE ON database_connections FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE service_collections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('api', 'database')),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  connection  text CHECK (length(btrim(connection)) BETWEEN 1 AND 60),
  created_by  uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id),
  CHECK ((kind = 'database') = (connection IS NOT NULL))
);
CREATE UNIQUE INDEX service_collections_name_key ON service_collections (project_id, kind, lower(name));
CREATE TRIGGER service_collections_touch BEFORE UPDATE ON service_collections FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE service_tests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL,
  collection_id uuid NOT NULL,
  position      integer NOT NULL CHECK (position > 0),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  -- The request or query with its checks. Refers to secrets by name only.
  definition    jsonb NOT NULL,
  test_case_id  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (collection_id, position) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (collection_id, project_id) REFERENCES service_collections (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE SET NULL (test_case_id)
);
CREATE INDEX service_tests_project_idx ON service_tests (project_id);
CREATE INDEX service_tests_case_idx ON service_tests (test_case_id);
CREATE TRIGGER service_tests_touch BEFORE UPDATE ON service_tests FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON environment_secrets, database_connections, service_collections, service_tests TO qorvex_app;

DO $$
DECLARE t text; p text;
BEGIN
  FOR t, p IN SELECT * FROM (VALUES
    ('environment_secrets', 'environment.manage'), ('database_connections', 'environment.manage'),
    ('service_collections', 'automation.manage'), ('service_tests', 'automation.manage')) v LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app.has_permission(''automation.view'') AND app.can_access_project(project_id))', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))', t || '_write', t, p);
  END LOOP;
END $$;
