-- Identity: exactly three application roles, permissions, users.
-- Runs as the schema owner. The API connects as qorvex_app, which owns nothing and cannot bypass RLS.

CREATE SCHEMA app;
GRANT USAGE ON SCHEMA public, app TO qorvex_app;

CREATE FUNCTION app.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE roles (
  key         text PRIMARY KEY CHECK (key IN ('admin_tester', 'senior_tester', 'junior_tester')),
  name        text NOT NULL UNIQUE,
  description text NOT NULL
);

CREATE TABLE permissions (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text NOT NULL
);

CREATE TABLE role_permissions (
  role_key       text NOT NULL REFERENCES roles (key),
  permission_key text NOT NULL REFERENCES permissions (key),
  PRIMARY KEY (role_key, permission_key)
);

CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject text NOT NULL UNIQUE,
  email        text NOT NULL,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  role_key     text NOT NULL REFERENCES roles (key),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE INDEX users_role_idx ON users (role_key);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

INSERT INTO roles VALUES
  ('admin_tester',  'Admin Tester',  'Manages projects, users, environments, integrations and policies'),
  ('senior_tester', 'Senior Tester', 'Manages testing activity, reviews failures and approves assigned workflows'),
  ('junior_tester', 'Junior Tester', 'Executes assigned tests, submits defects and uploads evidence');

INSERT INTO permissions VALUES
  ('project.manage',     'Create, edit and archive projects'),
  ('project.view',       'View projects the user can access'),
  ('member.manage',      'Add and remove project members'),
  ('environment.manage', 'Configure project environments and their credentials'),
  ('user.view',          'List users'),
  ('user.manage',        'Create users, change roles and deactivate accounts'),
  ('audit.view',         'Read the audit log'),
  ('settings.manage',    'Change system settings');

INSERT INTO role_permissions
SELECT 'admin_tester', key FROM permissions
UNION ALL SELECT 'senior_tester', unnest(ARRAY['project.view', 'user.view'])
UNION ALL SELECT 'junior_tester', 'project.view';

-- Request identity. The API sets app.user_id per transaction; the role is always read from
-- the users table, so the API cannot claim a role that the user does not hold.
CREATE FUNCTION app.current_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app.has_permission(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    JOIN public.role_permissions rp ON rp.role_key = u.role_key
    WHERE u.id = app.current_user_id() AND u.is_active AND rp.permission_key = p)
$$;

-- The only lookup possible before an identity is set.
CREATE FUNCTION app.resolve_user(subject text)
RETURNS TABLE (id uuid, email text, display_name text, role_key text, is_active boolean, permissions text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.id, u.email, u.display_name, u.role_key, u.is_active,
         ARRAY(SELECT rp.permission_key FROM public.role_permissions rp
               WHERE rp.role_key = u.role_key ORDER BY 1)
  FROM public.users u WHERE u.auth_subject = subject
$$;
