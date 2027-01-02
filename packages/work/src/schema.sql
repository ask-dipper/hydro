create table if not exists run (
  id uuid primary key,
  owner text not null references person,
  work_revision text not null,
  created_at timestamptz not null default clock_timestamp(),
  state text not null default 'queued'
    check (state in ('queued','running','waiting','needs_review','succeeded','failed','canceled')),
  reason text,
  cancel_requested boolean not null default false,
  held_by uuid references run,
  rerun_of uuid references run
);

alter table run add column if not exists authority_lost boolean not null default false;
-- The first activation that removed a required group grant. Waiting on
-- an earlier send must not hide a revoke followed by a quick re-grant.
alter table run add column if not exists access_ended text;

-- A service is a workspace identity, never an invented sign-in. Historical
-- person runs keep their existing owner FK; routine causes stay distinct.
alter table run add column if not exists service text;
alter table run add column if not exists routine text;
alter table run add column if not exists started_by text references person;
alter table run add column if not exists review_prior uuid[] not null default '{}';
alter table run alter column owner drop not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='run'::regclass and conname='one_principal') then
    alter table run add constraint one_principal
      check ((owner is null)=(service is not null) and (service is null)=(routine is null));
  end if;
end $$;
-- A build is a run but not an outside effect. A failed source read cannot
-- leave an unknown write or require manual settlement.
create table if not exists dataset_build (
  run uuid primary key references run,
  intent jsonb not null,
  plan jsonb not null,
  attempts int not null default 0,
  publication uuid unique references publication(id),
  finished_at timestamptz
);
create or replace function pin_build() returns trigger language plpgsql as $$
begin
  if row(old.run,old.intent,old.plan) is distinct from row(new.run,new.intent,new.plan)
     or old.finished_at is not null
  then raise exception 'Cannot change a planned build'; end if;
  return new;
end $$;
create or replace trigger immutable_build before update on dataset_build
for each row execute function pin_build();

-- One disclosed comparison. Never save rows, answers or a copy of access
-- grants here. The audit event identifies the actual caller and revision.
create table if not exists warehouse_observation(
  trace uuid primary key,
  statement_id uuid not null,
  observed_at timestamptz not null,
  timezone text not null,
  currency text not null,
  yesterday date not null,
  previous date not null
);
alter table warehouse_observation add column if not exists plan_trace uuid;
create or replace trigger immutable_warehouse_observation before update or delete or truncate on warehouse_observation
for each statement execute function refuse_audit_change();

create table if not exists query_evidence(
  trace uuid primary key,
  metric text not null,
  saved text,
  app text,
  channel text,
  limited boolean not null,
  publication uuid references publication(id),
  timezone text not null,
  yesterday date not null,
  previous date not null,
  status text not null check(status in ('fresh','stale','missing'))
);
-- Historical reads predate the independent comparison to source amounts.
alter table query_evidence add column if not exists reconciled boolean not null default false;
create or replace trigger immutable_query_evidence before update or delete or truncate on query_evidence
for each statement execute function refuse_audit_change();

-- Scheduled comparisons are initially off. Only a fresh, reviewed decision
-- enables one generation. Pausing invalidates work still reading outside.
create table if not exists daily_clock(
  routine text primary key,
  generation uuid not null,
  revision text not null,
  principal text not null,
  signature text not null,
  enabled_by text not null references person,
  next_at timestamptz,
  stopped text,
  check ((next_at is null)=(stopped is not null))
);
create table if not exists daily_occurrence(
  routine text not null,
  day date not null,
  tick timestamptz not null,
  generation uuid not null,
  signature text not null,
  revision text not null,
  trace uuid not null unique,
  outcome text not null,
  attempts int not null default 0 check(attempts between 0 and 3),
  comparison jsonb,
  run uuid unique references run,
  primary key (routine,day),
  check ((outcome='requested')=(run is not null))
);
create or replace function pin_occurrence() returns trigger language plpgsql as $$
begin
 if tg_op<>'UPDATE' or old.outcome<>'reading' or
    row(old.routine,old.day,old.tick,old.generation,old.signature,old.revision,old.trace)
    is distinct from
    row(new.routine,new.day,new.tick,new.generation,new.signature,new.revision,new.trace)
 then raise exception 'Cannot change a scheduled decision'; end if;
 return new;
