import crypto from "node:crypto";
import { sql } from "./db.js";
import {
  normalizeLeadSheet,
  publicLeadData,
  defaultFinancialSetup,
  resolveEffectiveFinancialSetup,
} from "./leadSheet.js";
import { computePendencies, canAdvanceToProposal } from "./pendencies.js";
import { renderFinancialProposalHtml } from "./proposalHtml.js";
import { validateAttachmentMeta, decodeBase64Payload } from "./attachments.js";
import { digitsOnly } from "./validators.js";
import { computeSettlement, renderSettlementReportHtml, DEFAULT_ACR_LINES } from "./settlementReport.js";

const ACTIVITY_TYPES = ["meeting", "call", "visit", "email", "reminder"];
const ACTIVITY_STATUS = ["open", "done"];

function parseJson(value, fallback = {}) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function str(value, max = 200) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function mapPartner(row) {
  const data = parseJson(row.partner_data, {});
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    serviceType: row.service_type,
    cnpj: row.cnpj || data.company?.cnpj || "",
    partnerData: data,
    active: row.active !== false,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : null,
  };
}

export function mapActivity(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    activityType: row.activity_type,
    title: row.title,
    description: row.description || "",
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at).getTime() : null,
    assigneeEmail: row.assignee_email || "",
    status: row.status,
    createdByEmail: row.created_by_email,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export function mapProposalMeta(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    createdByEmail: row.created_by_email,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export function mapEnergyMonth(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    competence: row.competence,
    energyCost: num(row.energy_cost),
    gridCost: num(row.grid_cost),
    engnextCost: num(row.engnext_cost),
    grossSavings: num(row.gross_savings),
    netSavings: num(row.net_savings),
    consumptionKwh: num(row.consumption_kwh),
    notes: row.notes || "",
    validated: Boolean(row.validated),
    createdAt: new Date(row.created_at).getTime(),
  };
}

export function enrichProject(mapped, { pending = null } = {}) {
  const pendencies = pending ?? computePendencies(mapped);
  return {
    ...mapped,
    isDraft: Boolean(mapped.isDraft),
    partnerId: mapped.partnerId || null,
    pendencies,
    hasPendencies: pendencies.length > 0,
  };
}

export async function listPartners() {
  const rows = await sql("select * from partners order by name asc");
  return rows.map(mapPartner);
}

export async function getPartner(id) {
  const rows = await sql("select * from partners where id = $1 limit 1", [id]);
  return rows[0] ? mapPartner(rows[0]) : null;
}

export async function upsertPartner(body, { id = null } = {}) {
  const name = str(body.name, 160);
  if (!name) {
    const err = new Error("invalid_partner");
    err.status = 400;
    throw err;
  }
  let sheet = { leadData: { company: {} }, cnpj: null };
  try {
    sheet = normalizeLeadSheet(
      {
        companyDetails: body.companyDetails || body.company || {},
        contact: body.contact || {},
        legalRep: body.legalRep || {},
        financialSetup: body.financialSetup || body.defaults || {},
        energy: body.energy || {},
      },
      body.serviceType || null
    );
  } catch (error) {
    if (error.message !== "invalid_cnpj" && error.message !== "invalid_cpf") throw error;
    // Partners may be incomplete during edit; keep soft company fields.
    sheet = {
      cnpj: null,
      leadData: {
        company: {
          legalName: str(body.companyDetails?.legalName || body.name, 200),
          tradeName: str(body.companyDetails?.tradeName, 200),
          cnpj: str(body.companyDetails?.cnpj, 20),
          address: body.companyDetails?.address || {},
        },
        contact: body.contact || null,
        legalRep: body.legalRep || null,
      },
    };
  }

  const defaults =
    body.serviceType === "financial_setup"
      ? { ...defaultFinancialSetup(), ...(body.defaults || body.financialSetup || {}) }
      : body.serviceType === "energy"
        ? {
            contractedSavingsPercent: num(body.defaults?.contractedSavingsPercent ?? body.energy?.contractedSavingsPercent),
            monthlyFee: num(body.defaults?.monthlyFee ?? body.energy?.monthlyFee),
            projectCosts: Array.isArray(body.defaults?.projectCosts || body.energy?.projectCosts)
              ? (body.defaults?.projectCosts || body.energy?.projectCosts).slice(0, 40)
              : [],
          }
        : body.defaults || {};

  const partnerData = {
    company: sheet.leadData.company,
    contact: sheet.leadData.contact,
    legalRep: sheet.leadData.legalRep,
    defaults,
    caseStudies: str(body.caseStudies, 8000),
  };

  const serviceType = ["energy", "financial_setup", "tax"].includes(body.serviceType)
    ? body.serviceType
    : null;
  const slugBase =
    str(body.slug, 80)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") ||
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) ||
    "partner";

  if (id) {
    const updated = await sql(
      `update partners
       set name = $1, service_type = $2, cnpj = $3, partner_data = $4::jsonb,
           active = coalesce($5, active), updated_at = now()
       where id = $6
       returning *`,
      [name, serviceType, sheet.cnpj, JSON.stringify(partnerData), body.active == null ? null : Boolean(body.active), id]
    );
    if (!updated[0]) {
      const err = new Error("not_found");
      err.status = 404;
      throw err;
    }
    return mapPartner(updated[0]);
  }

  const newId = crypto.randomUUID();
  let slug = slugBase;
  const clash = await sql("select id from partners where slug = $1 limit 1", [slug]);
  if (clash.length) slug = `${slugBase}-${newId.slice(0, 6)}`;
  const inserted = await sql(
    `insert into partners (id, slug, name, service_type, cnpj, partner_data, active)
     values ($1,$2,$3,$4,$5,$6::jsonb,true)
     returning *`,
    [newId, slug, name, serviceType, sheet.cnpj, JSON.stringify(partnerData)]
  );
  return mapPartner(inserted[0]);
}

