import { digitsOnly, isValidCnpj, formatCnpj } from "./validators.js";

const LOOKUP_TIMEOUT_MS = 8_000;

function pick(obj, ...keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (value != null && String(value).trim() !== "") return String(value).trim();
  }
  return "";
}

function adaptBrasilApi(data) {
  const street = [pick(data, "descricao_tipo_de_logradouro"), pick(data, "logradouro")]
    .filter(Boolean)
    .join(" ")
    .trim();
  return {
    cnpj: formatCnpj(data.cnpj || ""),
    legalName: pick(data, "razao_social"),
    tradeName: pick(data, "nome_fantasia"),
    status: pick(data, "descricao_situacao_cadastral"),
    cnae: String(data.cnae_fiscal || ""),
    cnaeDescription: pick(data, "cnae_fiscal_descricao"),
    openingDate: pick(data, "data_inicio_atividade"),
    phone: pick(data, "ddd_telefone_1"),
    email: pick(data, "email"),
    address: {
      street,
      number: pick(data, "numero"),
      complement: pick(data, "complemento"),
      district: pick(data, "bairro"),
      city: pick(data, "municipio"),
      state: pick(data, "uf"),
      zip: pick(data, "cep"),
    },
    source: "brasilapi",
  };
}

function adaptReceitaWs(data) {
  if (String(data.status || "").toLowerCase() === "error") {
    throw new Error(data.message || "cnpj_not_found");
  }
  return {
    cnpj: formatCnpj(data.cnpj || ""),
    legalName: pick(data, "nome"),
    tradeName: pick(data, "fantasia"),
    status: pick(data, "situacao"),
    cnae: (() => {
      const act = data.atividade_principal;
      if (Array.isArray(act) && act[0]) return pick(act[0], "code");
      return "";
    })(),
    cnaeDescription: (() => {
      const act = data.atividade_principal;
      if (Array.isArray(act) && act[0]) return pick(act[0], "text");
      return "";
    })(),
    openingDate: pick(data, "abertura"),
    phone: pick(data, "telefone"),
    email: pick(data, "email"),
    address: {
      street: pick(data, "logradouro"),
      number: pick(data, "numero"),
      complement: pick(data, "complemento"),
      district: pick(data, "bairro"),
      city: pick(data, "municipio"),
      state: pick(data, "uf"),
      zip: pick(data, "cep"),
    },
    source: "receitaws",
  };
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      const err = new Error(`lookup_http_${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lookup company by CNPJ using public APIs (BrasilAPI, then ReceitaWS).
 * Never logs the CNPJ value.
 */
export async function lookupCnpj(rawCnpj) {
  if (!isValidCnpj(rawCnpj)) {
    const err = new Error("invalid_cnpj");
    err.status = 400;
    throw err;
  }
  const cnpj = digitsOnly(rawCnpj);
  const providers = [
    {
      name: "brasilapi",
      run: async () => adaptBrasilApi(await fetchJson(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`)),
    },
    {
      name: "receitaws",
      run: async () =>
        adaptReceitaWs(await fetchJson(`https://www.receitaws.com.br/v1/cnpj/${cnpj}`)),
    },
  ];

  let lastError = null;
  for (const provider of providers) {
    try {
      return await provider.run();
    } catch (error) {
      lastError = error;
      // try next provider
    }
  }
  const err = new Error(lastError?.message || "cnpj_lookup_failed");
  err.status = lastError?.status === 404 ? 404 : 502;
  throw err;
}