end $$;
create or replace trigger immutable_occurrence before update or delete on daily_occurrence
for each row execute function pin_occurrence();

create table if not exists routine_version (
  routine text primary key,
  principal text not null,
  revision text not null,
  definition jsonb not null,
  binding jsonb not null
);

-- Keep the actual caller through waits and recovery. The person's access
-- alone must never authorize a delegated retry.
alter table run add column if not exists agent text;
alter table run add column if not exists agent_grant uuid references agent_grant;
create index if not exists delegated_run on run(agent_grant) where agent_grant is not null;

create table if not exists allowance (
  id uuid primary key,
  owner text not null references person,
  agent text not null,
  agent_grant uuid references agent_grant,
  action text not null,
  connection text not null,
  account text not null,
  endpoint text not null,
  field text,
  ceiling bigint,
  created_from uuid not null references run,
  revision text not null,
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  check ((field is null)=(ceiling is null))
);
create unique index if not exists active_allowance
  on allowance(owner,agent,agent_grant,action,connection) nulls not distinct where revoked_at is null;
alter table run add column if not exists allowance uuid references allowance;

-- A change to the scalar type would give the same resource a different
-- overlap key. Keep the contract even when the last function is deleted.
create table if not exists overlap_contract (
  action text primary key,
  fields jsonb not null
);

create table if not exists action_record (
  run uuid primary key references run,
  intent jsonb not null,
  endpoint text not null,
  overlap_key text not null,
  outside_key uuid unique not null,
  remembered_seconds int check (remembered_seconds > 0),
  state text not null default 'ready'
    check (state in ('ready','sending','unknown','happened','did_not_happen')),
  attempts int not null default 0,
  first_sent_at timestamptz,
  outside_id uuid,
  check ((first_sent_at is null) = (attempts = 0)),
  check (state not in ('sending','unknown','happened') or attempts > 0)
);

-- A crash cannot release this reservation. Unrelated actions never share it.
create unique index if not exists one_in_flight on action_record(overlap_key)
  where state in ('sending','unknown');
create index if not exists waiting_for_record on action_record
  ((intent->'row'->>'dataset'),(intent->'row'->>'record')) where state='ready';
create index if not exists awaiting_dispatch on action_record(overlap_key) where state='ready';
create index if not exists outside_history on action_record(overlap_key) where state='happened';
create index if not exists held_runs on run(held_by) where held_by is not null;

create or replace function pin_action() returns trigger language plpgsql as $$
begin
  if row(old.run,old.intent,old.endpoint,old.overlap_key,old.outside_key,old.remembered_seconds)
    is distinct from row(new.run,new.intent,new.endpoint,new.overlap_key,new.outside_key,new.remembered_seconds)
    or (old.first_sent_at is not null and new.first_sent_at is distinct from old.first_sent_at)
  then raise exception 'Cannot change a prepared action'; end if;
  return new;
end $$;
create or replace trigger immutable_action before update on action_record
for each row execute function pin_action();