export async function listActivities({ projectId = null, user = null } = {}) {
  let rows;
  if (projectId) {
    rows = await sql(
      "select * from activities where project_id = $1 order by coalesce(scheduled_at, created_at) desc",
      [projectId]
    );
  } else {
    rows = await sql("select * from activities order by coalesce(scheduled_at, created_at) desc limit 300");
  }
  return rows.map(mapActivity);
}

export async function createActivity(body, user) {
  const projectId = str(body.projectId, 64);
  const activityType = str(body.activityType, 40);
  const title = str(body.title, 160) || activityTypeLabel(activityType);
  const description = str(body.description, 2000);
  const status = ACTIVITY_STATUS.includes(body.status) ? body.status : "open";
  if (!projectId || !ACTIVITY_TYPES.includes(activityType)) {
    const err = new Error("invalid_activity");
    err.status = 400;
    throw err;
  }
  const projects = await sql("select id from projects where id = $1 limit 1", [projectId]);
  if (!projects[0]) {
    const err = new Error("not_found");
    err.status = 404;
    throw err;
  }
  let scheduledAt = null;
  if (body.scheduledAt) {
    const d = new Date(body.scheduledAt);
    if (Number.isNaN(d.getTime())) {
      const err = new Error("invalid_scheduled_at");
      err.status = 400;
      throw err;
    }
    scheduledAt = d.toISOString();
  }
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into activities
      (id, project_id, activity_type, title, description, scheduled_at, assignee_email, status, created_by_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     returning *`,
    [
      id,
      projectId,
      activityType,
      title,
      description,
      scheduledAt,
      str(body.assigneeEmail || user.email, 160).toLowerCase(),
      status,
      user.email,
    ]
  );
  return mapActivity(rows[0]);
}

export async function patchActivity(id, body) {
  const rows = await sql("select * from activities where id = $1 limit 1", [id]);
  const row = rows[0];
  if (!row) {
    const err = new Error("not_found");
    err.status = 404;
    throw err;
  }
  const status = body.status != null && ACTIVITY_STATUS.includes(body.status) ? body.status : row.status;
  const title = body.title != null ? str(body.title, 160) || row.title : row.title;
  const description = body.description != null ? str(body.description, 2000) : row.description;
  let scheduledAt = row.scheduled_at;
  if (body.scheduledAt != null) {
    if (!body.scheduledAt) scheduledAt = null;
    else {
      const d = new Date(body.scheduledAt);
      if (Number.isNaN(d.getTime())) {
        const err = new Error("invalid_scheduled_at");
        err.status = 400;
        throw err;
      }
      scheduledAt = d.toISOString();
    }
  }
  const updated = await sql(
    `update activities
     set title = $1, description = $2, scheduled_at = $3, status = $4,
         assignee_email = coalesce($5, assignee_email), updated_at = now()
     where id = $6
     returning *`,
    [title, description, scheduledAt, status, body.assigneeEmail != null ? str(body.assigneeEmail, 160).toLowerCase() : null, id]
  );
  return mapActivity(updated[0]);
}

function activityTypeLabel(type) {
  return (
    {
      meeting: "Reunião",
      call: "Ligação",
      visit: "Visita",
      email: "E-mail",
      reminder: "Lembrete",
    }[type] || "Atividade"
  );
}

export async function createProposalVersion(projectMapped, user) {
  if (projectMapped.serviceType !== "financial_setup") {
    const err = new Error("proposal_only_financial_setup");
    err.status = 400;
    throw err;
  }
  if (!canAdvanceToProposal(projectMapped)) {
    const err = new Error("lead_incomplete");
    err.status = 400;
    err.pendencies = computePendencies(projectMapped);
    throw err;
  }
  let partnerDefaults = {};
  if (projectMapped.partnerId) {
    const partner = await getPartner(projectMapped.partnerId);
    partnerDefaults = partner?.partnerData?.defaults || {};
  }
  const financialSetup = resolveEffectiveFinancialSetup(
    partnerDefaults,
    projectMapped.leadData?.financialAdjustments || {},
    projectMapped.leadData?.financialSetup || {}
  );
  const proposalProject = {
    ...projectMapped,
    leadData: {
      ...(projectMapped.leadData || {}),
      financialSetup,
    },
  };
  const versions = await sql(
    "select coalesce(max(version), 0)::int as v from proposals where project_id = $1",
    [projectMapped.id]
  );
  const version = (versions[0]?.v || 0) + 1;
  const html = renderFinancialProposalHtml(proposalProject, { version });
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into proposals (id, project_id, version, html, snapshot, created_by_email)
     values ($1,$2,$3,$4,$5::jsonb,$6)
     returning id, project_id, version, created_by_email, created_at`,
    [
      id,
      projectMapped.id,
      version,
      html,
      JSON.stringify({
        company: projectMapped.leadData?.company || {},
        financialSetup,
        financialAdjustments: projectMapped.leadData?.financialAdjustments || {},
        partnerDefaults,
        contact: projectMapped.leadData?.contact || {},
        legalRep: projectMapped.leadData?.legalRep || {},
      }),
      user.email,
    ]
  );
  return { meta: mapProposalMeta(rows[0]), html };
}

