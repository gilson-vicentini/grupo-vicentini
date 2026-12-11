#!/usr/bin/env node
/** Local smoke checks for lead drafts, pendencies, partners, Engnext isolation. */
import assert from "node:assert/strict";
import { computePendencies, canAdvanceToProposal } from "../pendencies.js";
import { normalizeLeadSheet } from "../leadSheet.js";
import { renderFinancialProposalHtml } from "../proposalHtml.js";
import { validateAttachmentMeta } from "../attachments.js";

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

console.log("smoke ok");
