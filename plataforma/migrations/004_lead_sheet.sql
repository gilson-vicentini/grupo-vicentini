alter table projects
  add column if not exists cnpj text,
  add column if not exists lead_data jsonb not null default '{}'::jsonb;

create index if not exists projects_cnpj_idx on projects (cnpj);
