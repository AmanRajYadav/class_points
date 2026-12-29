-- 31. The daily task is checked, like the homework (Aman, 23 Dec 2026: "daily task ... upload ho ke check ho raha hai ki nahi").
-- Applied on 29 Dec 2026 (migration daily_task_check) with Aman's yes, after the function check-daily-task went live. Safe to run twice.
-- The reading is written only by the function check-daily-task. It gives no points: Aman has not said what the daily task earns.
alter table public.daily_task_submissions
  add column if not exists ai jsonb,
  add column if not exists ai_checked_at timestamptz,
  add column if not exists ai_runs integer not null default 0;

-- As live on 23 Dec 2026; new: pages sent again take the old reading away.
create or replace function public.submit_daily_task(p_task_date date, p_files text[])
 returns daily_task_submissions
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
          p_task_date = v_today or (p_task_date = v_today - 1 and v_now::time < time '16:30'))
  on conflict (student_id, task_date) do update
    set files = excluded.files, submitted_at = now(),
        on_time = public.daily_task_submissions.on_time or excluded.on_time,
        ai = null, ai_checked_at = null
  returning * into v_row;
  return v_row;
end;
$function$;
