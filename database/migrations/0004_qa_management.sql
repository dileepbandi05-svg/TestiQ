-- Requirements, test cases, plans, manual execution, evidence and defects.

INSERT INTO permissions VALUES
  ('requirement.view',   'Read requirements and coverage'),
  ('requirement.manage', 'Create, edit and import requirements'),
  ('testcase.manage',    'Create, edit, import and approve test cases and suites'),
  ('plan.manage',        'Create and edit test plans'),
  ('execution.manage',   'Assign executions and see everyone''s'),
  ('execution.run',      'Execute assigned tests and upload evidence'),
  ('defect.create',      'Submit and comment on defects'),
  ('defect.manage',      'Edit, assign and retest defects'),
  ('report.view',        'Generate reports on the records the user can read');

INSERT INTO role_permissions
SELECT r, p FROM unnest(ARRAY['admin_tester', 'senior_tester']) r,
  unnest(ARRAY['requirement.view', 'requirement.manage', 'testcase.manage', 'plan.manage', 'execution.manage',
               'execution.run', 'defect.create', 'defect.manage', 'report.view']) p
UNION ALL
SELECT 'junior_tester', unnest(ARRAY['execution.run', 'defect.create', 'report.view']);

CREATE DOMAIN level AS text CHECK (VALUE IN ('low', 'medium', 'high', 'critical'));
CREATE DOMAIN test_status AS text
  CHECK (VALUE IN ('not_run', 'passed', 'failed', 'blocked', 'skipped', 'retest_required'));

-- Human-readable numbers (BURGER-TC-12), counted per project and kind.
CREATE TABLE project_counters (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind       text NOT NULL,
  last_value integer NOT NULL,
  PRIMARY KEY (project_id, kind)
);
CREATE FUNCTION app.assign_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.project_counters AS c VALUES (NEW.project_id, TG_TABLE_NAME, 1)
  ON CONFLICT (project_id, kind) DO UPDATE SET last_value = c.last_value + 1
  RETURNING c.last_value INTO NEW.number;
  RETURN NEW;
END $$;

CREATE TABLE requirements (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number              integer NOT NULL,
  title               text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  description         text NOT NULL DEFAULT '',
  acceptance_criteria text NOT NULL DEFAULT '',
  priority            level NOT NULL DEFAULT 'medium',
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'obsolete')),
  version             integer NOT NULL DEFAULT 1,
  updated_by          uuid NOT NULL REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id)
);

CREATE TABLE requirement_versions (
  requirement_id      uuid NOT NULL,
  project_id          uuid NOT NULL,
  version             integer NOT NULL,
  title               text NOT NULL,
  description         text NOT NULL,
  acceptance_criteria text NOT NULL,
  priority            level NOT NULL,
  status              text NOT NULL,
  changed_by          uuid NOT NULL REFERENCES users (id),
  changed_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (requirement_id, version),
  FOREIGN KEY (requirement_id, project_id) REFERENCES requirements (id, project_id) ON DELETE CASCADE
);
CREATE FUNCTION app.bump_requirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE FUNCTION app.keep_requirement_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.requirement_versions VALUES (NEW.id, NEW.project_id, NEW.version, NEW.title, NEW.description,
    NEW.acceptance_criteria, NEW.priority, NEW.status, NEW.updated_by, now());
  RETURN NULL;
END $$;
CREATE TRIGGER requirements_number BEFORE INSERT ON requirements FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE TRIGGER requirements_bump BEFORE UPDATE ON requirements FOR EACH ROW EXECUTE FUNCTION app.bump_requirement();
CREATE TRIGGER requirements_keep AFTER INSERT OR UPDATE ON requirements FOR EACH ROW EXECUTE FUNCTION app.keep_requirement_version();

CREATE TABLE test_suites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);
CREATE UNIQUE INDEX test_suites_name_key ON test_suites (project_id, lower(name));

