-- Remap legacy multi-pipeline values to service types + Manchester-like stages.
update projects set pipeline = case
  when pipeline in ('tributaria', 'tax') then 'tax'
  when pipeline in ('insumos', 'energy') then 'energy'
  when pipeline in ('intermediacao', 'captacao', 'financial_setup') then 'financial_setup'
  else 'tax'
end;

update projects set stage = case
  when stage in ('lead', 'prospecting') then 'prospecting'
  when stage in ('qualificacao', 'qualification') then 'qualification'
  when stage in ('proposta', 'proposal') then 'proposal'
  when stage in ('negociacao', 'negotiation') then 'negotiation'
  when stage in ('fechado', 'closed_won') then 'closed_won'
  when stage = 'closed_lost' then 'closed_lost'
  else 'prospecting'
end;
