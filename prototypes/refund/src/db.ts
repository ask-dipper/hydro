import pg from 'pg'

export const DEFAULT_URL = 'postgres://postgres:prototype@127.0.0.1:55432/refund_prototype'
export type Pool = pg.Pool
export type Tx = pg.PoolClient

export function connect(url: string): Pool {
  const pool = new pg.Pool({ connectionString: url, max: 8 })
  pool.on('error', (e) => console.error('database connection lost:', e.message))
  return pool
}

export async function inTransaction<T>(pool: Pool, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await pool.connect()
  let broken: Error | undefined
  try {
    await tx.query('begin')
    const result = await work(tx)
    await tx.query('commit')
    return result
  } catch (error) {
    await tx.query('rollback').catch((e: Error) => { broken = e })
    throw error
  } finally {
    tx.release(broken)
  }
}

const schema = `
create table person (name text primary key, active boolean not null default true);
create table member (person text references person, grp text, primary key (person, grp));
create table allows (grp text, operation text, primary key (grp, operation));
create table connection (
  name text primary key, account text not null,
  remembered_for_ms int            -- how long the shop remembers a key. null: not safe to repeat
);
create table policy (
  name text primary key, over_cents int not null, approver_group text not null
);
-- Every change to the tables above locks this row, and so does every decision to send.
-- Access therefore cannot change in the middle of a decision.
create table authority (only_row boolean primary key default true check (only_row), version int not null);

create table run (
  id text primary key, root text not null, rerun_of text references run,
  requested_by text not null references person,
  cancel_requested boolean not null default false,
  created_at timestamptz not null default now()
);
create table action_record (
  id text primary key, run text not null unique references run,
  action text not null, connection text not null, account text not null, input jsonb not null,
  sameness text not null,          -- action + account + input
  outside_key text not null unique,
  state text not null default 'ready'
    check (state in ('ready','sending','happened','did_not_happen','unknown')),
  reason text,
  waiting_on jsonb,
  held_by text[] not null default '{}',     -- every attempt that ever held this one
  repeat_ok text[] not null default '{}',   -- earlier attempts a person agreed to repeat
  attempts int not null default 0,
  first_sent_at timestamptz,
  checked jsonb,                            -- the facts used to allow sending
  outside_id text,
  settled_by text references person, evidence text
);
-- The database itself refuses a second in-flight or uncertain copy.
create unique index one_at_a_time on action_record (sameness) where state in ('sending','unknown');

create table approval (
  id text primary key, action_record text not null references action_record,
  grp text not null,
  state text not null default 'pending'
    check (state in ('pending','approved','rejected','expired','withdrawn')),
  expires_at timestamptz not null, decided_by text references person
);
create unique index one_pending on approval (action_record) where state = 'pending';

create table audit_event (
  id bigserial primary key, at timestamptz not null default clock_timestamp(),
  run text, who text not null, what text not null, detail jsonb not null default '{}'
);
-- Messages for DBOS, saved in the same transaction as the change that caused them.
create table outbox (
  id bigserial primary key, run text not null, kind text not null check (kind in ('start','wake')),
  delivered_at timestamptz
);
`

const seed = `
insert into person (name) values ('maya'), ('leo'), ('sam'), ('olga');
insert into member values ('maya','support'), ('leo','support'), ('sam','finance'), ('olga','operations');
insert into allows values ('support','shop.create_refund'), ('finance','action.settle');
insert into connection values
  ('shop_basic', 'basic.example', null),        -- ignores keys, so never safe to send twice
  ('shop_safe',  'safe.example',  86400000);    -- remembers keys for a day
insert into policy values ('large_refunds', 10000, 'finance');
insert into authority (version) values (1);
`

/** Wipes everything, including DBOS's own tables. */
export async function reset(pool: Pool) {
  await pool.query('drop schema if exists dbos cascade; drop schema public cascade; create schema public;')
  await pool.query(schema + seed)
}
