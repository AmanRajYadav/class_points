-- ============================================================================
-- 27. Homework extras that survive the nightly homework write (15 Dec 2026)
-- ----------------------------------------------------------------------------
-- The homework rows are written each night by a job outside this repo. So the
-- daily task and the per-student question limit (supabase/26) are kept here,
-- per date and branch, and merged into homework_days.data whenever that row
-- is inserted or updated. Keys in `extra` win over the same keys in the
-- written data. Applied with Sir's yes on 15 Dec.
-- ============================================================================
create table if not exists public.homework_extras (
  hw_date date not null,
  branch text not null,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (hw_date, branch)
);
alter table public.homework_extras enable row level security;
revoke all on public.homework_extras from anon, authenticated;

create or replace function public.homework_days_merge_extras()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_extra jsonb;
begin
  select e.extra into v_extra from public.homework_extras e
   where e.hw_date = new.hw_date and e.branch = new.branch;
  if v_extra is not null then
    new.data := coalesce(new.data, '{}'::jsonb) || v_extra;
  end if;
  return new;
end $$;

drop trigger if exists homework_days_merge_extras on public.homework_days;
create trigger homework_days_merge_extras
  before insert or update on public.homework_days
  for each row execute function public.homework_days_merge_extras();