export async function listProposals(projectId) {
  const rows = await sql(
    "select id, project_id, version, created_by_email, created_at from proposals where project_id = $1 order by version desc",
    [projectId]
  );
  return rows.map(mapProposalMeta);
}

export async function getProposalHtml(projectId, version = null) {
  let rows;
  if (version != null) {
    rows = await sql(
      "select * from proposals where project_id = $1 and version = $2 limit 1",
      [projectId, Number(version)]
    );
  } else {
    rows = await sql(
      "select * from proposals where project_id = $1 order by version desc limit 1",
      [projectId]
    );
  }
  return rows[0] || null;
}

export async function saveAttachment({ ownerType, ownerId, kind, filename, mimeType, contentBase64, userEmail }) {
  const meta = validateAttachmentMeta({
    filename,
    mimeType,
    byteSize: Math.ceil((String(contentBase64 || "").length * 3) / 4),
  });
  const content = decodeBase64Payload(contentBase64, meta.byteSize + 64);
  if (content.length > meta.byteSize) meta.byteSize = content.length;
  validateAttachmentMeta({ ...meta, byteSize: content.length });
  const id = crypto.randomUUID();
  await sql(
    `insert into attachments (id, owner_type, owner_id, kind, filename, mime_type, byte_size, content, uploaded_by_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, ownerType, ownerId, kind, meta.filename, meta.mimeType, content.length, content, userEmail]
  );
  return {
    id,
    ownerType,
    ownerId,
    kind,
    filename: meta.filename,
    mimeType: meta.mimeType,
    byteSize: content.length,
    createdAt: Date.now(),
  };
}

export async function listAttachments(ownerType, ownerId) {
  const rows = await sql(
    `select id, owner_type, owner_id, kind, filename, mime_type, byte_size, uploaded_by_email, created_at
     from attachments where owner_type = $1 and owner_id = $2 order by created_at desc`,
    [ownerType, ownerId]
  );
  return rows.map((r) => ({
    id: r.id,
    ownerType: r.owner_type,
    ownerId: r.owner_id,
    kind: r.kind,
    filename: r.filename,
    mimeType: r.mime_type,
    byteSize: r.byte_size,
    uploadedByEmail: r.uploaded_by_email,
    createdAt: new Date(r.created_at).getTime(),
  }));
}

export async function getAttachment(id) {
  const rows = await sql("select * from attachments where id = $1 limit 1", [id]);
  return rows[0] || null;
}

export async function upsertEnergyMonth(projectId, body, userEmail) {
  const competence = str(body.competence, 7); // YYYY-MM
  if (!/^\d{4}-\d{2}$/.test(competence)) {
    const err = new Error("invalid_competence");
    err.status = 400;
    throw err;
  }
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into energy_monthly
      (id, project_id, competence, energy_cost, grid_cost, engnext_cost, gross_savings, net_savings,
       consumption_kwh, notes, validated, created_by_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (project_id, competence) do update set
       energy_cost = excluded.energy_cost,
       grid_cost = excluded.grid_cost,
       engnext_cost = excluded.engnext_cost,
       gross_savings = excluded.gross_savings,
       net_savings = excluded.net_savings,
       consumption_kwh = excluded.consumption_kwh,
       notes = excluded.notes,
       validated = excluded.validated,
       updated_at = now()
     returning *`,
    [
      id,
      projectId,
      competence,
      num(body.energyCost),
      num(body.gridCost),
      num(body.engnextCost),
      num(body.grossSavings),
      num(body.netSavings),
      num(body.consumptionKwh),
      str(body.notes, 800),
      Boolean(body.validated),
      userEmail,
    ]
  );
  return mapEnergyMonth(rows[0]);
}

