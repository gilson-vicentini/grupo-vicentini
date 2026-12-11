# Plataforma digital — Grupo Vicentini

CRM com pipelines para monitorar projetos e indicações. **Projeto separado da Manchester Corporate.**

## Escopo (v1)

- Login obrigatório no **servidor** (sem cadastro público)
- Primeira abertura: tela única para criar o **admin** (e-mail, nome, senha forte); depois fecha para sempre
- Admin cria/remove usuários e papéis (`admin` | `partner`)
- Senhas com hash (`scrypt`); lockout de tentativas
- UI no molde Manchester Corporate (menus Dashboard / Pipeline / Clientes / Parceiros / Usuários)
- Um único pipeline; filtro por serviço: Energia, Setup Financeiro, Tributária (cores do site)
- Persistência Postgres (`cursor-app.json` + `migrations/`) no Apps; PGlite local

## Rodar local

```bash
cd plataforma
npm start
```

Abra a URL local, crie o admin na tela de setup, depois use **Usuários** para os demais logins.

## Sem secrets de login

Não use `PLATFORM_ADMIN_*` nem `PLATFORM_PARTNER_*`. O admin nasce no setup da própria plataforma.

**Mitigação anti-tomada:** o endpoint `/api/setup` só aceita enquanto o app Apps estiver **Private** (ou Team) — apps públicos não enviam identidade Cursor, então terceiros não conseguem criar o primeiro admin. Crie o admin com Access Private; só então mude para Public.

## Deploy Cloudflare Worker (opcional, assets)

O `wrangler.toml` + `public/` ainda permitem hospedar o front; a auth completa usa o `server.js` no host Node (Grok Build Apps).