CREATE TABLE test_cases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number            integer NOT NULL,
  suite_id          uuid,
  title             text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  preconditions     text NOT NULL DEFAULT '',
  test_data         text NOT NULL DEFAULT '',
  priority          level NOT NULL DEFAULT 'medium',
  severity          level NOT NULL DEFAULT 'medium',
  tags              text[] NOT NULL DEFAULT '{}',
  automation_status text NOT NULL DEFAULT 'manual' CHECK (automation_status IN ('manual', 'planned', 'automated')),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
  source            text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'ai')),
  created_by        uuid NOT NULL REFERENCES users (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (suite_id, project_id) REFERENCES test_suites (id, project_id) ON DELETE SET NULL (suite_id)
);
CREATE INDEX test_cases_suite_idx ON test_cases (suite_id);
CREATE INDEX test_cases_tags_idx ON test_cases USING gin (tags);
CREATE TRIGGER test_cases_number BEFORE INSERT ON test_cases FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE TRIGGER test_cases_touch BEFORE UPDATE ON test_cases FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE test_steps (
  test_case_id    uuid NOT NULL,
  project_id      uuid NOT NULL,
  position        integer NOT NULL CHECK (position > 0),
  action          text NOT NULL CHECK (length(btrim(action)) > 0),
  expected_result text NOT NULL DEFAULT '',
  PRIMARY KEY (test_case_id, position),
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE CASCADE
);

CREATE TABLE requirement_test_cases (
  requirement_id uuid NOT NULL,
  test_case_id   uuid NOT NULL,
  project_id     uuid NOT NULL,
  PRIMARY KEY (requirement_id, test_case_id),
  FOREIGN KEY (requirement_id, project_id) REFERENCES requirements (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE CASCADE
);
CREATE INDEX requirement_test_cases_case_idx ON requirement_test_cases (test_case_id);

CREATE TABLE test_plans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description    text NOT NULL DEFAULT '',
  kind           text NOT NULL CHECK (kind IN ('smoke', 'regression', 'functional', 'release')),
  environment_id uuid,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'completed')),
  created_by     uuid NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id)
);
CREATE TRIGGER test_plans_number BEFORE INSERT ON test_plans FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE TRIGGER test_plans_touch BEFORE UPDATE ON test_plans FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE test_plan_cases (
  test_plan_id uuid NOT NULL,
  test_case_id uuid NOT NULL,
  project_id   uuid NOT NULL,
  PRIMARY KEY (test_plan_id, test_case_id),
  FOREIGN KEY (test_plan_id, project_id) REFERENCES test_plans (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE CASCADE
);
CREATE INDEX test_plan_cases_case_idx ON test_plan_cases (test_case_id);

-- One run of one test case. Steps are copied, so later edits to the case do not rewrite history.
CREATE TABLE test_executions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  test_case_id   uuid NOT NULL,
  test_plan_id   uuid,
  environment_id uuid,
  retest_of      uuid,
  kind           text NOT NULL CHECK (kind IN ('smoke', 'regression', 'functional', 'release', 'retest')),
  title          text NOT NULL,
  preconditions  text NOT NULL,
  test_data      text NOT NULL,
  status         test_status NOT NULL DEFAULT 'not_run',
  browser_device text NOT NULL DEFAULT '',
  comment        text NOT NULL DEFAULT '',
  assigned_to    uuid REFERENCES users (id),
  executed_by    uuid REFERENCES users (id),
  started_at     timestamptz,
  finished_at    timestamptz,
  created_by     uuid NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id),
  FOREIGN KEY (test_plan_id, project_id) REFERENCES test_plans (id, project_id) ON DELETE SET NULL (test_plan_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id),
  FOREIGN KEY (retest_of, project_id) REFERENCES test_executions (id, project_id),
  CHECK ((finished_at IS NULL) = (status = 'not_run')),
  CHECK (finished_at IS NULL OR executed_by IS NOT NULL)
);
CREATE INDEX test_executions_case_idx ON test_executions (test_case_id, created_at DESC);
CREATE INDEX test_executions_plan_idx ON test_executions (test_plan_id);
CREATE INDEX test_executions_assignee_idx ON test_executions (assigned_to) WHERE finished_at IS NULL;
CREATE INDEX test_executions_finished_idx ON test_executions (project_id, finished_at);
CREATE TRIGGER test_executions_number BEFORE INSERT ON test_executions FOR EACH ROW EXECUTE FUNCTION app.assign_number();

