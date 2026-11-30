-- ============================================================================
-- Fluence — points and attendance are saved one at a time
--
-- Run after 24_shivansh.sql. Safe to re-run. 30 Nov 2026.
--
-- NOT YET APPLIED to the live project (waiting for Aman's approval). Rehearsed
-- there on 30 Nov in a transaction that was rolled back, everything except the
-- XP board: all five checks passed and no data changed. The app does not depend
-- on it: it tries again by itself after the clash described below.
--
-- Note: the live close_due_cycles() is newer than the copies in schema.sql and
-- 15. It already leaves out the Personal branch and students who have left, and
-- counts the streak. Do not run those older copies again.
--
-- WHAT WENT WRONG
-- 1. Marking "On time" sends two saves at the same instant: the point, and the
--    register. The point's own trigger also writes the register, so both tried
--    to create the same row. attendance has two unique keys (id, and student +
--    date) and ON CONFLICT can only look out for one of them, so now and then
--    the other one failed the save:
--      duplicate key value violates unique constraint "attendance_pkey"
--    About once every class day. daily_points has the same two keys, and there
--    it could have failed a student's whole homework upload.
-- 2. Two uploads at the same moment each recounted the streaks without seeing
--    the other's homework, so one student could keep a 200 (or miss one) until
--    the next recount.
--
-- THE FIX
-- Every write to these two tables first takes the same lock, BEFORE it touches
-- a row, and lets go when it is done. The second writer then finds the first
-- one's row and updates it. Twenty people marking by hand will never notice.
--
-- It has to be a statement trigger. In a row trigger, or in the streak recount,
-- the writer already holds a row, and two of them could wait for each other for
-- ever. Older copies of the app need no change.
-- ============================================================================

create or replace function public.points_one_at_a_time()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(726001);
  return null;
end;
$$;

drop trigger if exists a_one_at_a_time on public.daily_points;
create trigger a_one_at_a_time
  before insert or update or delete on public.daily_points
  for each statement execute function public.points_one_at_a_time();

drop trigger if exists a_one_at_a_time on public.attendance;
create trigger a_one_at_a_time
  before insert or update or delete on public.attendance
  for each statement execute function public.points_one_at_a_time();

-- Naming no key looks out for both of them.
create or replace function public.attendance_follows_on_time()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if coalesce(new.on_time, 0) > 0 then
    insert into public.attendance (id, student_id, date, status)
    values (new.student_id || '_' || new.date::text, new.student_id, new.date, 'present')
    on conflict do nothing;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- "Send back" takes away only a point the upload earned.
--
-- A late upload earns nothing. Sending one back still set the homework to 0,
-- so a point the teacher had given by hand in class was lost, and with it
-- sometimes a streak.
-- ---------------------------------------------------------------------------
create or replace function public.review_homework(p_id uuid, p_status text, p_note text default null::text)
returns public.homework_submissions
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_old text;
  v_row public.homework_submissions;
begin
  if not public.can_teach() then raise exception 'Only staff can review homework.'; end if;
  if p_status not in ('accepted', 'late', 'rejected') then raise exception 'Unknown status.'; end if;

  select status into v_old from public.homework_submissions where id = p_id for update;
  if v_old is null then raise exception 'No such homework.'; end if;

  update public.homework_submissions
     set status = p_status, note = nullif(trim(coalesce(p_note, '')), ''), reviewed_at = now()
   where id = p_id returning * into v_row;

  if p_status = 'accepted' then
    insert into public.daily_points (id, student_id, date, homework)
    values (v_row.student_id || '_' || v_row.hw_date::text, v_row.student_id, v_row.hw_date, 100)
    on conflict (student_id, date) do update set homework = 100, updated_at = now();
  elsif v_old = 'accepted' then
    update public.daily_points set homework = 0, updated_at = now()
     where student_id = v_row.student_id and date = v_row.hw_date;
  end if;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- The XP board: not students who have left, a one-to-one student only for
-- themselves and staff, and a week that starts on Monday in India. It started
-- at 5:30 am, five and a half hours after the countdown on the screen ended.
-- ---------------------------------------------------------------------------
create or replace function public.leaderboard(p_scope text default 'week'::text)
returns table(student_id text, student_name text, avatar_id integer, branch text, xp bigint, sessions bigint)
language sql
stable
security definer
set search_path to ''
as $$
  select
    s.id,
    s.name,
    s.avatar_id,
    s.branch,
    coalesce(sum(g.xp), 0)::bigint as xp,
    count(g.id)::bigint            as sessions
  from public.students s
  left join public.game_sessions g
    on g.student_id = s.id
   and (
     p_scope <> 'week'
     or g.finished_at >= date_trunc('week', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'
   )
  where s.left_on is null
    and (s.branch <> 'Personal' or s.id = public.current_student_id() or public.can_teach())
  group by s.id, s.name, s.avatar_id, s.branch
  order by xp desc, s.name;
$$;
