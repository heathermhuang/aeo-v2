-- A request does not allocate a place or allow collection without DNS proof.
CREATE TABLE aeo_pilot_signup (
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  owner_id uuid NOT NULL REFERENCES "user"(user_id),
  consented_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz, withdrawn_at timestamptz,
  PRIMARY KEY(workspace_id,website_id,hostname)
);
CREATE UNIQUE INDEX aeo_pilot_verified_owner ON aeo_pilot_signup(owner_id)
 WHERE verified_at IS NOT NULL AND withdrawn_at IS NULL;
CREATE UNIQUE INDEX aeo_pilot_verified_host ON aeo_pilot_signup(hostname)
 WHERE verified_at IS NOT NULL AND withdrawn_at IS NULL;
CREATE UNIQUE INDEX aeo_pilot_verified_team ON aeo_pilot_signup(workspace_id)
 WHERE verified_at IS NOT NULL AND withdrawn_at IS NULL;