CREATE TABLE test_execution_steps (
  execution_id    uuid NOT NULL,
  project_id      uuid NOT NULL,
  position        integer NOT NULL,
  action          text NOT NULL,
  expected_result text NOT NULL,
  actual_result   text NOT NULL DEFAULT '',
  status          test_status NOT NULL DEFAULT 'not_run' CHECK (status <> 'retest_required'),
  PRIMARY KEY (execution_id, position),
  FOREIGN KEY (execution_id, project_id) REFERENCES test_executions (id, project_id) ON DELETE CASCADE
);

-- A finished run is a record: the only later change allowed is marking it as needing a retest.
CREATE FUNCTION app.protect_finished_execution() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.finished_at IS NOT NULL AND
     (to_jsonb(NEW) - ARRAY['status', 'environment_id', 'test_plan_id'] <> to_jsonb(OLD) - ARRAY['status', 'environment_id', 'test_plan_id']
      OR (NEW.status <> OLD.status AND NEW.status <> 'retest_required')) THEN
    RAISE EXCEPTION 'a finished execution cannot be changed' USING ERRCODE = 'QX001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_executions_protect BEFORE UPDATE ON test_executions
  FOR EACH ROW EXECUTE FUNCTION app.protect_finished_execution();
CREATE FUNCTION app.protect_finished_steps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.test_executions WHERE id = OLD.execution_id AND finished_at IS NOT NULL) THEN
    RAISE EXCEPTION 'a finished execution cannot be changed' USING ERRCODE = 'QX001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_execution_steps_protect BEFORE UPDATE ON test_execution_steps
  FOR EACH ROW EXECUTE FUNCTION app.protect_finished_steps();

CREATE TABLE defects (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number             integer NOT NULL,
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  description        text NOT NULL DEFAULT '',
  steps_to_reproduce text NOT NULL DEFAULT '',
  expected_result    text NOT NULL DEFAULT '',
  actual_result      text NOT NULL DEFAULT '',
  environment_id     uuid,
  browser_device     text NOT NULL DEFAULT '',
  console_log        text NOT NULL DEFAULT '',
  network_log        text NOT NULL DEFAULT '',
  stack_trace        text NOT NULL DEFAULT '',
  severity           level NOT NULL DEFAULT 'medium',
  priority           level NOT NULL DEFAULT 'medium',
  status             text NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open', 'in_progress', 'resolved', 'retest', 'closed', 'reopened', 'rejected')),
  resolution         text NOT NULL DEFAULT '',
  reported_by        uuid NOT NULL REFERENCES users (id),
  assigned_to        uuid REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (environment_id, project_id) REFERENCES environments (id, project_id) ON DELETE SET NULL (environment_id)
);
CREATE INDEX defects_status_idx ON defects (project_id, status);
CREATE TRIGGER defects_number BEFORE INSERT ON defects FOR EACH ROW EXECUTE FUNCTION app.assign_number();
CREATE TRIGGER defects_touch BEFORE UPDATE ON defects FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE defect_comments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  defect_id  uuid NOT NULL,
  project_id uuid NOT NULL,
  author_id  uuid NOT NULL REFERENCES users (id),
  body       text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (defect_id, project_id) REFERENCES defects (id, project_id) ON DELETE CASCADE
);
CREATE INDEX defect_comments_defect_idx ON defect_comments (defect_id, created_at);

