-- Local AI: analyses, their suggestions, the record of every model call, and embeddings for search by meaning.

INSERT INTO permissions VALUES ('ai.use', 'Ask the local AI and decide on its suggestions');
INSERT INTO role_permissions SELECT r, 'ai.use' FROM unnest(ARRAY['admin_tester', 'senior_tester']) r;

-- One request to the AI. The queue is this table: the API works through it in order.
CREATE TABLE ai_analysis (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  number              integer NOT NULL,
  task                text NOT NULL CHECK (task IN ('requirement_analysis', 'test_generation', 'failure_analysis', 'defect_triage',
                                                    'script_generation', 'assistant', 'command')),
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  origin              text NOT NULL DEFAULT 'dashboard' CHECK (origin IN ('dashboard', 'editor')),
  -- What was asked, without secrets.
  request             jsonb NOT NULL,
  output              jsonb,
  progress            text NOT NULL DEFAULT '',
  error               text NOT NULL DEFAULT '',
  model               text NOT NULL,
  prompt_version      text NOT NULL DEFAULT '',
  requirement_id      uuid,
  test_case_id        uuid,
  defect_id           uuid,
  job_id              uuid,
  result_id           uuid,
  cancel_requested_at timestamptz,
  heartbeat_at        timestamptz,
  created_by          uuid NOT NULL REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  finished_at         timestamptz,
  UNIQUE (project_id, number),
  UNIQUE (id, project_id),
  FOREIGN KEY (requirement_id, project_id) REFERENCES requirements (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (defect_id, project_id) REFERENCES defects (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (job_id, project_id) REFERENCES automation_jobs (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (result_id, job_id) REFERENCES automation_results (id, job_id) ON DELETE CASCADE,
  CHECK ((finished_at IS NULL) = (status IN ('queued', 'running'))),
  CHECK ((output IS NOT NULL) = (status = 'completed'))
);
CREATE INDEX ai_analysis_open_idx ON ai_analysis (created_at) WHERE finished_at IS NULL;
CREATE INDEX ai_analysis_requirement_idx ON ai_analysis (requirement_id);
CREATE INDEX ai_analysis_result_idx ON ai_analysis (result_id);
CREATE INDEX ai_analysis_defect_idx ON ai_analysis (defect_id);
CREATE TRIGGER ai_analysis_number BEFORE INSERT ON ai_analysis FOR EACH ROW EXECUTE FUNCTION app.assign_number();

-- Something the AI proposes to create. It becomes a record only when a person accepts it.
CREATE TABLE ai_recommendations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id  uuid NOT NULL,
  project_id   uuid NOT NULL,
  position     integer NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('test_case', 'script')),
  -- As the AI wrote it. `content` is what the reviewer made of it.
  original     jsonb NOT NULL,
  content      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected')),
  decided_by   uuid REFERENCES users (id),
  decided_at   timestamptz,
  test_case_id uuid,
  file_id      uuid,
  UNIQUE (analysis_id, position),
  FOREIGN KEY (analysis_id, project_id) REFERENCES ai_analysis (id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (test_case_id, project_id) REFERENCES test_cases (id, project_id) ON DELETE SET NULL (test_case_id),
  FOREIGN KEY (file_id, project_id) REFERENCES automation_files (id, project_id) ON DELETE SET NULL (file_id),
  CHECK ((status = 'proposed') = (decided_by IS NULL))
);
CREATE FUNCTION app.protect_ai_recommendation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.original <> OLD.original OR (OLD.status <> 'proposed' AND (NEW.content, NEW.status, NEW.decided_by) IS DISTINCT FROM (OLD.content, OLD.status, OLD.decided_by)) THEN
    RAISE EXCEPTION 'a decided suggestion cannot be changed' USING ERRCODE = 'QX002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_recommendations_protect BEFORE UPDATE ON ai_recommendations FOR EACH ROW EXECUTE FUNCTION app.protect_ai_recommendation();

-- Every call of a model, with exactly what it was given and what it answered. Append-only.
CREATE TABLE ai_execution_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  analysis_id     uuid NOT NULL,
  project_id      uuid NOT NULL,
  step            text NOT NULL,
  model           text NOT NULL,
  prompt          text NOT NULL,
  response        text NOT NULL,
  prompt_sha256   text NOT NULL,
  prompt_tokens   integer NOT NULL,
  response_tokens integer NOT NULL,
  duration_ms     integer NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('completed', 'cut_off', 'failed')),
  at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (analysis_id, project_id) REFERENCES ai_analysis (id, project_id) ON DELETE CASCADE
);
CREATE INDEX ai_execution_logs_analysis_idx ON ai_execution_logs (analysis_id);

