-- Secrets never reach these tables. A digest identifies a code or token without
-- letting anyone who reads the database use it.
create table if not exists device_request (
  -- Becomes the id of the grant if a person approves.
  id uuid primary key,
  device_digest bytea not null unique,
  user_digest bytea not null unique,
  client text not null,
  resource text not null,
  agent text not null,
  operations text[] not null,
  functions text[] not null,
  -- Fixed before consent, so the person sees exactly when access ends.
  access_expires_at timestamptz not null,
  expires_at timestamptz not null,
  poll_seconds integer not null default 5,
  polled_at timestamptz,
  state text not null default 'pending' check (state in ('pending','approved','rejected','issued')),
  person text references person,
  check ((state = 'pending') = (person is null))
);
create index if not exists device_request_deadline on device_request (expires_at);

create table if not exists agent_token (
  digest bytea primary key,
  grant_id uuid not null unique references agent_grant,
  resource text not null
);
