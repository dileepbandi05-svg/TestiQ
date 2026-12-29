CREATE TABLE audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid REFERENCES users (id),
  -- No foreign key: an audit record must outlive the project it describes.
  project_id  uuid,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text,
  outcome     text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied')),
  details     jsonb NOT NULL DEFAULT '{}',
  request_id  text,
  ip_address  inet
);
CREATE INDEX audit_logs_time_idx ON audit_logs (occurred_at DESC);
CREATE INDEX audit_logs_project_idx ON audit_logs (project_id, occurred_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, occurred_at DESC);

CREATE FUNCTION app.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_change();

CREATE TABLE system_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER system_settings_touch BEFORE UPDATE ON system_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Table privileges for the API role. Anything not granted here is impossible for the API.
GRANT SELECT ON roles, permissions, role_permissions TO qorvex_app;
GRANT SELECT, INSERT, UPDATE ON users, projects, project_settings, system_settings TO qorvex_app;
GRANT SELECT, INSERT, DELETE ON project_members TO qorvex_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON environments TO qorvex_app;
GRANT SELECT, INSERT ON audit_logs TO qorvex_app;

ALTER TABLE users            ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects         ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members  ENABLE ROW LEVEL SECURITY;
ALTER TABLE environments     ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_settings  ENABLE ROW LEVEL SECURITY;

CREATE POLICY users_read ON users FOR SELECT USING (
  id = app.current_user_id() OR app.has_permission('user.view') OR app.shares_project_with(id));
CREATE POLICY users_insert ON users FOR INSERT WITH CHECK (app.has_permission('user.manage'));
CREATE POLICY users_update ON users FOR UPDATE USING (app.has_permission('user.manage'));

CREATE POLICY projects_read ON projects FOR SELECT USING (app.can_access_project(id));
CREATE POLICY projects_insert ON projects FOR INSERT WITH CHECK (app.has_permission('project.manage'));
CREATE POLICY projects_update ON projects FOR UPDATE USING (app.has_permission('project.manage'));

CREATE POLICY settings_read ON project_settings FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY settings_insert ON project_settings FOR INSERT WITH CHECK (app.has_permission('project.manage'));
CREATE POLICY settings_update ON project_settings FOR UPDATE USING (app.has_permission('project.manage'));

CREATE POLICY members_read ON project_members FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY members_insert ON project_members FOR INSERT WITH CHECK (app.has_permission('member.manage'));
CREATE POLICY members_delete ON project_members FOR DELETE USING (app.has_permission('member.manage'));

CREATE POLICY environments_read ON environments FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY environments_insert ON environments FOR INSERT
  WITH CHECK (app.has_permission('environment.manage') AND app.can_access_project(project_id));
CREATE POLICY environments_update ON environments FOR UPDATE
  USING (app.has_permission('environment.manage') AND app.can_access_project(project_id));
CREATE POLICY environments_delete ON environments FOR DELETE
  USING (app.has_permission('environment.manage') AND app.can_access_project(project_id));

CREATE POLICY audit_read ON audit_logs FOR SELECT USING (app.has_permission('audit.view'));
-- A user can only write audit records as themselves.
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (actor_id = app.current_user_id());

CREATE POLICY system_settings_all ON system_settings
  USING (app.has_permission('settings.manage')) WITH CHECK (app.has_permission('settings.manage'));
