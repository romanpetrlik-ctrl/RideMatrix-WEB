/** Companies House public data API (REST key sent as the Basic auth username, empty password). */
const COMPANIES_HOUSE_BASE_URL = "https://api.company-information.service.gov.uk";

export type CompanyAddressSuggestion = {
  houseNameNumber: string;
  addressLine1: string;
  addressLine2: string;
  cityTown: string;
  county: string;
  postcode: string;
  country: string;
};

export type CompanyLookupResult =
  | { status: "found"; companyNumber: string; name: string; companyStatus: string; address: CompanyAddressSuggestion }
  | { status: "invalid-number" | "not-found" | "rate-limited" | "not-configured" | "failed" };

/** Company numbers are 8 characters: digits, or a two-letter prefix followed by six digits. */
export function normalizeCompanyNumber(value: string): string | null {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (!compact) return null;
  return /^[A-Z0-9]{6,8}$/.test(compact) ? compact : null;
}

type CompanyProfile = {
  company_name?: string;
  company_status?: string;
  registered_office_address?: {
    premises?: string; address_line_1?: string; address_line_2?: string;
    locality?: string; region?: string; postal_code?: string; country?: string;
  };
};

export async function lookupCompany(input: {
  companyNumber: string;
  apiKey: string | null;
  fetcher?: typeof fetch;
}): Promise<CompanyLookupResult> {
  const number = normalizeCompanyNumber(input.companyNumber);
  if (!number) return { status: "invalid-number" };
  if (!input.apiKey) return { status: "not-configured" };
  const fetcher = input.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${COMPANIES_HOUSE_BASE_URL}/company/${encodeURIComponent(number)}`, {
      headers: { authorization: `Basic ${Buffer.from(`${input.apiKey}:`).toString("base64")}`, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return { status: "failed" };
  }
  if (response.status === 404) return { status: "not-found" };
  if (response.status === 429) return { status: "rate-limited" };
  if (!response.ok) return { status: "failed" };
  const profile = (await response.json()) as CompanyProfile;
  const office = profile.registered_office_address ?? {};
  return {
    status: "found",
    companyNumber: number,
    name: profile.company_name ?? "",
    companyStatus: profile.company_status ?? "",
    address: {
      houseNameNumber: office.premises ?? "",
      addressLine1: office.address_line_1 ?? "",
      addressLine2: office.address_line_2 ?? "",
      cityTown: office.locality ?? "",
      county: office.region ?? "",
      postcode: office.postal_code ?? "",
      country: office.country ?? "United Kingdom"
    }
  };
}

export type CompanySearchResult = {
  companyNumber: string;
  name: string;
  companyStatus: string;
  addressSnippet: string;
};

export type CompanySearchOutcome =
  | { status: "found"; results: CompanySearchResult[] }
  | { status: "too-short" | "not-configured" | "rate-limited" | "failed" };

/** Name search through the Companies House search endpoint; the first results are enough for picking a company. */
export async function searchCompanies(input: {
  query: string;
  apiKey: string | null;
  fetcher?: typeof fetch;
}): Promise<CompanySearchOutcome> {
  const query = input.query.trim().replace(/\s+/g, " ").slice(0, 160);
  if (query.length < 3) return { status: "too-short" };
  if (!input.apiKey) return { status: "not-configured" };
  const fetcher = input.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${COMPANIES_HOUSE_BASE_URL}/search/companies?q=${encodeURIComponent(query)}&items_per_page=10`, {
      headers: { authorization: `Basic ${Buffer.from(`${input.apiKey}:`).toString("base64")}`, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return { status: "failed" };
  }
  if (response.status === 429) return { status: "rate-limited" };
  if (!response.ok) return { status: "failed" };
  const body = (await response.json()) as {
    items?: Array<{ company_number?: string; title?: string; company_status?: string; address_snippet?: string }>;
  };
  return {
    status: "found",
    results: (body.items ?? [])
      .filter((item) => item.company_number && item.title)
      .map((item) => ({
        companyNumber: String(item.company_number),
        name: String(item.title),
        companyStatus: item.company_status ?? "",
        addressSnippet: item.address_snippet ?? ""
      }))
  };
}