-- One vector per record. Searches always stay inside one project, so an exact scan of its rows is fast and misses nothing.
CREATE TABLE ai_embeddings (
  entity_type  text NOT NULL CHECK (entity_type IN ('requirement', 'test_case', 'defect', 'script', 'page')),
  entity_id    uuid NOT NULL,
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  model        text NOT NULL,
  content_hash text NOT NULL,
  embedding    vector(768) NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id)
);
CREATE INDEX ai_embeddings_project_idx ON ai_embeddings (project_id, entity_type);

-- What is embedded for each record. Runs with the caller's rights, so nobody indexes or finds what they cannot read.
CREATE VIEW ai_knowledge WITH (security_invoker = true) AS
  SELECT 'requirement' AS entity_type, r.id AS entity_id, r.project_id, 'REQ-' || r.number AS label, r.title,
         concat_ws(E'\n', r.title, r.description, r.acceptance_criteria) AS content
  FROM requirements r WHERE r.status <> 'obsolete'
  UNION ALL
  SELECT 'test_case', c.id, c.project_id, 'TC-' || c.number, c.title,
         concat_ws(E'\n', c.title, c.preconditions, (SELECT string_agg(s.action || ' ' || s.expected_result, E'\n' ORDER BY s.position) FROM test_steps s WHERE s.test_case_id = c.id))
  FROM test_cases c WHERE c.status <> 'archived'
  UNION ALL
  SELECT 'defect', d.id, d.project_id, 'DEF-' || d.number, d.title, concat_ws(E'\n', d.title, d.description, d.steps_to_reproduce, d.actual_result)
  FROM defects d WHERE d.status <> 'rejected'
  UNION ALL
  SELECT 'script', f.id, f.project_id, 'Script', f.path,
         concat_ws(E'\n', regexp_replace(f.path, '[^A-Za-z0-9]+', ' ', 'g'), array_to_string(f.tags, ' '), c.title,
                   (SELECT string_agg(m[2], E'\n') FROM regexp_matches(f.content, '\m(test|describe|step)\s*\(\s*[''"`]([^''"`]+)', 'g') m))
  FROM automation_files f LEFT JOIN test_cases c ON c.id = f.test_case_id WHERE f.is_test AND f.status <> 'archived'
  UNION ALL
  SELECT 'page', p.id, p.project_id, 'Page', p.route, concat_ws(E'\n', p.route, p.title, (SELECT string_agg(DISTINCT a.name, ', ') FROM application_components a WHERE a.page_id = p.id))
  FROM application_pages p
  WHERE p.version_id = (SELECT v.id FROM application_versions v WHERE v.project_id = p.project_id ORDER BY v.number DESC LIMIT 1);

-- The API works on analyses without a signed-in user, then writes the outcome as the person who asked.
CREATE FUNCTION app.next_analysis(lost_after interval) RETURNS TABLE (id uuid, project_id uuid, created_by uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.ai_analysis SET status = 'failed', finished_at = now(), progress = '', error = 'The server stopped while the AI was working. Ask again.'
  WHERE status = 'running' AND heartbeat_at < now() - lost_after;
  UPDATE public.ai_analysis a SET status = 'running', started_at = now(), heartbeat_at = now()
  WHERE a.id = (SELECT q.id FROM public.ai_analysis q WHERE q.status = 'queued' ORDER BY q.created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING a.id, a.project_id, a.created_by
$$;

GRANT SELECT, INSERT, UPDATE ON ai_analysis, ai_recommendations TO qorvex_app;
GRANT SELECT, INSERT ON ai_execution_logs TO qorvex_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_embeddings TO qorvex_app;
GRANT SELECT ON ai_knowledge TO qorvex_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_analysis', 'ai_recommendations', 'ai_execution_logs', 'ai_embeddings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.has_permission(''ai.use'') AND app.can_access_project(project_id))', t || '_use', t);
  END LOOP;
END $$;
CREATE POLICY system_settings_ai_read ON system_settings FOR SELECT USING (key = 'ai' AND app.has_permission('ai.use'));
