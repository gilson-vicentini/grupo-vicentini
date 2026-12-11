-- Expanded company roles, user phone, partner contact fields.

alter table users add column if not exists phone text not null default '';

-- Widen role check: Admin Geral + company admins + company clients (+ legacy).
do $$
begin
  alter table users drop constraint if exists users_role_check;
exception when undefined_object then null;
end $$;

alter table users
  add constraint users_role_check check (role in (
    'admin',
    'admin_geral',
    'partner',
    'engnext_adm',
    'athos_adm',
    'pna_adm',
    'vicentini_adm',
    'client',
    'client_engnext',
    'client_athos',
    'client_vicentini',
    'client_pna'
  ));

-- Migrate legacy admin → admin_geral (keep 'admin' accepted for old rows until updated).
update users set role = 'admin_geral' where role = 'admin';

-- Ensure partner contact skeleton exists on seeded companies.
update partners
set partner_data = coalesce(partner_data, '{}'::jsonb) || jsonb_build_object(
  'contact', coalesce(partner_data->'contact', jsonb_build_object(
    'name', '',
    'role', '',
    'email', '',
    'phone', '',
    'phones', '[]'::jsonb
  ))
)
where slug in ('athos-confrapag', 'pna', 'vicentini-corporate', 'engnext');

-- Athos Pay commercial defaults (Modelo de Proposta Athos Pay).
update partners
set partner_data = coalesce(partner_data, '{}'::jsonb) || jsonb_build_object(
  'company', coalesce(partner_data->'company', '{}'::jsonb) || jsonb_build_object(
    'legalName', coalesce(partner_data->'company'->>'legalName', 'ATHOS PAY — SOLUÇÕES DE PAGAMENTOS'),
    'cnpj', coalesce(nullif(partner_data->'company'->>'cnpj', ''), '42.075.391/0001-53'),
    'tradeName', coalesce(partner_data->'company'->>'tradeName', 'Athos Pay')
  ),
  'contact', coalesce(partner_data->'contact', '{}'::jsonb) || jsonb_build_object(
    'name', coalesce(nullif(partner_data->'contact'->>'name', ''), 'Giovani Gio'),
    'role', coalesce(nullif(partner_data->'contact'->>'role', ''), 'Gestor de Unidades e Expansão'),
    'email', coalesce(nullif(partner_data->'contact'->>'email', ''), 'giovani@la.athospay.com.br'),
    'phone', coalesce(nullif(partner_data->'contact'->>'phone', ''), '(11) 96335-6035'),
    'phones', coalesce(partner_data->'contact'->'phones', '["(11) 96335-6035","(19) 99002-0616"]'::jsonb)
  ),
  'defaults', coalesce(partner_data->'defaults', '{}'::jsonb) || jsonb_build_object(
    'setupFee', coalesce((partner_data->'defaults'->>'setupFee')::numeric, 6000),
    'digitalAccountMonthly', coalesce((partner_data->'defaults'->>'digitalAccountMonthly')::numeric, 0),
    'cashInPixBoletoPercent', coalesce((partner_data->'defaults'->>'cashInPixBoletoPercent')::numeric, 1.98),
    'cashInBoletoIssueFee', coalesce((partner_data->'defaults'->>'cashInBoletoIssueFee')::numeric, 1.49),
    'cashOutPixFee', coalesce((partner_data->'defaults'->>'cashOutPixFee')::numeric, 0.29),
    'cashOutTransferFee', coalesce((partner_data->'defaults'->>'cashOutTransferFee')::numeric, 0.29),
    'accountOpenHoursAfterKyc', coalesce((partner_data->'defaults'->>'accountOpenHoursAfterKyc')::numeric, 72),
    'contractTerm', coalesce(partner_data->'defaults'->>'contractTerm', 'Indeterminado'),
    'terminationNoticeDays', coalesce((partner_data->'defaults'->>'terminationNoticeDays')::numeric, 30),
    'cardMachineOptionalNotes', coalesce(
      partner_data->'defaults'->>'cardMachineOptionalNotes',
      'Caso o cliente opte por máquina de cartão, as tarifas aplicáveis serão descritas em anexo.'
    ),
    'undetailedTariffsNotes', coalesce(
      partner_data->'defaults'->>'undetailedTariffsNotes',
      'Liquidação de boletos, recebimento por cartão, link de pagamento e demais serviços: valores a constar da tabela comercial e do contrato.'
    ),
    'commercialNotes', coalesce(
      partner_data->'defaults'->>'commercialNotes',
      'As condições descritas são especialmente estabelecidas para o cliente em questão e podem não ser aplicáveis para outras empresas. O pagamento do Setup é feito no ato da abertura da conta.'
    ),
    'manager', coalesce(partner_data->'defaults'->'manager', jsonb_build_object(
      'name', 'Giovani Gio',
      'role', 'Gestor de Unidades e Expansão',
      'email', 'giovani@la.athospay.com.br',
      'phones', '["(11) 96335-6035","(19) 99002-0616"]'::jsonb
    ))
  )
)
where slug = 'athos-confrapag';
