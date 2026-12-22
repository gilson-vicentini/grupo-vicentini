#!/usr/bin/env node
/** Local smoke checks for lead drafts, pendencies, partners, Engnext isolation. */
import assert from "node:assert/strict";
import { computePendencies, canAdvanceToProposal } from "../pendencies.js";
import { normalizeLeadSheet, resolveEffectiveFinancialSetup } from "../leadSheet.js";
import { renderFinancialProposalHtml } from "../proposalHtml.js";
import { isAdminGeral, isClientRole, brandKeyFor, normalizeRole, roleLabel } from "../roles.js";
import { validateAttachmentMeta } from "../attachments.js";
import {
  monthNavStatus,
  yearNavStatus,
  buildChartSeries,
  totalBill,
  avgKwhCost,
} from "../clientPortal.js";
import { computeSettlement, renderSettlementReportHtml } from "../settlementReport.js";
import { computeAdminDashboard, contractedAmount, clientOrderRatePercent } from "../dashboardMetrics.js";

const incomplete = {
  company: "X",
  serviceType: "financial_setup",
  leadData: { company: { legalName: "X" }, contact: null, legalRep: null },
};
assert.equal(canAdvanceToProposal(incomplete), false);
assert.ok(computePendencies(incomplete).includes("CNPJ"));

const sheet = normalizeLeadSheet(
  {
    companyDetails: {
      legalName: "Beta SA",
      cnpj: "04.252.011/0001-10",
      address: { city: "SP", state: "SP" },
    },
    contact: { name: "Ana", email: "a@b.com" },
    legalRep: { name: "Bruno" },
    financialSetup: { setupFee: 6000 },
  },
  "financial_setup"
);
assert.ok(sheet.companyName);
const complete = {
  company: sheet.companyName,
  cnpj: sheet.cnpj,
  serviceType: "financial_setup",
  leadData: sheet.leadData,
};
assert.equal(canAdvanceToProposal(complete), true);

const html = renderFinancialProposalHtml({
  company: sheet.companyName,
  cnpj: sheet.cnpj,
  serviceType: "financial_setup",
  leadData: sheet.leadData,
});
assert.match(html, /PROPOSTA COMERCIAL/);
assert.match(html, /Cash In/);

validateAttachmentMeta({
  filename: "deck.pdf",
  mimeType: "application/pdf",
  byteSize: 1024,
});
let threw = false;
try {
  validateAttachmentMeta({
    filename: "x.exe",
    mimeType: "application/octet-stream",
    byteSize: 10,
  });
} catch {
  threw = true;
}
assert.equal(threw, true);

const filled = new Set(["2026-01", "2026-02"]);
const jan = monthNavStatus(2026, 1, {
  filledSet: filled,
  now: new Date("2026-03-15T15:00:00Z"),
});
assert.equal(jan.status, "filled");
const mar = monthNavStatus(2026, 3, {
  filledSet: filled,
  now: new Date("2026-03-15T15:00:00Z"),
});
assert.equal(mar.status, "pending");
const apr = monthNavStatus(2026, 4, {
  filledSet: filled,
  now: new Date("2026-03-15T15:00:00Z"),
});
assert.equal(apr.status, "future");
assert.equal(apr.available, false);
assert.equal(yearNavStatus(2027, { now: new Date("2026-12-11T15:00:00Z") }).available, false);
assert.equal(yearNavStatus(2026, { now: new Date("2026-12-11T15:00:00Z") }).available, true);

const series = buildChartSeries([
  {
    competence: "2026-02",
    energyCost: 100,
    gridCost: 50,
    engnextCost: 25,
    consumptionKwh: 175,
  },
  {
    competence: "2026-01",
    energyCost: 80,
    gridCost: 40,
    engnextCost: 20,
    consumptionKwh: 140,
  },
]);
assert.equal(series[0].competence, "2026-01");
assert.equal(series[0].total, 140);
assert.equal(series[1].total, 175);
assert.equal(totalBill({ energyCost: 80, gridCost: 40, engnextCost: 20 }), 140);
assert.ok(Math.abs(avgKwhCost({ energyCost: 100, gridCost: 0, engnextCost: 0, consumptionKwh: 50 }) - 2) < 1e-9);

const settlement = computeSettlement({
  energyInvoiceAmount: 23195.1,
  distributorInvoiceAmount: 25178.38,
  engnextFeePercent: 20,
  captiveEnergyTotal: 32768.8,
  captiveDistributorTotal: 30400.98,
  acrLines: [],
});
assert.ok(Math.abs(settlement.faturaAntes - 63169.78) < 0.02);
assert.ok(Math.abs(settlement.economiaMensal - 14796.3) < 0.02);
assert.ok(Math.abs(settlement.economiaLiquida - 11837.04) < 0.05);
const report = renderSettlementReportHtml({
  project: { company: "Prime Protection" },
  competence: "2026-07",
  input: { consumerUnit: "200774036", energyInvoiceNumber: "NF-E", distributorInvoiceNumber: "NF-D" },
  calc: settlement,
});
assert.match(report, /RELATÓRIO DE ECONOMIAS/);
assert.match(report, /ANTES DA ENGNEXT/);
assert.match(report, /DEPOIS DA ENGNEXT/);

