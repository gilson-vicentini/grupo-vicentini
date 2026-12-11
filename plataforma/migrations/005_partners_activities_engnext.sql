-- Partners, activities, proposals, attachments, Engnext monthly data, client role.

alter table users drop constraint if exists users_role_check;
alter table users
  add column if not exists linked_project_id uuid,
  add column if not exists partner_id uuid;

-- Recreate role check with client.
do $$
begin
  alter table users add constraint users_role_check check (role in ('admin', 'partner', 'client'));
exception
  when duplicate_object then null;
end $$;

create table if not exists partners (
  id uuid primary key,
  slug text not null unique,
  name text not null,
  service_type text,
  cnpj text,
  partner_data jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists partners_slug_idx on partners (slug);

alter table projects
  add column if not exists partner_id uuid,
  add column if not exists is_draft boolean not null default false,
  add column if not exists pending_fields jsonb not null default '[]'::jsonb;

create index if not exists projects_partner_id_idx on projects (partner_id);

create table if not exists activities (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  activity_type text not null,
  title text not null,
  description text not null default '',
  scheduled_at timestamptz,
  assignee_email text,
  status text not null default 'open',
  created_by_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists activities_project_idx on activities (project_id);
create index if not exists activities_scheduled_idx on activities (scheduled_at);

create table if not exists proposals (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  version int not null,
  html text not null,
  snapshot jsonb not null default '{}'::jsonb,
  created_by_email text not null,
  created_at timestamptz not null default now(),
  unique (project_id, version)
);

create index if not exists proposals_project_idx on proposals (project_id);

create table if not exists attachments (
  id uuid primary key,
  owner_type text not null,
  owner_id uuid not null,
  kind text not null,
  filename text not null,
  mime_type text not null,
  byte_size int not null,
  content bytea not null,
  uploaded_by_email text not null,
  created_at timestamptz not null default now()
);

create index if not exists attachments_owner_idx on attachments (owner_type, owner_id);

create table if not exists energy_monthly (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  competence text not null,
  energy_cost numeric,
  grid_cost numeric,
  engnext_cost numeric,
  gross_savings numeric,
  net_savings numeric,
  consumption_kwh numeric,
  notes text not null default '',
  validated boolean not null default false,
  created_by_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, competence)
);

create index if not exists energy_monthly_project_idx on energy_monthly (project_id);

-- Seed default partners (idempotent by slug).
insert into partners (id, slug, name, service_type, partner_data)
select
  'a1111111-1111-4111-8111-111111111101'::uuid,
  'athos-confrapag',
  'Athos / Confrapag',
  'financial_setup',
  '{
    "company": {"legalName": "Athos Pay — Soluções de Pagamentos", "cnpj": "42.075.391/0001-53", "tradeName": "Athos Pay"},
    "defaults": {
      "setupFee": 6000,
      "digitalAccountMonthly": 0,
      "cashInPixBoletoPercent": 1.98,
      "cashInBoletoIssueFee": 1.49,
      "cashOutPixFee": 0.29,
      "cashOutTransferFee": 0.29,
      "accountOpenHoursAfterKyc": 72,
      "contractTerm": "Indeterminado",
      "terminationNoticeDays": 30,
      "cardMachineOptionalNotes": "Caso o cliente opte por máquina de cartão, as tarifas aplicáveis serão descritas em anexo.",
      "undetailedTariffsNotes": "Liquidação de boletos, recebimento por cartão, link de pagamento e demais serviços: valores a constar da tabela comercial e do contrato.",
      "commercialNotes": "As condições descritas neste documento são especialmente estabelecidas para o cliente em questão e podem não ser aplicáveis para outras empresas. O pagamento do Setup é feito no ato da abertura da conta.",
      "manager": {"name": "Giovani Gio", "role": "Gestor de Unidades e Expansão", "email": "giovani@la.athospay.com.br", "phones": ["(11) 96335-6035", "(19) 99002-0616"]}
    },
    "caseStudies": ""
  }'::jsonb
where not exists (select 1 from partners where slug = 'athos-confrapag');

insert into partners (id, slug, name, service_type, partner_data)
select
  'a1111111-1111-4111-8111-111111111102'::uuid,
  'pna',
  'PN&A (Patrick Nunes & Advogados)',
  'tax',
  '{"company":{"legalName":"PN&A (Patrick Nunes & Advogados)","tradeName":"PN&A"},"defaults":{},"caseStudies":""}'::jsonb
where not exists (select 1 from partners where slug = 'pna');

insert into partners (id, slug, name, service_type, partner_data)
select
  'a1111111-1111-4111-8111-111111111103'::uuid,
  'vicentini-corporate',
  'Vicentini Corporate',
  null,
  '{"company":{"legalName":"Vicentini Corporate","tradeName":"Vicentini Corporate"},"defaults":{},"caseStudies":""}'::jsonb
where not exists (select 1 from partners where slug = 'vicentini-corporate');

insert into partners (id, slug, name, service_type, partner_data)
select
  'a1111111-1111-4111-8111-111111111104'::uuid,
  'engnext',
  'Engnext',
  'energy',
  '{
    "company": {"legalName": "Engnext Energia & Performance", "tradeName": "Engnext"},
    "defaults": {
      "contractedSavingsPercent": 15,
      "monthlyFee": 0,
      "projectCosts": []
    },
    "caseStudies": ""
  }'::jsonb
where not exists (select 1 from partners where slug = 'engnext');
