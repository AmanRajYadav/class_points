-- 30. HOMEWORK: 20 POINTS FOR EVERY QUESTION TRIED (Aman, 17 Dec 2026; his yes to go live, 29 Dec)
--
-- Aman, 17 Dec: "point should be given even if the answer is wrong in
-- homework, if the student has tried. But the point should be given according
-- to number of questions ... each homework question should carry about 20
-- points from now onwards. 10 questions are there, 200 points for homework."
-- And in the Sarkanda class the same evening, about the feedback that showed
-- Armaan five maths questions when the app gave him four: "jitna aapko jata
-- hai utna hi wahan pe dikhaaya jaa sake" (count only what the student got).
--
-- From homework dated 16 Dec (the first day of points by questions tried):
--   * homework points = 20 x the questions this student tried, right or wrong.
--   * Only the questions this student was given count: the first N maths
--     questions when the day gives them a limit (Armaan, Ayush, Aarushi,
--     Shaurya: 4), plus the science. A question answered with another
--     question's work ("different_question") still counts as tried (29 Dec dry
--     run: Vaidik wrote 3 other science questions on 26 Dec, and the old rule
--     counted them, so nobody loses points).
--   * On-time upload: full points for the day (20 x questions given) until the
--     AI reading lands (under a minute), then 20 x questions tried. If the check
--     never runs, the full points stay. A reading that failed, or that says the pages are another day's
--     homework, gives full points for the day (20 x questions given), as the
--     100 did before; Sir can still change it.
--   * Sir uploads or accepts a homework: 20 x questions tried when there is a
--     reading, otherwise 20 x questions given.
--   * Late homework: still nothing until Sir accepts it (unchanged).
--   * Homework before 16 Dec keeps its 100.
-- Rows from 16 Dec already in are recomputed at the end of this file.

create or replace function public.homework_question_count(p_student text, p_date date)
returns integer language sql stable security definer set search_path to '' as $$
  select least(jsonb_array_length(coalesce(d.data->'common', '[]'::jsonb)),
               coalesce(nullif(d.data->'limit'->>(d.data->'ids'->>p_student), '')::int, 1000000))
       + coalesce(jsonb_array_length(d.data->'science'), 0)
    from public.homework_days d
    join public.students s on s.branch = d.branch
   where s.id = p_student and d.hw_date = p_date
$$;

create or replace function public.homework_points_for(p_student text, p_date date, p_ai jsonb, p_vouched boolean)
returns integer language plpgsql stable security definer set search_path to '' as $$
declare
  c_from constant date := date '2026-12-16';
  c_each constant integer := 20;
  v_count integer;
  v_data jsonb;
  v_limit integer;
  v_nm integer;
  v_tried integer;
begin
  if p_date < c_from then return 100; end if;
  v_count := coalesce(public.homework_question_count(p_student, p_date), 5);
  -- No reading yet, or the check never ran (it happened 5 times, 18-24 Dec):
  -- full points for the day, as the 100 was; the reading, when it lands, sets them.
  if p_ai is null then
    return c_each * v_count;
  end if;
  if p_ai ? 'error'
     or coalesce((p_ai->>'other_homework')::boolean, false)
     or jsonb_typeof(p_ai->'questions') is distinct from 'array'
     or jsonb_array_length(p_ai->'questions') = 0 then
    return c_each * v_count;
  end if;
  select d.data into v_data from public.homework_days d
    join public.students s on s.branch = d.branch
   where s.id = p_student and d.hw_date = p_date;
  v_limit := nullif(v_data->'limit'->>(v_data->'ids'->>p_student), '')::int;
  -- Maths come first, numbered 1..maths total; science after them.
  v_nm := coalesce(nullif(p_ai->'maths'->>'total', '')::int, 1000000);
  select count(*) into v_tried
    from jsonb_array_elements(p_ai->'questions') q
   where coalesce((q->>'attempted')::boolean, false)
     and (v_limit is null
          or nullif(q->>'n', '')::int > v_nm
          or nullif(q->>'n', '')::int <= v_limit);
  return c_each * least(v_tried, v_count);
end;
$$;

-- The AI reading landed (or was cleared): set the day's homework points.
create or replace function public.homework_point_by_attempted()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.hw_date < date '2026-12-16' or new.status <> 'accepted' then return new; end if;
  if new.ai is not distinct from old.ai then return new; end if;
  update public.daily_points
     set homework = public.homework_points_for(new.student_id, new.hw_date, new.ai, new.reviewed_at is not null),
         updated_at = now()
   where student_id = new.student_id and date = new.hw_date;
  return new;
end;
$$;

-- A points row written with homework 0 (the mark sheet, a new row) keeps the
-- homework points an accepted upload earned. Before 16 Dec that is 100.
create or replace function public.homework_point_stays()
returns trigger language plpgsql security definer set search_path to '' as $$
declare h public.homework_submissions;
begin
  if coalesce(new.homework, 0) = 0 then
    select * into h from public.homework_submissions
     where student_id = new.student_id and hw_date = new.date and status = 'accepted';
    if found then
      new.homework := public.homework_points_for(h.student_id, h.hw_date, h.ai, h.reviewed_at is not null);
    end if;
  end if;
  return new;
end;
$$;

-- Student upload: on time writes full points for now (the reading sets them),
-- 100 for a homework dated before 16 Dec.
CREATE OR REPLACE FUNCTION public.submit_homework(p_hw_date date, p_files text[])
 RETURNS homework_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_student text := public.current_student_id();
  v_now     timestamp := now() at time zone 'Asia/Kolkata';
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_on_time boolean;
  v_file    text;
  v_row     public.homework_submissions;