-- The prompt and initial values are part of the immutable action intent.
-- This row holds only the live wait and its one step output.
create table if not exists input_request (
  id uuid primary key,
  run uuid not null unique references action_record,
  recipient text not null,
  state text not null default 'pending' check(state in ('pending','answered','expired','withdrawn')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  responder text references person,
  answered_at timestamptz,
  answer jsonb,
  check ((state='answered')=(answer is not null)),
  check ((state='answered')=(responder is not null)),
  check ((state='answered')=(answered_at is not null)),
  check (answered_at < expires_at)
);
create index if not exists pending_inputs on input_request(recipient,created_at,id) where state='pending';

create or replace function pin_input() returns trigger language plpgsql as $$
begin
  if old.state<>'pending' or new.state='pending' or
    row(old.id,old.run,old.recipient,old.created_at,old.expires_at)
      is distinct from row(new.id,new.run,new.recipient,new.created_at,new.expires_at)
  then raise exception 'Cannot rewrite a request for information'; end if;
  return new;
end
$$;
create or replace trigger immutable_input before update on input_request
for each row execute function pin_input();
create or replace trigger keep_input before delete or truncate on input_request
for each statement execute function refuse_audit_change();

create table if not exists decision (
  id uuid primary key,
  run uuid not null references run,
  kind text not null check (kind in ('approval','confirmation')),
  recipient text not null,
  prior uuid[] not null,
  state text not null default 'pending'
    check (state in ('pending','approved','rejected','expired','withdrawn')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  requested_revision text not null,
  responder text references person,
  answered_at timestamptz,
  check ((responder is null) = (answered_at is null))
);
create unique index if not exists one_pending on decision(run) where state='pending';
create index if not exists decision_history on decision(run,created_at);
create index if not exists open_decisions on decision(recipient,expires_at) where state='pending';

create table if not exists settlement (
  run uuid primary key references action_record,
  trace uuid not null,
  responder text not null references person,
  decided_at timestamptz not null default clock_timestamp(),
  evidence text not null,
  outcome text not null check (outcome in ('happened','did_not_happen')),
  outside_id uuid,
  check ((outcome='happened') = (outside_id is not null))
);
create or replace trigger immutable_settlement before update or delete or truncate on settlement
for each statement execute function refuse_audit_change();

-- An explicit external restore stops the entire installation until a
-- reviewer accounts for the loss window. Keep the last observed state:
-- 'ready' and no recorded attempt do not mean an action was never sent.
create table if not exists recovery_window (
 id uuid primary key,
 -- Every fresh declaration (including a restore of a recovery database)
 -- has its own evidence. Cases stay pinned to their first declaration.
 cases uuid not null references recovery_window,
 superseded_at timestamptz,
 reviewer text not null references person,
 revision text not null,
 snapshot_at timestamptz not null,
 isolated_at timestamptz not null default clock_timestamp(),
 blockers text[] not null,
 evidence text,
 released_at timestamptz,
 release_trace uuid,
 check(snapshot_at<=isolated_at),
 check(superseded_at is null or released_at is null),
 check((released_at is null)=(release_trace is null) and (released_at is null)=(evidence is null))
);
create unique index if not exists one_quarantine on recovery_window((true)) where released_at is null and superseded_at is null;
create table if not exists recovery_action (
 run uuid primary key references action_record,
 recovery uuid not null references recovery_window,
 last_known text not null check (last_known in ('ready','sending','unknown'))
);
create or replace trigger immutable_recovery_action before update or delete or truncate on recovery_action
for each statement execute function refuse_audit_change();

-- We can learn that the shop accepted an action after the backup, even
-- when the backup has zero attempts. Never invent an attempt or send time.
-- Only a recovery case with a matching signed settlement permits this.
create unique index if not exists proved_receipt on settlement(run,outside_id);
do $$ begin
 if not exists(select from pg_attribute where attrelid='action_record'::regclass
                and attname='recovered_run' and not attisdropped) then
  alter table action_record
    add column recovered_run uuid references recovery_action(run),
    add constraint recovered_receipt foreign key(recovered_run,outside_id) references settlement(run,outside_id),
    add constraint evidence_of_send check (
      (recovered_run is null and (state not in ('sending','unknown','happened') or attempts>0))
      or (recovered_run is not null and recovered_run=run and state='happened' and attempts=0 and outside_id is not null)
    );
  -- The second multi-column check in the original action_record definition.
  -- Install its replacement and both supporting foreign keys first.
  alter table action_record drop constraint action_record_check1;
 end if;
end $$;

-- Distinguish a manual finding from an immediate refusal. A parked duplicate
-- needs a deliberate release even if a person found no outside effect.
create table if not exists cleared_hold (
  held uuid references run,
  blocker uuid references settlement,
  primary key (held,blocker)
);

-- Before admission was serialized, a queued duplicate might have
-- missed a manual finding. Clocks cannot recover the commit order.
-- On this upgrade only, require release for every unfinished match.
do $$ begin
 if not exists(select from pg_attribute where attrelid='cleared_hold'::regclass
                and attname='from_upgrade' and not attisdropped) then
  alter table cleared_hold add column from_upgrade boolean not null default false;
  insert into cleared_hold(held,blocker,from_upgrade)
    select pending.run,s.run,true from settlement s
      join action_record prior on prior.run=s.run
      join action_record pending on pending.overlap_key=prior.overlap_key
    where s.outcome='did_not_happen' and pending.state in ('ready','sending')
      and not exists (select from recovery_action gap where gap.run=s.run)
    on conflict do nothing;
 end if;
end $$;

-- A proposal contains the exact before/after view. Git preparation never
-- activates it. The publisher's authorization and retry identity survive a kill.
create table if not exists proposal (
  id uuid primary key,
  base text not null,
  proposer text not null references person,
  edits jsonb not null,
  recipients text[] not null,
  expires_at timestamptz not null default clock_timestamp()+interval '24 hours',
  state text not null default 'draft' check(state in ('draft','publishing','published','declined','stale')),
  problem text,
  publisher text references person,
  authorized_at timestamptz,
  approval_trace uuid,
  revision text,
  check ((state='published')=(revision is not null)),
  check (state!='publishing' or (publisher is not null and authorized_at is not null and approval_trace is not null))
);
create index if not exists publishing on proposal(authorized_at) where state='publishing';
create index if not exists current_drafts on proposal(base) where state='draft';
-- Only the original disclosure and request traces identify the source of
-- a draft question. No source totals, principal rights or model text.
create table if not exists proposal_source(
  proposal uuid primary key references proposal,
  question uuid not null references query_evidence(trace),
  trace uuid unique not null
);
create or replace trigger immutable_proposal_source before update or delete or truncate on proposal_source
for each statement execute function refuse_audit_change();

create table if not exists proposal_answer (
  proposal uuid not null references proposal,
  recipient text not null,
  responder text not null references person,
  choice text not null check(choice in ('approve','reject')),
  trace uuid not null,
  primary key(proposal,recipient)
);

-- The first record pins its column contract. Writers take this small
-- dataset's row lock before checking the latest versions of a whole batch.
create table if not exists record_scope(
  dataset text primary key,
  columns jsonb not null,
  entries int not null default 0 check (entries between 0 and 1000),
  writes int not null default 0 check (writes between 0 and 1000),
  day date not null default (statement_timestamp() at time zone 'UTC')::date
);
-- Pinned by the first save, like the columns. Null means that save had no rule,
-- as did every save before this column existed, so a rule cannot be added later.
alter table record_scope add column if not exists unique_when jsonb;
create table if not exists record_version(
  dataset text not null references record_scope,
  record uuid not null,
  version int not null check(version>0),
  fields jsonb not null,
  changed jsonb not null,
  actor text not null,
  represented text,
  grant_id uuid,
  revision text not null,
  trace uuid not null,
  decided boolean not null,
  at timestamptz not null default clock_timestamp(),
  primary key(dataset,record,version)
);
-- Only restorations name a prior version. All existing saves remain ordinary.
alter table record_version add column if not exists restored_from int
  check(restored_from is null or (restored_from>0 and restored_from<version and not decided));
create index if not exists current_record on record_version(dataset,record,version desc);
create or replace trigger immutable_record before update or delete or truncate on record_version
for each statement execute function refuse_audit_change();

-- Fingerprint of the immutable record IDs and versions in one snapshot.
-- No values or answers. The trace names the reader and workspace.
create table if not exists record_snapshot(
  trace uuid primary key,
  dataset text not null references record_scope,
  measure text not null,
  mark text not null,
  choice text not null,
  observed_at timestamptz not null,
  generation bigint not null check(generation>0),
  versions text not null check(length(versions)=64)
);
create or replace trigger immutable_record_snapshot before update or delete or truncate on record_snapshot
for each statement execute function refuse_audit_change();
create table if not exists record_total_evidence(
  trace uuid primary key,
  snapshot uuid not null references record_snapshot,
  publication uuid not null,
  live_generation bigint not null check(live_generation>0)
);
create or replace trigger immutable_record_total before update or delete or truncate on record_total_evidence
for each statement execute function refuse_audit_change();

create table if not exists outbox (
  id bigint generated always as identity primary key,
  run uuid not null references run,
  kind text not null check (kind in ('start','wake')),
  delivered_at timestamptz,
  available_at timestamptz not null default clock_timestamp()
);
create index if not exists pending_messages on outbox(id) where delivered_at is null;
create unique index if not exists one_start on outbox(run) where kind='start';

-- Which app action asked for a run. Rechecked before each send. Not in run
-- views or audit targets, because a run's reader may not know the app.
create table if not exists app_request (
  run uuid primary key references run,
  app text not null,
  action text not null
);
create or replace trigger immutable_app_request before update or delete or truncate on app_request
for each statement execute function refuse_audit_change();

-- Allow non-UUID provider receipts (such as Shopify GIDs) in outside_id while keeping
-- the recovered_receipt foreign key intact, and store reversible undo metadata.
do $$ begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = 'action_record'
      and column_name = 'outside_id' and data_type = 'uuid'
  ) then
    alter table action_record drop constraint if exists recovered_receipt;
    alter table action_record alter column outside_id type text using outside_id::text;
    alter table settlement alter column outside_id type text using outside_id::text;
    alter table action_record add constraint recovered_receipt
      foreign key(recovered_run,outside_id) references settlement(run,outside_id);
  end if;
end $$;

alter table action_record add column if not exists undo_action text;
alter table action_record add column if not exists undo_snapshot jsonb;

create table if not exists action_undo (
  id uuid primary key,
  original_run uuid not null references action_record(run),
  trace uuid not null,
  responder text not null references person,
  undo_action text not null,
  state text not null check (state in ('happened','did_not_happen','unknown','drifted')),
  outside_id text,
  diff jsonb,
  decided_at timestamptz not null default clock_timestamp()
);
create unique index if not exists one_completed_undo on action_undo(original_run)
  where state = 'happened';
create or replace trigger immutable_action_undo before update or delete or truncate on action_undo
for each statement execute function refuse_audit_change();

-- External overlap IDs (provider-side effects not sent through Hydro) and
-- human-readable stop details (e.g. eligibility refusal reasons).
alter table decision add column if not exists external_prior text[] not null default '{}';
alter table run add column if not exists external_prior text[] not null default '{}';
alter table run add column if not exists detail text;

-- Cumulative budget reservations with stable (run, budget) identity so retries
-- and restarts never double-reserve or double-charge.
create table if not exists budget_reservation (
  run uuid not null references run,
  budget text not null,
  period_key text not null,
  reserved bigint not null check (reserved > 0),
  charged bigint check (charged >= 0 and charged <= reserved),
  state text not null default 'reserved' check (state in ('reserved','charged','released')),
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  primary key (run, budget)
);
create index if not exists active_budget_usage
  on budget_reservation(budget, period_key) where state in ('reserved', 'charged');

-- Durable result of a sandboxed code step. Once recorded, a restart or retry
-- never re-runs the code step and instead advances directly to the action step.
create table if not exists code_step (
  run uuid primary key references action_record,
  step_id text not null,
  state text not null check (state in ('succeeded','failed')),
  limit_hit text,
  output jsonb,
  duration_ms int not null check (duration_ms >= 0),
  finished_at timestamptz not null default clock_timestamp(),
  check ((state='succeeded')=(output is not null))
);
alter table code_step add column if not exists egress jsonb not null default '[]'::jsonb;
create or replace trigger immutable_code_step before update or delete or truncate on code_step
for each statement execute function refuse_audit_change();

-- Recorded before launching a networked code step so a restart never repeats
-- an unsafe networked step automatically.
create table if not exists code_step_attempt (
  run uuid primary key references action_record,
  started_at timestamptz not null default clock_timestamp()
);
create or replace trigger immutable_code_step_attempt before update or delete or truncate on code_step_attempt
for each statement execute function refuse_audit_change();
