/** Server-side admin dashboard metrics. Definitions are documented in docs/plataforma-grupo-vicentini.md. */

const TIME_ZONE = "America/Sao_Paulo";

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function competenceNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  return `${year}-${month}`;
}

export function parseCompetence(value, fallback = competenceNow()) {
  const raw = String(value || "").trim();
  return /^\d{4}-\d{2}$/.test(raw) ? raw : fallback;
}

function shiftCompetence(competence, deltaMonths) {
  const [year, month] = competence.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function lastCompetences(endCompetence, count = 12) {
  const end = parseCompetence(endCompetence);
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) out.push(shiftCompetence(end, -i));
  return out;
}

/** Last millisecond of the competence month in America/Sao_Paulo (approx via UTC-3 offset). */
export function competenceEndMs(competence) {
  const [year, month] = competence.split("-").map(Number);
  // Sao Paulo is UTC-3 year-round (no DST since 2019).
  return Date.UTC(year, month, 1, 3, 0, 0, 0) - 1;
}

function isDraft(project) {
  return Boolean(project?.isDraft);
}

function isInactive(project) {
  return project?.stage === "closed_lost";
}

function isWon(project) {
  return project?.stage === "closed_won" && !isDraft(project);
}

function isLost(project) {
  return isInactive(project) && !isDraft(project);
}

function isActiveRecord(project) {
  return !isInactive(project);
}

function isOpenLead(project) {
  return project?.stage !== "closed_won" && project?.stage !== "closed_lost";
}

function invoiceInPeriod(invoice, competence) {
  if (!invoice || invoice.status === "canceled") return false;
  if (invoice.competence && /^\d{4}-\d{2}$/.test(invoice.competence)) {
    return invoice.competence === competence;
  }
  return String(invoice.issuedAt || "").startsWith(competence);
}

function issuedInvoices(invoices) {
  return (invoices || []).filter((inv) => inv && inv.status !== "canceled");
}

/** Contracted commercial amount already stored on the lead. No invented values. */
export function contractedAmount(project) {
  const data = project?.leadData || {};
  if (project?.serviceType === "financial_setup") return num(data.financialSetup?.setupFee) || 0;
  if (project?.serviceType === "energy") {
    return num(data.energy?.billAmount) || num(data.energy?.monthlyFee) || 0;
  }
  if (project?.serviceType === "tax") return num(data.tax?.estimatedAmount) || 0;
  return 0;
}

/**
 * Percentage rate already recorded for a client.
 * Setup: cash-in Pix/boleto %. Energy: settlement savings % for the month, else contracted savings %.
 * Tax has no percentage field.
 */
export function clientOrderRatePercent(project, settlements, competence) {
  if (project?.serviceType === "financial_setup") {
    return num(project.leadData?.financialSetup?.cashInPixBoletoPercent);
  }
  if (project?.serviceType === "energy") {
    const settlement = (settlements || []).find(
      (row) => row.projectId === project.id && row.competence === competence
    );
    const fromSettlement = num(settlement?.savingsPercent);
    if (fromSettlement != null) return fromSettlement;
    return num(project.leadData?.energy?.contractedSavingsPercent);
  }
  return null;
}

function average(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * @param {{ projects: object[], invoices: object[], settlements: object[], competence?: string }} input
 */
export function computeAdminDashboard(input = {}) {
  const competence = parseCompetence(input.competence);
  const projects = Array.isArray(input.projects) ? input.projects : [];
  const invoices = issuedInvoices(input.invoices);
  const settlements = Array.isArray(input.settlements) ? input.settlements : [];
  const byId = new Map(projects.map((p) => [p.id, p]));

  const activeClients = projects.filter(isActiveRecord);
  const billedInPeriod = invoices.filter((inv) => invoiceInPeriod(inv, competence));
  const billedActive = billedInPeriod.filter((inv) => {
    const project = byId.get(inv.projectId);
    return project && isActiveRecord(project) && !isDraft(project);
  });

  const taxaM = billedActive.reduce((sum, inv) => sum + (num(inv.amount) || 0), 0);
  const billedClientIds = [...new Set(billedActive.map((inv) => inv.projectId))];
  const ticketMedio = billedClientIds.length ? taxaM / billedClientIds.length : null;

  const rateSamples = [];
  for (const projectId of billedClientIds) {
    const project = byId.get(projectId);
    if (!project) continue;
    const rate = clientOrderRatePercent(project, settlements, competence);
    if (rate != null) rateSamples.push(rate);
  }
  const taxaPercentMedia = average(rateSamples);

  let totalCustodiado = 0;
  for (const project of activeClients) {
    if (isDraft(project)) continue;
    const billed = invoices
      .filter((inv) => inv.projectId === project.id)
      .reduce((sum, inv) => sum + (num(inv.amount) || 0), 0);
    totalCustodiado += billed > 0 ? billed : contractedAmount(project);
  }

  const months = lastCompetences(competence, 12).map((month) => {
    const endMs = competenceEndMs(month);
    const count = activeClients.filter((project) => Number(project.createdAt) <= endMs).length;
    return { competence: month, activeClients: count };
  });

  const won = projects.filter(isWon).length;
  const lost = projects.filter(isLost).length;
  const conversionRate = won + lost > 0 ? (won / (won + lost)) * 100 : null;

  return {
    competence,
    scopeNote: "metrics_from_scoped_projects",
    analyses: {
      totalClients: activeClients.length,
      totalLeads: projects.filter(isOpenLead).length,
    },
    indicators: {
      totalCustodiado,
      taxaM,
      taxaPercentMedia,
      ticketMedio,
      billedClientCount: billedClientIds.length,
      rateSampleCount: rateSamples.length,
    },
    activeClients: {
      current: activeClients.length,
      monthly: months,
    },
    issuedOrders: {
      count: billedActive.length,
      competence,
    },
    conversion: {
      won,
      lost,
      rate: conversionRate,
    },
    demoRequests: [],
  };
}
