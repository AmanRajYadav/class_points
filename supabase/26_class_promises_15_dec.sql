-- ============================================================================
-- Fluence — what Sir promised in class, 13 to 15 December 2026
--
-- Run after 25_one_at_a_time.sql (or after 24 if 25 is still waiting). Safe to
-- re-run.
--
-- APPLIED to the live project on 15 Dec 2026 with Aman's yes (together with 27). Every
-- part below changes what students see or how points are counted, so it goes
-- live only when he says so, together with the app build on this branch.
--
-- 1. MATH DAILY XP COUNTS FOR CLASS POINTS AND THE TROPHY
--    Sarkanda, 14 Dec: "XP points ... class point me bhi add honge aur trophy
--    ka bhi faisla karenge". Until now Math Daily XP only fed its own
--    leaderboard. A new column, daily_points.math_daily, holds the day's
--    Math Daily XP (lessons + the daily quiz), counted by the database and
--    capped at MATH_DAILY_CAP a day so the game cannot outweigh homework. It
--    is a separate column, not `quiz`, because teachers still tap quiz points
--    by hand (up to 500 on some days) and a trigger must never overwrite them.
--    The trophy count (close_due_cycles) adds it in.
--
-- 2. HOMEWORK POINTS BY QUESTIONS ATTEMPTED, FROM 16 DECEMBER
--    Sarkanda, 15 Dec: "paanch question hain, paanch aapne do kiye, to do ki
--    hisab se aapko point milenge ... question galat ho gaye to point nahi
--    milega, aisa nahi ... maths-maths kare to maths ke hisab se point
--    milenge, jo science bhi kar raha hai usko dono ke point milenge."
--    On-time upload still writes 100 at once, as today. When the AI reading
--    lands, the day's homework point becomes 100 x attempted / total, counting
--    maths and science questions together. Right or wrong does not matter.
--    Late homework still earns nothing until Sir accepts it (unchanged).
--    A reading that says "another day's homework" leaves the point for Sir.
--
-- 3. FEWER QUESTIONS FOR SOME STUDENTS
--    Sarkanda, 14 Dec: Shaurya, Ayush, Aarushi and Armaan get 4 questions.
--    A homework day may now carry "limit": {"Shaurya": 4, ...}; my_homework
--    then shows only the first N maths questions to that student. Days
--    without "limit" behave exactly as before.
--
-- 4. DAILY TASK, BELOW HOMEWORK
--    Sarkanda, 13 and 14 Dec: "app mein ek section aayega homework ke neeche
--    yeh daily task wala". On 15 Dec Sir added: everyone does the daily task,
--    and where the homework and the daily task cross, the student does only
--    the homework part ("they have to do just homework part of it").
--    A homework day may now carry
--      "daily": {"items": ["...", "..."],
--                "in_homework": {"2": 3},          -- daily item 2 = maths Q3
--                "for": ["Aman", "Vaidik"]}         -- optional, default everyone
--    my_homework returns `daily` (the items) to every student, or only to
--    the students named in "for" when it is given, and `in_homework`: the
--    daily item numbers (1-based) this student skips because the same
--    question is in their own homework today. A crossing only counts when
--    the student really gets that homework question (not swapped for them,
--    and inside their question limit); otherwise they do the daily item.
--    Daily task pages go to their own table, daily_task_submissions, through
--    submit_daily_task(). No points are attached yet: Sir did not say what
--    it earns.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Math Daily XP into class points
-- ---------------------------------------------------------------------------
alter table public.daily_points add column if not exists math_daily integer not null default 0;

create or replace function public.math_daily_into_points()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  c_cap constant integer := 100;  -- MATH_DAILY_CAP: at most one homework's worth a day
  v_day date;
  v_xp  integer;
begin
  if new.student_id is null or new.game not in ('practice_path', 'daily_quiz') then
    return null;
  end if;
  v_day := (coalesce(new.finished_at, now()) at time zone 'Asia/Kolkata')::date;
  select coalesce(sum(g.xp), 0) into v_xp
    from public.game_sessions g
   where g.student_id = new.student_id
     and g.game in ('practice_path', 'daily_quiz')
     and (g.finished_at at time zone 'Asia/Kolkata')::date = v_day;
  insert into public.daily_points (id, student_id, date, math_daily)
  values (new.student_id || '_' || v_day::text, new.student_id, v_day, least(c_cap, v_xp))
  on conflict (student_id, date) do update
    set math_daily = least(c_cap, v_xp), updated_at = now();
  return null;
end;
$$;

drop trigger if exists math_daily_into_points on public.game_sessions;
create trigger math_daily_into_points
  after insert on public.game_sessions
  for each row execute function public.math_daily_into_points();

-- The trophy adds math_daily. The live close_due_cycles() is newer than any
-- copy in this folder, so it is rewritten in place rather than replaced.
do $$
declare src text;
begin
  src := pg_get_functiondef('public.close_due_cycles()'::regprocedure);
  if position('dp.math_daily' in src) = 0 then
    src := replace(src, 'dp.quiz + dp.bonus', 'dp.quiz + dp.math_daily + dp.bonus');
    execute src;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Homework point by questions attempted (homework dated 16 Dec onwards)
-- ---------------------------------------------------------------------------
create or replace function public.homework_point_by_attempted()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  c_from constant date := date '2026-12-16';
  v_attempted integer;
  v_total integer;
  v_points integer;
