/** Client Engnext portal helpers (calendar status + chart series). */

export const CLIENT_YEARS = [2026, 2027, 2028, 2029, 2030];

export const MONTH_LABELS_PT = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

export const MONTH_SHORT_PT = [
  "Jan",
  "Fev",
  "Mar",
  "Abr",
  "Mai",
  "Jun",
  "Jul",
  "Ago",
  "Set",
  "Out",
  "Nov",
  "Dez",
];

/** Current year/month in America/Sao_Paulo. */
export function currentYearMonth(now = new Date(), timeZone = "America/Sao_Paulo") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const map = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    competence: `${map.year}-${map.month}`,
  };
}

export function competenceKey(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Month nav status for client sidebar.
 * - future: not yet available (faded)
 * - pending: month arrived, Engnext has not filled data (yellow)
 * - filled: energy_monthly exists (green)
 */
export function monthNavStatus(year, month, { filledSet, now = new Date(), timeZone = "America/Sao_Paulo" } = {}) {
  const current = currentYearMonth(now, timeZone);
  const key = competenceKey(year, month);
  const arrived =
    year < current.year || (year === current.year && month <= current.month);
  if (!arrived) return { status: "future", key, available: false };
  const filled = filledSet instanceof Set ? filledSet.has(key) : Boolean(filledSet?.[key]);
  if (filled) return { status: "filled", key, available: true };
  return { status: "pending", key, available: true };
}

export function yearNavStatus(year, { now = new Date(), timeZone = "America/Sao_Paulo" } = {}) {
  const current = currentYearMonth(now, timeZone);
  return {
    available: year <= current.year,
    status: year <= current.year ? "active" : "future",
  };
}

/** Total bill for a competence row. */
export function totalBill(month) {
  return (
    Number(month?.energyCost || 0) +
    Number(month?.gridCost || 0) +
    Number(month?.engnextCost || 0)
  );
}

/** Average R$/kWh; null when consumption missing/zero. */
export function avgKwhCost(month) {
  const kwh = Number(month?.consumptionKwh || 0);
  if (!kwh) return null;
  return totalBill(month) / kwh;
}

/**
 * Chronological series for dashboard charts (oldest → newest).
 * months: energy_monthly mapped rows.
 */
export function buildChartSeries(months = []) {
  const sorted = [...months].sort((a, b) => String(a.competence).localeCompare(String(b.competence)));
  return sorted.map((m) => ({
    competence: m.competence,
    label: formatCompetenceShort(m.competence),
    total: totalBill(m),
    consumptionKwh: Number(m.consumptionKwh || 0),
    avgKwh: avgKwhCost(m),
  }));
}

export function formatCompetenceShort(competence) {
  const m = String(competence || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return competence || "—";
  const month = Number(m[2]);
  return `${MONTH_SHORT_PT[month - 1] || m[2]}/${m[1].slice(2)}`;
}
