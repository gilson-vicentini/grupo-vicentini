# Plataforma digital — Grupo Vicentini

CRM com pipelines para monitorar projetos e indicações. **Projeto separado da Manchester Corporate.**

## Escopo (v1)

- Login (admin e parceiro de indicação)
- Área logada com pipelines:
  - Intermediação de negócios
  - Inteligência Tributária
  - Estruturação e Captação de Recursos
  - Redução de Custo com Insumos Fabrís
- Dados de demonstração no navegador (sample); persistência multi-dispositivo (D1) em seguida

## Deploy (Cloudflare Worker)

```bash
cd plataforma
npx wrangler@latest deploy
```

Ou no dashboard: Workers → Create → Upload / Git deste diretório (`wrangler.toml` + `public/` + `src/`).

Worker sugerido: `plataforma-grupo-vicentini` (não reutilizar o Worker do site nem o da Manchester).
