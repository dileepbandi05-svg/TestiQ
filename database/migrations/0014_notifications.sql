-- Notifications and the command center.

CREATE TABLE notifications (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- run: something this person started has ended. automatic: something nobody started by hand went wrong.
  kind       text NOT NULL CHECK (kind IN ('run', 'automatic', 'assigned', 'defect', 'ai')),
  bad        boolean NOT NULL DEFAULT false,
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  -- A page of the dashboard.
  link       text NOT NULL CHECK (link ~ '^/p/'),
  -- Assigned tests are counted in one notification instead of filling the list.
  counted    integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX notifications_age_idx ON notifications (created_at);

-- The kinds a person does not want. No row means all are wanted.
CREATE TABLE notification_settings (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  muted   text[] NOT NULL DEFAULT '{}' CHECK (muted <@ ARRAY['run', 'automatic', 'assigned', 'defect', 'ai'])
);

-- The only way a notification comes into being. Nobody hears of a project they cannot open.
CREATE FUNCTION app.notify_user(p_user uuid, p_project uuid, p_kind text, p_bad boolean, p_title text, p_body text, p_link text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$

BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND u.is_active
      AND (u.role_key = 'admin_tester' OR EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_id = p_project AND m.user_id = u.id)))
    OR EXISTS (SELECT 1 FROM public.notification_settings s WHERE s.user_id = p_user AND p_kind = ANY (s.muted)) THEN RETURN; END IF;
  INSERT INTO public.notifications (user_id, project_id, kind, bad, title, body, link)
    VALUES (p_user, p_project, p_kind, p_bad, left(p_title, 300), left(split_part(p_body, E'\n', 1), 300), p_link);
  PERFORM pg_notify('qorvex_notification', p_user::text);
END $$;
REVOKE ALL ON FUNCTION app.notify_user(uuid, uuid, text, boolean, text, text, text) FROM PUBLIC;

CREATE FUNCTION app.job_page(p_project uuid, p_type text, p_id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '/p/' || p_project || '/' || CASE p_type WHEN 'browser.run' THEN 'browser-runs/' || p_id WHEN 'java.run' THEN 'api-automation/runs/' || p_id WHEN 'browser.explore' THEN 'application-map'
    ELSE split_part(p_type, '.', 1) || '-tests/runs/' || p_id END
$$;

-- Runs from an editor report there. Runs of a pipeline are reported once, by the pipeline.
CREATE FUNCTION app.tell_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE done int; passed int;
BEGIN
  SELECT count(*) FILTER (WHERE r.status <> 'skipped'), count(*) FILTER (WHERE r.status = 'passed') INTO done, passed FROM public.automation_results r WHERE r.job_id = NEW.id;
  PERFORM app.notify_user(NEW.created_by, NEW.project_id, 'run', NEW.status <> 'passed',
    'JOB-' || NEW.number || CASE NEW.status WHEN 'passed' THEN ' passed: ' WHEN 'failed' THEN ' failed: ' ELSE ' ended with an error: ' END || NEW.title,
    CASE WHEN NEW.error <> '' THEN NEW.error WHEN done > 0 THEN passed || ' of ' || done || ' tests passed' ELSE '' END, app.job_page(NEW.project_id, NEW.type, NEW.id));
  RETURN NULL;
END $$;
CREATE TRIGGER automation_jobs_tell AFTER UPDATE OF status ON automation_jobs FOR EACH ROW
  WHEN (NEW.finished_at IS NOT NULL AND OLD.finished_at IS NULL AND NEW.status <> 'cancelled' AND NEW.pipeline_run_id IS NULL AND NEW.runner = 'worker' AND NEW.type <> 'browser.record')
  EXECUTE FUNCTION app.tell_job();

-- A person hears of the pipeline run they started. What starts by itself is reported only when it goes wrong, to
-- everyone in the project who can see automation.
CREATE FUNCTION app.tell_pipeline_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE called text; heading text; page text := '/p/' || NEW.project_id || '/pipelines/runs/' || NEW.id; who uuid; why text;
BEGIN
  IF NEW.finished_at IS NULL OR NEW.status = 'cancelled' OR (TG_OP = 'UPDATE' AND OLD.finished_at IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT name INTO called FROM public.ci_cd_pipelines WHERE id = NEW.pipeline_id;
  heading := 'Pipeline ' || called || CASE NEW.status WHEN 'passed' THEN ' passed its gate' WHEN 'failed' THEN ' did not pass its gate' ELSE ' could not run' END;
  SELECT 'Pass rate ' || trim_scale((c ->> 'actual')::numeric) || '%, needed ' || (c ->> 'limit') || '%' INTO why FROM jsonb_array_elements(NEW.checks) c WHERE c ->> 'check' = 'pass_rate';
  IF NEW.trigger = 'person' THEN
    PERFORM app.notify_user(NEW.created_by, NEW.project_id, 'run', NEW.status <> 'passed', heading, coalesce(nullif(NEW.error, ''), why, ''), page);
  ELSIF NEW.status <> 'passed' THEN
    FOR who IN SELECT u.id FROM public.users u WHERE EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_key = u.role_key AND rp.permission_key = 'automation.view')
        AND (u.id = NEW.created_by OR EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_id = NEW.project_id AND m.user_id = u.id)) LOOP
      PERFORM app.notify_user(who, NEW.project_id, 'automatic', true, heading, coalesce(nullif(NEW.error, ''), why, ''), page);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER ci_cd_pipeline_runs_tell AFTER INSERT OR UPDATE OF status ON ci_cd_pipeline_runs FOR EACH ROW EXECUTE FUNCTION app.tell_pipeline_run();

