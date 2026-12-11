import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "./db.js";
import { getIdentity } from "./cursor/identity.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8777);

/** Single kanban stages (English ids; Portuguese labels in UI). */
const STAGES = [
  "prospecting",
  "qualification",
  "proposal",
  "negotiation",
  "closed_won",
  "closed_lost",
];
/** Service types shared on the one pipeline board. */
const SERVICE_TYPES = ["energy", "financial_setup", "tax"];
const ROLES = ["admin", "partner"];

const MAX_PROJECTS = 500;
const MAX_PROJECTS_PER_USER = 100;
const MAX_EMAIL_LEN = 254;
const MAX_LOGIN_KEYS = 2_000;
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;
const LOGIN_WINDOW_MS = 1000 * 60 * 15;
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_LOCK_MS = 1000 * 60 * 15;
const LOGIN_FAIL_DELAY_MS = 400;
const MIN_PASSWORD_LEN = 10;
/** Publish fingerprint — bump to force a fresh Apps security review. */
const BUILD_ID = "2026-12-11T12:40Z-manchester-ui";

/** @type {Map<string, object>} */
const sessions = new Map();

let lastLoginPruneAt = 0;

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const actual = crypto.scryptSync(password, salt, 64).toString("hex");
  const a = Buffer.from(actual, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isStrongPassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LEN || password.length > 512) {
    return false;
  }
  return /[A-Za-z]/.test(password) && /\d/.test(password);
}

async function userCount() {
  const rows = await sql("select count(*)::int as c from users");
  return rows[0]?.c || 0;
}

/**
 * First-admin setup is only open while Apps Access is Private/Team.
 * Public apps do not send Cursor identity for people, so takeover is blocked.
 * Locally (no CURSOR_APP_ID) setup stays open for development.
 */
async function assertSetupGate(req) {
  const published = Boolean(process.env.CURSOR_APP_ID?.trim());
  if (!published) return { ok: true };
  const identity = await getIdentity(req);
  if (!identity.verified || identity.kind === "key") {
    return { ok: false, status: 403, error: "setup_requires_private" };
  }
  if (identity.appVisibility !== "private" && identity.appVisibility !== "team") {
    return { ok: false, status: 403, error: "setup_requires_private" };
  }
  return { ok: true };
}

function pruneSessions() {
  const now = Date.now();
  for (const [sid, session] of sessions) {
    if (session.expiresAt < now) sessions.delete(sid);
  }
}

/** Socket peer only — never trust X-Forwarded-For / X-Real-IP (client-spoofable). */
function trustedClientIp(req) {
  const raw = req.socket?.remoteAddress || "";
  const ip = String(raw).trim();
  if (!ip) return "unknown";
  if (ip.startsWith("::ffff:")) return ip.slice(7);
  return ip.slice(0, 64);
}

function loginKey(req, email) {
  // Bounded key: trusted IP + capped email (max ~64+1+254).
  return `${trustedClientIp(req)}|${email}`.slice(0, 320);
}

function normalizeLoginEmail(raw) {
  const email = String(raw || "")
    .trim()
    .toLowerCase();
  if (!email || email.length > MAX_EMAIL_LEN) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

async function pruneLoginAttemptsDb() {
  const now = Date.now();
  if (now - lastLoginPruneAt < 30_000) return;
  lastLoginPruneAt = now;
  const windowSeconds = Math.ceil(LOGIN_WINDOW_MS / 1000);
  await sql(
    `delete from login_attempts
     where (locked_until is null or locked_until < now())
       and window_start < now() - ($1::int * interval '1 second')`,
    [windowSeconds]
  );
  const countRows = await sql("select count(*)::int as c from login_attempts");
  const total = countRows[0]?.c || 0;
  if (total > MAX_LOGIN_KEYS) {
    await sql(
      `delete from login_attempts
       where attempt_key in (
         select attempt_key from login_attempts
         order by updated_at asc
         limit $1
       )`,
      [total - MAX_LOGIN_KEYS]
    );
  }
}

async function isLoginLocked(key) {
  await pruneLoginAttemptsDb();
  const rows = await sql(
    `select locked_until from login_attempts
     where attempt_key = $1 and locked_until is not null and locked_until > now()
     limit 1`,
    [key]
  );
  return rows.length > 0;
}

async function recordLoginFailure(key) {
  await pruneLoginAttemptsDb();
  const rows = await sql(
    `select fail_count, window_start, locked_until from login_attempts where attempt_key = $1 limit 1`,
    [key]
  );
  const row = rows[0];
  const windowFresh =
    !row || Date.now() - new Date(row.window_start).getTime() > LOGIN_WINDOW_MS;
  let failCount = windowFresh ? 1 : Number(row.fail_count || 0) + 1;
  const lockedUntil =
    failCount >= LOGIN_MAX_ATTEMPTS
      ? new Date(Date.now() + LOGIN_LOCK_MS).toISOString()
      : null;
  if (!row || windowFresh) {
    await sql(
      `insert into login_attempts (attempt_key, fail_count, window_start, locked_until, updated_at)
       values ($1, $2, now(), $3::timestamptz, now())
       on conflict (attempt_key) do update set
         fail_count = excluded.fail_count,
         window_start = excluded.window_start,
         locked_until = excluded.locked_until,
         updated_at = now()`,
      [key, failCount, lockedUntil]
    );
  } else {
    await sql(
      `update login_attempts
       set fail_count = $2, locked_until = $3::timestamptz, updated_at = now()
       where attempt_key = $1`,
      [key, failCount, lockedUntil]
    );
  }
}

async function clearLoginFailures(key) {
  await sql("delete from login_attempts where attempt_key = $1", [key]);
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

function securityHeaders() {
  return {
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}

function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...securityHeaders(),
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
  if (!session || session.expiresAt < Date.now()) {
    if (sid) sessions.delete(sid);
    return null;
  }
  return session;
}

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    active: row.active !== false,
  };
}

