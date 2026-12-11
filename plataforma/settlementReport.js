/** Engnext RELATÓRIO DE ECONOMIAS — layout aligned to Prime Protection (jul/26). */

function num(value) {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function money(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function pct(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return `${Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function qty(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Default ACR expense lines from Engnext report template. */
export const DEFAULT_ACR_LINES = [
  { key: "demanda_ponta", label: "Demanda Ponta", unit: "R$ /kW", group: "demanda" },
  { key: "demanda_ponta_ultrapassagem", label: "Demanda Ponta Ultrapassagem", unit: "R$ /kW", group: "demanda" },
  { key: "demanda_ponta_sobra", label: "Demanda Ponta Sobra", unit: "R$ /kW", group: "demanda" },
  { key: "demanda_fora", label: "Demanda Fora Ponta", unit: "R$ /kW", group: "demanda" },
  { key: "demanda_fora_ultrapassagem", label: "Demanda F. Ponta Ultrapassagem", unit: "R$ /kW", group: "demanda" },
  { key: "demanda_fora_sobra", label: "Demanda Fora Sobra", unit: "R$ /kW", group: "demanda" },
  { key: "tusd_ponta", label: "TUSD Encargos Ponta", unit: "R$/MWh", group: "tusd" },
  { key: "tusd_fora", label: "TUSD Encargos Fora Ponta", unit: "R$/MWh", group: "tusd" },
  { key: "consumo_ponta", label: "Consumo Ponta", unit: "R$/MWh", group: "energia" },
  { key: "consumo_fora", label: "Consumo Fora Ponta", unit: "R$/MWh", group: "energia" },
  { key: "bandeira_ponta", label: "Adic. Bandeira Tarifária Ponta", unit: "R$/MWh", group: "energia" },
  { key: "bandeira_fora", label: "Adic. Bandeira Tarifária Fora Ponta", unit: "R$/MWh", group: "energia" },
  { key: "reativos_ponta", label: "Reativos Ponta", unit: "R$/MWh", group: "outros" },
  { key: "reativos_fora", label: "Reativos Fora Ponta", unit: "R$/MWh", group: "outros" },
  { key: "reativos_demanda", label: "Reativos Demanda", unit: "R$/MWh", group: "outros" },
  { key: "cip", label: "CIP", unit: "R$", group: "outros" },
];

function lineTotal(line) {
  const amount = num(line.amount) ?? 0;
  const rate = num(line.rateWithTax) ?? num(line.rateWithoutTax) ?? 0;
  if (line.key === "cip") return num(line.total) ?? amount;
  const explicit = num(line.total);
  if (explicit != null && line.total !== "" && line.total != null) return explicit;
  return amount * rate;
}

function classifyProductService(line) {
  return line.group === "energia" ? "produto" : "servico";
}

/**
 * Compute ANTES (ACR) vs DEPOIS (ACL + wire) + Engnext fee.
 * acrLines: [{ key, label, amount, rateWithoutTax, rateWithTax, unit, total, group }]
 */
export function computeSettlement(input = {}) {
  const lines = Array.isArray(input.acrLines) ? input.acrLines : [];
  let gastoEnergiaAntes = 0;
  let gastoDistribAntes = 0;
  const normalized = lines.map((line) => {
    const total = lineTotal(line);
    const bucket = classifyProductService(line);
    if (bucket === "produto") gastoEnergiaAntes += total;
    else gastoDistribAntes += total;
    return {
      ...line,
      amount: num(line.amount),
      rateWithoutTax: num(line.rateWithoutTax),
      rateWithTax: num(line.rateWithTax),
      total,
    };
  });

  // Allow overriding ACR totals when lines are empty / partial.
  if (num(input.captiveEnergyTotal) != null) gastoEnergiaAntes = num(input.captiveEnergyTotal);
  if (num(input.captiveDistributorTotal) != null) gastoDistribAntes = num(input.captiveDistributorTotal);

  const faturaAntes = gastoEnergiaAntes + gastoDistribAntes;
  const energyInvoiceAmount = num(input.energyInvoiceAmount) ?? 0;
  const distributorInvoiceAmount = num(input.distributorInvoiceAmount) ?? 0;
  const encargos = num(input.energyCharges) ?? 0;
  const faturaDepois = encargos + energyInvoiceAmount + distributorInvoiceAmount;
  const economiaMensal = faturaAntes - faturaDepois;
  const economiaMensalPct = faturaAntes > 0 ? (economiaMensal / faturaAntes) * 100 : null;
  const feeFixed = num(input.engnextFeeFixed) ?? 0;
  const feeVarPct = num(input.engnextFeePercent) ?? 20;
  const feeVariable =
    num(input.engnextFee) != null
      ? num(input.engnextFee)
      : Math.max(0, economiaMensal) * (feeVarPct / 100);
  const feeTotal = feeFixed + feeVariable;
  const economiaLiquida = economiaMensal - feeTotal;
  const economiaLiquidaPct = faturaAntes > 0 ? (economiaLiquida / faturaAntes) * 100 : null;

  return {
    acrLines: normalized,
    gastoEnergiaAntes,
    gastoDistribAntes,
    faturaAntes,
    energyCharges: encargos,
    energyInvoiceAmount,
    distributorInvoiceAmount,
    faturaDepois,
    economiaMensal,
    economiaMensalPct,
    engnextFeeFixed: feeFixed,
    engnextFeePercent: feeVarPct,
    engnextFee: feeVariable,
    engnextFeeTotal: feeTotal,
    economiaLiquida,
    economiaLiquidaPct,
    // aliases used by energy_monthly mirror
    energyKwh: num(input.energyKwh),
    grossSavings: economiaMensal,
    netSavings: economiaLiquida,
    savingsPercent: economiaLiquidaPct,
    captiveTotal: faturaAntes,
    freeMarketTotal: faturaDepois + feeTotal,
    freeMarketSubtotal: faturaDepois,
  };
}

function formatCompetenceLabel(competence) {
  const m = String(competence || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return competence || "—";
  const months = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
  return `${months[Number(m[2]) - 1]}/${m[1].slice(2)}`;
}

export function renderSettlementReportHtml({ project = {}, competence = "", input = {}, calc = null } = {}) {
  const c = calc || computeSettlement(input);
  const uc = input.consumerUnit || project.leadData?.energy?.consumerUnit || project.cnpj || "—";
  const period = formatCompetenceLabel(competence);
  const lines =
    c.acrLines?.length
      ? c.acrLines
      : DEFAULT_ACR_LINES.map((d) => ({ ...d, amount: null, rateWithoutTax: null, rateWithTax: null, total: null }));

  const rowsHtml = lines
    .map((line) => {
      const total = line.total;
      const showDash = total == null || total === 0;
      return `<tr>
        <td>${escapeHtml(line.label)}</td>
        <td class="num">${line.amount != null ? qty(line.amount) : "—"}</td>
        <td class="num">${line.rateWithoutTax != null ? money(line.rateWithoutTax) : "—"}</td>
        <td class="num">${line.rateWithTax != null ? money(line.rateWithTax) : "—"}</td>
        <td>${escapeHtml(line.unit || "")}</td>
        <td class="num">${showDash && !(line.key === "cip" && total) ? (total ? money(total) : "—") : money(total)}</td>
      </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<title>Relatório de Economias · ${escapeHtml(period)}</title>
<style>
  :root {
    --green:#018914; --green-bright:#2ecc4a; --green-50:#eef8ef; --ink:#0d1411;
    --muted:#5c6862; --line:#d7ddd9; --soft:#f3f6f4;
  }
  * { box-sizing: border-box; }
  body { margin:0; font-family: Inter, Arial, sans-serif; color:var(--ink); background:#fff; font-size:11px; }
  .sheet { max-width: 900px; margin:0 auto; padding:18px 16px 28px; }
  .top { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:10px; }
  .top img { height:36px; width:auto; }
  .top h1 { margin:0; font-size:18px; letter-spacing:.04em; text-align:center; flex:1; }
  .period { font-weight:700; font-size:14px; }
  .uc { background:#cfeed4; border:1px solid #9ad4a4; padding:6px 10px; font-weight:700; margin-bottom:10px; }
  .bar { background:#111; color:#fff; font-weight:700; padding:7px 10px; letter-spacing:.03em; margin:12px 0 6px; }
  .bar.after { background:#018914; }
  .hint { color:var(--muted); margin:0 0 6px; font-size:10px; }
  table { width:100%; border-collapse:collapse; }
  th, td { border:1px solid var(--line); padding:4px 6px; vertical-align:middle; }
  th { background:var(--soft); text-align:left; font-size:10px; }
  td.num, th.num { text-align:right; white-space:nowrap; }
  .tot { background:#e8ece9; font-weight:700; }
  .save { background:#dff5e3; font-weight:700; }
  .net { background:#2ecc4a; color:#063; font-weight:800; }
  .summary td { font-size:11px; }
  .foot { margin-top:14px; color:var(--muted); display:flex; justify-content:space-between; font-size:10px; }
  @media print { .sheet { padding:0; } }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <img src="/brand/engnext-logo.png" alt="Engnext" />
      <h1>RELATÓRIO DE ECONOMIAS</h1>
      <div class="period">${escapeHtml(period)}</div>
    </div>
    <div class="uc">UNIDADE CONSUMIDORA: ${escapeHtml(String(uc))}</div>

    <div class="bar">ANTES DA ENGNEXT</div>
    <p class="hint">TARIFAS DA DISTRIBUIDORA · simulação mercado cativo (TE + TUSD/CUSD)</p>
    <table>
      <thead>
        <tr>
          <th>DESPESA MENSAL ACR</th>
          <th class="num">Montante</th>
          <th class="num">Tarifa SEM IMPOSTO</th>
          <th class="num">Tarifa COM IMPOSTO</th>
          <th>unidade</th>
          <th class="num">Total</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr class="tot"><td colspan="5">GASTO TOTAL COM ENERGIA (PRODUTO)</td><td class="num">${money(c.gastoEnergiaAntes)}</td></tr>
        <tr class="tot"><td colspan="5">GASTO COM DISTRIBUIDORA (SERVIÇO)</td><td class="num">${money(c.gastoDistribAntes)}</td></tr>
        <tr class="tot"><td colspan="5">FATURA TOTAL (PRODUTO + SERVIÇO)</td><td class="num">${money(c.faturaAntes)}</td></tr>
      </tbody>
    </table>

    <div class="bar after">DEPOIS DA ENGNEXT</div>
    <table class="summary">
      <tbody>
        <tr><td>ENCARGOS ENERGÉTICOS</td><td class="num">${money(c.energyCharges)}</td></tr>
        <tr><td>GASTO TOTAL COM ENERGIA (PRODUTO) — NF FORNECEDOR DE ENERGIA ${
          input.energyInvoiceNumber ? `(${escapeHtml(input.energyInvoiceNumber)})` : ""
        }</td><td class="num">${money(c.energyInvoiceAmount)}</td></tr>
        <tr><td>GASTO COM DISTRIBUIDORA (SERVIÇO) ${
          input.distributorInvoiceNumber ? `(${escapeHtml(input.distributorInvoiceNumber)})` : ""
        }</td><td class="num">${money(c.distributorInvoiceAmount)}</td></tr>
        <tr class="tot"><td>FATURA TOTAL (PRODUTO + SERVIÇO)</td><td class="num">${money(c.faturaDepois)}</td></tr>
        <tr class="save"><td>ECONOMIA MENSAL (R$)</td><td class="num">${money(c.economiaMensal)}</td></tr>
        <tr class="save"><td>ECONOMIA MENSAL (%)</td><td class="num">${pct(c.economiaMensalPct)}</td></tr>
        <tr><td>REMUNERAÇÃO ENGNEXT — FIXO</td><td class="num">${money(c.engnextFeeFixed)}</td></tr>
        <tr><td>REMUNERAÇÃO ENGNEXT — VARIÁVEL (${qty(c.engnextFeePercent)}%)</td><td class="num">${money(c.engnextFee)}</td></tr>
        <tr class="tot"><td>REMUNERAÇÃO ENGNEXT — TOTAL</td><td class="num">${money(c.engnextFeeTotal)}</td></tr>
        <tr class="net"><td>ECONOMIA LÍQUIDA MENSAL (R$)</td><td class="num">${money(c.economiaLiquida)}</td></tr>
        <tr class="net"><td>ECONOMIA LÍQUIDA MENSAL (%)</td><td class="num">${pct(c.economiaLiquidaPct)}</td></tr>
      </tbody>
    </table>

    <div class="foot">
      <span>Powered by: Grupo Vicentini</span>
      <span>${escapeHtml(project.company || "")}</span>
    </div>
  </div>
</body>
</html>`;
}
