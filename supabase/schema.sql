-- Palory database schema for Supabase (PostgreSQL)

create extension if not exists "pgcrypto";

-- 1. Classes
create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  color text not null default '#6366f1',
  created_at timestamptz not null default now()
);

-- 2. Tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  title text not null,
  due_date timestamptz,
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists tasks_class_id_idx on public.tasks (class_id);
create index if not exists tasks_due_date_idx on public.tasks (due_date);

-- 3. Events
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  title text not null,
  start_time timestamptz not null,
  end_time timestamptz not null,
  source text not null default 'manual',
  created_at timestamptz not null default now()
);

create index if not exists events_class_id_idx on public.events (class_id);
create index if not exists events_start_time_idx on public.events (start_time);

-- 4. Sources (uploaded syllabi, notes, readings, etc.)
create table if not exists public.sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  title text not null,
  file_type text not null,
  summary text,
  raw_text text,
  created_at timestamptz not null default now()
);

create index if not exists sources_class_id_idx on public.sources (class_id);

-- 5. Study Plans
create table if not exists public.study_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  title text not null,
  test_date timestamptz,
  steps_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists study_plans_class_id_idx on public.study_plans (class_id);
create index if not exists study_plans_test_date_idx on public.study_plans (test_date);

-- Upgrade existing installations. Pre-auth rows stay unowned until assigned deliberately.
alter table public.classes add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.tasks add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.events add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.sources add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.study_plans add column if not exists user_id uuid references auth.users(id) on delete cascade;

alter table public.classes alter column user_id set default auth.uid();
alter table public.tasks alter column user_id set default auth.uid();
alter table public.events alter column user_id set default auth.uid();
alter table public.sources alter column user_id set default auth.uid();
alter table public.study_plans alter column user_id set default auth.uid();

create index if not exists classes_user_id_idx on public.classes (user_id);
create index if not exists tasks_user_id_idx on public.tasks (user_id);
create index if not exists events_user_id_idx on public.events (user_id);
create index if not exists sources_user_id_idx on public.sources (user_id);
create index if not exists study_plans_user_id_idx on public.study_plans (user_id);

alter table public.classes enable row level security;
alter table public.tasks enable row level security;
alter table public.events enable row level security;
alter table public.sources enable row level security;
alter table public.study_plans enable row level security;

drop policy if exists "Users manage own classes" on public.classes;
create policy "Users manage own classes" on public.classes
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own tasks" on public.tasks;
create policy "Users manage own tasks" on public.tasks
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own events" on public.events;
create policy "Users manage own events" on public.events
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own sources" on public.sources;
create policy "Users manage own sources" on public.sources
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own study plans" on public.study_plans;
create policy "Users manage own study plans" on public.study_plans
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