-- Links a defect to the execution that found it or retests it.
CREATE TABLE defect_links (
  defect_id    uuid NOT NULL,
  execution_id uuid NOT NULL,
  project_id   uuid NOT NULL,
  relation     text NOT NULL CHECK (relation IN ('found_by', 'retested_by')),
  PRIMARY KEY (defect_id, execution_id),
  FOREIGN KEY (defect_id, project_id) REFERENCES defects (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (execution_id, project_id) REFERENCES test_executions (id, project_id) ON DELETE CASCADE
);
CREATE INDEX defect_links_execution_idx ON defect_links (execution_id);

CREATE TABLE test_evidence (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  execution_id  uuid,
  step_position integer,
  defect_id     uuid,
  file_name     text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  uploaded_by   uuid NOT NULL REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(execution_id, defect_id) = 1),
  FOREIGN KEY (execution_id, project_id) REFERENCES test_executions (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (execution_id, step_position) REFERENCES test_execution_steps (execution_id, position) ON DELETE CASCADE,
  FOREIGN KEY (defect_id, project_id) REFERENCES defects (id, project_id) ON DELETE CASCADE
);
CREATE INDEX test_evidence_execution_idx ON test_evidence (execution_id);
CREATE INDEX test_evidence_defect_idx ON test_evidence (defect_id);

-- A finished retest settles the defects that wait for it, whoever ran it.
CREATE FUNCTION app.settle_retest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE settled record;
BEGIN
  IF NEW.retest_of IS NULL OR OLD.finished_at IS NOT NULL OR NEW.status NOT IN ('passed', 'failed') THEN
    RETURN NULL;
  END IF;
  FOR settled IN
    UPDATE public.defects d SET status = CASE NEW.status WHEN 'passed' THEN 'closed' ELSE 'reopened' END
    FROM public.defect_links l
    WHERE l.execution_id = NEW.id AND l.relation = 'retested_by' AND d.id = l.defect_id AND d.status = 'retest'
    RETURNING d.id, d.status
  LOOP
    INSERT INTO public.audit_logs (actor_id, project_id, action, entity_type, entity_id, details)
    VALUES (app.current_user_id(), NEW.project_id, 'defect.retested', 'defect', settled.id::text,
            jsonb_build_object('status', settled.status, 'execution', NEW.id));
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER test_executions_settle AFTER UPDATE OF status ON test_executions
  FOR EACH ROW EXECUTE FUNCTION app.settle_retest();

-- Visibility. Without execution.manage a user sees only executions assigned to them,
-- and only the test cases those executions run.
CREATE FUNCTION app.can_see_execution(e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.test_executions x WHERE x.id = e AND app.can_access_project(x.project_id)
    AND (app.has_permission('execution.manage')
         OR (app.has_permission('execution.run') AND x.assigned_to = app.current_user_id())))
$$;
CREATE FUNCTION app.can_see_test_case(c uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.test_cases t WHERE t.id = c AND app.can_access_project(t.project_id)
    AND (app.has_permission('testcase.manage') OR EXISTS (
      SELECT 1 FROM public.test_executions x WHERE x.test_case_id = c AND x.assigned_to = app.current_user_id())))
$$;

GRANT SELECT, INSERT, UPDATE ON requirements, test_suites, test_cases, test_plans, test_executions, defects TO qorvex_app;
GRANT UPDATE ON test_execution_steps TO qorvex_app;
GRANT SELECT, INSERT ON test_execution_steps, defect_comments, defect_links, test_evidence TO qorvex_app;
GRANT SELECT, INSERT, DELETE ON test_steps, requirement_test_cases, test_plan_cases TO qorvex_app;
GRANT DELETE ON test_suites TO qorvex_app;
GRANT SELECT ON requirement_versions TO qorvex_app;

DO $$
DECLARE t text; p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_counters', 'requirements', 'requirement_versions', 'test_suites', 'test_cases', 'test_steps',
    'requirement_test_cases', 'test_plans', 'test_plan_cases', 'test_executions', 'test_execution_steps', 'defects',
    'defect_comments', 'defect_links', 'test_evidence'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  -- Tables one permission fully manages inside a project.
  FOR t, p IN SELECT * FROM (VALUES
    ('requirements', 'requirement.manage'), ('test_suites', 'testcase.manage'), ('test_cases', 'testcase.manage'),
    ('test_steps', 'testcase.manage'), ('requirement_test_cases', 'testcase.manage'), ('test_plans', 'plan.manage'),
    ('test_plan_cases', 'plan.manage'), ('test_executions', 'execution.manage'), ('test_execution_steps', 'execution.manage'),
    ('defects', 'defect.manage'), ('defect_links', 'defect.manage')) v LOOP
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(%L) AND app.can_access_project(project_id))',
                   t || '_manage', t, p);
  END LOOP;
