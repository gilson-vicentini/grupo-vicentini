import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { sql } from "./db.js";
import { getIdentity } from "./cursor/identity.js";
import { lookupCnpj } from "./cnpjLookup.js";
import {
  normalizeLeadSheet,
  publicLeadData,
  defaultFinancialSetup,
  resolveEffectiveFinancialSetup,
} from "./leadSheet.js";
import { isValidCnpj, digitsOnly } from "./validators.js";
import { computePendencies, canAdvanceToProposal } from "./pendencies.js";
import { renderFinancialProposalHtml } from "./proposalHtml.js";
import * as domain from "./domainApi.js";
import {
  allowedRolesList,
  brandKeyFor,
  isAdminGeral,
  isClientRole,
  isCompanyAdm,
  isStaff,
  normalizeRole,
  partnerSlugForRole,
  roleLabel,
} from "./roles.js";
import { computeAdminDashboard, parseCompetence } from "./dashboardMetrics.js";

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
const ROLES = allowedRolesList();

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
const BUILD_ID = "2026-12-22T13:52Z-admin-dashboard";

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
      if (size > 6_000_000) {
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

function publicUser(row, partner = null) {
  const role = normalizeRole(row.role);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone || "",
    role,
    roleLabel: roleLabel(role),
    active: row.active !== false,
    linkedProjectId: row.linked_project_id || null,
    partnerId: row.partner_id || null,
    partnerSlug: partner?.slug || partnerSlugForRole(role) || null,
    partnerName: partner?.name || null,
    partnerServiceType: partner?.serviceType || null,
    brand: brandKeyFor({ role }, partner),
  };
}

async function loadPartnerForUser(user) {
  if (user?.partner_id) {
    try {
      return await domain.getPartner(user.partner_id);
    } catch {
      /* fall through */
    }
  }
  const slug = partnerSlugForRole(user?.role);
  if (!slug) return null;
  const partners = await domain.listPartners();
  return partners.find((p) => p.slug === slug) || null;
}

async function enrichPublicUser(user) {
  let partner = await loadPartnerForUser(user);
  if (!partner && isClientRole(user) && user.linked_project_id) {
    const rows = await sql("select partner_id from projects where id = $1 limit 1", [
      user.linked_project_id,
    ]);
    if (rows[0]?.partner_id) {
      try {
        partner = await domain.getPartner(rows[0].partner_id);
      } catch {
        partner = null;
      }
    }
  }
  return publicUser(user, partner);
}

async function loadUserByEmail(email) {
  const rows = await sql(
    "select id, email, name, phone, role, password_hash, password_salt, active, linked_project_id, partner_id from users where email = $1 limit 1",
    [email]
  );
  return rows[0] || null;
}

function canSeeProject(user, project) {
  if (isAdminGeral(user)) return true;
  if (isClientRole(user)) {
    return user.linked_project_id && String(user.linked_project_id) === String(project.id);
  }
  if (isCompanyAdm(user)) {
    if (user.partner_id && project.partner_id) {
      return String(user.partner_id) === String(project.partner_id);
    }
    return project.partner_email === user.email || project.owner_email === user.email;
  }
  return project.partner_email === user.email || project.owner_email === user.email;
}

/** Clients are always scoped to linked_project_id; staff may pass projectId. */
async function resolveScopedProjectId(auth, requestedId) {
  if (isClientRole(auth.user)) return auth.user.linked_project_id || null;
  return requestedId || auth.user.linked_project_id || null;
}

async function resolvePartnerIdForRole(role, requestedPartnerId) {
  const slug = partnerSlugForRole(role);
  if (!slug) return requestedPartnerId || null;
  const partners = await domain.listPartners();
  const match = partners.find((p) => p.slug === slug);
  return match?.id || requestedPartnerId || null;
}

