create table if not exists login_attempts (
  attempt_key text primary key,
  fail_count integer not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  constraint login_attempts_key_len check (char_length(attempt_key) <= 320)
);

create index if not exists login_attempts_updated_at_idx on login_attempts (updated_at);