export async function listEnergyMonths(projectId) {
  const rows = await sql(
    "select * from energy_monthly where project_id = $1 order by competence desc",
    [projectId]
  );
  return rows.map(mapEnergyMonth);
}

export function applyPartnerDefaults(body, partner) {
  if (!partner) return body;
  const next = { ...body };
  const defaults = partner.partnerData?.defaults || {};
  if (partner.serviceType === "financial_setup") {
    const adjustments = body.financialAdjustments || {};
    next.financialSetup = resolveEffectiveFinancialSetup(
      defaults,
      adjustments,
      body.financialSetup || {}
    );
    if (body.financialAdjustments) next.financialAdjustments = adjustments;
  }
  if (partner.serviceType === "energy" && !body.energy) {
    next.energy = {
      contractedSavingsPercent: defaults.contractedSavingsPercent,
      monthlyFee: defaults.monthlyFee,
      projectCosts: defaults.projectCosts || [],
    };
  }
  if (!next.serviceType && partner.serviceType) next.serviceType = partner.serviceType;
  return next;
}

const TICKET_STATUS = ["open", "closed"];
const INVOICE_STATUS = ["issued", "canceled"];

export function mapSupportTicket(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    subject: row.subject,
    description: row.description || "",
    category: row.category || "geral",
    status: row.status,
    createdByEmail: row.created_by_email,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
    closedAt: row.closed_at ? new Date(row.closed_at).getTime() : null,
  };
}

function asIsoDate(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return raw.slice(0, 10);
}

export function mapClientInvoice(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    invoiceNumber: row.invoice_number,
    competence: row.competence || null,
    issuedAt: asIsoDate(row.issued_at),
    amount: num(row.amount),
    description: row.description || "",
    status: row.status,
    createdByEmail: row.created_by_email,
    createdAt: new Date(row.created_at).getTime(),
  };
}

export async function listSupportTickets(projectId) {
  const rows = await sql(
    "select * from support_tickets where project_id = $1 order by created_at desc",
    [projectId]
  );
  return rows.map(mapSupportTicket);
}

