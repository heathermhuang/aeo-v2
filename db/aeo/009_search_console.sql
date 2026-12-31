-- A grant is limited to the connecting editor, team, site and exact host.
CREATE TABLE aeo_gsc_pending (
  state_hash char(64) PRIMARY KEY,
  session_hash char(64) NOT NULL REFERENCES aeo_session(token_hash) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE aeo_gsc_connection (
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  editor_id uuid NOT NULL REFERENCES team_user(team_user_id) ON DELETE CASCADE,
  property text NOT NULL,
  credential text NOT NULL,
  revision uuid NOT NULL,
  PRIMARY KEY (workspace_id, website_id, hostname)
);
CREATE TABLE aeo_gsc_report (
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  surface text NOT NULL CHECK (surface IN ('web','webMultimodal','discover')),
  report jsonb NOT NULL,
  PRIMARY KEY (workspace_id, website_id, hostname, surface)
);
