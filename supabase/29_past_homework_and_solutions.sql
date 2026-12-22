-- ============================================================================
-- 29. Any day's homework, and its solutions, for the student (22 Dec 2026)
-- ----------------------------------------------------------------------------
-- Aman: "a student should be able to view any day's homework, not just last 2
-- days. And the solution should be there in the app as well."
--   my_homework_days()       the dates that had homework for this student, newest first
--   my_homework_answers(d)   the answers to exactly the questions my_homework(d) gives.
-- The answers open when on-time sending closes: 4:30 pm India time the next day
-- (the same time as in submit_homework), so nobody can copy them for the point.
-- Read only. Nothing existing is changed.
-- ============================================================================
create or replace function public.homework_answers_open(p_hw_date date)
returns boolean language sql stable set search_path to '' as $$
  select (now() at time zone 'Asia/Kolkata') >= (p_hw_date + 1) + time '16:30';
$$;

create or replace function public.my_homework_days()
returns table(hw_date date, solutions_open boolean)
language sql stable security definer set search_path to '' as $$
  select d.hw_date, public.homework_answers_open(d.hw_date)
    from public.homework_days d
    join public.students s on s.branch = d.branch
   where s.id = public.current_student_id()
     and d.data->'ids'->>s.id is not null
     and d.hw_date <= (now() at time zone 'Asia/Kolkata')::date
   order by d.hw_date desc;
$$;

create or replace function public.my_homework_answers(p_hw_date date)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_student text := public.current_student_id();
  v_data jsonb; v_name text; v_rank text; v_limit int; i int; v_pick jsonb;
  v_out jsonb := '[]'::jsonb; v_sci jsonb := '[]'::jsonb;
begin
  if v_student is null then return null; end if;
  select d.data into v_data from public.homework_days d
    join public.students s on s.branch = d.branch
   where s.id = v_student and d.hw_date = p_hw_date;
  v_name := v_data->'ids'->>v_student;
  if v_name is null then return null; end if;
  if not public.homework_answers_open(p_hw_date) then
    return jsonb_build_object('open', false);
  end if;
  v_rank := v_data->'ranks'->>v_name;
  v_limit := nullif(v_data->'limit'->>v_name, '')::int;
  for i in 1 .. coalesce(jsonb_array_length(v_data->'common'), 0) loop
    exit when v_limit is not null and i > v_limit;
    v_pick := coalesce(v_data->'swap'->v_name->(i::text), v_data->'swap'->v_rank->(i::text), v_data->'common'->(i - 1));
    v_out := v_out || jsonb_build_array(v_pick->>1);
  end loop;
  for i in 1 .. coalesce(jsonb_array_length(v_data->'science'), 0) loop
    v_sci := v_sci || jsonb_build_array(v_data->'science'->(i - 1)->>1);
  end loop;
  return jsonb_build_object('open', true, 'maths', v_out, 'science', v_sci);
end $$;

revoke all on function public.my_homework_days() from public, anon;
revoke all on function public.my_homework_answers(date) from public, anon;
grant execute on function public.my_homework_days() to authenticated;
grant execute on function public.my_homework_answers(date) to authenticated;
