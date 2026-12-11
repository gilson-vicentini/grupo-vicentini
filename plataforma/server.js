import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8777);

const STAGES = ["lead", "qualificacao", "proposta", "negociacao", "fechado"];
const PIPELINES = ["intermediacao", "tributaria", "captacao", "insumos"];

const MAX_PROJECTS = 500;
const MAX_PROJECTS_PER_USER = 100;
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;
const LOGIN_WINDOW_MS = 1000 * 60 * 15;
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_LOCK_MS = 1000 * 60 * 15;
const LOGIN_FAIL_DELAY_MS = 400;

/** @type {Map<string, object>} */
const sessions = new Map();
/** @type {Map<string, object>} */
const projects = new Map();
/** @type {Map<string, { count: number, windowStart: number, lockedUntil: number }>} */
const loginAttempts = new Map();

function configuredUsers() {
  const users = [];
  const adminEmail = (process.env.PLATFORM_ADMIN_EMAIL || "").trim().toLowerCase();
  const adminPassword = process.env.PLATFORM_ADMIN_PASSWORD || "";
  const adminName = (process.env.PLATFORM_ADMIN_NAME || "Administrador").trim();
  if (adminEmail && adminPassword) {
    users.push({ email: adminEmail, password: adminPassword, name: adminName, role: "admin" });
  }
  const partnerEmail = (process.env.PLATFORM_PARTNER_EMAIL || "").trim().toLowerCase();
  const partnerPassword = process.env.PLATFORM_PARTNER_PASSWORD || "";
  const partnerName = (process.env.PLATFORM_PARTNER_NAME || "Parceiro").trim();
  if (partnerEmail && partnerPassword) {
    users.push({ email: partnerEmail, password: partnerPassword, name: partnerName, role: "partner" });
  }
  return users;
}

function authConfigured() {
  return configuredUsers().length > 0;
}

function seedProjectsIfEmpty() {
  if (projects.size > 0) return;
  const adminEmail = (process.env.PLATFORM_ADMIN_EMAIL || "admin@example.com").trim().toLowerCase();
  const partnerEmail = (process.env.PLATFORM_PARTNER_EMAIL || "").trim().toLowerCase() || null;
  const samples = [
    {
      title: "Grupo industrial — M&A parcial",
      company: "Cliente demonstração A",
      pipeline: "intermediacao",
      stage: "negociacao",
      notes: "Sample: intermediação em andamento.",
      partnerEmail,
    },
    {
      title: "Revisão de créditos tributários",
      company: "Cliente demonstração B",
      pipeline: "tributaria",
      stage: "proposta",
      notes: "Sample: proposta enviada.",
      partnerEmail: null,
    },
    {
      title: "Captação para expansão",
      company: "Cliente demonstração C",
      pipeline: "captacao",
      stage: "qualificacao",
      notes: "Sample: diligência inicial.",
      partnerEmail,
    },
    {
      title: "Contrato de energia / insumos",
      company: "Cliente demonstração D",
      pipeline: "insumos",
      stage: "lead",
      notes: "Sample: indicação do parceiro.",
      partnerEmail,
    },
  ];
  for (const sample of samples) {
    const id = crypto.randomUUID();
    projects.set(id, {
      id,
      ...sample,
      ownerEmail: adminEmail,
      createdAt: Date.now(),
    });
  }
}

function pruneSessions() {
  const now = Date.now();
  for (const [sid, session] of sessions) {
    if (session.expiresAt < now) sessions.delete(sid);
  }
}

function clientKey(req, email = "") {
  const xf = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  const ip = xf || req.socket.remoteAddress || "unknown";
  return `${ip}|${email}`;
}

function getLoginState(key) {
  const now = Date.now();
  let state = loginAttempts.get(key);
  if (!state || now - state.windowStart > LOGIN_WINDOW_MS) {
    state = { count: 0, windowStart: now, lockedUntil: 0 };
    loginAttempts.set(key, state);
  }
  return state;
}

