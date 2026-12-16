-- 28. Homework closes at 4:30 pm, not 4 pm.
-- Aman told Sarkanda on 16 Dec 2026: "Ab se jo 4:00 baje ka rule hai, woh 4:30 pm rahega."
-- NOT APPLIED. Waits for Aman's yes, because it changes what counts as on time for students.
-- Only the cutoff changes; both functions are otherwise exactly as live on 16 Dec 2026.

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
    values (v_student || '_' || p_hw_date::text, v_student, p_hw_date, 100)
    on conflict (student_id, date) do update set homework = 100, updated_at = now();
  end if;
  return v_row;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.submit_daily_task(p_task_date date, p_files text[])
 RETURNS daily_task_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        on_time = public.daily_task_submissions.on_time or excluded.on_time
  returning * into v_row;
  return v_row;
end;
$function$
;
