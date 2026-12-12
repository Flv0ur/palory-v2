-- Palory database schema for Supabase (PostgreSQL)

create extension if not exists "pgcrypto";

-- 1. Classes
create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  color text not null default '#6366f1',
  created_at timestamptz not null default now()
);

-- 2. Tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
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
  class_id uuid references public.classes(id) on delete set null,
  title text not null,
  test_date timestamptz,
  steps_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists study_plans_class_id_idx on public.study_plans (class_id);
create index if not exists study_plans_test_date_idx on public.study_plans (test_date);

-- Note: Enable Row Level Security (RLS) and add policies when user authentication is added.
