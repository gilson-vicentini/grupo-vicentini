/** Compute lead completion gaps (Portuguese labels for UI). */

function hasText(value) {
  return Boolean(String(value ?? "").trim());
}

/**
 * @param {object} project mapped or row-like { company, cnpj, serviceType|pipeline, leadData|lead_data, title }
 * @returns {string[]} pending field labels
 */
export function computePendencies(project = {}) {
  const serviceType = project.serviceType || project.pipeline || "";
  let leadData = project.leadData || project.lead_data || {};
  if (typeof leadData === "string") {
    try {
      leadData = JSON.parse(leadData);
    } catch {
      leadData = {};
    }
  }
  const company = leadData.company || {};
  const contact = leadData.contact || {};
  const legalRep = leadData.legalRep || {};
  const pending = [];

  if (!hasText(company.legalName) && !hasText(project.company)) {
    pending.push("Razão social");
  }
  if (!hasText(company.cnpj) && !hasText(project.cnpj)) {
    pending.push("CNPJ");
  }
  if (!hasText(contact.name)) pending.push("Contato · nome");
  if (!hasText(contact.phone) && !hasText(contact.email)) {
    pending.push("Contato · telefone ou e-mail");
  }
  if (!hasText(legalRep.name)) pending.push("Representante legal · nome");

  if (serviceType === "financial_setup") {
    const setup = leadData.financialSetup || {};
    if (setup.setupFee == null || setup.setupFee === "") pending.push("Setup Financeiro · taxa de setup");
  }
  if (serviceType === "energy") {
    const energy = leadData.energy || {};
    if (energy.contractedSavingsPercent == null && energy.monthlyConsumptionKwh == null) {
      pending.push("Energia · savings contratado ou consumo");
    }
  }
  if (serviceType === "tax") {
    const tax = leadData.tax || {};
    if (!hasText(tax.taxType)) pending.push("Tributária · tipo de tributo");
  }

  return pending;
}

export function canAdvanceToProposal(project) {
  return computePendencies(project).length === 0;
}