async function loadUserByEmail(email) {
  const rows = await sql(
    "select id, email, name, role, password_hash, password_salt, active from users where email = $1 limit 1",
    [email]
  );
  return rows[0] || null;
}

function canSeeProject(user, project) {
  if (user.role === "admin") return true;
  return project.partner_email === user.email || project.owner_email === user.email;
}

function mapProject(row, viewer = null) {
  const partnerEmail = row.partner_email;
  // Partners must not receive the admin owner email (low-severity review finding).
  const ownerEmail =
    viewer && viewer.role !== "admin" ? viewer.email : row.owner_email;
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    serviceType: row.pipeline,
    stage: row.stage,
    notes: row.notes,
    ownerEmail,
    partnerEmail,
    createdAt: new Date(row.created_at).getTime(),
  };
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
    res.writeHead(403, { ...securityHeaders() }).end("Forbidden");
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
    res.writeHead(200, {
      "Content-Type": types[ext] || "application/octet-stream",
      ...securityHeaders(),
    });
    res.end(data);
  } catch {
    if (urlPath !== "/" && !path.extname(urlPath)) return serveStatic(req, res, "/");
    res.writeHead(404, { ...securityHeaders() }).end("Not found");
  }
}

async function requireAdmin(req) {
  const session = getSession(req);
  if (!session) return null;
  const user = await loadUserByEmail(session.email);
  if (!user || !user.active || user.role !== "admin") return null;
  return { session, user };
}

async function requireUser(req) {
  const session = getSession(req);
  if (!session) return null;
  const user = await loadUserByEmail(session.email);
  if (!user || !user.active) {
    const sid = parseCookies(req.headers.cookie || "").gv_session;
    if (sid) sessions.delete(sid);
    return null;
  }
  return { session, user };
}

