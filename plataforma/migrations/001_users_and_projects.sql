create table if not exists users (
  id uuid primary key,
  email text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'partner')),
  password_hash text not null,
  password_salt text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists projects (
  id uuid primary key,
  title text not null,
  company text not null,
  pipeline text not null,
  stage text not null,
  notes text not null default '',
  owner_email text not null,
  partner_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_pipeline_idx on projects (pipeline);
create index if not exists projects_partner_email_idx on projects (partner_email);
