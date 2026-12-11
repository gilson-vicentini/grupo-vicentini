# Plataforma digital — Grupo Vicentini

CRM com pipelines para monitorar projetos e indicações. **Projeto separado da Manchester Corporate.**

## Escopo (v1)

- Login obrigatório no **servidor** (sem cadastro público)
- Admin cria/remove usuários e papéis (`admin` | `partner`)
- Senhas com hash (`scrypt`); lockout de tentativas
- Pipelines: Intermediação, Inteligência Tributária, Captação de Recursos, Insumos Fabrís
- Persistência Postgres (`cursor-app.json` + `migrations/`) no Apps; PGlite local

## Rodar local

```bash
cd plataforma
PLATFORM_ADMIN_EMAIL=… PLATFORM_ADMIN_PASSWORD=… PLATFORM_ADMIN_NAME=… \
npm start
```

O primeiro admin é criado no bootstrap a partir desses secrets. Parceiros e demais admins são criados na UI **Usuários**.

## Secrets (Grok Build Apps) — nomes em inglês

Somente:

- `PLATFORM_ADMIN_EMAIL`
- `PLATFORM_ADMIN_PASSWORD`
- `PLATFORM_ADMIN_NAME`

Apague se existirem: nomes em português (ex. `NOME_DO_ADMINISTRADOR_DA_PLATAFORMA`) e legados `PLATFORM_PARTNER_*`.

## Deploy Cloudflare Worker (opcional, assets)

O `wrangler.toml` + `public/` ainda permitem hospedar o front; a auth completa usa o `server.js` no host Node (Grok Build Apps).
