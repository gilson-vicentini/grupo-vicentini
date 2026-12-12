/** Company-scoped roles and brand resolution. */

export const PARTNER_SLUGS = {
  engnext: "engnext",
  athos: "athos-confrapag",
  pna: "pna",
  vicentini: "vicentini-corporate",
};

/**
 * Company *_adm roles are "Administrativo" (scoped staff), not platform admins.
 * Only admin_geral may manage users, setup and global system menus.
 */
export const ROLE_DEFS = [
  { id: "admin_geral", label: "Admin Geral", kind: "admin_geral", brand: "vicentini", partnerSlug: null },
  { id: "engnext_adm", label: "Engnext Administrativo", kind: "company_adm", brand: "engnext", partnerSlug: PARTNER_SLUGS.engnext },
  { id: "athos_adm", label: "Athospay Administrativo", kind: "company_adm", brand: "athos", partnerSlug: PARTNER_SLUGS.athos },
  { id: "pna_adm", label: "PN&A Administrativo", kind: "company_adm", brand: "vicentini", partnerSlug: PARTNER_SLUGS.pna },
  { id: "vicentini_adm", label: "Vicentini Administrativo", kind: "company_adm", brand: "vicentini", partnerSlug: PARTNER_SLUGS.vicentini },
  { id: "client_engnext", label: "Cliente Engnext", kind: "client", brand: "engnext", partnerSlug: PARTNER_SLUGS.engnext },
  { id: "client_athos", label: "Cliente AthosPay", kind: "client", brand: "athos", partnerSlug: PARTNER_SLUGS.athos },
  { id: "client_vicentini", label: "Cliente Vicentini", kind: "client", brand: "vicentini", partnerSlug: PARTNER_SLUGS.vicentini },
  { id: "client_pna", label: "Cliente PN&A", kind: "client", brand: "vicentini", partnerSlug: PARTNER_SLUGS.pna },
];

const ROLE_MAP = Object.fromEntries(ROLE_DEFS.map((r) => [r.id, r]));

/** Normalize legacy roles to current ids. */
export function normalizeRole(role) {
  if (role === "admin") return "admin_geral";
  if (role === "partner") return "vicentini_adm";
  if (role === "client") return "client_engnext";
  return ROLE_MAP[role] ? role : "vicentini_adm";
}

export function roleDef(role) {
  return ROLE_MAP[normalizeRole(role)] || ROLE_MAP.vicentini_adm;
}

export function roleLabel(role) {
  return roleDef(role).label;
}

export function isAdminGeral(user) {
  const r = normalizeRole(user?.role);
  return r === "admin_geral";
}

export function isCompanyAdm(user) {
  return roleDef(user?.role).kind === "company_adm";
}

export function isClientRole(user) {
  return roleDef(user?.role).kind === "client";
}

export function isStaff(user) {
  return isAdminGeral(user) || isCompanyAdm(user);
}

export function brandKeyFor(user, partner = null) {
  const def = roleDef(user?.role);
  if (def.brand === "engnext" || partner?.slug === PARTNER_SLUGS.engnext) return "engnext";
  if (def.brand === "athos" || partner?.slug === PARTNER_SLUGS.athos) return "athos";
  return "vicentini";
}

export function partnerSlugForRole(role) {
  return roleDef(role).partnerSlug;
}

export function allowedRolesList() {
  return ROLE_DEFS.map((r) => r.id);
}

/** Merge partner defaults with optional client adjustments (non-empty wins). */
export function mergeFinancialDefaults(defaults = {}, adjustments = {}) {
  const out = { ...defaults };
  for (const [key, value] of Object.entries(adjustments || {})) {
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "object" && !Array.isArray(value)) {
      out[key] = mergeFinancialDefaults(out[key] || {}, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
