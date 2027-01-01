-- Exact JSON text preserves the provider's key order, unlike jsonb. No native
-- provider message, prompt, answer or argument goes in an audit or DBOS row.
create table if not exists conversation (
  id uuid primary key,
  owner text not null references person,
  agent text not null,
  provider text not null,
  model text not null,
  access_stamp text not null,
  closed boolean not null default false,
  tools text not null,
  system_prompt text not null,
  instructions text not null,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists live_conversations on conversation(agent,access_stamp) where not closed;

create table if not exists conversation_turn (
  id uuid primary key,
  conversation uuid not null references conversation,
  position bigint generated always as identity unique,
  trace uuid not null unique,
  state text not null default 'running'
    check(state in ('running','waiting','answered','failed','stopped')),
  reason text,
  waiting uuid[] not null default '{}',
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz
);
create index if not exists by_conversation on conversation_turn(conversation,position);
create unique index if not exists one_active_turn on conversation_turn(conversation)
  where state in ('running','waiting');

-- A correction stays here until the next step consumes it. It cannot split
-- an assistant message from its tool results in the provider's history.
create table if not exists conversation_input (
  position bigint generated always as identity primary key,
  turn uuid not null references conversation_turn,
  message text not null,
  sent_at timestamptz not null default clock_timestamp()
);
create index if not exists queued_inputs on conversation_input(turn,position);

create table if not exists conversation_message (
  position bigint generated always as identity primary key,
  turn uuid not null references conversation_turn,
  kind text not null check(kind in ('person','update','assistant','tool')),
  content text not null,
  run uuid references run
);
create index if not exists messages_by_turn on conversation_message(turn,position);

create table if not exists model_call (
  id uuid primary key,
  turn uuid not null references conversation_turn,
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  state text not null default 'streaming',
  input_bytes int not null,
  partial text not null default '""',
  input_tokens int,
  cached_tokens int,
  output_tokens int,
  estimated_usd double precision
);
create index if not exists turn_models on model_call(turn,started_at);
create unique index if not exists one_stream on model_call(turn) where ended_at is null;

-- An operation receipt and the corresponding tool result commit together.
-- id is a platform-generated request key, not a provider-supplied identifier.
create table if not exists conversation_tool (
  id uuid primary key,
  position bigint generated always as identity unique,
  turn uuid not null references conversation_turn,
  tool text not null,
  provider_id text not null,
  arguments text not null,
  trace uuid,
  outcome text,
  run uuid references run,
  elapsed_ms double precision
);
create index if not exists turn_tools on conversation_tool(turn,position);

-- A completion wake is deliverable when all the linked runs have settled.
create table if not exists turn_signal (
  id bigint generated always as identity primary key,
  turn uuid not null references conversation_turn,
  kind text not null check(kind in ('start','wake','completion')),
  delivered_at timestamptz,
  available_at timestamptz not null default clock_timestamp()
);
create index if not exists pending_turn_signals on turn_signal(id) where delivered_at is null;
