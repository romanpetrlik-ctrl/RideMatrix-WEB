import assert from "node:assert/strict";
import test from "node:test";
import { lookupCompany, normalizeCompanyNumber } from "./companies-house";

test("company numbers are normalised to upper case without spaces and must be 6 to 8 characters", () => {
  assert.equal(normalizeCompanyNumber(" sc 123456 "), "SC123456");
  assert.equal(normalizeCompanyNumber("01234567"), "01234567");
  assert.equal(normalizeCompanyNumber("12345"), null);
  assert.equal(normalizeCompanyNumber("123456789"), null);
  assert.equal(normalizeCompanyNumber("12-3456"), null);
});

test("a found company maps its registered office onto the business address fields", async () => {
  let requested = "";
  let authorization = "";
  const fetcher = (async (url: string, init?: RequestInit) => {
    requested = url;
    authorization = String((init?.headers as Record<string, string>).authorization);
    return new Response(JSON.stringify({
      company_name: "EXAMPLE LOGISTICS LTD", company_status: "active",
      registered_office_address: { premises: "10", address_line_1: "High Street", locality: "Poole", region: "Dorset", postal_code: "BH15 1AA" }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const result = await lookupCompany({ companyNumber: "01234567", apiKey: "secret-key", fetcher });
  assert.equal(requested, "https://api.company-information.service.gov.uk/company/01234567");
  assert.equal(authorization, `Basic ${Buffer.from("secret-key:").toString("base64")}`);
  assert.deepEqual(result, {
    status: "found", companyNumber: "01234567", name: "EXAMPLE LOGISTICS LTD", companyStatus: "active",
    address: { houseNameNumber: "10", addressLine1: "High Street", addressLine2: "", cityTown: "Poole", county: "Dorset", postcode: "BH15 1AA", country: "United Kingdom" }
  });
});

test("lookup reports missing key, unknown company, rate limit and invalid input without calling the API", async () => {
  const never = (async () => { throw new Error("must not be called"); }) as unknown as typeof fetch;
  assert.deepEqual(await lookupCompany({ companyNumber: "01234567", apiKey: null, fetcher: never }), { status: "not-configured" });
  assert.deepEqual(await lookupCompany({ companyNumber: "abc", apiKey: "k", fetcher: never }), { status: "invalid-number" });
  const notFound = (async () => new Response("", { status: 404 })) as typeof fetch;
  assert.deepEqual(await lookupCompany({ companyNumber: "01234567", apiKey: "k", fetcher: notFound }), { status: "not-found" });
  const limited = (async () => new Response("", { status: 429 })) as typeof fetch;
  assert.deepEqual(await lookupCompany({ companyNumber: "01234567", apiKey: "k", fetcher: limited }), { status: "rate-limited" });
});
