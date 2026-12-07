-- k9o-asana — initial schema migration.

CREATE TABLE asana_events (
  id              BIGSERIAL PRIMARY KEY,
  resource_gid    TEXT NOT NULL,
  resource_type   TEXT NOT NULL,
  resource_subtype TEXT,
  action          TEXT NOT NULL,
  changed_field   TEXT,
  created_at_asana TIMESTAMPTZ NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at    TIMESTAMPTZ
);
CREATE INDEX idx_asana_events_resource ON asana_events (resource_type, resource_gid);
CREATE INDEX idx_asana_events_unprocessed
  ON asana_events (received_at) WHERE processed_at IS NULL;

CREATE TABLE asana_tasks (
  id                BIGSERIAL PRIMARY KEY,
  gid               TEXT NOT NULL UNIQUE,
  resource_subtype  TEXT,
  last_action       TEXT NOT NULL,
  last_changed_field TEXT,
  last_event_at     TIMESTAMPTZ NOT NULL
);

CREATE TABLE asana_projects (
  id                BIGSERIAL PRIMARY KEY,
  gid               TEXT NOT NULL UNIQUE,
  last_action       TEXT NOT NULL,
  last_changed_field TEXT,
  last_event_at     TIMESTAMPTZ NOT NULL
);
