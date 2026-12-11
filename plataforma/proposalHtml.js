import { defaultFinancialSetup } from "./leadSheet.js";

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

/** Printable HTML faithful to Modelo de Proposta Athos Pay. */
export function renderFinancialProposalHtml(project, { version = null } = {}) {
  const company = project.leadData?.company || {};
  const contact = project.leadData?.contact || {};
  const legalRep = project.leadData?.legalRep || {};
  const setup = project.leadData?.financialSetup || defaultFinancialSetup();
  const manager = setup.manager || {};
  const addr = company.address || {};
  const cityUf = [addr.city, addr.state].filter(Boolean).join(", ");
  const trade = company.tradeName || company.legalName || project.company || "CLIENTE";
  const versionLabel = version != null ? ` · v${version}` : "";

  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"/>
<title>Proposta Comercial — ${escapeHtml(company.legalName || project.company)}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  body{font-family:"Inter",system-ui,sans-serif;color:#1a1a1a;margin:0;background:#f4f1ec}
  .page{max-width:780px;margin:0 auto;padding:36px 40px 48px;background:#fff;min-height:100vh;box-sizing:border-box}
  .eyebrow{font-size:11px;letter-spacing:.28em;text-transform:uppercase;color:#c45a00;font-weight:700;margin:0}
  h1{font-size:30px;letter-spacing:.08em;margin:10px 0 4px;font-weight:800}
  .tagline{color:#666;font-size:14px;margin:0 0 18px}
  .hero{border-left:4px solid #ff6a00;padding:10px 0 10px 14px;margin:18px 0}
  .hero strong{display:block;font-size:20px;letter-spacing:.04em}
  .box{border:1px solid #e8e0d4;padding:14px 16px;margin-top:12px;border-radius:4px}
  h2{font-size:12px;letter-spacing:.2em;text-transform:uppercase;margin:28px 0 10px;color:#c45a00}
  .muted{color:#555;font-size:13.5px;line-height:1.55;margin:0}
  table{width:100%;border-collapse:collapse;margin-top:6px;font-size:13.5px}
  th,td{border-bottom:1px solid #eee4d8;padding:10px 6px;text-align:left}
  th{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#888;font-weight:700}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
  .kpi{border:1px solid #e8e0d4;padding:14px 16px;border-radius:4px}
  .kpi .lbl{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#888}
  .kpi .val{font-size:22px;font-weight:700;margin-top:6px;color:#111}
  ul{margin:8px 0 0;padding-left:18px;color:#555;font-size:13.5px;line-height:1.55}
  .footer{margin-top:36px;padding-top:16px;border-top:1px solid #e8e0d4;font-size:12px;color:#777}
  .actions{position:sticky;top:0;background:#fff;padding:10px 0 14px;display:flex;gap:8px;justify-content:flex-end}
  .actions button,.actions a{font:inherit;border:1px solid #ddd;background:#111;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none;cursor:pointer;font-size:13px}
  .actions a.secondary{background:#fff;color:#111}
  @media print{body{background:#fff}.actions{display:none}.page{padding:0;max-width:none}}
</style></head><body><div class="page">
  <div class="actions no-print">
    <button type="button" onclick="window.print()">Baixar / Imprimir PDF</button>
    <a class="secondary" href="javascript:history.back()">Voltar</a>
  </div>
  <p class="eyebrow">Athos Pay · Soluções de pagamento</p>
  <h1>PROPOSTA COMERCIAL</h1>
  <p class="tagline">Pagamentos Empresariais | Controle Total e Proteção</p>
  <div class="hero">
    <strong>${escapeHtml(String(trade).toUpperCase())}</strong>
    <p class="muted" style="margin-top:6px">Uma estrutura empresarial para organizar recebimentos e pagamentos com clareza sobre os custos por operação.</p>
  </div>
  <div class="box">
    <div class="muted" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;margin-bottom:6px">Para</div>
    <strong>${escapeHtml(company.legalName || project.company || "—")}</strong><br/>
    <span class="muted">CNPJ ${escapeHtml(company.cnpj || project.cnpj || "—")}${cityUf ? ` · ${escapeHtml(cityUf)}` : ""}</span>
    ${contact.name ? `<br/><span class="muted">Contato: ${escapeHtml(contact.name)}${contact.email ? ` · ${escapeHtml(contact.email)}` : ""}${contact.phone ? ` · ${escapeHtml(contact.phone)}` : ""}</span>` : ""}
    ${legalRep.name ? `<br/><span class="muted">Representante legal: ${escapeHtml(legalRep.name)}</span>` : ""}
  </div>
  <h2>Escopo</h2>
  <p class="muted">Esta proposta contempla o fornecimento de conta empresarial segura para que o cliente receba seus valores e administre sua operação com total autonomia, em plataforma digital completa, emitindo boletos, fazendo pagamentos, enviando PIX e links de pagamentos.</p>
  <h2>Cash In — Recebimentos</h2>
  <p class="muted">Valores que entram na conta por recebimento ou cobrança.</p>
  <table><thead><tr><th>Serviço</th><th>Tarifa</th><th>Critério</th></tr></thead><tbody>
    <tr><td>Pix / boleto recebido</td><td>${escapeHtml(String(setup.cashInPixBoletoPercent))}%</td><td>Sobre o valor recebido</td></tr>
    <tr><td>Emissão de boleto</td><td>${escapeHtml(moneyBr(setup.cashInBoletoIssueFee))}</td><td>Por boleto emitido</td></tr>
  </tbody></table>
  <h2>Cash Out — Pagamentos</h2>
  <p class="muted">Valores cobrados por pagamentos e transferências enviados pela conta.</p>
  <table><thead><tr><th>Serviço</th><th>Tarifa</th><th>Critério</th></tr></thead><tbody>
    <tr><td>Pix enviado</td><td>${escapeHtml(moneyBr(setup.cashOutPixFee))}</td><td>Por transação de saída</td></tr>
    <tr><td>Transferência enviada</td><td>${escapeHtml(moneyBr(setup.cashOutTransferFee))}</td><td>Por transação</td></tr>
  </tbody></table>
  <div class="grid">
    <div class="kpi"><div class="lbl">Setup inicial | Pagamento único</div><div class="val">${escapeHtml(moneyBr(setup.setupFee))}</div></div>
    <div class="kpi"><div class="lbl">Conta digital | Mensalidade</div><div class="val">${escapeHtml(moneyBr(setup.digitalAccountMonthly))}</div></div>
  </div>
  <h2>Condições comerciais</h2>
  <ul>
    <li>${escapeHtml(setup.commercialNotes || "")}</li>
    <li>Setup: o pagamento do Setup é feito no ato da abertura da conta.</li>
    <li>${escapeHtml(setup.cardMachineOptionalNotes || "")}</li>
    <li>Prazo abertura conta: ${escapeHtml(String(setup.accountOpenHoursAfterKyc))}h a partir da KYC feito pelo cliente.</li>
    <li>Prazo contratual: ${escapeHtml(setup.contractTerm || "—")}</li>
    <li>Rescisão e permanência: mediante aviso prévio de ${escapeHtml(String(setup.terminationNoticeDays))} dias, sem multa ou período de fidelidade.</li>
    <li>${escapeHtml(setup.undetailedTariffsNotes || "")}</li>
  </ul>
  <h2>Gestor responsável</h2>
  <p class="muted">
    <strong>${escapeHtml(manager.name || "—")}</strong><br/>
    ${escapeHtml(manager.role || "")}<br/>
    ${escapeHtml(manager.email || "")}<br/>
    ${escapeHtml((manager.phones || []).join("  |  "))}
  </p>
  <div class="footer">
    ATHOS PAY — SOLUÇÕES DE PAGAMENTOS<br/>
    CNPJ 42.075.391/0001-53 | Unidade de expansão: 45.200.666/0001-21<br/>
    Gerado pela Plataforma Grupo Vicentini${escapeHtml(versionLabel)} · ${escapeHtml(new Date().toLocaleDateString("pt-BR"))}
  </div>
</div></body></html>`;
}
