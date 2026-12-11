-- Client portal: support tickets and issued invoices (notas fiscais).

create table if not exists support_tickets (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  subject text not null,
  description text not null default '',
  category text not null default 'geral',
  status text not null default 'open',
  created_by_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);

create index if not exists support_tickets_project_idx on support_tickets (project_id);
create index if not exists support_tickets_status_idx on support_tickets (status);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'support_tickets_status_check'
  ) then
    alter table support_tickets
      add constraint support_tickets_status_check
      check (status in ('open', 'closed'));
  end if;
end $$;

create table if not exists client_invoices (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  invoice_number text not null,
  competence text,
  issued_at date not null,
  amount numeric not null,
  description text not null default '',
  status text not null default 'issued',
  created_by_email text not null,
  created_at timestamptz not null default now()
);

create index if not exists client_invoices_project_idx on client_invoices (project_id);
create index if not exists client_invoices_issued_idx on client_invoices (issued_at desc);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'client_invoices_status_check'
  ) then
    alter table client_invoices
      add constraint client_invoices_status_check
      check (status in ('issued', 'canceled'));
  end if;
end $$;