function createSession(user) {
  pruneSessions();
  const sid = crypto.randomBytes(24).toString("hex");
  sessions.set(sid, {
    email: user.email,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  return sid;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = safeRequestUrl(req);
    const { pathname } = url;

    if (pathname === "/api/health" && req.method === "GET") {
      const count = await userCount();
      return json(res, 200, {
        ok: true,
        app: "plataforma-vicentini",
        authConfigured: count > 0,
        needsSetup: count === 0,
        build: BUILD_ID,
      });
    }

    if (pathname === "/api/session" && req.method === "GET") {
      const count = await userCount();
      const needsSetup = count === 0;
      const auth = await requireUser(req);
      if (!auth) {
        return json(res, 200, {
          user: null,
          authConfigured: !needsSetup,
          needsSetup,
        });
      }
      return json(res, 200, {
        user: publicUser(auth.user),
        authConfigured: true,
        needsSetup: false,
      });
    }

    if (pathname === "/api/setup" && req.method === "POST") {
      const count = await userCount();
      if (count > 0) return json(res, 409, { error: "setup_closed" });
      const gate = await assertSetupGate(req);
      if (!gate.ok) return json(res, gate.status, { error: gate.error });

      const body = await readBody(req);
      const email = normalizeLoginEmail(body.email);
      const name = String(body.name || "").trim().slice(0, 120);
      const password = String(body.password || "");
      if (!email || !name || !isStrongPassword(password)) {
        return json(res, 400, { error: "invalid_setup" });
      }

      const { salt, hash } = hashPassword(password);
      const id = crypto.randomUUID();
      const inserted = await sql(
        `insert into users (id, email, name, role, password_hash, password_salt, active)
         select $1, $2, $3, 'admin', $4, $5, true
         where not exists (select 1 from users limit 1)
         returning id, email, name, role, active`,
        [id, email, name, hash, salt]
      );
      if (!inserted.length) return json(res, 409, { error: "setup_closed" });

      const user = inserted[0];
      const sid = createSession(user);
      return json(
        res,
        201,
        { user: publicUser(user) },
        { "Set-Cookie": sessionCookie(sid, Math.floor(SESSION_TTL_MS / 1000)) }
      );
    }

    if (pathname === "/api/login" && req.method === "POST") {
      const body = await readBody(req);
      const email = normalizeLoginEmail(body.email);
      const password = String(body.password || "");
      if (!email || password.length > 512) {
        await sleep(LOGIN_FAIL_DELAY_MS);
        return json(res, 401, { error: "invalid_credentials" });
      }
      const key = loginKey(req, email);
      if (await isLoginLocked(key)) {
        await sleep(LOGIN_FAIL_DELAY_MS);
        return json(res, 429, { error: "too_many_attempts" });
      }

      const user = await loadUserByEmail(email);
      const ok =
        user &&
        user.active &&
        verifyPassword(password, user.password_salt, user.password_hash);
      if (!ok) {
        await recordLoginFailure(key);
        await sleep(LOGIN_FAIL_DELAY_MS);
        return json(res, 401, { error: "invalid_credentials" });
      }

      await       await clearLoginFailures(key);
      const sid = createSession(user);
      return json(
        res,
        200,
        { user: publicUser(user) },
        { "Set-Cookie": sessionCookie(sid, Math.floor(SESSION_TTL_MS / 1000)) }
      );
    }

    if (pathname === "/api/logout" && req.method === "POST") {
      const cookies = parseCookies(req.headers.cookie || "");
      if (cookies.gv_session) sessions.delete(cookies.gv_session);
      return json(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    }

    if (pathname === "/api/users" && req.method === "GET") {
      if (!(await requireAdmin(req))) return json(res, 403, { error: "forbidden" });
      const rows = await sql(
        "select id, email, name, role, active, created_at from users order by created_at asc"
      );
      return json(res, 200, {
        users: rows.map((r) => ({
          ...publicUser(r),
          createdAt: new Date(r.created_at).getTime(),
        })),
      });
    }

    if (pathname === "/api/users" && req.method === "POST") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      const body = await readBody(req);
      const email = normalizeLoginEmail(body.email);
      const name = String(body.name || "").trim().slice(0, 120);
      const role = String(body.role || "partner");
      const password = String(body.password || "");
      if (!email || !name || !isStrongPassword(password) || !ROLES.includes(role)) {
        return json(res, 400, { error: "invalid_user" });
      }
      const exists = await sql("select id from users where email = $1 limit 1", [email]);
      if (exists.length) return json(res, 409, { error: "email_exists" });
      const { salt, hash } = hashPassword(password);
      const id = crypto.randomUUID();
      await sql(
        `insert into users (id, email, name, role, password_hash, password_salt, active)
         values ($1, $2, $3, $4, $5, $6, true)`,
        [id, email, name, role, hash, salt]
      );
      return json(res, 201, {
        user: { id, email, name, role, active: true },
      });
    }

    if (pathname.startsWith("/api/users/") && req.method === "PATCH") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/users/".length);
      const body = await readBody(req);
      const rows = await sql(
        "select id, email, name, role, active from users where id = $1 limit 1",
        [id]
      );
      const user = rows[0];
      if (!user) return json(res, 404, { error: "not_found" });

      let name = user.name;
      let role = user.role;
      let active = user.active;
      if (body.name != null) name = String(body.name).trim().slice(0, 120) || name;
      if (body.role != null) {
        if (!ROLES.includes(String(body.role))) return json(res, 400, { error: "invalid_role" });
        role = String(body.role);
      }
      if (body.active != null) active = Boolean(body.active);

      if (user.email === auth.user.email && (active === false || role !== "admin")) {
        return json(res, 400, { error: "cannot_demote_self" });
      }

      if (body.password) {
        const password = String(body.password);
        if (!isStrongPassword(password)) return json(res, 400, { error: "invalid_password" });
        const { salt, hash } = hashPassword(password);
        await sql(
          `update users set name = $1, role = $2, active = $3, password_hash = $4, password_salt = $5, updated_at = now()
           where id = $6`,
          [name, role, active, hash, salt, id]
        );
      } else {
        await sql(
          `update users set name = $1, role = $2, active = $3, updated_at = now() where id = $4`,
          [name, role, active, id]
        );
      }
      if (!active || role !== user.role) {
        for (const [sid, s] of sessions) {
          if (s.email === user.email) sessions.delete(sid);
        }
      }
      return json(res, 200, { user: { id, email: user.email, name, role, active } });
    }

    if (pathname.startsWith("/api/users/") && req.method === "DELETE") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/users/".length);
      const rows = await sql("select id, email from users where id = $1 limit 1", [id]);
      const user = rows[0];
      if (!user) return json(res, 404, { error: "not_found" });
      if (user.email === auth.user.email) return json(res, 400, { error: "cannot_delete_self" });
      await sql("delete from users where id = $1", [id]);
      for (const [sid, s] of sessions) {
        if (s.email === user.email) sessions.delete(sid);
      }
      return json(res, 200, { ok: true });
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const rows = await sql("select * from projects order by created_at desc");
      const projects = rows
        .filter((row) => canSeeProject(auth.user, row))
        .map((row) => mapProject(row, auth.user));
      return json(res, 200, { projects });
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const all = await sql("select count(*)::int as c from projects");
      const mine = await sql(
        "select count(*)::int as c from projects where partner_email = $1 or owner_email = $1",
        [auth.user.email]
      );
      if ((all[0]?.c || 0) >= MAX_PROJECTS || (mine[0]?.c || 0) >= MAX_PROJECTS_PER_USER) {
        return json(res, 429, { error: "project_limit" });
      }
      const body = await readBody(req);
      const title = String(body.title || "").trim().slice(0, 120);
      const company = String(body.company || "").trim().slice(0, 120);
      const serviceType = String(body.serviceType || body.pipeline || "");
      const stage = String(body.stage || "prospecting");
      const notes = String(body.notes || "").trim().slice(0, 800);
      if (!title || !company || !SERVICE_TYPES.includes(serviceType) || !STAGES.includes(stage)) {
        return json(res, 400, { error: "invalid_project" });
      }
      const adminRows = await sql(
        "select email from users where role = 'admin' and active = true order by created_at asc limit 1"
      );
      const ownerEmail = adminRows[0]?.email || auth.user.email;
      const id = crypto.randomUUID();
      const partnerEmail = auth.user.role === "partner" ? auth.user.email : null;
      const rows = await sql(
        `insert into projects (id, title, company, pipeline, stage, notes, owner_email, partner_email)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         returning *`,
        [id, title, company, serviceType, stage, notes, ownerEmail, partnerEmail]
      );
      return json(res, 201, { project: mapProject(rows[0], auth.user) });
    }

    if (pathname.startsWith("/api/projects/") && req.method === "PATCH") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      const project = rows[0];
      if (!project || !canSeeProject(auth.user, project)) return json(res, 404, { error: "not_found" });
      const body = await readBody(req);
      let stage = project.stage;
      if (body.stage != null) {
        stage = String(body.stage);
        if (!STAGES.includes(stage)) return json(res, 400, { error: "invalid_stage" });
      }
      const updated = await sql(
        `update projects set stage = $1, updated_at = now() where id = $2 returning *`,
        [stage, id]
      );
      return json(res, 200, { project: mapProject(updated[0], auth.user) });
    }

    if (pathname.startsWith("/api/projects/") && req.method === "DELETE") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      const project = rows[0];
      if (!project || !canSeeProject(auth.user, project)) return json(res, 404, { error: "not_found" });
      if (auth.user.role !== "admin" && project.partner_email !== auth.user.email) {
        return json(res, 403, { error: "forbidden" });
      }
      await sql("delete from projects where id = $1", [id]);
      return json(res, 200, { ok: true });
    }

    if (pathname.startsWith("/api/")) return json(res, 404, { error: "not_found" });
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

server.listen(PORT, "127.0.0.1", () => {
  console.log(`plataforma-vicentini listening on http://127.0.0.1:${PORT}`);
});
