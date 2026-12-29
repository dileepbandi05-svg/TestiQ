-- The two initial projects. No environments, URLs or test results are invented here.
WITH inserted AS (
  INSERT INTO projects (key, name) VALUES ('DSPY', 'DSP Yuvatha'), ('BURGER', 'Burger House')
  ON CONFLICT DO NOTHING RETURNING id)
INSERT INTO project_settings (project_id) SELECT id FROM inserted;
