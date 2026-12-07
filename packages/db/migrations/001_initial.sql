CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_norm text NOT NULL UNIQUE,
  password_hash text,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  provider text NOT NULL CHECK (provider IN ('google', 'github')),
  provider_subject text NOT NULL,
  provider_email text NOT NULL,
  email_verified boolean NOT NULL,
  UNIQUE (provider, provider_subject)
);

CREATE TABLE games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  tags jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  published_version_id uuid,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  seed_key text UNIQUE,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX games_owner ON games (owner_id, created_at DESC);
CREATE INDEX games_public ON games (published_at DESC, id) WHERE status = 'published';

CREATE TABLE game_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games(id),
  version_no integer NOT NULL CHECK (version_no > 0),
  base_version_id uuid,
  status text NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'ready', 'failed')),
  artifact_prefix text,
  manifest_sha256 text,
  manifest_json jsonb,
  game_spec jsonb,
  verification_summary jsonb,
  provenance_kind text NOT NULL CHECK (provenance_kind IN ('fixture', 'live', 'imported_live', 'mock')),
  provenance_json jsonb NOT NULL DEFAULT '{}',
  released_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, id),
  UNIQUE (game_id, version_no),
  FOREIGN KEY (game_id, base_version_id) REFERENCES game_versions(game_id, id),
  CHECK (status <> 'ready' OR (artifact_prefix IS NOT NULL AND manifest_sha256 IS NOT NULL AND manifest_json IS NOT NULL))
);
ALTER TABLE games ADD FOREIGN KEY (id, published_version_id) REFERENCES game_versions(game_id, id);

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('image', 'document')),
  status text NOT NULL CHECK (status IN ('ready', 'failed')),
  object_key text NOT NULL UNIQUE,
  original_name text NOT NULL,
  mime text NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 0),
  sha256 text NOT NULL,
  width integer,
  height integer,
  usage text NOT NULL,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assets_owner ON assets(owner_id, created_at DESC);

CREATE TABLE generation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  game_id uuid NOT NULL REFERENCES games(id),
  version_id uuid NOT NULL UNIQUE,
  base_version_id uuid,
  client_request_id uuid NOT NULL,
  retry_of_job_id uuid REFERENCES generation_jobs(id),
  input_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'canceled')),
  stage text CHECK (stage IN ('ingesting', 'planning', 'building', 'static_check', 'browser_check', 'visual_review', 'repairing', 'uploading', 'finalizing')),
  cancel_requested boolean NOT NULL DEFAULT false,
  deadline_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  model_calls integer NOT NULL DEFAULT 0,
  repair_count integer NOT NULL DEFAULT 0,
  usage_json jsonb NOT NULL DEFAULT '{}',
  error_code text,
  error_summary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, client_request_id),
  FOREIGN KEY (game_id, version_id) REFERENCES game_versions(game_id, id),
  FOREIGN KEY (game_id, base_version_id) REFERENCES game_versions(game_id, id)
);
CREATE INDEX generation_jobs_queue ON generation_jobs (status, created_at, id);
CREATE INDEX generation_jobs_owner ON generation_jobs (owner_id, created_at DESC);
CREATE UNIQUE INDEX generation_jobs_one_active ON generation_jobs(owner_id) WHERE status IN ('pending', 'running');

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games(id),
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  text text NOT NULL,
  attachments_json jsonb NOT NULL DEFAULT '[]',
  job_id uuid REFERENCES generation_jobs(id),
  version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (game_id, version_id) REFERENCES game_versions(game_id, id)
);
CREATE INDEX chat_messages_game ON chat_messages(game_id, created_at, id);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES generation_jobs(id),
  role text NOT NULL CHECK (role IN ('architect', 'builder', 'visual_critic', 'repairer')),
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'canceled')),
  model text NOT NULL,
  prompt_version text NOT NULL,
  output_json jsonb,
  usage_json jsonb NOT NULL DEFAULT '{}',
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_runs_job ON agent_runs(job_id, created_at, id);

CREATE TABLE agent_events (
  seq bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES generation_jobs(id),
  run_id uuid REFERENCES agent_runs(id),
  kind text NOT NULL,
  stage text,
  summary text NOT NULL,
  payload_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_events_cursor ON agent_events(job_id, seq);

CREATE TABLE play_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES games(id),
  version_id uuid NOT NULL,
  user_id uuid REFERENCES users(id),
  client_token_hash text NOT NULL UNIQUE,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  first_ready_at timestamptz,
  FOREIGN KEY (game_id, version_id) REFERENCES game_versions(game_id, id)
);

CREATE TABLE play_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  play_session_id uuid NOT NULL REFERENCES play_sessions(id),
  seq integer NOT NULL CHECK (seq > 0),
  event_type text NOT NULL CHECK (event_type IN ('load_started', 'ready', 'load_failed', 'runtime_error', 'score', 'game_over', 'exit')),
  elapsed_ms integer CHECK (elapsed_ms >= 0),
  payload_json jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (play_session_id, seq)
);
