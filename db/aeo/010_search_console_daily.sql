-- A user explicitly grants a background session for this site only. Revocation
-- of the editor membership removes the connection and its scheduled session.
CREATE TABLE aeo_gsc_schedule (
  workspace_id uuid NOT NULL, website_id uuid NOT NULL, hostname varchar(253) NOT NULL,
  session_id uuid NOT NULL UNIQUE, password_hash char(64) NOT NULL,
  authorized_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz, successful_at timestamptz, lease uuid,
  error_kind text CHECK (error_kind IN ('reconnect','quota','unavailable','partial')),
  PRIMARY KEY(workspace_id,website_id,hostname),
  FOREIGN KEY(workspace_id,website_id,hostname) REFERENCES aeo_gsc_connection ON DELETE CASCADE
);
-- Separate scheduled snapshots from the last user-selected date range and CSV.
CREATE TABLE aeo_gsc_archive (
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  surface text NOT NULL CHECK (surface IN ('web','webMultimodal','discover')),
  daily jsonb, history jsonb NOT NULL DEFAULT '[]'::jsonb,
  inspection jsonb,
  PRIMARY KEY(workspace_id,website_id,hostname,surface)
);
INSERT INTO aeo_gsc_archive(workspace_id,website_id,hostname,surface,history)
  SELECT workspace_id,website_id,hostname,surface,report->'days'
  FROM aeo_gsc_report WHERE report->>'source'='Google API';
