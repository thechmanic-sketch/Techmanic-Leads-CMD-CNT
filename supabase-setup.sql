-- Techmanic LEADS CMD CNT: database setup
-- Run this in Supabase: Dashboard -> SQL Editor -> New query -> paste all -> Run.
-- Safe to run more than once. Everything runs together: if any part fails,
-- nothing is changed.
--
--   Part 1: shared invoices and quotes tables
--   Part 2: security fix (close public access, admin-only role changes and deletes)
--   Part 3: a check that shows the result

begin;

-- ===================================================================
-- PART 1: shared invoices and quotes
-- ===================================================================
-- Each invoice/quote is stored whole as JSON in "data" (number, client, items,
-- amounts, branch...), so the page can keep its current format.
-- Any signed-in team member can see and edit them, the same as leads.

create table if not exists public.invoices (
  id          text primary key,
  data        jsonb not null,
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.quotes (
  id          text primary key,
  data        jsonb not null,
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists invoices_updated_at_idx on public.invoices (updated_at desc);
create index if not exists quotes_updated_at_idx   on public.quotes   (updated_at desc);

-- Row-level security: only signed-in users, never the public key on its own.
alter table public.invoices enable row level security;
alter table public.quotes   enable row level security;

drop policy if exists "team can read invoices"   on public.invoices;
drop policy if exists "team can write invoices"  on public.invoices;
drop policy if exists "team can read quotes"     on public.quotes;
drop policy if exists "team can write quotes"    on public.quotes;

create policy "team can read invoices"  on public.invoices for select to authenticated using (true);
create policy "team can write invoices" on public.invoices for all    to authenticated using (true) with check (true);
create policy "team can read quotes"    on public.quotes   for select to authenticated using (true);
create policy "team can write quotes"   on public.quotes   for all    to authenticated using (true) with check (true);

grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.quotes   to authenticated;

-- ===================================================================
-- PART 2: security fix
-- ===================================================================
-- Before this, the rules called anon_all_* / anon_insert_* let ANYONE holding
-- the public key (it's in the web page) read, change and delete leads,
-- activities and messages without signing in. And any signed-in user could
-- edit any profile, including making themselves admin.
--
-- After this:
--   * only signed-in team members can see or change anything
--   * only admins can delete leads (matches the CRM hiding the delete button)
--   * only admins can add, edit or delete profiles, and a user can't change
--     their own role
--
-- NOTE: if your Chrome extension saves leads straight into Supabase without
-- signing in, it will stop working after this. Use the CRM's
-- "Import from Extension" (paste JSON) instead, which still works.

-- Helper: is the current user an admin? "security definer" lets it read
-- profiles without tripping over the profiles rules themselves.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- 2a. Close public (not signed in) access
drop policy if exists anon_all_leads          on public.leads;
drop policy if exists anon_insert_leads       on public.leads;
drop policy if exists anon_all_activities     on public.activities;
drop policy if exists anon_insert_activities  on public.activities;
drop policy if exists anon_all_messages       on public.messages;
drop policy if exists anon_insert_messages    on public.messages;

alter table public.leads      enable row level security;
alter table public.activities enable row level security;
alter table public.messages   enable row level security;
alter table public.call_logs  enable row level security;
alter table public.profiles   enable row level security;

revoke all on public.leads, public.activities, public.messages,
              public.call_logs, public.profiles,
              public.invoices, public.quotes
  from anon;

-- 2b. Leads: team can read, add and edit; only admins delete
drop policy if exists auth_all_leads        on public.leads;
drop policy if exists "team can read leads"   on public.leads;
drop policy if exists "team can add leads"    on public.leads;
drop policy if exists "team can edit leads"   on public.leads;
drop policy if exists "admins delete leads"   on public.leads;
create policy "team can read leads" on public.leads for select to authenticated using (true);
create policy "team can add leads"  on public.leads for insert to authenticated with check (true);
create policy "team can edit leads" on public.leads for update to authenticated using (true) with check (true);
create policy "admins delete leads" on public.leads for delete to authenticated using (public.is_admin());

-- (activities, messages, call_logs keep their existing auth_all_* rules:
--  any signed-in team member can use them.)

-- 2c. Profiles: everyone signed in can read the team list; only admins write
drop policy if exists admin_write_profiles       on public.profiles;
drop policy if exists "admins manage profiles"   on public.profiles;
create policy "admins manage profiles" on public.profiles for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- (anyone_read_profiles stays: signed-in users can read profiles)

-- ===================================================================
-- PART 2b: call tracking for the Techmanic Dialer phone app
-- ===================================================================
-- The app records how long each call lasted (from the phone's call history)
-- and whether it was answered. Leads can be flagged "do not call".
alter table public.call_logs add column if not exists duration_seconds integer;
alter table public.call_logs add column if not exists answered boolean;
alter table public.call_logs add column if not exists phone text;
alter table public.call_logs add column if not exists started_at timestamptz;
alter table public.leads     add column if not exists do_not_call boolean not null default false;
create index if not exists call_logs_logged_by_created_idx on public.call_logs (logged_by, created_at desc);

-- 2d. Warn if there is no admin.
do $$
begin
  if not exists (select 1 from public.profiles where role = 'admin') then
    raise warning 'No profile has role = admin. Set one in Table Editor -> profiles, or nobody can delete leads or edit profiles from the CRM.';
  end if;
end $$;

commit;

-- ===================================================================
-- PART 3: check the result (read-only)
-- ===================================================================
-- Every table should show rls_on = true, public_rules = 0, and its row count
-- unchanged (leads 283, activities 351, messages 139, profiles 5 as of
-- 7 Dec 2026). invoices/quotes start at 0 and fill up when someone signs in
-- to the updated CRM.
select c.relname as table_name,
       c.relrowsecurity as rls_on,
       (select count(*) from pg_policies p
         where p.schemaname = 'public' and p.tablename = c.relname
           and 'anon' = any(p.roles)) as public_rules,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text::int as row_count,
       (select string_agg(p.policyname, ', ' order by p.policyname) from pg_policies p
         where p.schemaname = 'public' and p.tablename = c.relname) as rules
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by 1;

-- Website review results (filled by the Lead Grabber's "Review websites")
alter table public.leads
  add column if not exists site_score smallint,
  add column if not exists site_verdict text,
  add column if not exists site_review jsonb,
  add column if not exists site_checked_at timestamptz;
create index if not exists leads_site_verdict_idx on public.leads (site_verdict);

-- "Last changed" time on every lead (the phone app fetches only what changed: live updates)
alter table public.leads add column if not exists updated_at timestamptz not null default now();
create index if not exists leads_updated_at_idx on public.leads (updated_at);
create or replace function public.tm_touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists leads_touch_updated_at on public.leads;
create trigger leads_touch_updated_at before update on public.leads for each row execute function public.tm_touch_updated_at();

-- Website search (Lead Grabber 2.7): did we look for a website the Maps/Facebook listing did not show?
-- site_search: found:email | found:phone | found:name | found:manual | none-auto (auto search found nothing) | none (checked by hand: no website)
alter table public.leads add column if not exists site_search text, add column if not exists site_search_at timestamptz;