begin
  if v_student is null then raise exception 'Only a signed-in student can send homework.'; end if;
  if p_files is null or cardinality(p_files) = 0 or cardinality(p_files) > 20 then raise exception 'Send 1 to 20 pages.'; end if;
  if p_hw_date > v_today or p_hw_date < v_today - 7 then raise exception 'This homework date is not open.'; end if;
  foreach v_file in array p_files loop
    if v_file not like v_student || '/' || p_hw_date::text || '/%' then raise exception 'A file is not in your own folder.'; end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'homework' and o.name = v_file) then
      raise exception 'A file did not finish uploading. Please send again.';
    end if;
  end loop;
  -- On time: the homework's own day, or before 4:30 pm India time the next day (4 pm until 16 Dec 2026)
  -- (Aman, 19 Nov 2026: class runs till 8 pm and they have school till the afternoon).
  v_on_time := p_hw_date = v_today or (p_hw_date = v_today - 1 and v_now::time < time '16:30');
  insert into public.homework_submissions (student_id, hw_date, files, status)
  values (v_student, p_hw_date, p_files, case when v_on_time then 'accepted' else 'late' end)
  on conflict (student_id, hw_date) do update
    set files = excluded.files, submitted_at = now(),
        status = case when public.homework_submissions.status = 'accepted' then 'accepted' else excluded.status end,
        note = null, reviewed_at = null, ai = null, ai_checked_at = null
  returning * into v_row;
  if v_row.status = 'accepted' then
    insert into public.daily_points (id, student_id, date, homework)
    values (v_student || '_' || p_hw_date::text, v_student, p_hw_date, public.homework_points_for(v_student, p_hw_date, null, false))
    on conflict (student_id, date) do update
      set homework = public.homework_points_for(v_student, p_hw_date, null, false), updated_at = now();
  end if;
  return v_row;
end;
$function$;

-- Sir uploads for a student: he vouches for it, so full points until a reading lands.
CREATE OR REPLACE FUNCTION public.submit_homework_for(p_student_id text, p_hw_date date, p_files text[])
 RETURNS homework_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date; v_file text; v_row public.homework_submissions;
begin
  if not public.can_teach() then raise exception 'Only staff can send homework for a student.'; end if;
  if p_files is null or cardinality(p_files) = 0 or cardinality(p_files) > 20 then raise exception 'Send 1 to 20 pages.'; end if;
  if p_hw_date > v_today or p_hw_date < v_today - 31 then raise exception 'This homework date is not open.'; end if;
  if not exists (select 1 from public.students where id = p_student_id) then raise exception 'No such student.'; end if;
  foreach v_file in array p_files loop
    if v_file not like p_student_id || '/' || p_hw_date::text || '/%' then raise exception 'A file is not in that student''s folder.'; end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'homework' and o.name = v_file) then
      raise exception 'A file did not finish uploading. Please send again.';
    end if;
  end loop;
  -- The teacher is vouching for it (it reached him on WhatsApp), so it is accepted.
  insert into public.homework_submissions (student_id, hw_date, files, status, note, reviewed_at)
  values (p_student_id, p_hw_date, p_files, 'accepted', 'Sir ne upload kiya', now())
  on conflict (student_id, hw_date) do update
    set files = excluded.files, submitted_at = now(), status = 'accepted', note = excluded.note, reviewed_at = now(), ai = null, ai_checked_at = null
  returning * into v_row;
  insert into public.daily_points (id, student_id, date, homework)
  values (p_student_id || '_' || p_hw_date::text, p_student_id, p_hw_date, public.homework_points_for(p_student_id, p_hw_date, null, true))
  on conflict (student_id, date) do update
    set homework = public.homework_points_for(p_student_id, p_hw_date, null, true), updated_at = now();
  return v_row;
end;
$function$;

-- Sir accepts a homework: 20 per question tried when there is a reading.
CREATE OR REPLACE FUNCTION public.review_homework(p_id uuid, p_status text, p_note text DEFAULT NULL::text)
 RETURNS homework_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_row public.homework_submissions;
begin
  if not public.can_teach() then raise exception 'Only staff can review homework.'; end if;
  if p_status not in ('accepted', 'late', 'rejected') then raise exception 'Unknown status.'; end if;
  update public.homework_submissions
     set status = p_status, note = nullif(trim(coalesce(p_note, '')), ''), reviewed_at = now()
   where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'No such homework.'; end if;
  if p_status = 'accepted' then
    insert into public.daily_points (id, student_id, date, homework)
    values (v_row.student_id || '_' || v_row.hw_date::text, v_row.student_id, v_row.hw_date,
            public.homework_points_for(v_row.student_id, v_row.hw_date, v_row.ai, true))
    on conflict (student_id, date) do update
      set homework = public.homework_points_for(v_row.student_id, v_row.hw_date, v_row.ai, true), updated_at = now();
  else
    update public.daily_points set homework = 0, updated_at = now()
     where student_id = v_row.student_id and date = v_row.hw_date;
  end if;
  return v_row;
end;
$function$;

-- Recompute the accepted homework of 16 Dec onwards under the new rule.
update public.daily_points dp
   set homework = public.homework_points_for(h.student_id, h.hw_date, h.ai, h.reviewed_at is not null),
       updated_at = now()
  from public.homework_submissions h
 where h.status = 'accepted' and h.hw_date >= date '2026-12-16'
   and dp.student_id = h.student_id and dp.date = h.hw_date
   and dp.homework is distinct from public.homework_points_for(h.student_id, h.hw_date, h.ai, h.reviewed_at is not null);
