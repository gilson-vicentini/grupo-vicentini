-- Monthly energy settlement (apuração) — captive ACR vs free-market comparison.

create table if not exists energy_settlements (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  competence text not null,
  consumer_unit text not null default '',
  energy_invoice_number text not null default '',
  energy_invoice_amount numeric not null default 0,
  energy_kwh numeric,
  energy_charges numeric not null default 0,
  distributor_invoice_number text not null default '',
  distributor_invoice_amount numeric not null default 0,
  acr_lines jsonb not null default '[]'::jsonb,
  captive_energy_total numeric,
  captive_distributor_total numeric,
  captive_total numeric,
  free_market_subtotal numeric,
  engnext_fee_fixed numeric not null default 0,
  engnext_fee_percent numeric not null default 20,
  engnext_fee numeric,
  engnext_fee_total numeric,
  gross_savings numeric,
  net_savings numeric,
  savings_percent numeric,
  notes text not null default '',
  report_html text not null default '',
  created_by_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, competence)
);

create index if not exists energy_settlements_project_idx on energy_settlements (project_id);
