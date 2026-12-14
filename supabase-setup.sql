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

-- ===================================================================================
-- Scale to 1,000,000 leads (CRM 3.0, phone app web 9, Lead Grabber 2.9)
-- The CRM, the phone app and the extension no longer download every lead: the database
-- filters, searches, counts and checks duplicates. Safe to run more than once.
-- ===================================================================================
create extension if not exists pg_trgm;

-- Phone numbers in one format (082…, +27 82…, 27 82…, 0027 82… all become 082…)
create or replace function public.tm_phone_key(p text) returns text language sql immutable parallel safe as $$
  select nullif(case when d like '27%' and length(d) = 11 then '0' || substr(d, 3)
                     when d like '0027%' then '0' || substr(d, 5)
                     else d end, '')
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

alter table public.leads
  add column if not exists phone_key text generated always as (public.tm_phone_key(phone)) stored,
  add column if not exists wa_key text generated always as (public.tm_phone_key(whatsapp)) stored,
  -- everything the search box looks in, lower case, with a fast "contains" index
  add column if not exists search_text text generated always as (lower(
      coalesce(business_name, '') || ' ' || coalesce(location, '') || ' ' || coalesce(industry, '') || ' ' ||
      coalesce(public.tm_phone_key(phone), '') || ' ' || coalesce(public.tm_phone_key(whatsapp), ''))) stored,
  -- Hot first in the phone app's call list
  add column if not exists score_rank smallint generated always as (case lead_score when 'Hot' then 0 when 'Cold' then 2 else 1 end) stored;

create index if not exists leads_search_trgm_idx on public.leads using gin (search_text gin_trgm_ops);
create index if not exists leads_phone_key_idx   on public.leads (phone_key);
create index if not exists leads_wa_key_idx      on public.leads (wa_key);
create index if not exists leads_created_idx     on public.leads (created_at desc, id);
create index if not exists leads_status_idx      on public.leads (status, created_at desc);
create index if not exists leads_industry_idx    on public.leads (industry);
create index if not exists leads_location_idx    on public.leads (location);
create index if not exists leads_score_idx       on public.leads (lead_score);
create index if not exists leads_ws_idx          on public.leads (website_status);
create index if not exists leads_source_idx      on public.leads (source);
create index if not exists leads_site_search_idx on public.leads (site_search);
create index if not exists leads_assigned_idx    on public.leads (assigned_to);
create index if not exists leads_followup_idx    on public.leads (follow_up_date) where follow_up_date is not null;
create index if not exists leads_website_idx     on public.leads (website) where website is not null;
create index if not exists leads_queue_idx       on public.leads (score_rank, last_contacted nulls first, created_at)
  where status not in ('Won', 'Lost');
create index if not exists activities_lead_idx   on public.activities (lead_id, created_at desc);
create index if not exists messages_lead_idx     on public.messages (lead_id, created_at desc);
create index if not exists call_logs_lead_idx    on public.call_logs (lead_id, created_at desc);
create index if not exists call_logs_created_idx on public.call_logs (created_at desc);

-- Dashboard numbers in one go
create or replace function public.tm_lead_stats() returns json language sql stable security invoker as $$
  select json_build_object(
    'total', count(*),
    'no_website', count(*) filter (where website_status = 'No Website'),
    'hot', count(*) filter (where lead_score = 'Hot'),
    'contacted', count(*) filter (where status in ('Contacted', 'Replied', 'Interested', 'Proposal Sent')),
    'replied', count(*) filter (where status = 'Replied'),
    'won', count(*) filter (where status = 'Won'),
    'followups', count(*) filter (where follow_up_date is not null and status not in ('Won', 'Lost')),
    'newest', max(created_at))
  from public.leads
$$;

-- Choices for the Industry and City filters (most common first)
create or replace function public.tm_lead_facets() returns json language sql stable security invoker as $$
  select json_build_object(
    'industries', (select coalesce(json_agg(industry order by industry), '[]') from
                    (select industry from public.leads where industry is not null and industry <> '' group by industry order by count(*) desc limit 1000) a),
    'cities', (select coalesce(json_agg(location order by location), '[]') from
                    (select location from public.leads where location is not null and location <> '' group by location order by count(*) desc limit 2000) b))
$$;

-- Pipeline column counts (optionally only names containing q)
create or replace function public.tm_status_counts(q text default null) returns json language sql stable security invoker as $$
  select coalesce(json_object_agg(coalesce(status, 'New'), n), '{}') from
    (select status, count(*) n from public.leads where q is null or q = '' or search_text like '%' || lower(q) || '%' group by status) s
$$;

-- Team page: per person
create or replace function public.tm_team_stats() returns json language sql stable security invoker as $$
  select coalesce(json_agg(t), '[]') from (
    select coalesce(nullif(assigned_to, ''), 'Unassigned') as name, count(*) as added,
           count(*) filter (where status in ('Contacted', 'Replied', 'Interested', 'Proposal Sent')) as contacted,
           count(*) filter (where status = 'Replied') as replied,
           count(*) filter (where status = 'Won') as won
    from public.leads group by 1) t
$$;

grant execute on function public.tm_lead_stats(), public.tm_lead_facets(), public.tm_status_counts(text), public.tm_team_stats(), public.tm_phone_key(text) to authenticated;

-- Duplicate numbers already in the table (should be none before the unique rule below)
-- select phone_key, count(*) from public.leads where phone_key is not null group by 1 having count(*) > 1;
-- One lead per phone number, enforced by the database (the extension relies on this):
create unique index if not exists leads_phone_key_unique on public.leads (phone_key);

-- Phone type: cell phone (personal), landline (office) or other (080 / 086 / 087 numbers)
-- (CRM 3.1, phone app web 10). Safe to run more than once.
-- ===================================================================================
create or replace function public.tm_phone_type(k text) returns text language sql immutable parallel safe as $$
  select case when k is null then null
              when k ~ '^0(6[0-9]|7[1-9]|8[1-4])[0-9]{7}$' then 'mobile'
              when k ~ '^0[1-5][0-9]{8}$' then 'landline'
              else 'other' end
$$;
alter table public.leads
  add column if not exists phone_type text generated always as
    (public.tm_phone_type(coalesce(public.tm_phone_key(phone), public.tm_phone_key(whatsapp)))) stored;
create index if not exists leads_phone_type_idx on public.leads (phone_type);
grant execute on function public.tm_phone_type(text) to authenticated;

-- ===================================================================================
-- Follow-ups & site demos (CRM calendar, phone app reminders 1 hour before).
-- follow_up_date already exists (date + time). Safe to run more than once.
-- ===================================================================================
alter table public.leads
  add column if not exists demo_at        timestamptz,  -- when the mock-up / site demo is due
  add column if not exists demo_for       text,         -- who we are demoing for (name / role)
  add column if not exists best_call_time text;         -- e.g. "Weekdays after 14:00"
create index if not exists leads_demo_idx on public.leads (demo_at) where demo_at is not null;
