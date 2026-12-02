-- Radar de Procesos: registro unificado por proyecto (SQLite). v1
-- Núcleo compatible con OCEL 2.0 (event / object / event_object / object_object)
-- + evidencia obligatoria + pasos declarados + capa REA opcional.
-- Todas las fechas en ISO 8601 UTC.

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Fuentes cargadas al proyecto
CREATE TABLE IF NOT EXISTS source (
  id        TEXT PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('interview','document','system_log','screen_capture','activitywatch')),
  name      TEXT NOT NULL,
  added_at  TEXT NOT NULL,
  summary   TEXT NOT NULL DEFAULT '',
  text      TEXT                       -- contenido (entrevistas y documentos)
);

-- Evidencia: todo dato apunta a su origen
CREATE TABLE IF NOT EXISTS evidence (
  id          TEXT PRIMARY KEY,
  source_id   TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('screen','system_log','interview','document')),
  ref         TEXT NOT NULL DEFAULT '',   -- fila del archivo, id de grabación, etc.
  quote       TEXT NOT NULL DEFAULT '',   -- cita textual (entrevistas/documentos)
  confidence  REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1)
);
CREATE INDEX IF NOT EXISTS ix_evidence_source ON evidence(source_id);

CREATE TABLE IF NOT EXISTS process (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner       TEXT NOT NULL DEFAULT '',   -- área o responsable
  created_at  TEXT NOT NULL
);

