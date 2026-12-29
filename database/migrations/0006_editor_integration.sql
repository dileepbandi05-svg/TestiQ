-- Editors such as VS Code, and the local agents they started.

-- One row per sign-in of an editor. Revoking it also ends that sign-in.
CREATE TABLE editor_integrations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id),
  -- The sign-in session (sid claim) the editor's tokens belong to.
  session_id        text NOT NULL UNIQUE CHECK (length(session_id) BETWEEN 1 AND 100),
  editor            text NOT NULL CHECK (length(editor) <= 80),
  editor_version    text NOT NULL CHECK (length(editor_version) <= 40),
  extension_version text NOT NULL CHECK (length(extension_version) <= 40),
  device_name       text NOT NULL CHECK (length(device_name) <= 100),
  platform          text NOT NULL CHECK (length(platform) <= 40),
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz
);
CREATE INDEX editor_integrations_user_idx ON editor_integrations (user_id);

-- The local agent paired with an editor. Runs local jobs on that computer.
CREATE TABLE local_agents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  editor_id    uuid NOT NULL UNIQUE REFERENCES editor_integrations (id),
  version      text NOT NULL CHECK (length(version) <= 40),
  capabilities jsonb NOT NULL DEFAULT '{}' CHECK (length(capabilities::text) <= 10000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE automation_jobs ADD COLUMN agent_id uuid REFERENCES local_agents (id),
  ADD CHECK (agent_id IS NULL OR runner = 'local');

GRANT SELECT, INSERT, UPDATE ON editor_integrations, local_agents TO qorvex_app;
ALTER TABLE editor_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE local_agents ENABLE ROW LEVEL SECURITY;
CREATE POLICY editor_integrations_read ON editor_integrations FOR SELECT
  USING (user_id = app.current_user_id() OR app.has_permission('user.manage'));
CREATE POLICY editor_integrations_add ON editor_integrations FOR INSERT WITH CHECK (user_id = app.current_user_id());
CREATE POLICY editor_integrations_update ON editor_integrations FOR UPDATE
  USING (user_id = app.current_user_id() OR app.has_permission('user.manage'));
CREATE POLICY local_agents_read ON local_agents FOR SELECT
  USING (EXISTS (SELECT 1 FROM editor_integrations e WHERE e.id = editor_id));
CREATE POLICY local_agents_write ON local_agents
  USING (EXISTS (SELECT 1 FROM editor_integrations e WHERE e.id = editor_id AND e.user_id = app.current_user_id()));

-- A revoked editor stays revoked.
CREATE FUNCTION app.keep_editor_revoked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'a disconnected editor cannot be connected again' USING ERRCODE = 'QX001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER editor_integrations_revoked BEFORE UPDATE ON editor_integrations FOR EACH ROW EXECUTE FUNCTION app.keep_editor_revoked();