function recordLoginFailure(key) {
  const state = getLoginState(key);
  state.count += 1;
  if (state.count >= LOGIN_MAX_ATTEMPTS) {
    state.lockedUntil = Date.now() + LOGIN_LOCK_MS;
  }
  loginAttempts.set(key, state);
}

function clearLoginFailures(key) {
  loginAttempts.delete(key);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function isLocalHost(host) {
  const h = String(host || "").toLowerCase();
  return h === "localhost" || h.startsWith("127.0.0.1") || h.startsWith("[::1]");
}

function sessionCookie(sid, maxAge) {
  const secure = process.env.COOKIE_INSECURE === "1" ? "" : "; Secure";
  return `gv_session=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function clearSessionCookie() {
  const secure = process.env.COOKIE_INSECURE === "1" ? "" : "; Secure";
  return `gv_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function getSession(req) {
  pruneSessions();
  const cookies = parseCookies(req.headers.cookie || "");
  const sid = cookies.gv_session;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(sid);
    return null;
  }
  return session;
}

function visibleProjectsFor(user) {
  const all = [...projects.values()].sort((a, b) => b.createdAt - a.createdAt);
  if (user.role === "admin") return all;
  return all.filter(
    (p) => p.partnerEmail === user.email || p.ownerEmail === user.email
  );
}

function canAccessProject(user, project) {
  if (!project) return false;
  if (user.role === "admin") return true;
  return project.partnerEmail === user.email || project.ownerEmail === user.email;
}

function countProjectsForUser(user) {
  if (user.role === "admin") return projects.size;
  return [...projects.values()].filter(
    (p) => p.partnerEmail === user.email || p.ownerEmail === user.email
  ).length;
}

function safeRequestUrl(req) {
  const rawHost = String(req.headers.host || "127.0.0.1").split(",")[0].trim();
  if (!/^[A-Za-z0-9.:\[\]-]+$/.test(rawHost) || rawHost.length > 253) {
    throw new Error("invalid_host");
  }
  const pathAndQuery = req.url || "/";
  if (pathAndQuery.includes("://")) throw new Error("invalid_url");
  const proto =
    String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" ||
    !isLocalHost(rawHost)
      ? "https"
      : "http";
  return new URL(pathAndQuery, `${proto}://${rawHost}`);
}

async function serveStatic(req, res, urlPath) {
  let rel = urlPath === "/" ? "/index.html" : urlPath;
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".ico": "image/x-icon",
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    res.end(data);
  } catch {
    if (urlPath !== "/" && !path.extname(urlPath)) {
      return serveStatic(req, res, "/");
    }
    res.writeHead(404).end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = safeRequestUrl(req);
    const { pathname } = url;

    if (pathname === "/api/health" && req.method === "GET") {
      return json(res, 200, {
        ok: true,
        app: "plataforma-vicentini",
        authConfigured: authConfigured(),
        build: "2026-12-11T10:35Z",
      });
    }

    if (pathname === "/api/session" && req.method === "GET") {
      const session = getSession(req);
      if (!session) return json(res, 200, { user: null, authConfigured: authConfigured() });
      return json(res, 200, {
        user: { email: session.email, name: session.name, role: session.role },
        authConfigured: authConfigured(),
      });
    }

    if (pathname === "/api/login" && req.method === "POST") {
      if (!authConfigured()) {
        return json(res, 503, {
          error: "auth_not_configured",
          message: "Login credentials are not configured for this deployment.",
        });
      }
      const body = await readBody(req);
      const email = String(body.email || "")
        .trim()
        .toLowerCase();
      const password = String(body.password || "");
      const key = clientKey(req, email);
      const attempt = getLoginState(key);
      if (attempt.lockedUntil > Date.now()) {
        await sleep(LOGIN_FAIL_DELAY_MS);
        return json(res, 429, { error: "too_many_attempts" });
      }

      const user = configuredUsers().find((u) => u.email === email && u.password === password);
      if (!user) {
        recordLoginFailure(key);
        await sleep(LOGIN_FAIL_DELAY_MS);
        return json(res, 401, { error: "invalid_credentials" });
      }

      clearLoginFailures(key);
      pruneSessions();
      seedProjectsIfEmpty();
      const sid = crypto.randomBytes(24).toString("hex");
      sessions.set(sid, {
        email: user.email,
        name: user.name,
        role: user.role,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      return json(
        res,
        200,
        { user: { email: user.email, name: user.name, role: user.role } },
        { "Set-Cookie": sessionCookie(sid, Math.floor(SESSION_TTL_MS / 1000)) }
      );
    }

    if (pathname === "/api/logout" && req.method === "POST") {
      const cookies = parseCookies(req.headers.cookie || "");
      if (cookies.gv_session) sessions.delete(cookies.gv_session);
      return json(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const session = getSession(req);
      if (!session) return json(res, 401, { error: "unauthorized" });
      return json(res, 200, { projects: visibleProjectsFor(session) });
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const session = getSession(req);
      if (!session) return json(res, 401, { error: "unauthorized" });
      if (projects.size >= MAX_PROJECTS || countProjectsForUser(session) >= MAX_PROJECTS_PER_USER) {
        return json(res, 429, { error: "project_limit" });
      }
      const body = await readBody(req);
      const title = String(body.title || "").trim().slice(0, 120);
      const company = String(body.company || "").trim().slice(0, 120);
      const pipeline = String(body.pipeline || "");
      const stage = String(body.stage || "lead");
      const notes = String(body.notes || "").trim().slice(0, 800);
      if (!title || !company || !PIPELINES.includes(pipeline) || !STAGES.includes(stage)) {
        return json(res, 400, { error: "invalid_project" });
      }
      const adminEmail =
        (process.env.PLATFORM_ADMIN_EMAIL || "").trim().toLowerCase() || session.email;
      const id = crypto.randomUUID();
      const project = {
        id,
        title,
        company,
        pipeline,
        stage,
        notes,
        ownerEmail: adminEmail,
        partnerEmail: session.role === "partner" ? session.email : null,
        createdAt: Date.now(),
      };
      projects.set(id, project);
      return json(res, 201, { project });
    }

    if (pathname.startsWith("/api/projects/") && req.method === "PATCH") {
      const session = getSession(req);
      if (!session) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length);
      const project = projects.get(id);
      if (!canAccessProject(session, project)) return json(res, 404, { error: "not_found" });
      const body = await readBody(req);
      if (body.stage != null) {
        const stage = String(body.stage);
        if (!STAGES.includes(stage)) return json(res, 400, { error: "invalid_stage" });
        project.stage = stage;
      }
      projects.set(id, project);
      return json(res, 200, { project });
    }

    if (pathname.startsWith("/api/projects/") && req.method === "DELETE") {
      const session = getSession(req);
      if (!session) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length);
      const project = projects.get(id);
      if (!canAccessProject(session, project)) return json(res, 404, { error: "not_found" });
      if (session.role !== "admin" && project.partnerEmail !== session.email) {
        return json(res, 403, { error: "forbidden" });
      }
      projects.delete(id);
      return json(res, 200, { ok: true });
    }

    if (pathname.startsWith("/api/")) {
      return json(res, 404, { error: "not_found" });
    }

    return serveStatic(req, res, pathname);
  } catch (error) {
    if (error.message === "invalid_json") return json(res, 400, { error: "invalid_json" });
    if (error.message === "body_too_large") return json(res, 413, { error: "body_too_large" });
    if (error.message === "invalid_host" || error.message === "invalid_url") {
      return json(res, 400, { error: "invalid_host" });
    }
    console.error(error);
    return json(res, 500, { error: "server_error" });
  }
});

seedProjectsIfEmpty();
server.listen(PORT, "127.0.0.1", () => {
  console.log(`plataforma-vicentini listening on http://127.0.0.1:${PORT}`);
});
