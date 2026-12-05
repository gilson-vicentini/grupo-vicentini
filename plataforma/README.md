# Plataforma digital — Grupo Vicentini

CRM com pipelines para monitorar projetos e indicações. **Projeto separado da Manchester Corporate.**

## Escopo (v1)

- Login (admin e parceiro de indicação) no **servidor**
- Pipelines: Intermediação, Inteligência Tributária, Captação de Recursos, Insumos Fabrís
- Sessão HttpOnly; listagem/mutação filtradas por papel no servidor

## Rodar local

```bash
cd plataforma
PLATFORM_ADMIN_EMAIL=… PLATFORM_ADMIN_PASSWORD=… \
PLATFORM_PARTNER_EMAIL=… PLATFORM_PARTNER_PASSWORD=… \
npm start
```

Senhas **não** ficam no HTML nem no repositório — só em variáveis de ambiente / secrets do app.

## Secrets (Grok Build Apps)

- `PLATFORM_ADMIN_EMAIL` / `PLATFORM_ADMIN_PASSWORD` / `PLATFORM_ADMIN_NAME`
- `PLATFORM_PARTNER_EMAIL` / `PLATFORM_PARTNER_PASSWORD` / `PLATFORM_PARTNER_NAME`

## Deploy Cloudflare Worker (opcional, assets)

O `wrangler.toml` + `public/` ainda permitem hospedar o front; a auth completa usa o `server.js` no host Node (Grok Build Apps).