function mapProject(row, viewer = null) {
  const partnerEmail = row.partner_email;
  // Partners must not receive the admin owner email (low-severity review finding).
  const ownerEmail =
    viewer && !isAdminGeral(viewer) ? viewer.email : row.owner_email;
  let leadData = row.lead_data;
  if (typeof leadData === "string") {
    try {
      leadData = JSON.parse(leadData);
    } catch {
      leadData = {};
    }
  }
  const mapped = {
    id: row.id,
    title: row.title,
    company: row.company,
    cnpj: row.cnpj || leadData?.company?.cnpj || "",
    serviceType: row.pipeline,
    stage: row.stage,
    notes: row.notes,
    leadData: publicLeadData(leadData || {}),
    ownerEmail,
    partnerEmail,
    partnerId: row.partner_id || null,
    isDraft: Boolean(row.is_draft),
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : null,
  };
  const pendencies = Array.isArray(row.pending_fields)
    ? row.pending_fields
    : computePendencies(mapped);
  return {
    ...mapped,
    pendencies,
    hasPendencies: pendencies.length > 0,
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
  if (!user || !user.active || !isAdminGeral(user)) return null;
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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function moneyBr(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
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
        user: await enrichPublicUser(auth.user),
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
         select $1, $2, $3, 'admin_geral', $4, $5, true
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
        { user: await enrichPublicUser(user) },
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

      await clearLoginFailures(key);
      const sid = createSession(user);
      return json(
        res,
        200,
        { user: await enrichPublicUser(user) },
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
        "select id, email, name, phone, role, active, created_at, linked_project_id, partner_id from users order by created_at asc"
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
      const phone = String(body.phone || "").trim().slice(0, 40);
      const role = normalizeRole(String(body.role || "vicentini_adm"));
      const password = String(body.password || "");
      let linkedProjectId = body.linkedProjectId ? String(body.linkedProjectId).slice(0, 64) : null;
      let partnerId = body.partnerId ? String(body.partnerId).slice(0, 64) : null;
      if (!email || !name || !isStrongPassword(password) || !ROLES.includes(role)) {
        return json(res, 400, { error: "invalid_user" });
      }
      partnerId = (await resolvePartnerIdForRole(role, partnerId)) || partnerId;
      if (isClientRole({ role }) && !linkedProjectId) {
        return json(res, 400, { error: "client_requires_project" });
      }
      if (isClientRole({ role }) && linkedProjectId) {
        const proj = await sql("select id from projects where id = $1 limit 1", [linkedProjectId]);
        if (!proj.length) return json(res, 400, { error: "invalid_linked_project" });
      }
      if (!isClientRole({ role })) linkedProjectId = null;
      const exists = await sql("select id from users where email = $1 limit 1", [email]);
      if (exists.length) return json(res, 409, { error: "email_exists" });
      const { salt, hash } = hashPassword(password);
      const id = crypto.randomUUID();
      await sql(
        `insert into users (id, email, name, phone, role, password_hash, password_salt, active, linked_project_id, partner_id)
         values ($1, $2, $3, $4, $5, $6, $7, true, $8, $9)`,
        [id, email, name, phone || null, role, hash, salt, linkedProjectId, partnerId]
      );
      return json(res, 201, {
        user: publicUser({
          id,
          email,
          name,
          phone,
          role,
          active: true,
          linked_project_id: linkedProjectId,
          partner_id: partnerId,
        }),
      });
    }

    if (pathname.startsWith("/api/users/") && req.method === "PATCH") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/users/".length);
      const body = await readBody(req);
      const rows = await sql(
        "select id, email, name, phone, role, active, linked_project_id, partner_id from users where id = $1 limit 1",
        [id]
      );
      const user = rows[0];
      if (!user) return json(res, 404, { error: "not_found" });

      let name = user.name;
      let phone = user.phone || "";
      let email = user.email;
      let role = normalizeRole(user.role);
      let active = user.active;
      let linkedProjectId = user.linked_project_id || null;
      let partnerId = user.partner_id || null;
      if (body.name != null) name = String(body.name).trim().slice(0, 120) || name;
      if (body.phone != null) phone = String(body.phone).trim().slice(0, 40);
      if (body.email != null) {
        const nextEmail = normalizeLoginEmail(body.email);
        if (!nextEmail) return json(res, 400, { error: "invalid_email" });
        if (nextEmail !== user.email) {
          const clash = await sql("select id from users where email = $1 and id <> $2 limit 1", [
            nextEmail,
            id,
          ]);
          if (clash.length) return json(res, 409, { error: "email_exists" });
          email = nextEmail;
        }
      }
      if (body.role != null) {
        const nextRole = normalizeRole(String(body.role));
        if (!ROLES.includes(nextRole)) return json(res, 400, { error: "invalid_role" });
        role = nextRole;
      }
      if (body.active != null) active = Boolean(body.active);
      if (body.linkedProjectId !== undefined) {
        linkedProjectId = body.linkedProjectId ? String(body.linkedProjectId).slice(0, 64) : null;
      }
      if (body.partnerId !== undefined) {
        partnerId = body.partnerId ? String(body.partnerId).slice(0, 64) : null;
      }
      partnerId = (await resolvePartnerIdForRole(role, partnerId)) || partnerId;
      if (isClientRole({ role }) && !linkedProjectId) {
        return json(res, 400, { error: "client_requires_project" });
      }
      if (!isClientRole({ role })) linkedProjectId = null;

      if (user.email === auth.user.email && (active === false || !isAdminGeral({ role }))) {
        return json(res, 400, { error: "cannot_demote_self" });
      }

      if (body.password) {
        const password = String(body.password);
        if (!isStrongPassword(password)) return json(res, 400, { error: "invalid_password" });
        const { salt, hash } = hashPassword(password);
        await sql(
          `update users set email = $1, name = $2, phone = $3, role = $4, active = $5, password_hash = $6, password_salt = $7,
           linked_project_id = $8, partner_id = $9, updated_at = now()
           where id = $10`,
          [email, name, phone || null, role, active, hash, salt, linkedProjectId, partnerId, id]
        );
      } else {
        await sql(
          `update users set email = $1, name = $2, phone = $3, role = $4, active = $5, linked_project_id = $6, partner_id = $7, updated_at = now() where id = $8`,
          [email, name, phone || null, role, active, linkedProjectId, partnerId, id]
        );
      }
      if (!active || role !== normalizeRole(user.role) || email !== user.email) {
        for (const [sid, sess] of sessions) {
          if (sess.email === user.email || sess.email === email) sessions.delete(sid);
        }
      }
      return json(res, 200, {
        user: publicUser({
          id,
          email,
          name,
          phone,
          role,
          active,
          linked_project_id: linkedProjectId,
          partner_id: partnerId,
        }),
      });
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

    if (pathname === "/api/cnpj/lookup" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const body = await readBody(req);
      try {
        if (!isValidCnpj(body.cnpj)) return json(res, 400, { error: "invalid_cnpj" });
        const company = await lookupCnpj(body.cnpj);
        return json(res, 200, { company });
      } catch (error) {
        const status = error.status || 502;
        const code =
          error.message === "invalid_cnpj"
            ? "invalid_cnpj"
            : status === 404
              ? "cnpj_not_found"
              : "cnpj_lookup_failed";
        return json(res, status, { error: code });
      }
    }

    if (pathname === "/api/dashboard" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user) || !isStaff(auth.user)) return json(res, 403, { error: "forbidden" });
      const rows = await sql("select * from projects order by created_at desc");
      const scopedRows = rows.filter((row) => canSeeProject(auth.user, row));
      const projects = scopedRows.map((row) => mapProject(row, auth.user));
      const allowedIds = new Set(projects.map((p) => p.id));
      const invoices = (await domain.listAllClientInvoices()).filter((inv) => allowedIds.has(inv.projectId));
      const settlements = (await domain.listEnergySettlements()).filter((row) => allowedIds.has(row.projectId));
      const competence = parseCompetence(url.searchParams.get("competence"));
      return json(res, 200, {
        dashboard: computeAdminDashboard({ projects, invoices, settlements, competence }),
      });
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) {
        const rows = await sql("select * from projects where id = $1 limit 1", [auth.user.linked_project_id]);
        return json(res, 200, { projects: rows.map((row) => mapProject(row, auth.user)) });
      }
      const rows = await sql("select * from projects order by created_at desc");
      const projects = rows
        .filter((row) => canSeeProject(auth.user, row))
        .map((row) => mapProject(row, auth.user));
      return json(res, 200, { projects });
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const all = await sql("select count(*)::int as c from projects");
      const mine = await sql(
        "select count(*)::int as c from projects where partner_email = $1 or owner_email = $1",
        [auth.user.email]
      );
      if ((all[0]?.c || 0) >= MAX_PROJECTS || (mine[0]?.c || 0) >= MAX_PROJECTS_PER_USER) {
        return json(res, 429, { error: "project_limit" });
      }
      let body = await readBody(req);
      if (body.partnerId) {
        const partner = await domain.getPartner(String(body.partnerId));
        if (partner) body = domain.applyPartnerDefaults(body, partner);
      }
      const serviceType = String(body.serviceType || body.pipeline || "financial_setup");
      let stage = String(body.stage || "prospecting");
      const notes = String(body.notes || "").trim().slice(0, 800);
      const draft = Boolean(body.draft || body.isDraft);
      if (!SERVICE_TYPES.includes(serviceType) || !STAGES.includes(stage)) {
        return json(res, 400, { error: "invalid_project" });
      }
      let sheet;
      try {
        sheet = normalizeLeadSheet(body, serviceType);
      } catch (error) {
        if (!draft) return json(res, error.status || 400, { error: error.message || "invalid_lead" });
        sheet = {
          cnpj: null,
          companyName: String(body.companyDetails?.legalName || body.company || "Rascunho").trim().slice(0, 120),
          leadData: { company: { legalName: String(body.companyDetails?.legalName || body.company || "").trim().slice(0, 200), cnpj: String(body.companyDetails?.cnpj || "").trim() }, contact: body.contact || null, legalRep: body.legalRep || null },
        };
      }
      const company =
        sheet.companyName ||
        String(body.companyDetails?.legalName || body.company || "").trim().slice(0, 120) ||
        (draft ? "Rascunho" : "");
      const title =
        String(body.title || "").trim().slice(0, 120) ||
        (sheet.cnpj ? `Lead ${digitsOnly(sheet.cnpj).slice(0, 8)}` : company || "Novo lead");
      if (!company && !draft) return json(res, 400, { error: "invalid_project" });
      if (draft && !company && !sheet.cnpj && !(body.contact?.name)) {
        return json(res, 400, { error: "draft_needs_minimum" });
      }

      const pending = computePendencies({
        company: company || "Rascunho",
        cnpj: sheet.cnpj,
        serviceType,
        leadData: sheet.leadData,
      });
      if (!draft && stage === "proposal" && pending.length) {
        return json(res, 400, { error: "lead_incomplete", pendencies: pending });
      }
      if (pending.length && ["proposal", "negotiation", "closed_won"].includes(stage)) {
        stage = "prospecting";
      }

      const adminRows = await sql(
        "select email from users where role in ('admin_geral','admin') and active = true order by created_at asc limit 1"
      );
      const ownerEmail = adminRows[0]?.email || auth.user.email;
      const id = crypto.randomUUID();
      const partnerEmail = isCompanyAdm(auth.user) ? auth.user.email : null;
      let partnerId = body.partnerId ? String(body.partnerId).slice(0, 64) : null;
      let resolvedServiceType = serviceType;
      if (isCompanyAdm(auth.user)) {
        partnerId = auth.user.partner_id || partnerId;
        const ownPartner = partnerId ? await domain.getPartner(partnerId) : null;
        if (ownPartner?.serviceType) resolvedServiceType = ownPartner.serviceType;
      }
      const rows = await sql(
        `insert into projects (id, title, company, pipeline, stage, notes, owner_email, partner_email, cnpj, lead_data, partner_id, is_draft, pending_fields)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb)
         returning *`,
        [
          id,
          title,
          company || "Rascunho",
          resolvedServiceType,
          stage,
          notes,
          ownerEmail,
          partnerEmail,
          sheet.cnpj,
          JSON.stringify(sheet.leadData),
          partnerId,
          draft || pending.length > 0,
          JSON.stringify(pending),
        ]
      );
      return json(res, 201, { project: mapProject(rows[0], auth.user) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/proposal") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/proposal".length);
      const version = url.searchParams.get("version");
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      const project = rows[0];
      if (!project || !canSeeProject(auth.user, project)) return json(res, 404, { error: "not_found" });
      const mapped = mapProject(project, auth.user);
      const saved = await domain.getProposalHtml(id, version);
      let liveMapped = mapped;
      if (!saved?.html && mapped.serviceType === "financial_setup" && mapped.partnerId) {
        try {
          const partner = await domain.getPartner(mapped.partnerId);
          const financialSetup = resolveEffectiveFinancialSetup(
            partner?.partnerData?.defaults || {},
            mapped.leadData?.financialAdjustments || {},
            mapped.leadData?.financialSetup || {}
          );
          liveMapped = {
            ...mapped,
            leadData: { ...(mapped.leadData || {}), financialSetup },
          };
        } catch {
          liveMapped = mapped;
        }
      }
      const html =
        saved?.html ||
        (liveMapped.serviceType === "financial_setup" ? renderFinancialProposalHtml(liveMapped) : null);
      if (!html) return json(res, 400, { error: "proposal_only_financial_setup" });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        ...securityHeaders(),
      });
      return res.end(html);
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/proposals") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/proposals".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { proposals: await domain.listProposals(id) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/proposals") && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/projects/".length, -"/proposals".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      try {
        const created = await domain.createProposalVersion(mapProject(rows[0], auth.user), auth.user);
        return json(res, 201, { proposal: created.meta });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message, pendencies: error.pendencies || [] });
      }
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/activities") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/activities".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { activities: await domain.listActivities({ projectId: id }) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/energy-months") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/energy-months".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { months: await domain.listEnergyMonths(id) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/energy-months") && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/projects/".length, -"/energy-months".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      try {
        const month = await domain.upsertEnergyMonth(id, await readBody(req), auth.user.email);
        return json(res, 201, { month });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/projects/") && req.method === "PATCH") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/projects/".length);
      if (id.includes("/")) return json(res, 404, { error: "not_found" });
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      const project = rows[0];
      if (!project || !canSeeProject(auth.user, project)) return json(res, 404, { error: "not_found" });
      let body = await readBody(req);
      if (body.partnerId) {
        const partner = await domain.getPartner(String(body.partnerId));
        if (partner) body = domain.applyPartnerDefaults(body, partner);
      }
      const prevStage = project.stage;
      let stage = project.stage;
      if (body.stage != null) {
        stage = String(body.stage);
        if (!STAGES.includes(stage)) return json(res, 400, { error: "invalid_stage" });
      }

      let title = project.title;
      let company = project.company;
      let notes = project.notes;
      let cnpj = project.cnpj;
      let leadData = project.lead_data;
      let serviceType = project.pipeline;
      let partnerId = project.partner_id || null;
      const draft = body.draft != null ? Boolean(body.draft) : Boolean(project.is_draft);

      if (body.title != null) title = String(body.title).trim().slice(0, 120) || title;
      if (body.notes != null) notes = String(body.notes).trim().slice(0, 800);
      if (body.partnerId != null) partnerId = body.partnerId ? String(body.partnerId).slice(0, 64) : null;
      if (body.serviceType != null) {
        if (!SERVICE_TYPES.includes(String(body.serviceType))) {
          return json(res, 400, { error: "invalid_service_type" });
        }
        serviceType = String(body.serviceType);
      }
      if (body.companyDetails || body.contact || body.legalRep || body.financialSetup || body.energy || body.tax || body.company) {
        try {
          const sheet = normalizeLeadSheet({ ...body, company: body.company || company }, serviceType);
          company = sheet.companyName || company;
          cnpj = sheet.cnpj;
          leadData = sheet.leadData;
        } catch (error) {
          if (!draft && !body.autosave) {
            return json(res, error.status || 400, { error: error.message || "invalid_lead" });
          }
        }
      }

      const mappedForPending = {
        company,
        cnpj,
        serviceType,
        leadData: typeof leadData === "string" ? JSON.parse(leadData || "{}") : leadData,
      };
      const pending = computePendencies(mappedForPending);
      if (stage === "proposal" && pending.length) {
        return json(res, 400, { error: "lead_incomplete", pendencies: pending });
      }

      const isDraft = Boolean(body.autosave) || (draft && pending.length > 0) || pending.length > 0;

      const updated = await sql(
        `update projects
         set stage = $1, title = $2, company = $3, notes = $4, pipeline = $5,
             cnpj = $6, lead_data = $7::jsonb, partner_id = $8, is_draft = $9,
             pending_fields = $10::jsonb, updated_at = now()
         where id = $11
         returning *`,
        [
          stage,
          title,
          company,
          notes,
          serviceType,
          cnpj,
          typeof leadData === "string" ? leadData : JSON.stringify(leadData || {}),
          partnerId,
          isDraft,
          JSON.stringify(pending),
          id,
        ]
      );
      const mapped = mapProject(updated[0], auth.user);
      let proposal = null;
      // Auto-issue Athos proposal when qualifying a complete financial lead.
      if (
        mapped.serviceType === "financial_setup" &&
        stage === "qualification" &&
        prevStage !== "qualification" &&
        canAdvanceToProposal(mapped)
      ) {
        try {
          const created = await domain.createProposalVersion(mapped, auth.user);
          proposal = created.meta;
        } catch (_) {}
      }
      return json(res, 200, { project: mapped, proposal });
    }

    if (pathname.startsWith("/api/projects/") && req.method === "DELETE") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length);
      if (id.includes("/")) return json(res, 404, { error: "not_found" });
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      const project = rows[0];
      if (!project || !canSeeProject(auth.user, project)) return json(res, 404, { error: "not_found" });
      if (!isAdminGeral(auth.user) && project.partner_email !== auth.user.email) {
        return json(res, 403, { error: "forbidden" });
      }
      await sql("delete from projects where id = $1", [id]);
      return json(res, 200, { ok: true });
    }

    if (pathname === "/api/partners" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      if (isCompanyAdm(auth.user)) {
        if (!auth.user.partner_id) return json(res, 200, { partners: [] });
        const partner = await domain.getPartner(auth.user.partner_id);
        return json(res, 200, { partners: partner ? [partner] : [] });
      }
      return json(res, 200, { partners: await domain.listPartners() });
    }

    if (pathname === "/api/partners" && req.method === "POST") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      try {
        const partner = await domain.upsertPartner(await readBody(req));
        return json(res, 201, { partner });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/partners/") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/partners/".length);
      if (isCompanyAdm(auth.user) && String(auth.user.partner_id) !== String(id)) {
        return json(res, 403, { error: "forbidden" });
      }
      const partner = await domain.getPartner(id);
      if (!partner) return json(res, 404, { error: "not_found" });
      const attachments = await domain.listAttachments("partner", id);
      return json(res, 200, { partner, attachments });
    }

    if (pathname.startsWith("/api/partners/") && req.method === "PATCH") {
      const auth = await requireAdmin(req);
      if (!auth) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/partners/".length);
      try {
        const partner = await domain.upsertPartner(await readBody(req), { id });
        return json(res, 200, { partner });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname === "/api/activities" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      if (isCompanyAdm(auth.user)) {
        const projects = await sql("select id from projects where partner_id = $1 or partner_email = $2", [
          auth.user.partner_id,
          auth.user.email,
        ]);
        const ids = new Set(projects.map((p) => p.id));
        const all = await domain.listActivities();
        return json(res, 200, { activities: all.filter((a) => ids.has(a.projectId)) });
      }
      return json(res, 200, { activities: await domain.listActivities() });
    }

    if (pathname === "/api/activities" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      try {
        const activity = await domain.createActivity(await readBody(req), auth.user);
        return json(res, 201, { activity });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/activities/") && req.method === "PATCH") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      try {
        const id = pathname.slice("/api/activities/".length);
        const existing = await sql("select * from activities where id = $1 limit 1", [id]);
        if (!existing[0]) return json(res, 404, { error: "not_found" });
        const proj = await sql("select * from projects where id = $1 limit 1", [existing[0].project_id]);
        if (!proj[0] || !canSeeProject(auth.user, proj[0])) return json(res, 404, { error: "not_found" });
        const activity = await domain.patchActivity(id, await readBody(req));
        return json(res, 200, { activity });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname === "/api/attachments" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const body = await readBody(req);
      try {
        const attachment = await domain.saveAttachment({
          ownerType: String(body.ownerType || "").slice(0, 40),
          ownerId: String(body.ownerId || "").slice(0, 64),
          kind: String(body.kind || "file").slice(0, 40),
          filename: body.filename,
          mimeType: body.mimeType,
          contentBase64: body.contentBase64,
          userEmail: auth.user.email,
        });
        return json(res, 201, { attachment });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/attachments/") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const file = await domain.getAttachment(pathname.slice("/api/attachments/".length));
      if (!file) return json(res, 404, { error: "not_found" });
      res.writeHead(200, {
        "Content-Type": file.mime_type,
        "Content-Length": file.content.length,
        "Content-Disposition": `inline; filename="${String(file.filename).replace(/"/g, "")}"`,
        "Cache-Control": "private, max-age=60",
        ...securityHeaders(),
      });
      return res.end(file.content);
    }

    if (pathname === "/api/engnext/dashboard" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      let projectId = auth.user.linked_project_id;
      if (isStaff(auth.user)) {
        projectId = url.searchParams.get("projectId") || projectId;
      }
      if (!projectId) return json(res, 400, { error: "project_required" });
      const rows = await sql("select * from projects where id = $1 limit 1", [projectId]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      const project = mapProject(rows[0], auth.user);
      const months = await domain.listEnergyMonths(projectId);
      const activities = await domain.listActivities({ projectId });
      const openActions = activities.filter((a) => a.status === "open");
      return json(res, 200, {
        project,
        months,
        filledCompetences: months.map((m) => m.competence),
        openActions,
      });
    }

    if (pathname === "/api/support/tickets" && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const projectId = await resolveScopedProjectId(auth, url.searchParams.get("projectId"));
      if (!projectId) return json(res, 400, { error: "project_required" });
      const rows = await sql("select * from projects where id = $1 limit 1", [projectId]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { tickets: await domain.listSupportTickets(projectId) });
    }

    if (pathname === "/api/support/tickets" && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const body = await readBody(req);
      const projectId = await resolveScopedProjectId(
        auth,
        body.projectId || url.searchParams.get("projectId")
      );
      if (!projectId) return json(res, 400, { error: "project_required" });
      const rows = await sql("select * from projects where id = $1 limit 1", [projectId]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      try {
        const ticket = await domain.createSupportTicket(projectId, body, auth.user.email);
        return json(res, 201, { ticket });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/support/tickets/") && req.method === "PATCH") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/support/tickets/".length);
      const existing = await sql("select * from support_tickets where id = $1 limit 1", [id]);
      if (!existing[0]) return json(res, 404, { error: "not_found" });
      const proj = await sql("select * from projects where id = $1 limit 1", [existing[0].project_id]);
      if (!proj[0] || !canSeeProject(auth.user, proj[0])) return json(res, 404, { error: "not_found" });
      try {
        const ticket = await domain.patchSupportTicket(id, await readBody(req));
        return json(res, 200, { ticket });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/invoices") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/invoices".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { invoices: await domain.listClientInvoices(id) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/invoices") && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/projects/".length, -"/invoices".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      try {
        const invoice = await domain.createClientInvoice(id, await readBody(req), auth.user.email);
        return json(res, 201, { invoice });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/settlements") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/projects/".length, -"/settlements".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      return json(res, 200, { settlements: await domain.listEnergySettlements(id) });
    }

    if (pathname.startsWith("/api/projects/") && pathname.endsWith("/settlements") && req.method === "POST") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      if (isClientRole(auth.user)) return json(res, 403, { error: "forbidden" });
      const id = pathname.slice("/api/projects/".length, -"/settlements".length);
      const rows = await sql("select * from projects where id = $1 limit 1", [id]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      try {
        const settlement = await domain.upsertEnergySettlement(
          mapProject(rows[0], auth.user),
          await readBody(req),
          auth.user.email
        );
        return json(res, 201, { settlement });
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
    }

    if (pathname.startsWith("/api/settlements/") && pathname.endsWith("/report") && req.method === "GET") {
      const auth = await requireUser(req);
      if (!auth) return json(res, 401, { error: "unauthorized" });
      const id = pathname.slice("/api/settlements/".length, -"/report".length);
      const settlement = await domain.getEnergySettlement(id);
      if (!settlement) return json(res, 404, { error: "not_found" });
      const rows = await sql("select * from projects where id = $1 limit 1", [settlement.projectId]);
      if (!rows[0] || !canSeeProject(auth.user, rows[0])) return json(res, 404, { error: "not_found" });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, max-age=30",
        ...securityHeaders(),
      });
      return res.end(settlement.reportHtml || "<p>Relatório indisponível</p>");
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
