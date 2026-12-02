CREATE TABLE IF NOT EXISTS aeo_agent_registration (
  id uuid PRIMARY KEY,
  claim_hash char(64) UNIQUE NOT NULL,
  code_hash char(64) UNIQUE,
  login_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  claim_expires_at timestamptz NOT NULL,
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES "user"(user_id) ON DELETE CASCADE,
  approved_at timestamptz,
  delivered_at timestamptz,
  allowed_until timestamptz,
  oauth_challenge char(43),
  oauth_redirect text,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS aeo_agent_registration_claim_expiry
  ON aeo_agent_registration(claim_expires_at) WHERE allowed_until IS NULL;
CREATE INDEX IF NOT EXISTS aeo_agent_registration_access_expiry
  ON aeo_agent_registration(allowed_until) WHERE allowed_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS aeo_agent_registration_owner
  ON aeo_agent_registration(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS aeo_agent_credential (
  token_hash char(64) PRIMARY KEY,
  registration_id uuid NOT NULL REFERENCES aeo_agent_registration(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS aeo_agent_credential_registration
  ON aeo_agent_credential(registration_id);
CREATE INDEX IF NOT EXISTS aeo_agent_credential_expiry
  ON aeo_agent_credential(expires_at);
