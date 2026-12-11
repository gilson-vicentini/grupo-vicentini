# Plataforma digital — Grupo Vicentini

CRM com login obrigatório (molde Manchester): **sem cadastro público**; o **admin cria/remove usuários e papéis**. Shell visual no padrão Manchester Corporate, paleta Vicentini (bronze, Engnext, Athos, azul tributária).

- App: `https://plataforma-vicentini.apps.grok.bot`
- Subdomínio alvo: `https://corporate.grupovicentini.com`

## UI

- Menus: Dashboard, Pipeline, **Clientes** (Lista, **Pedidos**, Destinatários, NF, Painel Financeiro), Parceiros, Atividades, Comunicação, Fluxo de Caixa, **Sistema** (Usuários e Papéis, Lixeira, Solicitações, Chamados, Custos e Taxas, Documentos, Jornada, Versões, Conectados, NF-e, Logs/Auditoria, Integrações, Configurações)
- Pipeline único com filtro Todos / Energia / Setup Financeiro / Tributária
- Textos em português; ids de API/arquivos em inglês

## Leads e pendências

- A folha de cadastro **só fecha pelo botão "Cadastrar lead"** (sem cancelar / ESC / clique fora).
- **Autosave de rascunho** no servidor assim que houver dado mínimo (nome ou CNPJ). Em reload/queda, o rascunho permanece.
- Leads com pendências **não avançam para Proposta** (bloqueio na UI e no servidor); o card mostra badge de pendências.
- Clique no card abre o cadastro completo (edição) + **Criar atividade** (Reunião, Ligação, Visita, E-mail, Lembrete).

## Parceiros

Pré-carregados: **Athos/Confrapag**, **PN&A**, **Vicentini Corporate**, **Engnext**. Cada um com CNPJ lookup, contato/representante, anexos de apresentação (Postgres, ≤4 MB, tipos allowlist), estudos de caso e **valores padrão** (Athos Pay a partir do PDF modelo; Engnext: savings %, mensalidade, custos).

## Proposta Athos Pay

Ao **qualificar** um lead de Setup Financeiro **sem pendências**, a proposta é gerada automaticamente (HTML imprimível/PDF no layout do modelo), versionada em histórico no lead.

## Engnext

- Campos de savings contratado, mensalidade e custos do projeto no lead/parceiro.
- Papel **Cliente Engnext** (admin vincula a um cliente de energia): menu próprio com **Visão geral**, anos **2026–2030** (submenus Jan–Dez), **Financeiro** (notas fiscais) e **Suporte → Chamados**.
- Meses/anos futuros ficam esmaecidos (fuso `America/Sao_Paulo`); mês vigente sem lançamento fica amarelo; com dados Engnext, verde.
- Dashboard inicial: gráfico barras (valor total da conta) + linha (consumo kWh), gráfico de custo médio R$/kWh e quadro de ações em andamento.
- Login Engnext (cliente ou empresa) usa logo/cores do site engnext.com e rodapé **Powered by: Grupo Vicentini**.
- Menu **Parceiros** renomeado para **Empresas**. Login de empresa vê só leads/clientes da própria empresa; Engnext só energia.
- Empresa Engnext: **Clientes → Apuração Mensal** gera o Relatório de Economias (ANTES cativo ACR × DEPOIS mercado livre) a partir das NFs de energia e distribuidora.
- Admin lança competências (`energy_monthly`) e notas (`client_invoices`); cliente abre/fecha chamados (`support_tickets`). Isolamento por `linked_project_id`.

## Setup admin

1. Access **Private** → criar admin
2. Usuários e Papéis / Parceiros / leads
3. Só então Access → **Public** (se desejado)

## Decisões registradas

- Anexos persistidos em **Postgres** (`attachments`), não em disco (Apps tem FS efêmero).
- Dashboard Engnext espelhado do PDF de referência (imagem; o PDF não tem camada de texto).
- “Ordens de pagamento” renomeado para **Pedidos** em toda a UI.
- Proposta automática dispara na transição para estágio `qualification` (não em `proposal`), e só sem pendências.

## Fonte Manchester

Espelho visual do worker `manchester-corporate.gilson-cdb.workers.dev` (repo privado inacessível a este token).
