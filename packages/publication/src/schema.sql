-- A disposable local stand-in for a warehouse. It holds synthetic test orders only.
-- Every publication is a complete, unchanging snapshot of its dataset. Pick one publication ID and
-- filter all three tables by it.
create table if not exists publication (
  id uuid primary key,
  dataset text not null,
  -- Both unique keys make a forked history impossible, even without the lock.
  sequence integer not null check (sequence > 0),
  replaces uuid unique references publication(id),
  account text not null,
  producer text not null,
  from_day date not null,
  until_day date not null,
  timezone text not null,
  currency text not null,
  run uuid not null constraint publication_run unique,
  revision text not null,
  observed_at timestamptz not null,
  -- Orders in the replaced range, not in the whole snapshot.
  orders integer not null check (orders between 0 and 1000),
  digest text not null,
  published_at timestamptz not null default clock_timestamp(),
  unique (dataset, sequence),
  check ((sequence = 1) = (replaces is null)),
  check (until_day > from_day and until_day - from_day <= 14)
);

-- One row for each loaded day, including days without orders. A day with no row was never loaded.
create table if not exists publication_day (
  publication uuid not null references publication(id),
  day date not null,
  -- The publication that loaded this day. Later snapshots carry it forward.
  source uuid not null references publication(id),
  observed_at timestamptz not null,
  orders integer not null check (orders >= 0),
  primary key (publication, day)
);

create table if not exists publication_order (
  publication uuid not null,
  -- The grain: one row for each order in a snapshot, whichever day it is on.
  id text not null,
  day date not null,
  processed_at timestamptz not null,
  updated_at timestamptz not null,
  cancelled_at timestamptz,
  channel text not null,
  test boolean not null check (test),
  subtotal numeric(30, 10) not null,
  currency text not null,
  primary key (publication, id),
  foreign key (publication, day) references publication_day(publication, day)
);
create index if not exists publication_order_day on publication_order (publication, day);

create or replace function refuse_publication_change() returns trigger language plpgsql as $$
begin
  raise exception 'Publications never change';
end $$;
create or replace trigger publication_is_final
before update or delete or truncate on publication
for each statement execute function refuse_publication_change();
create or replace trigger publication_day_is_final
before update or delete or truncate on publication_day
for each statement execute function refuse_publication_change();
create or replace trigger publication_order_is_final
before update or delete or truncate on publication_order
for each statement execute function refuse_publication_change();
