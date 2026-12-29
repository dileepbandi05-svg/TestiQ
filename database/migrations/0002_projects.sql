CREATE TABLE projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description     text NOT NULL DEFAULT '',
  application_url text CHECK (application_url ~* '^https?://'),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by      uuid REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX projects_name_key ON projects (lower(name));

CREATE TABLE project_settings (
  project_id    uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  timezone      text NOT NULL DEFAULT 'UTC',
  autonomy_mode text NOT NULL DEFAULT 'assist'
                CHECK (autonomy_mode IN ('assist', 'supervised', 'restricted_autopilot')),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  added_by   uuid REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user_idx ON project_members (user_id);

CREATE TABLE environments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  kind              text NOT NULL CHECK (kind IN ('development', 'testing', 'staging', 'production')),
  base_url          text NOT NULL CHECK (base_url ~* '^https?://'),
  login_url         text CHECK (login_url ~* '^https?://'),
  auth_username     text,
  -- AES-256-GCM envelope produced by the API. The plain value never reaches the database.
  auth_password_enc bytea,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);
CREATE UNIQUE INDEX environments_name_key ON environments (project_id, lower(name));

CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER project_settings_touch BEFORE UPDATE ON project_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER environments_touch BEFORE UPDATE ON environments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Project isolation. Admin Testers reach every project; everyone else needs a membership row.
CREATE FUNCTION app.can_access_project(p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT app.has_permission('project.manage')
      OR (app.has_permission('project.view') AND EXISTS (
            SELECT 1 FROM public.project_members m
            WHERE m.project_id = p AND m.user_id = app.current_user_id()))
$$;

CREATE FUNCTION app.shares_project_with(other uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.project_members a JOIN public.project_members b USING (project_id)
    WHERE a.user_id = app.current_user_id() AND b.user_id = other)
$$;
