-- A database serves one workspace. Definitions are pinned to an immutable Git tree.
create table if not exists workspace (
  singleton boolean primary key default true check (singleton),
  revision text not null,
  definitions jsonb not null
);
create table if not exists person (
  name text primary key,
  identity_id text not null unique,
  active boolean not null default true
);
-- Access tokens are separate. An id here identifies a grant for auditing;
-- it is never an authentication credential.
create table if not exists agent_grant (
  id uuid primary key,
  person text not null references person,
  agent text not null,
  client text not null,
  operations text[] not null,
  functions text[] not null,
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  unique(id,person,agent)
);
create index if not exists live_agent_grants on agent_grant(person) where revoked_at is null;

create table if not exists administrator_recovery (
  id uuid primary key,
  previous text not null references person,
  replacement text not null references person,
  base text not null,
  requested_at timestamptz not null default clock_timestamp(),
  revision text
);
create unique index if not exists one_recovery on administrator_recovery ((true)) where revision is null;

create table if not exists audit_event (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  trace uuid not null,
  actor text,
  operation text not null,
  target text,
  outcome text not null,
  revision text,
  run uuid
);
alter table audit_event add column if not exists repeat_of uuid;
alter table audit_event add column if not exists represented text;
alter table audit_event add column if not exists grant_id uuid;
create index if not exists audit_by_run on audit_event (run, id);
create index if not exists audit_by_trace on audit_event (trace);

-- Best effort. A fixed ring for recent durations, never an audit source.
create sequence if not exists diagnostic_slot;
create unlogged table if not exists diagnostic (
  slot integer primary key check (slot between 0 and 4095),
  trace uuid not null,
  operation text not null,
  run uuid,
  attempt integer,
  started timestamptz not null,
  duration_ms double precision not null,
  outcome text not null
);
create index if not exists diagnostic_trace on diagnostic(trace);

create or replace function refuse_audit_change() returns trigger language plpgsql as $$
begin
  raise exception 'Audit events are append-only';
end $$;
create or replace trigger audit_is_append_only
before update or delete or truncate on audit_event
for each statement execute function refuse_audit_change();

-- Only successful mutations receive a receipt. Failed attempts still have audit events.
create table if not exists receipt (
  actor text not null,
  operation text not null,
  request_key bytea not null,
  request_digest bytea not null,
  trace uuid not null,
  run uuid,
  result jsonb not null,
  primary key (actor, operation, request_key)
);

create table if not exists challenge (
  id uuid primary key,
  session_id text not null,
  binding bytea not null,
  expires_at timestamptz not null
);
create index if not exists challenge_deadline on challenge (expires_at);
create index if not exists challenge_by_session on challenge (session_id);