export async function createSupportTicket(projectId, body, userEmail) {
  const subject = str(body.subject, 160);
  const description = str(body.description, 4000);
  const category = str(body.category || "geral", 40) || "geral";
  if (!subject) {
    const err = new Error("subject_required");
    err.status = 400;
    throw err;
  }
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into support_tickets
      (id, project_id, subject, description, category, status, created_by_email)
     values ($1,$2,$3,$4,$5,'open',$6)
     returning *`,
    [id, projectId, subject, description, category, userEmail]
  );
  return mapSupportTicket(rows[0]);
}

export async function patchSupportTicket(id, body) {
  const rows = await sql("select * from support_tickets where id = $1 limit 1", [id]);
  const row = rows[0];
  if (!row) {
    const err = new Error("not_found");
    err.status = 404;
    throw err;
  }
  const status = body.status != null && TICKET_STATUS.includes(body.status) ? body.status : row.status;
  const subject = body.subject != null ? str(body.subject, 160) || row.subject : row.subject;
  const description = body.description != null ? str(body.description, 4000) : row.description;
  const closedAt = status === "closed" ? row.closed_at || new Date().toISOString() : null;
  const updated = await sql(
    `update support_tickets
     set subject = $2, description = $3, status = $4, closed_at = $5, updated_at = now()
     where id = $1 returning *`,
    [id, subject, description, status, closedAt]
  );
  return mapSupportTicket(updated[0]);
}

export async function listClientInvoices(projectId) {
  const rows = await sql(
    "select * from client_invoices where project_id = $1 order by issued_at desc, created_at desc",
    [projectId]
  );
  return rows.map(mapClientInvoice);
}

export async function listAllClientInvoices() {
  const rows = await sql("select * from client_invoices order by issued_at desc, created_at desc");
  return rows.map(mapClientInvoice);
}

export async function createClientInvoice(projectId, body, userEmail) {
  const invoiceNumber = str(body.invoiceNumber, 80);
  const description = str(body.description, 800);
  const amount = num(body.amount);
  const competence = body.competence ? str(body.competence, 7) : null;
  if (!invoiceNumber || amount == null || amount < 0) {
    const err = new Error("invalid_invoice");
    err.status = 400;
    throw err;
  }
  if (competence && !/^\d{4}-\d{2}$/.test(competence)) {
    const err = new Error("invalid_competence");
    err.status = 400;
    throw err;
  }
  let issuedAt = str(body.issuedAt, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedAt)) {
    issuedAt = new Date().toISOString().slice(0, 10);
  }
  const status = INVOICE_STATUS.includes(body.status) ? body.status : "issued";
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into client_invoices
      (id, project_id, invoice_number, competence, issued_at, amount, description, status, created_by_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     returning *`,
    [id, projectId, invoiceNumber, competence, issuedAt, amount, description, status, userEmail]
  );
  return mapClientInvoice(rows[0]);
}