begin
  if new.hw_date < c_from or new.status <> 'accepted' or new.ai is null then return new; end if;
  if coalesce((new.ai->>'other_homework')::boolean, false) or new.ai ? 'error' then return new; end if;
  v_attempted := nullif(new.ai->>'attempted', '')::integer;
  v_total := nullif(new.ai->>'total', '')::integer;
  if v_attempted is null or coalesce(v_total, 0) <= 0 then return new; end if;
  v_points := round(100.0 * least(v_attempted, v_total) / v_total);
  update public.daily_points
     set homework = v_points, updated_at = now()
   where student_id = new.student_id and date = new.hw_date;
  return new;
end;
$$;

drop trigger if exists homework_point_by_attempted on public.homework_submissions;
create trigger homework_point_by_attempted
  after update of ai on public.homework_submissions
  for each row execute function public.homework_point_by_attempted();

-- ---------------------------------------------------------------------------
-- 3 and 4. my_homework: per-student limit, the daily task, homework first
-- ---------------------------------------------------------------------------
create or replace function public.my_homework(p_hw_date date)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_student text := public.current_student_id();
  v_data jsonb; v_name text; v_rank text; v_out jsonb := '[]'::jsonb; v_sci jsonb := '[]'::jsonb; i int; v_pick jsonb;
  v_limit int; v_daily jsonb := null; v_skip jsonb := '[]'::jsonb; v_mine int[] := '{}'; k text;
begin
  if v_student is null then return null; end if;
  select d.data into v_data from public.homework_days d
    join public.students s on s.branch = d.branch
   where s.id = v_student and d.hw_date = p_hw_date;
  if v_data is null then return null; end if;
  v_name := v_data->'ids'->>v_student;
  if v_name is null then return null; end if;
  v_rank := v_data->'ranks'->>v_name;
  v_limit := nullif(v_data->'limit'->>v_name, '')::int;
  for i in 1 .. coalesce(jsonb_array_length(v_data->'common'), 0) loop
    exit when v_limit is not null and i > v_limit;
    v_pick := coalesce(v_data->'swap'->v_name->(i::text), v_data->'swap'->v_rank->(i::text), v_data->'common'->(i - 1));
    v_out := v_out || jsonb_build_array(v_pick->>0);
    -- Question i is the common one (not swapped) for this student.
    if v_data->'swap'->v_name->(i::text) is null and v_data->'swap'->v_rank->(i::text) is null then
      v_mine := v_mine || i;
    end if;
  end loop;
  for i in 1 .. coalesce(jsonb_array_length(v_data->'science'), 0) loop
    v_sci := v_sci || jsonb_build_array(v_data->'science'->(i - 1)->>0);
  end loop;
  if jsonb_array_length(coalesce(v_data->'daily'->'items', '[]'::jsonb)) > 0
     and (v_data->'daily'->'for' is null or v_data->'daily'->'for' ? v_name) then
    v_daily := v_data->'daily'->'items';
    for k in select jsonb_object_keys(coalesce(v_data->'daily'->'in_homework', '{}'::jsonb)) loop
      if (v_data->'daily'->'in_homework'->>k)::int = any (v_mine) then
        v_skip := v_skip || to_jsonb(k::int);
      end if;
    end loop;
  end if;
  return jsonb_build_object('title', v_data->>'title', 'questions', v_out, 'science', v_sci,
                            'daily', v_daily, 'in_homework', v_skip);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Daily task pages
-- ---------------------------------------------------------------------------
create table if not exists public.daily_task_submissions (
  id uuid primary key default gen_random_uuid(),
  student_id text not null references public.students(id) on delete cascade,
  task_date date not null,
  files text[] not null,
  submitted_at timestamptz not null default now(),
  on_time boolean not null,
  unique (student_id, task_date)
);

alter table public.daily_task_submissions enable row level security;

drop policy if exists daily_task_submissions_read on public.daily_task_submissions;
create policy daily_task_submissions_read on public.daily_task_submissions
  for select to authenticated
  using ((select public.can_teach()) or student_id = (select public.current_student_id()));

revoke all on public.daily_task_submissions from anon;
revoke insert, update, delete, truncate on public.daily_task_submissions from authenticated;
grant select on public.daily_task_submissions to authenticated;

-- Pages sit in the homework bucket, in the student's own folder, under
-- "<student>/daily-<date>/", so the existing storage policies already allow
-- the upload and keep them private.
create or replace function public.submit_daily_task(p_task_date date, p_files text[])
returns public.daily_task_submissions
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_student text := public.current_student_id();
  v_now     timestamp := now() at time zone 'Asia/Kolkata';
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_file    text;
  v_row     public.daily_task_submissions;
begin
  if v_student is null then raise exception 'Only a signed-in student can send the daily task.'; end if;
  if p_files is null or cardinality(p_files) = 0 or cardinality(p_files) > 20 then raise exception 'Send 1 to 20 pages.'; end if;
  if p_task_date > v_today or p_task_date < v_today - 7 then raise exception 'This daily task date is not open.'; end if;
  foreach v_file in array p_files loop
    if v_file not like v_student || '/daily-' || p_task_date::text || '/%' then raise exception 'A file is not in your own folder.'; end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'homework' and o.name = v_file) then
      raise exception 'A file did not finish uploading. Please send again.';
    end if;
  end loop;
  insert into public.daily_task_submissions (student_id, task_date, files, on_time)
  values (v_student, p_task_date, p_files,
          p_task_date = v_today or (p_task_date = v_today - 1 and v_now::time < time '16:00'))
  on conflict (student_id, task_date) do update
    set files = excluded.files, submitted_at = now(),
        on_time = public.daily_task_submissions.on_time or excluded.on_time
  returning * into v_row;
  return v_row;
end;
$$;

revoke execute on function public.submit_daily_task(date, text[]) from public, anon;
grant execute on function public.submit_daily_task(date, text[]) to authenticated;
