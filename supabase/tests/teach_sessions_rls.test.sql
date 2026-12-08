-- teach_sessions RLS. Run with `supabase test db`.
--
-- This table is the odd one out: rows are written by the SERVER with the service-role key,
-- which bypasses RLS entirely. So the thing worth proving is the negative — that a browser
-- holding the publishable key can READ its own rows and do nothing else. If a client could
-- insert or amend a row, every metric in here would be worthless.

begin;
-- Keep this equal to the number of assertions below; pgTAP fails the run if it disagrees.
select plan(19);

-- Two users. auth.uid() reads request.jwt.claims ->> 'sub'.
insert into auth.users (id, instance_id, aud, role, email, is_anonymous)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'a@example.com', false),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'b@example.com', false);

create or replace function pg_temp.login(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

-- Seeded as the table owner, which is what the service-role key amounts to: one row for A,
-- one for B, and one anonymous row of the kind a signed-out teacher produces.
insert into public.teach_sessions (id, user_id, topic, persona, turns, tokens_in, tokens_out)
values ('30000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'Enzyme kinetics', 'skeptic', 18, 153000, 4500);
insert into public.teach_sessions (id, user_id, topic, persona)
values ('30000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        'Fiscal multipliers', 'eager');
insert into public.teach_sessions (id, anon_id, topic)
values ('30000000-0000-4000-8000-000000000003', 'device-abcdef123456', 'Photosynthesis');

-- 1. Reads are owner-scoped --------------------------------------------------------

select pg_temp.login('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

-- Three rows are seeded: A's, B's, and an anonymous one. A seeing exactly one is therefore
-- also the proof that anonymous rows are admitted by no policy — they belong to no
-- auth.uid() and exist only for aggregate analysis through the service role.
select is(count(*), 1::bigint, 'A sees exactly her own session, of three seeded')
  from public.teach_sessions;
select is(count(*), 0::bigint, 'A cannot see B''s session')
  from public.teach_sessions where user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

-- 1b. The select grant is column-level ----------------------------------------------
-- A learner reads what they lived through, never the cost accounting: Gemini's rates are
-- public, so a few sessions of differing length would otherwise hand anyone with a free
-- account Poken's cost curve, and from it the gross margin.

select throws_ok(
  $$select cost_usd from public.teach_sessions$$,
  '42501', null, 'a learner cannot read what their session cost');

select throws_ok(
  $$select tokens_in from public.teach_sessions$$,
  '42501', null, 'a learner cannot read the token counts behind the cost');

select throws_ok(
  $$select anon_id from public.teach_sessions$$,
  '42501', null, 'anon_id is not exposed to clients at all');

-- Pinned because the failure is misleading, not because it is surprising: with column-level
-- grants PostgreSQL refuses the whole statement rather than returning the readable subset,
-- so a reveal UI written as `.select("*")` — the pattern already used twice in
-- public/learn-store.js — fails with 42501 and looks exactly like broken RLS.
select throws_ok(
  $$select * from public.teach_sessions$$,
  '42501', null, 'select * is refused; clients must name the columns they may read');

-- The reveal feature reads exactly these, so they must stay readable.
select lives_ok(
  $$select topic, duration_s, errors_planted, errors_caught, traps
      from public.teach_sessions$$,
  'a learner can read their own topic, duration and caught errors');

-- 2. A client can only read ---------------------------------------------------------
-- No insert/update/delete policy exists AND the grants are withheld, so these are refused
-- at the privilege level (42501) before RLS is even consulted.

select throws_ok(
  $$insert into public.teach_sessions (user_id, topic)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Fabricated')$$,
  '42501', null, 'a client cannot insert a session row');

select throws_ok(
  $$update public.teach_sessions set turns = 9999
    where id = '30000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'a client cannot amend its own metrics');

select throws_ok(
  $$delete from public.teach_sessions
    where id = '30000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'a client cannot delete a session row');

select pg_temp.login('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
select is(count(*), 1::bigint, 'B sees exactly his own session')
  from public.teach_sessions;

-- 3. The anon role gets nothing at all ----------------------------------------------

reset role;
set local role anon;
select throws_ok(
  $$select count(*) from public.teach_sessions$$,
  '42501', null, 'the anon role cannot read the table');

-- 4. The constraints that keep the data honest --------------------------------------

reset role;

select throws_ok(
  $$insert into public.teach_sessions (user_id, anon_id, topic)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'device-abcdef123456', 'Both')$$,
  '23514', null, 'a row cannot carry both a user_id and an anon_id');

select throws_ok(
  $$insert into public.teach_sessions (topic) values ('Orphan')$$,
  '23514', null, 'a row must carry one identity');

select throws_ok(
  $$insert into public.teach_sessions (anon_id, errors_planted, errors_caught)
    values ('device-abcdef123456', 2, 5)$$,
  '23514', null, 'caught cannot exceed planted');

select throws_ok(
  $$insert into public.teach_sessions (anon_id, persona)
    values ('device-abcdef123456', 'sarcastic')$$,
  '23514', null, 'persona is restricted to the three real personas');

select throws_ok(
  $$insert into public.teach_sessions (anon_id, duration_s)
    values ('device-abcdef123456', -1)$$,
  '23514', null, 'duration cannot be negative');

-- The bound exists in the database precisely because the service role bypasses RLS but not
-- CHECK, so a runaway scorer cannot write an unbounded blob through it.
select throws_ok(
  $$insert into public.teach_sessions (anon_id, traps)
    values ('device-abcdef123456',
            jsonb_build_array(jsonb_build_object('statement', repeat('x', 20000),
                                                 'concept', 'oversized', 'caught', false)))$$,
  '23514', null, 'traps is capped at 16 KB');

select lives_ok(
  $$insert into public.teach_sessions (anon_id, topic, end_reason)
    values ('device-abcdef123456', 'Defaults', 'handover')$$,
  'a minimal row inserts, with id and started_at defaulted');

select * from finish();
rollback;