assert.equal(normalizeRole("admin"), "admin_geral");
assert.equal(roleLabel("admin_geral"), "Admin Geral");
assert.equal(roleLabel("engnext_adm"), "Engnext Administrativo");
assert.equal(roleLabel("athos_adm"), "Athospay Administrativo");
assert.equal(roleLabel("pna_adm"), "PN&A Administrativo");
assert.equal(roleLabel("vicentini_adm"), "Vicentini Administrativo");
assert.equal(isAdminGeral({ role: "admin" }), true);
assert.equal(isAdminGeral({ role: "engnext_adm" }), false);
assert.equal(isAdminGeral({ role: "athos_adm" }), false);
assert.equal(isClientRole({ role: "client_athos" }), true);
assert.equal(brandKeyFor({ role: "engnext_adm" }), "engnext");
assert.equal(brandKeyFor({ role: "athos_adm" }), "athos");
assert.equal(brandKeyFor({ role: "client_athos" }), "athos");

const adjSheet = normalizeLeadSheet(
  {
    companyDetails: {
      legalName: "Athos Cliente LTDA",
      cnpj: "04.252.011/0001-10",
      address: { city: "SP", state: "SP" },
    },
    contact: { name: "Ana", email: "a@b.com" },
    legalRep: { name: "Bruno" },
    financialAdjustments: { setupFee: 4500, cashInPixBoletoPercent: 1.5 },
  },
  "financial_setup"
);
assert.equal(adjSheet.leadData.financialAdjustments.setupFee, 4500);
assert.equal(adjSheet.leadData.financialSetup.setupFee, 4500);
assert.equal(adjSheet.leadData.financialSetup.cashInPixBoletoPercent, 1.5);

const effective = resolveEffectiveFinancialSetup(
  { setupFee: 6000, cashInPixBoletoPercent: 1.98 },
  { setupFee: 5000 },
  {}
);
assert.equal(effective.setupFee, 5000);
assert.equal(effective.cashInPixBoletoPercent, 1.98);
const proposalAdj = renderFinancialProposalHtml({
  company: "Athos Cliente LTDA",
  cnpj: "04.252.011/0001-10",
  serviceType: "financial_setup",
  leadData: { ...adjSheet.leadData, financialSetup: effective },
});
assert.match(proposalAdj, /5\.000|5000/);

const dashNow = Date.parse("2026-12-15T12:00:00-03:00");
const dashProjects = [
  {
    id: "c1",
    serviceType: "financial_setup",
    stage: "closed_won",
    isDraft: false,
    createdAt: dashNow,
    leadData: { financialSetup: { setupFee: 6000, cashInPixBoletoPercent: 1.5 } },
  },
  {
    id: "c2",
    serviceType: "energy",
    stage: "qualification",
    isDraft: false,
    createdAt: Date.parse("2026-11-02T12:00:00-03:00"),
    leadData: { energy: { billAmount: 2000, contractedSavingsPercent: 15 } },
  },
  {
    id: "c3",
    serviceType: "tax",
    stage: "closed_lost",
    isDraft: false,
    createdAt: Date.parse("2026-10-01T12:00:00-03:00"),
    leadData: { tax: { estimatedAmount: 900 } },
  },
  {
    id: "c4",
    serviceType: "financial_setup",
    stage: "prospecting",
    isDraft: true,
    createdAt: dashNow,
    leadData: { financialSetup: { setupFee: 9999, cashInPixBoletoPercent: 9 } },
  },
];
const dash = computeAdminDashboard({
  competence: "2026-12",
  projects: dashProjects,
  invoices: [
    { projectId: "c1", amount: 1000, competence: "2026-12", issuedAt: "2026-12-10", status: "issued" },
    { projectId: "c1", amount: 500, competence: "2026-11", issuedAt: "2026-11-10", status: "issued" },
    { projectId: "c3", amount: 800, competence: "2026-12", issuedAt: "2026-12-11", status: "issued" },
    { projectId: "c2", amount: 300, competence: "2026-12", issuedAt: "2026-12-12", status: "canceled" },
  ],
  settlements: [{ projectId: "c2", competence: "2026-12", savingsPercent: 18 }],
});
assert.equal(dash.analyses.totalClients, 3);
assert.equal(dash.analyses.totalLeads, 2);
assert.equal(dash.indicators.taxaM, 1000);
assert.equal(dash.indicators.ticketMedio, 1000);
assert.equal(dash.indicators.taxaPercentMedia, 1.5);
assert.equal(dash.issuedOrders.count, 1);
assert.equal(dash.conversion.won, 1);
assert.equal(dash.conversion.lost, 1);
assert.equal(dash.conversion.rate, 50);
assert.equal(dash.indicators.totalCustodiado, 1500 + 2000);
assert.equal(dash.activeClients.monthly.at(-1).activeClients, 3);
assert.equal(dash.demoRequests.length, 0);
assert.equal(contractedAmount(dashProjects[1]), 2000);
assert.equal(clientOrderRatePercent(dashProjects[1], [{ projectId: "c2", competence: "2026-12", savingsPercent: 18 }], "2026-12"), 18);

console.log("smoke ok");