function parseJsonField(value, fallback) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function mapEnergySettlement(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    competence: row.competence,
    consumerUnit: row.consumer_unit || "",
    energyInvoiceNumber: row.energy_invoice_number || "",
    energyInvoiceAmount: num(row.energy_invoice_amount),
    energyKwh: num(row.energy_kwh),
    energyCharges: num(row.energy_charges),
    distributorInvoiceNumber: row.distributor_invoice_number || "",
    distributorInvoiceAmount: num(row.distributor_invoice_amount),
    acrLines: parseJsonField(row.acr_lines, []),
    captiveEnergyTotal: num(row.captive_energy_total),
    captiveDistributorTotal: num(row.captive_distributor_total),
    captiveTotal: num(row.captive_total),
    freeMarketSubtotal: num(row.free_market_subtotal),
    engnextFeeFixed: num(row.engnext_fee_fixed),
    engnextFeePercent: num(row.engnext_fee_percent),
    engnextFee: num(row.engnext_fee),
    engnextFeeTotal: num(row.engnext_fee_total),
    grossSavings: num(row.gross_savings),
    netSavings: num(row.net_savings),
    savingsPercent: num(row.savings_percent),
    notes: row.notes || "",
    reportHtml: row.report_html || "",
    createdByEmail: row.created_by_email,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

export async function listEnergySettlements(projectId = null) {
  const rows = projectId
    ? await sql(
        "select * from energy_settlements where project_id = $1 order by competence desc",
        [projectId]
      )
    : await sql("select * from energy_settlements order by competence desc limit 500");
  return rows.map(mapEnergySettlement);
}

export async function getEnergySettlement(id) {
  const rows = await sql("select * from energy_settlements where id = $1 limit 1", [id]);
  return rows[0] ? mapEnergySettlement(rows[0]) : null;
}

export async function upsertEnergySettlement(projectMapped, body, userEmail) {
  const competence = str(body.competence, 7);
  if (!/^\d{4}-\d{2}$/.test(competence)) {
    const err = new Error("invalid_competence");
    err.status = 400;
    throw err;
  }
  const energyInvoiceAmount = num(body.energyInvoiceAmount);
  const distributorInvoiceAmount = num(body.distributorInvoiceAmount);
  if (energyInvoiceAmount == null || distributorInvoiceAmount == null) {
    const err = new Error("invoices_required");
    err.status = 400;
    throw err;
  }
  const acrLines = Array.isArray(body.acrLines)
    ? body.acrLines
    : DEFAULT_ACR_LINES.map((d) => ({ ...d }));
  const input = {
    consumerUnit: str(body.consumerUnit, 80),
    energyInvoiceNumber: str(body.energyInvoiceNumber, 80),
    energyInvoiceAmount,
    energyKwh: num(body.energyKwh),
    energyCharges: num(body.energyCharges) ?? 0,
    distributorInvoiceNumber: str(body.distributorInvoiceNumber, 80),
    distributorInvoiceAmount,
    acrLines,
    captiveEnergyTotal: num(body.captiveEnergyTotal),
    captiveDistributorTotal: num(body.captiveDistributorTotal),
    engnextFeeFixed: num(body.engnextFeeFixed) ?? 0,
    engnextFeePercent: num(body.engnextFeePercent) ?? 20,
    engnextFee: num(body.engnextFee),
  };
  const calc = computeSettlement(input);
  const reportHtml = renderSettlementReportHtml({
    project: projectMapped,
    competence,
    input,
    calc,
  });
  const id = crypto.randomUUID();
  const rows = await sql(
    `insert into energy_settlements
      (id, project_id, competence, consumer_unit, energy_invoice_number, energy_invoice_amount, energy_kwh,
       energy_charges, distributor_invoice_number, distributor_invoice_amount, acr_lines,
       captive_energy_total, captive_distributor_total, captive_total, free_market_subtotal,
       engnext_fee_fixed, engnext_fee_percent, engnext_fee, engnext_fee_total,
       gross_savings, net_savings, savings_percent, notes, report_html, created_by_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
     on conflict (project_id, competence) do update set
       consumer_unit = excluded.consumer_unit,
       energy_invoice_number = excluded.energy_invoice_number,
       energy_invoice_amount = excluded.energy_invoice_amount,
       energy_kwh = excluded.energy_kwh,
       energy_charges = excluded.energy_charges,
       distributor_invoice_number = excluded.distributor_invoice_number,
       distributor_invoice_amount = excluded.distributor_invoice_amount,
       acr_lines = excluded.acr_lines,
       captive_energy_total = excluded.captive_energy_total,
       captive_distributor_total = excluded.captive_distributor_total,
       captive_total = excluded.captive_total,
       free_market_subtotal = excluded.free_market_subtotal,
       engnext_fee_fixed = excluded.engnext_fee_fixed,
       engnext_fee_percent = excluded.engnext_fee_percent,
       engnext_fee = excluded.engnext_fee,
       engnext_fee_total = excluded.engnext_fee_total,
       gross_savings = excluded.gross_savings,
       net_savings = excluded.net_savings,
       savings_percent = excluded.savings_percent,
       notes = excluded.notes,
       report_html = excluded.report_html,
       updated_at = now()
     returning *`,
    [
      id,
      projectMapped.id,
      competence,
      input.consumerUnit,
      input.energyInvoiceNumber,
      calc.energyInvoiceAmount,
      calc.energyKwh,
      calc.energyCharges,
      input.distributorInvoiceNumber,
      calc.distributorInvoiceAmount,
      JSON.stringify(calc.acrLines || []),
      calc.gastoEnergiaAntes,
      calc.gastoDistribAntes,
      calc.faturaAntes,
      calc.faturaDepois,
      calc.engnextFeeFixed,
      calc.engnextFeePercent,
      calc.engnextFee,
      calc.engnextFeeTotal,
      calc.grossSavings,
      calc.netSavings,
      calc.savingsPercent,
      str(body.notes, 800),
      reportHtml,
      userEmail,
    ]
  );
  await upsertEnergyMonth(
    projectMapped.id,
    {
      competence,
      energyCost: calc.energyInvoiceAmount,
      gridCost: calc.distributorInvoiceAmount,
      engnextCost: calc.engnextFeeTotal,
      grossSavings: calc.grossSavings,
      netSavings: calc.netSavings,
      consumptionKwh: calc.energyKwh,
      validated: true,
      notes: str(body.notes, 800) || `Apuração ${competence}`,
    },
    userEmail
  );
  return mapEnergySettlement(rows[0]);
}

export {
  ACTIVITY_TYPES,
  publicLeadData,
  computePendencies,
  canAdvanceToProposal,
  renderFinancialProposalHtml,
  digitsOnly,
  computeSettlement,
  renderSettlementReportHtml,
  DEFAULT_ACR_LINES,
};
