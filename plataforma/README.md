# Plataforma digital — Grupo Vicentini

CRM com pipelines para monitorar projetos e indicações. **Projeto separado da Manchester Corporate.**

## Ambiente de teste na sua máquina

1. Clone o repositório (link):

```bash
git clone https://github.com/gilson-vicentini/grupo-vicentini.git
cd grupo-vicentini
```

2. Use a branch de trabalho (ou `main` após o merge):

```bash
git checkout cursor/plataforma-admin-dashboard-7de4
# base de teste anterior: cursor/plataforma-adm-labels-lead-actions-7de4
```

3. Suba o servidor local:

```bash
cd plataforma
npm install
npm start
```

4. Abra no navegador: **http://127.0.0.1:8777/**

Na primeira execução local, a tela de setup cria o **Admin Geral**. Depois use **Usuários e Papéis** para cadastrar papéis Administrativos e clientes.

Não publique em produção enquanto estiver validando localmente — peça o publish só depois de testar.

## Papéis

| Papel | Autoridade |
| --- | --- |
| **Admin Geral** | Administração da plataforma (usuários, sistema, todas as empresas) |
| **Engnext / Athospay / PN&A / Vicentini Administrativo** | Operação da própria empresa (não é Admin Geral) |
| **Cliente …** | Portal do cliente vinculado |

## Escopo

- Login no servidor (sem cadastro público)
- Setup inicial cria apenas **Admin Geral**
- Pipelines por serviço; branding Engnext (verde) e Athos Pay (laranja)
- Persistência Postgres no Apps; PGlite em `plataforma/.pglite` no local

## Sem secrets de login

Não use `PLATFORM_ADMIN_*`. O Admin Geral nasce no setup da própria plataforma.

**Mitigação anti-tomada:** `/api/setup` só aceita enquanto o app Apps estiver Private/Team.