-- A planned time that was left out. The same reason is told once, not at every interval.
CREATE FUNCTION app.tell_schedule() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM app.notify_user(NEW.updated_by, NEW.project_id, 'automatic', true, 'Schedule ' || NEW.name || ' did not start', NEW.last_problem, '/p/' || NEW.project_id || '/schedules');
  RETURN NULL;
END $$;
CREATE TRIGGER schedules_tell AFTER UPDATE OF last_problem ON schedules FOR EACH ROW
  WHEN (NEW.last_problem <> '' AND NEW.last_problem <> OLD.last_problem AND NEW.last_run_id IS NOT DISTINCT FROM OLD.last_run_id) EXECUTE FUNCTION app.tell_schedule();

-- A plan can assign many tests at once, so unread ones are counted together.
CREATE FUNCTION app.tell_assigned_test() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE open_id bigint; n int;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN RETURN NULL; END IF;
  IF NEW.assigned_to IS NULL OR NEW.finished_at IS NOT NULL OR NEW.assigned_to IS NOT DISTINCT FROM app.current_user_id() THEN RETURN NULL; END IF;
  SELECT id, counted + 1 INTO open_id, n FROM public.notifications
    WHERE user_id = NEW.assigned_to AND project_id = NEW.project_id AND kind = 'assigned' AND counted > 0 AND read_at IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE;
  IF open_id IS NULL THEN
    PERFORM app.notify_user(NEW.assigned_to, NEW.project_id, 'assigned', false, 'RUN-' || NEW.number || ' is assigned to you', NEW.title, '/p/' || NEW.project_id || '/executions/' || NEW.id);
    UPDATE public.notifications SET counted = 1 WHERE id = (SELECT max(id) FROM public.notifications WHERE user_id = NEW.assigned_to AND kind = 'assigned' AND link = '/p/' || NEW.project_id || '/executions/' || NEW.id AND read_at IS NULL);
  ELSE
    UPDATE public.notifications SET counted = n, title = n || ' tests are assigned to you', body = 'The latest is RUN-' || NEW.number || ', ' || left(NEW.title, 200), link = '/p/' || NEW.project_id || '/executions', created_at = now() WHERE id = open_id;
    PERFORM pg_notify('qorvex_notification', NEW.assigned_to::text);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER test_executions_tell AFTER INSERT OR UPDATE OF assigned_to ON test_executions FOR EACH ROW EXECUTE FUNCTION app.tell_assigned_test();

-- Whoever makes a change does not hear of it.
CREATE FUNCTION app.tell_defect() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE me uuid := app.current_user_id(); page text := '/p/' || NEW.project_id || '/defects/' || NEW.id; who uuid;
BEGIN
  IF NEW.assigned_to IS NOT NULL AND NEW.assigned_to IS DISTINCT FROM me AND (TG_OP = 'INSERT' OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to) THEN
    PERFORM app.notify_user(NEW.assigned_to, NEW.project_id, 'assigned', false, 'DEF-' || NEW.number || ' is assigned to you', NEW.title, page);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status THEN
    FOR who IN SELECT DISTINCT w FROM unnest(ARRAY[NEW.reported_by, NEW.assigned_to]) w WHERE w IS NOT NULL AND w IS DISTINCT FROM me LOOP
      PERFORM app.notify_user(who, NEW.project_id, 'defect', NEW.status = 'reopened', 'DEF-' || NEW.number || ' is now ' || replace(NEW.status, '_', ' '), NEW.title, page);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER defects_tell AFTER INSERT OR UPDATE OF assigned_to, status ON defects FOR EACH ROW EXECUTE FUNCTION app.tell_defect();

CREATE FUNCTION app.tell_comment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE d public.defects; who uuid; author text;
BEGIN
  SELECT * INTO d FROM public.defects WHERE id = NEW.defect_id;
  SELECT display_name INTO author FROM public.users WHERE id = NEW.author_id;
  FOR who IN SELECT DISTINCT w FROM (SELECT unnest(ARRAY[d.reported_by, d.assigned_to]) AS w UNION SELECT c.author_id FROM public.defect_comments c WHERE c.defect_id = d.id) x WHERE w IS NOT NULL AND w <> NEW.author_id LOOP
    PERFORM app.notify_user(who, NEW.project_id, 'defect', false, author || ' commented on DEF-' || d.number, NEW.body, '/p/' || NEW.project_id || '/defects/' || d.id);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER defect_comments_tell AFTER INSERT ON defect_comments FOR EACH ROW EXECUTE FUNCTION app.tell_comment();

CREATE FUNCTION app.tell_analysis() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM app.notify_user(NEW.created_by, NEW.project_id, 'ai', NEW.status = 'failed', CASE NEW.status WHEN 'failed' THEN 'The AI could not answer: ' ELSE 'The AI has answered: ' END || NEW.title, NEW.error, '/p/' || NEW.project_id || '/ai/' || NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER ai_analysis_tell AFTER UPDATE OF status ON ai_analysis FOR EACH ROW
  WHEN (NEW.status IN ('completed', 'failed') AND OLD.finished_at IS NULL AND NEW.origin = 'dashboard') EXECUTE FUNCTION app.tell_analysis();

-- Called by the server once an hour.
CREATE FUNCTION app.forget_notifications() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  DELETE FROM public.notifications WHERE created_at < now() - interval '90 days'
$$;

GRANT SELECT, UPDATE (read_at) ON notifications TO qorvex_app;
GRANT SELECT, INSERT, UPDATE ON notification_settings TO qorvex_app;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_own ON notifications USING (user_id = app.current_user_id() AND app.can_access_project(project_id));
ALTER TABLE notification_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_settings_own ON notification_settings USING (user_id = app.current_user_id());
