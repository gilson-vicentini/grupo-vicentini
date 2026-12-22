# Plataforma digital — Grupo Vicentini

CRM com login obrigatório (molde Manchester): **sem cadastro público**; o **admin cria/remove usuários e papéis**. Shell visual no padrão Manchester Corporate, paleta Vicentini (bronze, Engnext, Athos, azul tributária).

- App: `https://plataforma-vicentini.apps.grok.bot`
- Subdomínio alvo: `https://corporate.grupovicentini.com`

## UI

- Menus: Dashboard, Pipeline, **Clientes** (Lista, **Pedidos**, Destinatários, NF, Painel Financeiro), Parceiros, Atividades, Comunicação, Fluxo de Caixa, **Sistema** (Usuários e Papéis, Lixeira, Solicitações, Chamados, Custos e Taxas, Documentos, Jornada, Versões, Conectados, NF-e, Logs/Auditoria, Integrações, Configurações)
- Pipeline único com filtro Todos / Energia / Setup Financeiro / Tributária
- Textos em português; ids de API/arquivos em inglês

## Leads e pendências

- A folha de cadastro fecha por **Cadastrar lead**, **Salvar informações** ou **Cancelar**.
- **Autosave de rascunho** no servidor assim que houver dado mínimo (nome ou CNPJ). Em reload/queda, o rascunho permanece.
- Leads com pendências **não avançam para Proposta** (bloqueio na UI e no servidor); o card mostra badge de pendências.
- Clique no card abre o cadastro completo (edição) + **Criar atividade** (Reunião, Ligação, Visita, E-mail, Lembrete).

## Dashboard administrativo

Cálculos em `GET /api/dashboard?competence=YYYY-MM` (`plataforma/dashboardMetrics.js`). Admin Geral vê todos os cadastros; cada Administrativo vê só a própria empresa (`canSeeProject`). Papéis de cliente recebem 403.

Competência padrão: mês corrente em `America/Sao_Paulo`. A UI escolhe os últimos 12 meses.

| Indicador | Definição com os dados que já existem |
| --- | --- |
| **Total de Clientes** | Cadastros com estágio diferente de `closed_lost` (mesma regra da Lista de Clientes). Aparece na lista recolhível **Análises estatísticas**. |
| **Total de Leads** | Cadastros ainda no pipeline (`closed_won` e `closed_lost` de fora), inclusive rascunhos. Também em **Análises estatísticas**. |
| **Clientes Ativos** | Gráfico mensal (12 meses até a competência). Conta cadastros que hoje não estão `closed_lost` e cuja `created_at` já existia até o fim daquele mês. Não há histórico de estágio; o gráfico usa o status atual. |
| **Pedidos Emitidos** | Quantidade de notas fiscais `issued` na competência, de cadastros ativos e não rascunho. A tela Pedidos ainda é placeholder; o pedido emitido persistido hoje é `client_invoices`. |
| **Taxa de conversão** | Ganhos = `closed_won` sem rascunho. Perdidos = `closed_lost` sem rascunho. Taxa = Ganhos / (Ganhos + Perdidos). Excluídos saem do banco (DELETE físico) e não entram. Inativos não entram em Ganhos nem em Clientes Ativos. |
| **Total Custodiado** | Não há livro de custódia. Para cada cliente ativo sem rascunho: soma das NFs emitidas (qualquer competência) se houver; senão o valor já cadastrado no lead (setup Athos, fatura/mensalidade Engnext, estimativa tributária). |
| **Taxa M** | Antigo faturamento bruto: soma do `amount` das NFs emitidas na competência, de cadastros ativos sem rascunho. |
| **Taxa % Média** | Não há taxa percentual no pedido. Média, entre clientes ativos com NF emitida no período, do percentual já gravado: Setup = `cashInPixBoletoPercent`; Energia = `savingsPercent` da apuração do mês, senão `contractedSavingsPercent`. Tributária não tem percentual e fica de fora da média. Sem amostra, a UI mostra —. |
| **Ticket médio** | Taxa M / quantidade de clientes ativos distintos com NF emitida no período. Sem clientes faturados, a UI mostra —. |
| **Solicitações de demonstração** | Seção recolhível vazia: ainda não existe tabela de demonstrações. |

Seções **Análises estatísticas**, **Indicadores** e **Solicitações de demonstração** abrem e recolhem. **Indicadores** fica imediatamente acima de **Solicitações de demonstração**.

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
