CREATE TABLE crew_film_jobs (
  job_id uuid PRIMARY KEY REFERENCES generation_jobs(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','ready','failed')),
  last_source_seq bigint NOT NULL DEFAULT 0,
  model text,
  model_calls integer NOT NULL DEFAULT 0,
  reported_tokens integer NOT NULL DEFAULT 0,
  failures integer NOT NULL DEFAULT 0,
  retries integer NOT NULL DEFAULT 0,
  error_code text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL DEFAULT now()+interval '12 minutes'
);
CREATE TABLE crew_film_clips (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES crew_film_jobs(job_id) ON DELETE CASCADE,
  source_seq bigint NOT NULL,
  start_seconds double precision NOT NULL CHECK (start_seconds>=0),
  clip_json jsonb NOT NULL,
  model_request_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(job_id,source_seq)
);
CREATE INDEX crew_film_clips_job_id ON crew_film_clips(job_id,id);
