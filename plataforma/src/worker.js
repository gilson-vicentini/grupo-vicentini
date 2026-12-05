/**
 * Cloudflare Worker — Plataforma Grupo Vicentini
 * Serves the CRM SPA. Keep separate from Manchester Corporate workers.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        app: "plataforma-grupo-vicentini",
        brand: "Grupo Vicentini",
      });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Assets binding missing", { status: 500 });
  },
};
