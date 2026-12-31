-- Operator-enrolled pilot. An enrollment is bound to the exact declared host.
CREATE TABLE aeo_agent_search_enrollment (
  workspace_id uuid NOT NULL REFERENCES team(team_id) ON DELETE CASCADE,
  website_id uuid NOT NULL REFERENCES aeo_site_settings(website_id) ON DELETE CASCADE,
  hostname varchar(253) NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, website_id, hostname)
);

CREATE TABLE aeo_agent_search_revision (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  website_id uuid NOT NULL,
  hostname varchar(253) NOT NULL,
  questions jsonb NOT NULL CHECK (
    jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 1 AND 10
  ),
  created_by uuid NOT NULL REFERENCES "user"(user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, website_id, hostname, id),
  FOREIGN KEY (workspace_id, website_id, hostname)
    REFERENCES aeo_agent_search_enrollment ON DELETE CASCADE
);

CREATE TABLE aeo_agent_search_run (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  website_id uuid NOT NULL,
  hostname varchar(253) NOT NULL,
  revision_id uuid NOT NULL,
  baseline_id uuid,
  request_id uuid NOT NULL,
  request_hash char(64) NOT NULL,
  change jsonb,
  created_by uuid NOT NULL REFERENCES "user"(user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, website_id, hostname, id),
  UNIQUE (workspace_id, website_id, hostname, request_id),
  FOREIGN KEY (workspace_id, website_id, hostname, revision_id)
    REFERENCES aeo_agent_search_revision (workspace_id, website_id, hostname, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, website_id, hostname, baseline_id)
    REFERENCES aeo_agent_search_run (workspace_id, website_id, hostname, id) ON DELETE CASCADE,
  CHECK ((baseline_id IS NULL) = (change IS NULL))
);
CREATE INDEX aeo_agent_search_run_site ON aeo_agent_search_run (website_id, created_at DESC);

-- Each question consumes a slot as soon as its run is reserved.
CREATE TABLE aeo_agent_search_receipt (
  run_id uuid NOT NULL REFERENCES aeo_agent_search_run(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  state text NOT NULL DEFAULT 'pending' CHECK (
    state IN ('pending','sending','retrieved','no_results','blocked','redirect',
              'timeout','unsupported','unavailable','interrupted')
  ),
  attempt_id uuid,
  started_at timestamptz,
  observed_at timestamptz,
  status integer,
  passages jsonb NOT NULL DEFAULT '[]',
  review jsonb,
  reviewed_by uuid REFERENCES "user"(user_id),
  reviewed_at timestamptz,
  PRIMARY KEY (run_id, position)
);

-- Counters persist across site deletion and cannot be reset by a workspace.
CREATE TABLE aeo_agent_search_budget (
  scope text PRIMARY KEY,
  reserved integer NOT NULL CHECK (reserved >= 0)
);
