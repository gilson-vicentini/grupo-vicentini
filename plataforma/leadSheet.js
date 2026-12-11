import { digitsOnly, isValidCpf, isValidCnpj, formatCnpj } from "./validators.js";

const PERSON_KEYS = ["name", "role", "phone", "email", "cpf"];

function str(value, max = 200) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

function num(value, { min = 0, max = 1_000_000_000 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function person(raw = {}, { requireCpf = false } = {}) {
  const out = {
    name: str(raw.name, 120),
    role: str(raw.role, 80),
    phone: str(raw.phone, 40),
    email: str(raw.email, 160).toLowerCase(),
    cpf: digitsOnly(raw.cpf).slice(0, 11),
  };
  if (out.cpf) {
    if (!isValidCpf(out.cpf)) {
      const err = new Error("invalid_cpf");
      err.status = 400;
      throw err;
    }
  } else if (requireCpf && (out.name || out.email || out.phone)) {
    const err = new Error("cpf_required");
    err.status = 400;
    throw err;
  }
  // Drop empty person objects
  if (!PERSON_KEYS.some((k) => out[k])) return null;
  return out;
}

function address(raw = {}) {
  return {
    street: str(raw.street, 160),
    number: str(raw.number, 30),
    complement: str(raw.complement, 80),
    district: str(raw.district, 80),
    city: str(raw.city, 80),
    state: str(raw.state, 2).toUpperCase(),
    zip: digitsOnly(raw.zip).slice(0, 8),
  };
}

function defaultFinancialSetup() {
  return {
    setupFee: 6000,
    digitalAccountMonthly: 0,
    cashInPixBoletoPercent: 1.98,
    cashInBoletoIssueFee: 1.49,
    cashOutPixFee: 0.29,
    cashOutTransferFee: 0.29,
    accountOpenHoursAfterKyc: 72,
    contractTerm: "Indeterminado",
    terminationNoticeDays: 30,
    cardMachineOptionalNotes:
      "Caso o cliente opte por máquina de cartão, as tarifas aplicáveis serão descritas em anexo.",
    undetailedTariffsNotes:
      "Liquidação de boletos, recebimento por cartão, link de pagamento e demais serviços: valores a constar da tabela comercial e do contrato.",
    commercialNotes:
      "As condições descritas são especialmente estabelecidas para o cliente em questão e podem não ser aplicáveis para outras empresas. O pagamento do Setup é feito no ato da abertura da conta.",
    manager: {
      name: "",
      role: "",
      email: "",
      phones: [],
    },
  };
}

function financialSetup(raw = {}) {
  const base = defaultFinancialSetup();
  const managerIn = raw.manager || {};
  const phones = Array.isArray(managerIn.phones)
    ? managerIn.phones.map((p) => str(p, 40)).filter(Boolean).slice(0, 4)
    : String(managerIn.phones || "")
        .split("|")
        .map((p) => str(p, 40))
        .filter(Boolean)
        .slice(0, 4);

  return {
    setupFee: num(raw.setupFee, { min: 0, max: 10_000_000 }) ?? base.setupFee,
    digitalAccountMonthly:
      num(raw.digitalAccountMonthly, { min: 0, max: 1_000_000 }) ?? base.digitalAccountMonthly,
    cashInPixBoletoPercent:
      num(raw.cashInPixBoletoPercent, { min: 0, max: 100 }) ?? base.cashInPixBoletoPercent,
    cashInBoletoIssueFee:
      num(raw.cashInBoletoIssueFee, { min: 0, max: 1000 }) ?? base.cashInBoletoIssueFee,
    cashOutPixFee: num(raw.cashOutPixFee, { min: 0, max: 1000 }) ?? base.cashOutPixFee,
    cashOutTransferFee:
      num(raw.cashOutTransferFee, { min: 0, max: 1000 }) ?? base.cashOutTransferFee,
    accountOpenHoursAfterKyc:
      num(raw.accountOpenHoursAfterKyc, { min: 1, max: 720 }) ?? base.accountOpenHoursAfterKyc,
    contractTerm: str(raw.contractTerm, 80) || base.contractTerm,
    terminationNoticeDays:
      num(raw.terminationNoticeDays, { min: 0, max: 365 }) ?? base.terminationNoticeDays,
    cardMachineOptionalNotes:
      str(raw.cardMachineOptionalNotes, 500) || base.cardMachineOptionalNotes,
    undetailedTariffsNotes:
      str(raw.undetailedTariffsNotes, 500) || base.undetailedTariffsNotes,
    commercialNotes: str(raw.commercialNotes, 800) || base.commercialNotes,
    manager: {
      name: str(managerIn.name, 120),
      role: str(managerIn.role, 80),
      email: str(managerIn.email, 160).toLowerCase(),
      phones,
    },
  };
}

/**
 * Normalize lead sheet from request body.
 * Throws Error with .status for validation failures.
 */
export function normalizeLeadSheet(body = {}, serviceType) {
  const companyIn = body.companyDetails || body.company || {};
  const cnpjRaw = companyIn.cnpj || body.cnpj || "";
  const cnpj = digitsOnly(cnpjRaw);
  if (cnpj && !isValidCnpj(cnpj)) {
    const err = new Error("invalid_cnpj");
    err.status = 400;
    throw err;
  }

  const company = {
    cnpj: cnpj ? formatCnpj(cnpj) : "",
    legalName: str(companyIn.legalName || body.company, 200),
    tradeName: str(companyIn.tradeName, 200),
    status: str(companyIn.status, 80),
    cnae: str(companyIn.cnae, 20),
    cnaeDescription: str(companyIn.cnaeDescription, 200),
    openingDate: str(companyIn.openingDate, 20),
    phone: str(companyIn.phone, 40),
    email: str(companyIn.email, 160).toLowerCase(),
    address: address(companyIn.address || {}),
  };

  const leadData = {
    company,
    contact: person(body.contact || {}),
    legalRep: person(body.legalRep || body.legalRepresentative || {}),
  };

  if (serviceType === "financial_setup") {
    const adjustmentsRaw = body.financialAdjustments || {};
    const adjustments = sparseFinancialAdjustments(adjustmentsRaw);
    leadData.financialAdjustments = adjustments;
    const base = body.financialSetup || {};
    leadData.financialSetup = financialSetup({ ...base, ...adjustments });
  }
  if (serviceType === "energy") {
    const energy = body.energy || {};
    const projectCosts = Array.isArray(energy.projectCosts)
      ? energy.projectCosts
          .slice(0, 40)
          .map((item) => ({
            description: str(item?.description, 160),
            amount: num(item?.amount, { min: 0, max: 1e9 }),
          }))
          .filter((item) => item.description || item.amount != null)
      : [];
    leadData.energy = {
      monthlyConsumptionKwh: num(energy.monthlyConsumptionKwh, { min: 0, max: 1e9 }),
      billAmount: num(energy.billAmount, { min: 0, max: 1e9 }),
      contractedSavingsPercent: num(energy.contractedSavingsPercent, { min: 0, max: 100 }),
      monthlyFee: num(energy.monthlyFee, { min: 0, max: 1e9 }),
      projectCosts,
      notes: str(energy.notes, 400),
    };
  }
  if (serviceType === "tax") {
    const tax = body.tax || {};
    leadData.tax = {
      taxType: str(tax.taxType, 80),
      estimatedAmount: num(tax.estimatedAmount, { min: 0, max: 1e9 }),
      notes: str(tax.notes, 400),
    };
  }

  return {
    cnpj: cnpj || null,
    leadData,
    companyName: company.legalName || company.tradeName || str(body.company, 120),
  };
}

export function publicLeadData(leadData) {
  if (!leadData || typeof leadData !== "object") return {};
  const clone = structuredClone(leadData);
  for (const key of ["contact", "legalRep"]) {
    if (clone[key]?.cpf) {
      const d = digitsOnly(clone[key].cpf);
      clone[key].cpfMasked = d.length === 11 ? `***.***.***-${d.slice(9)}` : "";
      // Keep full CPF only for authenticated API consumers who already passed auth;
      // UI should prefer cpfMasked when displaying lists. Still return cpf for edit forms.
    }
  }
  return clone;
}

/** Keep only explicit overrides (empty string / null skipped). */
export function sparseFinancialAdjustments(raw = {}) {
  const out = {};
  const keys = [
    "setupFee",
    "digitalAccountMonthly",
    "cashInPixBoletoPercent",
    "cashInBoletoIssueFee",
    "cashOutPixFee",
    "cashOutTransferFee",
    "accountOpenHoursAfterKyc",
    "contractTerm",
    "terminationNoticeDays",
    "cardMachineOptionalNotes",
    "undetailedTariffsNotes",
    "commercialNotes",
  ];
  for (const key of keys) {
    if (raw[key] === null || raw[key] === undefined || raw[key] === "") continue;
    out[key] = raw[key];
  }
  if (raw.manager && typeof raw.manager === "object") {
    const mgr = {};
    for (const k of ["name", "role", "email", "phones"]) {
      if (raw.manager[k] === null || raw.manager[k] === undefined || raw.manager[k] === "") continue;
      mgr[k] = raw.manager[k];
    }
    if (Object.keys(mgr).length) out.manager = mgr;
  }
  return out;
}

/** Resolve proposal terms: partner defaults overridden by lead adjustments. */
export function resolveEffectiveFinancialSetup(defaults = {}, adjustments = {}, stored = {}) {
  return financialSetup({
    ...defaultFinancialSetup(),
    ...defaults,
    ...stored,
    ...sparseFinancialAdjustments(adjustments),
  });
}

export { defaultFinancialSetup, financialSetup };