END $$;

CREATE POLICY requirements_read ON requirements FOR SELECT
  USING (app.has_permission('requirement.view') AND app.can_access_project(project_id));
CREATE POLICY requirement_versions_read ON requirement_versions FOR SELECT
  USING (app.has_permission('requirement.view') AND app.can_access_project(project_id));
CREATE POLICY test_suites_read ON test_suites FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY test_cases_read ON test_cases FOR SELECT USING (app.can_see_test_case(id));
CREATE POLICY test_steps_read ON test_steps FOR SELECT USING (app.can_see_test_case(test_case_id));
CREATE POLICY test_plans_read ON test_plans FOR SELECT USING (app.can_access_project(project_id));

CREATE POLICY test_executions_assignee_read ON test_executions FOR SELECT
  USING (app.has_permission('execution.run') AND assigned_to = app.current_user_id() AND app.can_access_project(project_id));
CREATE POLICY test_executions_assignee_run ON test_executions FOR UPDATE
  USING (app.has_permission('execution.run') AND assigned_to = app.current_user_id() AND app.can_access_project(project_id));
CREATE POLICY execution_steps_assignee_read ON test_execution_steps FOR SELECT USING (app.can_see_execution(execution_id));
CREATE POLICY execution_steps_assignee_run ON test_execution_steps FOR UPDATE USING (app.can_see_execution(execution_id));

CREATE POLICY defects_read ON defects FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY defects_submit ON defects FOR INSERT WITH CHECK (
  app.has_permission('defect.create') AND app.can_access_project(project_id)
  AND reported_by = app.current_user_id() AND status = 'open' AND assigned_to IS NULL);
CREATE POLICY defect_comments_read ON defect_comments FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY defect_comments_add ON defect_comments FOR INSERT WITH CHECK (
  app.has_permission('defect.create') AND app.can_access_project(project_id) AND author_id = app.current_user_id());
CREATE POLICY defect_links_read ON defect_links FOR SELECT USING (app.can_access_project(project_id));
CREATE POLICY defect_links_submit ON defect_links FOR INSERT WITH CHECK (
  relation = 'found_by' AND app.has_permission('defect.create') AND app.can_see_execution(execution_id)
  AND EXISTS (SELECT 1 FROM defects d WHERE d.id = defect_id AND d.reported_by = app.current_user_id()));

CREATE POLICY test_evidence_read ON test_evidence FOR SELECT USING (
  CASE WHEN execution_id IS NULL THEN app.can_access_project(project_id) ELSE app.can_see_execution(execution_id) END);
CREATE POLICY test_evidence_add ON test_evidence FOR INSERT WITH CHECK (
  uploaded_by = app.current_user_id() AND CASE WHEN execution_id IS NULL
    THEN app.has_permission('defect.create') AND app.can_access_project(project_id)
    ELSE app.can_see_execution(execution_id) END);