-- Nivel "definido": lo que cuentan las personas y los manuales
CREATE TABLE IF NOT EXISTS process_step_declared (
  id               TEXT PRIMARY KEY,
  process_id       TEXT NOT NULL REFERENCES process(id) ON DELETE CASCADE,
  step_order       INTEGER NOT NULL,
  activity         TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT '',
  application      TEXT NOT NULL DEFAULT '',
  declared_minutes REAL,
  rule             TEXT NOT NULL DEFAULT '',
  evidence_id      TEXT REFERENCES evidence(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_step_process ON process_step_declared(process_id, step_order);

-- Factores declarados que la captura no ve
CREATE TABLE IF NOT EXISTS process_assessment (
  process_id                TEXT PRIMARY KEY REFERENCES process(id) ON DELETE CASCADE,
  rule_based                INTEGER NOT NULL DEFAULT 3 CHECK (rule_based BETWEEN 1 AND 5),
  stability                 INTEGER NOT NULL DEFAULT 3 CHECK (stability BETWEEN 1 AND 5),
  major_change_planned      INTEGER NOT NULL DEFAULT 0,
  documentation             INTEGER NOT NULL DEFAULT 3 CHECK (documentation BETWEEN 1 AND 5),
  structured_input_share    REAL NOT NULL DEFAULT 0.5,
  digital_input_share       REAL NOT NULL DEFAULT 0.8,
  judgment_required         INTEGER NOT NULL DEFAULT 3 CHECK (judgment_required BETWEEN 1 AND 5),
  api_access                INTEGER NOT NULL DEFAULT 0,
  rework_rate               REAL NOT NULL DEFAULT 0,
  review_minutes_per_case   REAL NOT NULL DEFAULT 0,
  hourly_cost               REAL,
  declared_cases_per_month  REAL,
  declared_minutes_per_case REAL,
  people_count              INTEGER,
  notes                     TEXT NOT NULL DEFAULT ''
);

-- ---------- Núcleo OCEL ----------
CREATE TABLE IF NOT EXISTS object (
  ocel_id    TEXT PRIMARY KEY,
  ocel_type  TEXT NOT NULL,              -- 'case' | 'person' | 'application' | otros
  label      TEXT NOT NULL DEFAULT '',
  rea_role   TEXT NOT NULL DEFAULT 'other' CHECK (rea_role IN ('resource','agent','other')),
  process_id TEXT REFERENCES process(id) ON DELETE CASCADE   -- solo para objetos 'case'
);
CREATE INDEX IF NOT EXISTS ix_object_type ON object(ocel_type);

-- "CLI-1001" del log = "cli 1001" escrito por el colaborador: misma clave normalizada
CREATE TABLE IF NOT EXISTS object_alias (
  alias_norm TEXT NOT NULL,
  ocel_type  TEXT NOT NULL,
  scope      TEXT NOT NULL DEFAULT '',   -- process_id para casos; '' para personas y apps
  ocel_id    TEXT NOT NULL REFERENCES object(ocel_id) ON DELETE CASCADE,
  PRIMARY KEY (alias_norm, ocel_type, scope)
);

CREATE TABLE IF NOT EXISTS event (
  ocel_id     TEXT PRIMARY KEY,
  ocel_type   TEXT NOT NULL,             -- actividad de negocio, o 'uso_aplicacion' en nivel ui
  ocel_time   TEXT NOT NULL,
  duration_s  REAL,                      -- nivel ui: segundos ACTIVOS; nivel business: duración si la fuente la trae
  level       TEXT NOT NULL CHECK (level IN ('ui','business')),
  process_id  TEXT REFERENCES process(id) ON DELETE CASCADE,
  source_id   TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  origin      TEXT NOT NULL CHECK (origin IN ('system_log','screen')),
  evidence_id TEXT REFERENCES evidence(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_event_process ON event(process_id, level);
CREATE INDEX IF NOT EXISTS ix_event_source ON event(source_id);

CREATE TABLE IF NOT EXISTS event_attribute (
  event_id TEXT NOT NULL REFERENCES event(ocel_id) ON DELETE CASCADE,
  name     TEXT NOT NULL,                -- p. ej. clipboard_changes, recording_id
  value    TEXT,
  PRIMARY KEY (event_id, name)
);

-- Calificadores (vocabulario cerrado): case | performer | in_application
CREATE TABLE IF NOT EXISTS event_object (
  event_id       TEXT NOT NULL REFERENCES event(ocel_id) ON DELETE CASCADE,
  object_id      TEXT NOT NULL REFERENCES object(ocel_id) ON DELETE CASCADE,
  ocel_qualifier TEXT NOT NULL CHECK (ocel_qualifier IN ('case','performer','in_application')),
  PRIMARY KEY (event_id, object_id, ocel_qualifier)
);
CREATE INDEX IF NOT EXISTS ix_eo_object ON event_object(object_id, ocel_qualifier);

CREATE TABLE IF NOT EXISTS object_object (
  source_id      TEXT NOT NULL REFERENCES object(ocel_id) ON DELETE CASCADE,
  target_id      TEXT NOT NULL REFERENCES object(ocel_id) ON DELETE CASCADE,
  ocel_qualifier TEXT NOT NULL,
  PRIMARY KEY (source_id, target_id, ocel_qualifier)
);

-- Vínculo actividad de negocio -> usos de aplicación que la componen
CREATE TABLE IF NOT EXISTS event_derivation (
  parent_event_id TEXT NOT NULL REFERENCES event(ocel_id) ON DELETE CASCADE,
  child_event_id  TEXT NOT NULL REFERENCES event(ocel_id) ON DELETE CASCADE,
  PRIMARY KEY (parent_event_id, child_event_id)
);

-- Cambios en planillas: un lote por versión observada de un libro (o un hueco de observación).
-- Evidencia de un paso: no es un evento y no suma minutos. changes_json lleva hojas, direcciones A1 y clases de
-- cambio; nunca valores ni fórmulas. UNIQUE evita duplicar un lote al reimportar.
CREATE TABLE IF NOT EXISTS cell_change_batch (
  id            TEXT PRIMARY KEY,
  recording_id  TEXT NOT NULL,
  batch_id      TEXT NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  process_id    TEXT REFERENCES process(id) ON DELETE CASCADE,
  case_id       TEXT REFERENCES object(ocel_id) ON DELETE SET NULL,
  step_event_id TEXT REFERENCES event(ocel_id) ON DELETE SET NULL,
  evidence_id   TEXT REFERENCES evidence(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('version','hueco')),
  origin        TEXT NOT NULL CHECK (origin IN ('excel_local','google_sheets')),
  observed_at   TEXT NOT NULL,
  workbook      TEXT NOT NULL,
  n_changes     INTEGER NOT NULL DEFAULT 0,
  data_json     TEXT NOT NULL,
  UNIQUE (recording_id, batch_id)
);
CREATE INDEX IF NOT EXISTS ix_ccb_process ON cell_change_batch(process_id, observed_at);
CREATE INDEX IF NOT EXISTS ix_ccb_source ON cell_change_batch(source_id);
CREATE INDEX IF NOT EXISTS ix_ccb_step ON cell_change_batch(step_event_id);
CREATE INDEX IF NOT EXISTS ix_ccb_evidence ON cell_change_batch(evidence_id);
CREATE INDEX IF NOT EXISTS ix_ccb_case ON cell_change_batch(case_id);

-- Evidencia opcional de las grabaciones (archivos de carpetas elegidas, programas, imágenes, navegador, Drive).
-- Como los lotes de planillas: complementa la medición de tiempo, no crea eventos ni suma minutos.
-- data_json lleva el evento validado (sin contenido). UNIQUE evita duplicarlo al reimportar.
CREATE TABLE IF NOT EXISTS capture_evidence (
  id            TEXT PRIMARY KEY,
  recording_id  TEXT NOT NULL,
  event_id      TEXT NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  process_id    TEXT REFERENCES process(id) ON DELETE CASCADE,
  case_id       TEXT REFERENCES object(ocel_id) ON DELETE SET NULL,
  step_event_id TEXT REFERENCES event(ocel_id) ON DELETE SET NULL,
  origin        TEXT NOT NULL,
  kind          TEXT NOT NULL,
  observed_at   TEXT NOT NULL,
  app           TEXT,
  data_json     TEXT NOT NULL,
  UNIQUE (recording_id, event_id)
);
CREATE INDEX IF NOT EXISTS ix_cev_process ON capture_evidence(process_id, observed_at);
CREATE INDEX IF NOT EXISTS ix_cev_source ON capture_evidence(source_id);
CREATE INDEX IF NOT EXISTS ix_cev_step ON capture_evidence(step_event_id);
CREATE INDEX IF NOT EXISTS ix_cev_case ON capture_evidence(case_id);

-- Imágenes revisadas por el colaborador, separadas de los metadatos y unidas por (grabación, imagen).
CREATE TABLE IF NOT EXISTS capture_image (
  recording_id TEXT NOT NULL,
  image_id     TEXT NOT NULL,
  source_id    TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  mime         TEXT NOT NULL,
  data         BLOB NOT NULL,
  PRIMARY KEY (recording_id, image_id)
);
CREATE INDEX IF NOT EXISTS ix_cimg_source ON capture_image(source_id);

-- Salida: una recomendación por proceso, con aprobación humana
CREATE TABLE IF NOT EXISTS automation_candidate (
  process_id        TEXT PRIMARY KEY REFERENCES process(id) ON DELETE CASCADE,
  treatment         TEXT NOT NULL CHECK (treatment IN
    ('eliminate_simplify','standardize','rule_workflow','agent_with_human','agent_full','assist_human','keep_human','need_more_info')),
  automatable_share REAL,
  rationale         TEXT NOT NULL DEFAULT '',
  assumptions       TEXT NOT NULL DEFAULT '',
  evidence_ids      TEXT NOT NULL DEFAULT '[]',   -- JSON array
  review_state      TEXT NOT NULL DEFAULT 'pending' CHECK (review_state IN ('pending','validated','ready','rejected')),
  origin            TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('ai','rules','manual')),
  updated_at        TEXT NOT NULL
);

-- ---------- Vistas (los números los calcula SQL, no el modelo) ----------
DROP VIEW IF EXISTS v_case_activity;
CREATE VIEW v_case_activity AS
SELECT e.ocel_id AS event_id, e.process_id, eo.object_id AS case_id, e.ocel_type AS activity,
       e.ocel_time AS ts, e.duration_s, e.origin, e.source_id,
       (SELECT p.object_id FROM event_object p WHERE p.event_id = e.ocel_id AND p.ocel_qualifier = 'performer' LIMIT 1) AS performer,
       (SELECT a.object_id FROM event_object a WHERE a.event_id = e.ocel_id AND a.ocel_qualifier = 'in_application' LIMIT 1) AS application
FROM event e
JOIN event_object eo ON eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'case'
WHERE e.level = 'business';

-- Tiempo activo en pantalla por actividad de negocio (suma de sus usos de aplicación)
DROP VIEW IF EXISTS v_activity_effort;
CREATE VIEW v_activity_effort AS
SELECT d.parent_event_id AS event_id,
       SUM(IFNULL(ui.duration_s, 0)) AS active_s,
       COUNT(*) AS n_ui_events,
       SUM(CAST(IFNULL((SELECT value FROM event_attribute x WHERE x.event_id = ui.ocel_id AND x.name = 'clipboard_changes'), '0') AS INTEGER)) AS clipboard_changes
FROM event_derivation d JOIN event ui ON ui.ocel_id = d.child_event_id
GROUP BY d.parent_event_id;

-- Variante = secuencia ordenada de actividades de un caso, por origen
DROP VIEW IF EXISTS v_case_variant;
CREATE VIEW v_case_variant AS
SELECT process_id, case_id, origin, GROUP_CONCAT(activity, ' → ' ORDER BY ts, event_id) AS variant, COUNT(*) AS n_events,
       MIN(ts) AS first_ts, MAX(ts) AS last_ts
FROM v_case_activity
GROUP BY process_id, case_id, origin;

-- Uso de aplicaciones (todas las capturas de pantalla, con o sin proceso)
DROP VIEW IF EXISTS v_app_usage;
CREATE VIEW v_app_usage AS
SELECT o.label AS application, SUM(IFNULL(e.duration_s, 0)) AS active_s, COUNT(*) AS n_segments
FROM event e
JOIN event_object eo ON eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'in_application'
JOIN object o ON o.ocel_id = eo.object_id
WHERE e.level = 'ui'
GROUP BY o.label;
