import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import { normalizeUserEmail, updateStaffDisplayName } from "./staff-users";
import { normalizeStaffDisplayName } from "./staff";
import {
  verifyGoogleOperationalPlace,
  type OperationalPlaceVerification,
  type VerifiedOperationalPlace
} from "./google-places";
import { createOrReuseAuthUserByEmail } from "./auth-user-provisioning";

type Queryable = Pool | PoolClient;

export const INITIAL_SETUP_KEY = "initial_system_setup";
export const INITIAL_BOOTSTRAP_KEY = "initial_superuser_bootstrap";

export const INITIAL_SETUP_STEPS = [
  "bootstrap_superuser",
  "operator_profile",
  "registered_pho_address",
  "operational_address",
  "pho_licence",
  "licence_document",
  "review_confirmation",
  "completed"
] as const;

export type SetupStep = (typeof INITIAL_SETUP_STEPS)[number];

export type SetupActor = {
  userId: string;
  email: string;
  roles: string[];
};

export type OperatorProfileInput = {
  legalName: string;
  tradingName: string | null;
  licenceHolderName: string;
  status?: "setup_required" | "trial" | "active" | "suspended" | "archived";
};

export type OperatorAddressInput = {
  addressType: "registered_pho" | "operational";
  formattedAddress: string;
  houseNameNumber: string | null;
  addressLine1: string;
  addressLine2: string | null;
  addressLine3: string | null;
  cityTown: string;
  county: string | null;
  state: string | null;
  postcode: string;
  countryCode: string;
  countryName: string;
  latitude: number | null;
  longitude: number | null;
  providerName: string | null;
  providerPlaceId: string | null;
  /** Names of the details the operator corrected by hand after selecting the Google place. */
  editedDetails?: string[];
};

export type OperatorLicenceInput = {
  licenceNumber: string;
  licensingAuthorityId: string;
  validFrom: string;
  validTo: string | null;
};

export type SetupOverview = {
  bootstrapCompleted: boolean;
  setupCompleted: boolean;
  currentStep: SetupStep;
  operatorId: string | null;
  operator:
    | {
        id: string;
        legalName: string;
        tradingName: string | null;
        licenceHolderName: string;
        status: string;
      }
    | null;
  addresses: {
    registeredPho: boolean;
    operational: boolean;
  };
  addressDetails: {
    registeredPho: OperatorAddressInput | null;
    operational: OperatorAddressInput | null;
  };
  licence: {
    id: string;
    licenceNumber: string;
    licensingAuthorityId: string | null;
    validFrom: string;
    validTo: string | null;
    status: string;
  } | null;
  latestDocument:
    | {
        id: string;
        originalFilename: string;
        mimeType: string;
        uploadedAt: string;
      }
    | null;
};

export type TestAccountDefinition = {
  email: string;
  roleKey: string;
  purpose: string;
};

export const SYSTEM_TEST_ACCOUNT_DEFINITIONS: TestAccountDefinition[] = [
  {
    email: "test.staff@ridematrix.uk",
    roleKey: "staff",
    purpose: "Internal operations, pricing, and workflow validation without financial impact."
  },
  {
    email: "test.driver@ridematrix.uk",
    roleKey: "driver",
    purpose: "Driver workflow and dispatch validation account."
  },
  {
    email: "test.customer@ridematrix.uk",
    roleKey: "customer",
    purpose: "Customer booking and notification test account."
  },
  {
    email: "test.corporate@ridematrix.uk",
    roleKey: "corporate",
    purpose: "Corporate account and invoicing-flow test account."
  },
  {
    email: "test.partner@ridematrix.uk",
    roleKey: "partner",
    purpose: "Partner integration and contract-flow test account."
  },
  {
    email: "test.tour-operator@ridematrix.uk",
    roleKey: "tour_operator",
    purpose: "Tour-operator specific booking-flow test account."
  },
  {
    email: "test.affiliate@ridematrix.uk",
    roleKey: "affiliate",
    purpose: "Affiliate commission and referral workflow validation account."
  },
  {
    email: "test.tech-support@ridematrix.uk",
    roleKey: "tech_support",
    purpose: "Technical support test account for diagnostics and sandboxed notifications."
  }
];

const LEGACY_TEST_PRIVILEGED_EMAILS = ["test.superuser@ridematrix.uk", "test.admin@ridematrix.uk"] as const;

export class SetupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupValidationError";
  }
}

export class MissingAuthRoleError extends Error {
  constructor(readonly missingRoleKeys: string[]) {
    super(
      `Required role(s) missing in authentication catalogue: ${missingRoleKeys.join(
        ", "
      )}. Provision these roles in auth before completing setup.`
    );
    this.name = "MissingAuthRoleError";
  }
}

function normalizeText(value: unknown): string {
  return String(value ?? "").trim();
}

function normalizeOptionalText(value: unknown): string | null {
  const normalized = normalizeText(value);
  return normalized ? normalized : null;
}

function normalizeCountryCode(value: unknown): string {
  return normalizeText(value).toUpperCase();
}

function toDateIsoDay(value: string): string {
  const normalized = normalizeText(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new SetupValidationError("Enter a valid date in YYYY-MM-DD format.");
  }
  const parsed = new Date(`${normalized}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new SetupValidationError("Enter a valid date in YYYY-MM-DD format.");
  }
  return normalized;
}

function validateOperatorProfile(input: OperatorProfileInput): OperatorProfileInput {
  const legalName = normalizeText(input.legalName);
  const licenceHolderName = normalizeText(input.licenceHolderName);
  const tradingName = normalizeOptionalText(input.tradingName);

  if (!legalName) {
    throw new SetupValidationError("Legal name is required.");
  }
  if (!licenceHolderName) {
    throw new SetupValidationError("Licence holder name is required.");
  }
  return {
    legalName,
    tradingName,
    licenceHolderName,
    status: "trial"
  };
}

function validateAddress(input: OperatorAddressInput): OperatorAddressInput {
  const addressLine1 = normalizeText(input.addressLine1);
  const cityTown = normalizeText(input.cityTown);
  const postcode = normalizeText(input.postcode);
  const countryCode = normalizeCountryCode(input.countryCode);
  const countryName = normalizeText(input.countryName);
  const houseNameNumber = normalizeOptionalText(input.houseNameNumber);
  const addressLine2 = normalizeOptionalText(input.addressLine2);
  const addressLine3 = normalizeOptionalText(input.addressLine3);
  const county = normalizeOptionalText(input.county);
  const state = normalizeOptionalText(input.state);
  const providerName = normalizeOptionalText(input.providerName);
  const providerPlaceId = normalizeOptionalText(input.providerPlaceId);
  const latitude = input.latitude === null ? null : Number(input.latitude);
  const longitude = input.longitude === null ? null : Number(input.longitude);

  if (!["registered_pho", "operational"].includes(input.addressType)) {
    throw new SetupValidationError("Unsupported address type.");
  }
  if (!addressLine1) {
    throw new SetupValidationError("Address line 1 is required.");
  }
  if (!cityTown) {
    throw new SetupValidationError("City / Town is required.");
  }
  if (!postcode) {
    throw new SetupValidationError("Postcode is required.");
  }
  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw new SetupValidationError("Country code must be a two-letter ISO code.");
  }
  if (!countryName) {
    throw new SetupValidationError("Country name is required.");
  }

  if (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) {
    throw new SetupValidationError("Latitude must be between -90 and 90.");
  }

  if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
    throw new SetupValidationError("Longitude must be between -180 and 180.");
  }

  return {
    addressType: input.addressType,
    formattedAddress: normalizeText(input.formattedAddress) || composeAddress(input),
    houseNameNumber,
    addressLine1,
    addressLine2,
    addressLine3,
    cityTown,
    county,
    state,
    postcode,
    countryCode,
    countryName,
    latitude,
    longitude,
    providerName,
    providerPlaceId
  };
}

function composeAddress(address: Pick<OperatorAddressInput,
  "houseNameNumber" | "addressLine1" | "addressLine2" | "addressLine3" |
  "cityTown" | "county" | "state" | "postcode" | "countryName"
>): string {
  const street = [address.houseNameNumber, address.addressLine1]
    .map(normalizeText)
    .filter(Boolean)
    .join(" ");
  const parts = [
    street,
    address.addressLine2,
    address.addressLine3,
    address.cityTown,
    address.county,
    address.state,
    address.postcode,
    address.countryName
  ].map(normalizeText);
  const seen = new Set<string>();
  return parts.filter((part) => {
    const key = part.toLocaleLowerCase("en-GB");
    if (!part || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(", ");
}

function validateLicence(input: OperatorLicenceInput): OperatorLicenceInput {
  const licenceNumber = normalizeText(input.licenceNumber);
  const licensingAuthorityId = normalizeText(input.licensingAuthorityId);
  const validFrom = toDateIsoDay(input.validFrom);
  const validTo = normalizeOptionalText(input.validTo);
  const validToIso = validTo ? toDateIsoDay(validTo) : null;

  if (!licenceNumber) {
    throw new SetupValidationError("Licence number is required.");
  }
  if (!licensingAuthorityId) {
    throw new SetupValidationError("Licensing authority is required.");
  }
  if (validToIso && validToIso <= validFrom) {
    throw new SetupValidationError("Valid-to date must be later than valid-from date.");
  }

  return {
    licenceNumber,
    licensingAuthorityId,
    validFrom,
    validTo: validToIso
  };
}

function normalizeActor(actor: SetupActor): SetupActor {
  return {
    userId: normalizeText(actor.userId),
    email: normalizeUserEmail(actor.email),
    roles: Array.isArray(actor.roles) ? actor.roles.map((role) => normalizeText(role)).filter(Boolean) : []
  };
}

async function readBootstrap(runner?: Queryable): Promise<{
  status: "pending" | "completed";
  installerUserId: string | null;
  installerEmailNormalized: string | null;
} | null> {
  const result = await query<{
    status: "pending" | "completed";
    installer_user_id: string | null;
    installer_email_normalized: string | null;
  }>(
    `SELECT status, installer_user_id, installer_email_normalized
       FROM system_setup_bootstrap
      WHERE bootstrap_key = $1
      LIMIT 1`,
    [INITIAL_BOOTSTRAP_KEY],
    runner
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    status: row.status,
    installerUserId: row.installer_user_id,
    installerEmailNormalized: row.installer_email_normalized
  };
}

export async function getBootstrapState(runner?: Queryable): Promise<{
  status: "pending" | "completed";
  installerUserId: string | null;
  installerEmailNormalized: string | null;
} | null> {
  return readBootstrap(runner);
}

async function writeSetupStep(
  step: SetupStep,
  actor: SetupActor,
  client: Queryable
): Promise<void> {
  const now = new Date().toISOString();
  await query(
    `INSERT INTO system_setup_steps
      (setup_key, step_key, completed_at, completed_by_user_id, completed_by_user_email)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (setup_key, step_key)
     DO UPDATE SET
       completed_at = EXCLUDED.completed_at,
       completed_by_user_id = EXCLUDED.completed_by_user_id,
       completed_by_user_email = EXCLUDED.completed_by_user_email`,
    [INITIAL_SETUP_KEY, step, now, actor.userId || null, actor.email || null],
    client
  );
}

export async function appendSetupAuditEvent(input: {
  eventName: string;
  actor: SetupActor;
  summary: string;
  operatorId?: string | null;
  metadata?: unknown;
  client?: Queryable;
}): Promise<void> {
  const actor = normalizeActor(input.actor);
  await query(
    `INSERT INTO system_setup_audit_events
      (id, occurred_at, event_name, actor_user_id, actor_user_email, setup_key, operator_id, summary, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      randomUUID(),
      new Date().toISOString(),
      input.eventName,
      actor.userId || null,
      actor.email || null,
      INITIAL_SETUP_KEY,
      input.operatorId || null,
      input.summary,
      JSON.stringify(input.metadata ?? {})
    ],
    input.client
  );
}

async function getSetupStateRow(
  runner?: Queryable
): Promise<{ id: string; operator_id: string; status: string } | null> {
  const result = await query<{ id: string; operator_id: string; status: string }>(
    `SELECT id, operator_id, status
       FROM system_setup_state
      WHERE setup_key = $1
      LIMIT 1`,
    [INITIAL_SETUP_KEY],
    runner
  );
  return result.rows[0] ?? null;
}

async function getOperatorOverview(
  operatorId: string,
  runner?: Queryable
): Promise<SetupOverview["operator"]> {
  const result = await query<{
    id: string;
    legal_name: string;
    trading_name: string | null;
    license_holder_name: string;
    status: string;
  }>(
    `SELECT id, legal_name, trading_name, license_holder_name, status
       FROM operators
      WHERE id = $1
      LIMIT 1`,
    [operatorId],
    runner
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    legalName: row.legal_name,
    tradingName: row.trading_name,
    licenceHolderName: row.license_holder_name,
    status: row.status
  };
}

async function getLatestLicence(
  operatorId: string,
  runner?: Queryable
): Promise<SetupOverview["licence"]> {
  const result = await query<{
    id: string;
    licence_number: string;
    licensing_authority_id: string | null;
    valid_from: string;
    valid_to: string | null;
    status: string;
  }>(
    `SELECT id, licence_number, licensing_authority_id, valid_from::text, valid_to::text, status
       FROM operator_licences
      WHERE operator_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [operatorId],
    runner
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    licenceNumber: row.licence_number,
    licensingAuthorityId: row.licensing_authority_id,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    status: row.status
  };
}

async function getLatestLicenceDocument(
  licenceId: string,
  runner?: Queryable
): Promise<SetupOverview["latestDocument"]> {
  const result = await query<{
    id: string;
    original_filename: string;
    mime_type: string;
    byte_size: number | string;
    checksum: string;
    content: Buffer | null;
    uploaded_at: string;
  }>(
    `SELECT id, original_filename, mime_type, byte_size, checksum, content, uploaded_at
       FROM operator_licence_documents
      WHERE licence_id = $1 AND is_latest = TRUE
      LIMIT 1`,
    [licenceId],
    runner
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  if (!Buffer.isBuffer(row.content)) {
    return null;
  }
  try {
    validateLicenceDocumentFile({
      originalname: row.original_filename,
      mimetype: row.mime_type,
      size: Number(row.byte_size),
      buffer: row.content
    });
  } catch (error) {
    if (error instanceof SetupValidationError) {
      return null;
    }
    throw error;
  }
  if (row.checksum !== checksumSha256(row.content)) {
    return null;
  }
  return {
    id: row.id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    uploadedAt: row.uploaded_at
  };
}

export async function getSetupOverview(runner?: Queryable): Promise<SetupOverview> {
  const bootstrap = await readBootstrap(runner);
  const setupState = await getSetupStateRow(runner);
  const operatorId = setupState?.operator_id ?? null;
  const operator = operatorId ? await getOperatorOverview(operatorId, runner) : null;
  const addressResult = operatorId
    ? await query<{
        address_type: "registered_pho" | "operational";
        formatted_address: string | null;
        house_name_number: string | null;
        address_line1: string | null;
        address_line2: string | null;
        address_line3: string | null;
        city_town: string | null;
        county: string | null;
        state: string | null;
        postcode: string | null;
        country_code: string | null;
        country_name: string | null;
        latitude: number | null;
        longitude: number | null;
        provider_name: string | null;
        provider_place_id: string | null;
      }>(
        `SELECT address_type, formatted_address, house_name_number, address_line1, address_line2, address_line3,
                city_town, county, state, postcode, country_code, country_name, latitude, longitude, provider_name, provider_place_id
           FROM operator_addresses
          WHERE operator_id = $1`,
        [operatorId],
        runner
      )
    : {
        rows: [] as Array<{
          address_type: "registered_pho" | "operational";
          formatted_address: string | null;
          house_name_number: string | null;
          address_line1: string | null;
          address_line2: string | null;
          address_line3: string | null;
          city_town: string | null;
          county: string | null;
          state: string | null;
          postcode: string | null;
          country_code: string | null;
          country_name: string | null;
          latitude: number | null;
          longitude: number | null;
          provider_name: string | null;
          provider_place_id: string | null;
        }>
      };
  const addressByType = new Map(
    addressResult.rows.map((row) => [row.address_type, row] as const)
  );
  const toAddressInput = (
    addressType: "registered_pho" | "operational"
  ): OperatorAddressInput | null => {
    const source = addressByType.get(addressType);
    if (!source) {
      return null;
    }
    return {
      addressType,
      formattedAddress: source.formatted_address || composeAddress({
        houseNameNumber: source.house_name_number,
        addressLine1: source.address_line1 || "",
        addressLine2: source.address_line2,
        addressLine3: source.address_line3,
        cityTown: source.city_town || "",
        county: source.county,
        state: source.state,
        postcode: source.postcode || "",
        countryName: source.country_name || ""
      }),
      houseNameNumber: source.house_name_number,
      addressLine1: source.address_line1 || "",
      addressLine2: source.address_line2,
      addressLine3: source.address_line3,
      cityTown: source.city_town || "",
      county: source.county,
      state: source.state,
      postcode: source.postcode || "",
      countryCode: source.country_code || "",
      countryName: source.country_name || "",
      latitude: source.latitude,
      longitude: source.longitude,
      providerName: source.provider_name,
      providerPlaceId: source.provider_place_id
    };
  };
  const registeredAddress = toAddressInput("registered_pho");
  const operationalAddress = toAddressInput("operational");
  const isValidAddress = (address: OperatorAddressInput | null): boolean => {
    if (!address) {
      return false;
    }
    try {
      validateAddress(address);
      return true;
    } catch (error) {
      if (error instanceof SetupValidationError) {
        return false;
      }
      throw error;
    }
  };
  const registeredAddressComplete = isValidAddress(registeredAddress);
  const operationalAddressComplete = isValidAddress(operationalAddress);
  const licence = operatorId ? await getLatestLicence(operatorId, runner) : null;
  const latestDocument = licence ? await getLatestLicenceDocument(licence.id, runner) : null;
  let licenceComplete = false;
  if (licence) {
    try {
      validateLicence({
        licenceNumber: licence.licenceNumber,
        licensingAuthorityId: licence.licensingAuthorityId || "",
        validFrom: licence.validFrom,
        validTo: licence.validTo
      });
      const authority = await query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM licensing_authorities WHERE id = $1 AND active = TRUE
         ) AS exists`,
        [licence.licensingAuthorityId],
        runner
      );
      licenceComplete = Boolean(authority.rows[0]?.exists);
    } catch (error) {
      if (!(error instanceof SetupValidationError)) {
        throw error;
      }
    }
  }

  let currentStep: SetupStep = "bootstrap_superuser";
  if (setupState?.status === "completed") {
    currentStep = "completed";
  } else if (!bootstrap || bootstrap.status !== "completed") {
    currentStep = "bootstrap_superuser";
  } else if (!operator) {
    currentStep = "operator_profile";
  } else if (!registeredAddressComplete) {
    currentStep = "registered_pho_address";
  } else if (!operationalAddressComplete) {
    currentStep = "operational_address";
  } else if (!licenceComplete) {
    currentStep = "pho_licence";
  } else if (!latestDocument) {
    currentStep = "licence_document";
  } else {
    currentStep = "review_confirmation";
  }

  return {
    bootstrapCompleted: bootstrap?.status === "completed",
    setupCompleted: setupState?.status === "completed",
    currentStep,
    operatorId,
    operator,
    addresses: {
      registeredPho: registeredAddressComplete,
      operational: operationalAddressComplete
    },
    addressDetails: {
      registeredPho: registeredAddress,
      operational: operationalAddress
    },
    licence,
    latestDocument
  };
}

export function isSetupAdministrationRole(roles: string[]): boolean {
  return roles.includes("superuser") || roles.includes("admin");
}

function parseAllowedBootstrapEmails(): string[] {
  const raw = String(process.env.INITIAL_SETUP_ALLOWED_EMAILS || "");
  return raw
    .split(",")
    .map((entry) => normalizeUserEmail(entry))
    .filter(Boolean);
}

async function resolveUserByIdOrEmail(
  userId: string,
  normalizedEmail: string,
  runner: Queryable
): Promise<{ id: string; email: string }> {
  const byId = await query<{ id: string; email: string }>(
    `SELECT id, email
       FROM users
      WHERE id::text = $1
      LIMIT 1`,
    [userId],
    runner
  );
  if (byId.rows[0]) {
    return byId.rows[0];
  }

  const byEmail = await query<{ id: string; email: string }>(
    `SELECT id, email
       FROM users
      WHERE lower(email) = $1
      LIMIT 1`,
    [normalizedEmail],
    runner
  );
  if (byEmail.rows[0]) {
    return byEmail.rows[0];
  }

  const inserted = await query<{ id: string; email: string }>(
    `INSERT INTO users (email) VALUES ($1) RETURNING id, email`,
    [normalizedEmail],
    runner
  );
  return inserted.rows[0];
}

async function resolveRoleIdByKey(roleKey: string, runner: Queryable): Promise<number | null> {
  const result = await query<{ id: number }>(
    `SELECT id
       FROM roles
      WHERE key = $1
      LIMIT 1`,
    [roleKey],
    runner
  );
  return result.rows[0]?.id ?? null;
}

export async function bootstrapRealInstallerSuperuser(input: {
  actor: SetupActor;
  installerEmail: string;
  name?: unknown;
  surname?: unknown;
}): Promise<void> {
  const actor = normalizeActor(input.actor);
  const installerEmail = normalizeUserEmail(input.installerEmail);

  if (!actor.userId || !actor.email) {
    throw new SetupValidationError("An authenticated installer session is required.");
  }
  if (!installerEmail) {
    throw new SetupValidationError("Installer email is required.");
  }
  if (installerEmail !== actor.email) {
    throw new SetupValidationError(
      "Installer email must match the currently authenticated account to verify ownership."
    );
  }

  const allowedBootstrapEmails = parseAllowedBootstrapEmails();
  if (
    !actor.roles.includes("superuser") &&
    allowedBootstrapEmails.length > 0 &&
    !allowedBootstrapEmails.includes(installerEmail)
  ) {
    throw new SetupValidationError(
      "This account is not allowed for initial superuser bootstrap. Configure INITIAL_SETUP_ALLOWED_EMAILS."
    );
  }

  await withTransaction(async (client) => {
    await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [INITIAL_BOOTSTRAP_KEY], client);
    const bootstrap = await readBootstrap(client);
    if (bootstrap?.status === "completed") {
      if (bootstrap.installerUserId !== actor.userId) {
        throw new SetupValidationError("Initial superuser bootstrap has already been completed.");
      }
      return;
    }

    let displayName: string;
    try {
      const name = normalizeStaffDisplayName(input.name);
      const surname = normalizeStaffDisplayName(input.surname);
      if (!name || !surname) {
        throw new SetupValidationError("Name and Surname are required for the initial administrator.");
      }
      displayName = normalizeStaffDisplayName(`${name} ${surname}`)!;
    } catch (error) {
      throw new SetupValidationError(error instanceof Error ? error.message : "Enter a valid Name and Surname.");
    }

    const superuserRoleId = await resolveRoleIdByKey("superuser", client);
    if (!superuserRoleId) {
      throw new MissingAuthRoleError(["superuser"]);
    }

    const user = await resolveUserByIdOrEmail(actor.userId, installerEmail, client);
    if (String(user.id) !== actor.userId || normalizeUserEmail(user.email) !== installerEmail) {
      throw new SetupValidationError("The installer account must match the authenticated account ID and email.");
    }
    await query(
      `INSERT INTO user_roles (user_id, role_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [user.id, superuserRoleId],
      client
    );

    const profileSaved = await updateStaffDisplayName(String(user.id), displayName, {
      email: actor.email,
      roles: [...actor.roles, "superuser"],
      permissions: []
    }, client);
    if (!profileSaved) {
      throw new SetupValidationError("The administrator profile could not be saved.");
    }

    const now = new Date().toISOString();
    await query(
      `INSERT INTO system_setup_bootstrap
        (id, bootstrap_key, status, installer_user_id, installer_email_normalized, created_at, updated_at, completed_at)
       VALUES ($1, $2, 'completed', $3, $4, $5, $5, $5)
       ON CONFLICT (bootstrap_key)
       DO UPDATE SET
         status = 'completed',
         installer_user_id = EXCLUDED.installer_user_id,
         installer_email_normalized = EXCLUDED.installer_email_normalized,
         updated_at = EXCLUDED.updated_at,
         completed_at = EXCLUDED.completed_at`,
      [randomUUID(), INITIAL_BOOTSTRAP_KEY, user.id, installerEmail, now],
      client
    );

    await writeSetupStep("bootstrap_superuser", actor, client);
    await appendSetupAuditEvent({
      eventName: "bootstrap_superuser_completed",
      actor,
      summary: "Initial superuser bootstrap completed for verified installer account.",
      metadata: {
        installerUserId: user.id,
        installerEmail
      },
      client
    });
  });
}

async function resolveOrCreateSetupOperator(
  profile: OperatorProfileInput,
  actor: SetupActor,
  client: Queryable
): Promise<string> {
  const setupState = await getSetupStateRow(client);
  const now = new Date().toISOString();

  if (setupState?.operator_id) {
    await query(
      `UPDATE operators
          SET legal_name = $2,
              trading_name = $3,
              license_holder_name = $4,
              status = CASE WHEN status = 'setup_required' THEN 'trial' ELSE status END,
              trial_started_at = COALESCE(trial_started_at, $5::text),
              trial_ends_at = COALESCE(trial_ends_at, ($5::text::timestamptz + INTERVAL '1 month')::text),
              updated_by_user_id = $6,
              updated_by_user_email = $7,
              updated_at = $8
        WHERE id = $1`,
      [
        setupState.operator_id,
        profile.legalName,
        profile.tradingName,
        profile.licenceHolderName,
        now,
        actor.userId || null,
        actor.email || null,
        now
      ],
      client
    );
    return setupState.operator_id;
  }

  const operatorId = randomUUID();
  await query(
    `INSERT INTO operators
      (id, legal_name, trading_name, license_holder_name, status, trial_started_at, trial_ends_at, created_by_user_id, created_by_user_email, updated_by_user_id, updated_by_user_email, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'trial', $5::text, ($5::text::timestamptz + INTERVAL '1 month')::text, $6, $7, $6, $7, $8, $8)`,
    [
      operatorId,
      profile.legalName,
      profile.tradingName,
      profile.licenceHolderName,
      now,
      actor.userId || null,
      actor.email || null,
      now
    ],
    client
  );

  await query(
    `INSERT INTO system_setup_state
      (id, operator_id, setup_key, status, started_at, started_by_user_id, started_by_user_email, last_edited_at, last_edited_by_user_id, last_edited_by_user_email)
     VALUES ($1, $2, $3, 'in_progress', $4, $5, $6, $4, $5, $6)
     ON CONFLICT (setup_key)
     DO UPDATE SET
       operator_id = EXCLUDED.operator_id,
       status = CASE
         WHEN system_setup_state.status = 'completed' THEN system_setup_state.status
         ELSE 'in_progress'
       END,
       started_at = COALESCE(system_setup_state.started_at, EXCLUDED.started_at),
       started_by_user_id = COALESCE(system_setup_state.started_by_user_id, EXCLUDED.started_by_user_id),
       started_by_user_email = COALESCE(system_setup_state.started_by_user_email, EXCLUDED.started_by_user_email),
       last_edited_at = EXCLUDED.last_edited_at,
       last_edited_by_user_id = EXCLUDED.last_edited_by_user_id,
       last_edited_by_user_email = EXCLUDED.last_edited_by_user_email`,
    [randomUUID(), operatorId, INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
    client
  );

  return operatorId;
}

export type SetupEditOptions = {
  postSetup?: boolean;
};

function assertSetupEditable(status: string | null | undefined, options?: SetupEditOptions): void {
  if (options?.postSetup) {
    if (status !== "completed") {
      throw new SetupValidationError("Operator settings can be edited only after initial setup is completed.");
    }
    return;
  }
  if (status === "completed") {
    throw new SetupValidationError("Initial setup is already completed and locked.");
  }
}

// Post-setup: the PHO licence is active only when its authority is active and a current document exists.
async function syncPostSetupLicenceStatus(
  licenceId: string,
  actor: SetupActor,
  client: PoolClient
): Promise<{ previousStatus: string; status: string }> {
  const normalizedActor = normalizeActor(actor);
  const current = await query<{ status: string; authority_active: boolean; has_document: boolean }>(
    `SELECT ol.status,
            COALESCE(la.active, FALSE) AS authority_active,
            EXISTS (
              SELECT 1 FROM operator_licence_documents d
               WHERE d.licence_id = ol.id AND d.is_latest = TRUE
                 AND d.content IS NOT NULL
            ) AS has_document
       FROM operator_licences ol
       LEFT JOIN licensing_authorities la ON la.id = ol.licensing_authority_id
      WHERE ol.id = $1`,
    [licenceId],
    client
  );
  const row = current.rows[0];
  if (!row) {
    throw new SetupValidationError("PHO licence was not found.");
  }
  const status = row.authority_active && row.has_document ? "active" : "draft";
  if (status !== row.status) {
    const now = new Date().toISOString();
    await query(
      `UPDATE operator_licences
          SET status = $2,
              updated_by_user_id = $3,
              updated_by_user_email = $4,
              updated_at = $5
        WHERE id = $1`,
      [licenceId, status, normalizedActor.userId || null, normalizedActor.email || null, now],
      client
    );
    await query(
      `INSERT INTO operator_licence_history
        (id, licence_id, event_type, actor_user_id, actor_user_email, previous_status, next_status, summary, metadata, occurred_at)
       VALUES ($1, $2, 'status_changed', $3, $4, $5, $6, $7, '{}'::jsonb, $8)`,
      [
        randomUUID(),
        licenceId,
        normalizedActor.userId || null,
        normalizedActor.email || null,
        row.status,
        status,
        `PHO licence status changed from ${row.status} to ${status}.`,
        now
      ],
      client
    );
  }
  return { previousStatus: row.status, status };
}

// Appends a full snapshot of the operator, its addresses and PHO licences after a post-setup change.
export async function appendOperatorConfigurationHistory(
  operatorId: string,
  changeType: string,
  actor: SetupActor,
  client: PoolClient
): Promise<void> {
  const normalizedActor = normalizeActor(actor);
  await client.query(
    `INSERT INTO operator_configuration_history
      (id, version, change_type, configuration, actor_user_id, actor_email, occurred_at)
     SELECT $1, COALESCE(MAX(version), 0) + 1, $2,
       jsonb_build_object(
         'operator', (SELECT to_jsonb(o) FROM operators o WHERE o.id = $3),
         'addresses', COALESCE((SELECT jsonb_agg(to_jsonb(a)) FROM operator_addresses a WHERE a.operator_id = $3), '[]'::jsonb),
         'licences', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM operator_licences l WHERE l.operator_id = $3 AND l.licence_type = 'pho'), '[]'::jsonb),
         'branding', (SELECT to_jsonb(b) - 'logo_data' FROM operator_branding_settings b WHERE b.operator_id = $3)
       ),
       $4, $5, $6
     FROM operator_configuration_history`,
    [
      randomUUID(),
      changeType,
      operatorId,
      normalizedActor.userId || null,
      normalizedActor.email || null,
      new Date().toISOString()
    ]
  );
}

export async function saveOperatorProfile(
  actorInput: SetupActor,
  profileInput: OperatorProfileInput,
  options?: SetupEditOptions
): Promise<string> {
  const actor = normalizeActor(actorInput);
  const profile = validateOperatorProfile(profileInput);
  const bootstrap = await readBootstrap();
  if (!bootstrap || bootstrap.status !== "completed") {
    throw new SetupValidationError("Complete superuser bootstrap before editing operator profile.");
  }

  return withTransaction(async (client) => {
    const setupState = await getSetupStateRow(client);
    assertSetupEditable(setupState?.status, options);

    const operatorId = await resolveOrCreateSetupOperator(profile, actor, client);
    const now = new Date().toISOString();
    await query(
      `UPDATE system_setup_state
          SET status = CASE WHEN status = 'completed' THEN status ELSE 'in_progress' END,
              last_edited_at = $2,
              last_edited_by_user_id = $3,
              last_edited_by_user_email = $4
        WHERE setup_key = $1`,
      [INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
      client
    );
    if (!options?.postSetup) {
      await writeSetupStep("operator_profile", actor, client);
    }
    if (options?.postSetup) {
      await appendOperatorConfigurationHistory(operatorId, "profile_saved", actor, client);
    }
    await appendSetupAuditEvent({
      eventName: "operator_profile_saved",
      actor,
      operatorId,
      summary: "Operator profile saved.",
      metadata: {
        legalName: profile.legalName,
        tradingName: profile.tradingName,
        licenceHolderName: profile.licenceHolderName,
        status: "trial"
      },
      client
    });
    return operatorId;
  });
}

function checksumSha256(data: Buffer): string {
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

export type OperationalVerificationOutcome = { verified: boolean; reason: string | null };

/** Human-readable reason why the operational address is not verified; null when it is verified. */
export function operationalVerificationReason(verification: OperationalPlaceVerification): string | null {
  if (verification.status === "verified") return null;
  if (verification.status === "outside_uk") return "The address is outside the United Kingdom.";
  switch (verification.reason) {
    case "no-place-id": return "Select the address from the Google suggestions. Typed addresses cannot be verified.";
    case "api-key-missing": return "The Google Maps server key is not configured on the server (GOOGLE_MAPS_SERVER_API_KEY).";
    case "google-error": return "Google rejected the place lookup. Check the server key and that Places API (New) is enabled.";
    case "timeout-or-network": return "The server could not reach Google Places. Try again.";
    case "incomplete-place": return "Google returned no usable address details for this place. Select another suggestion.";
    default: return "The address could not be verified.";
  }
}

const EDITABLE_PLACE_DETAILS = ["houseNameNumber", "addressLine2", "addressLine3", "county", "state"] as const;

/**
 * Uses the server-verified place, keeping only the details the operator corrected by hand. Other submitted
 * values are ignored because the browser may have received them from Google in another language.
 */
function withEditedDetails(input: OperatorAddressInput, place: VerifiedOperationalPlace): OperatorAddressInput {
  const address: OperatorAddressInput = { addressType: "operational", ...place };
  for (const field of EDITABLE_PLACE_DETAILS) {
    if (!input.editedDetails?.includes(field)) continue;
    const value = normalizeOptionalText(input[field]);
    if (value === normalizeOptionalText(place[field])) continue;
    address[field] = value;
    // Google's formatted address no longer matches; validateAddress composes a new one.
    address.formattedAddress = "";
  }
  return address;
}

export async function saveOperatorAddress(
  actorInput: SetupActor,
  inputAddress: OperatorAddressInput,
  verifyPlace: (placeId: string) => Promise<OperationalPlaceVerification> = verifyGoogleOperationalPlace,
  options?: SetupEditOptions
): Promise<OperationalVerificationOutcome> {
  const actor = normalizeActor(actorInput);
  let addressInput = inputAddress;
  let coordinatesVerified = false;
  let lastVerificationReason: string | null = null;
  if (inputAddress.addressType === "operational") {
    const submittedPlaceId = normalizeOptionalText(inputAddress.providerPlaceId);
    const verification = submittedPlaceId
      ? await verifyPlace(submittedPlaceId)
      : { status: "unverified" as const, reason: "no-place-id" as const };
    lastVerificationReason = operationalVerificationReason(verification);
    if (verification.status === "outside_uk") {
      throw new SetupValidationError("Select an operational address in the United Kingdom.");
    }
    if (verification.status === "verified") {
      addressInput = withEditedDetails(inputAddress, verification.address);
      coordinatesVerified = true;
    } else {
      addressInput = {
        ...inputAddress,
        formattedAddress: "",
        latitude: null,
        longitude: null,
        providerName: null,
        providerPlaceId: null
      };
    }
  }
  const address = validateAddress(addressInput);

  await withTransaction(async (client) => {
    const state = await getSetupStateRow(client);
    if (!state?.operator_id) {
      throw new SetupValidationError("Complete operator profile before saving addresses.");
    }
    assertSetupEditable(state.status, options);

    const now = new Date().toISOString();
    await query(
      `INSERT INTO operator_addresses
        (id, operator_id, address_type, formatted_address, house_name_number, address_line1, address_line2, address_line3,
         city_town, county, state, postcode, country_code, country_name, latitude, longitude, provider_name, provider_place_id,
         coordinates_verified, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20)
       ON CONFLICT (operator_id, address_type)
       DO UPDATE SET
         formatted_address = EXCLUDED.formatted_address,
         house_name_number = EXCLUDED.house_name_number,
         address_line1 = EXCLUDED.address_line1,
         address_line2 = EXCLUDED.address_line2,
         address_line3 = EXCLUDED.address_line3,
         city_town = EXCLUDED.city_town,
         county = EXCLUDED.county,
         state = EXCLUDED.state,
         postcode = EXCLUDED.postcode,
         country_code = EXCLUDED.country_code,
         country_name = EXCLUDED.country_name,
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude,
         provider_name = EXCLUDED.provider_name,
         provider_place_id = EXCLUDED.provider_place_id,
         coordinates_verified = EXCLUDED.coordinates_verified,
         updated_at = EXCLUDED.updated_at`,
      [
        randomUUID(),
        state.operator_id,
        address.addressType,
        address.formattedAddress,
        address.houseNameNumber,
        address.addressLine1,
        address.addressLine2,
        address.addressLine3,
        address.cityTown,
        address.county,
        address.state,
        address.postcode,
        address.countryCode,
        address.countryName,
        address.latitude,
        address.longitude,
        address.providerName,
        address.providerPlaceId,
        coordinatesVerified,
        now
      ],
      client
    );

    await query(
      `UPDATE system_setup_state
          SET last_edited_at = $2,
              last_edited_by_user_id = $3,
              last_edited_by_user_email = $4
        WHERE setup_key = $1`,
      [INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
      client
    );
    if (!options?.postSetup) {
      await writeSetupStep(
        address.addressType === "registered_pho" ? "registered_pho_address" : "operational_address",
        actor,
        client
      );
    }
    if (options?.postSetup) {
      await appendOperatorConfigurationHistory(state.operator_id, `address_${address.addressType}_saved`, actor, client);
    }
    await appendSetupAuditEvent({
      eventName: "operator_address_saved",
      actor,
      operatorId: state.operator_id,
      summary: `Operator ${address.addressType} address saved.`,
      metadata: {
        addressType: address.addressType,
        postcode: address.postcode,
        countryCode: address.countryCode
      },
      client
    });
  });
  return { verified: coordinatesVerified, reason: lastVerificationReason };
}

export async function saveOperatorLicence(
  actorInput: SetupActor,
  inputLicence: OperatorLicenceInput,
  options?: SetupEditOptions
): Promise<string> {
  const actor = normalizeActor(actorInput);
  const licence = validateLicence(inputLicence);

  return withTransaction(async (client) => {
    const state = await getSetupStateRow(client);
    if (!state?.operator_id) {
      throw new SetupValidationError("Complete operator profile before saving licence.");
    }
    assertSetupEditable(state.status, options);

    const authorityExists = await query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM licensing_authorities WHERE id = $1 AND active = TRUE) AS exists`,
      [licence.licensingAuthorityId],
      client
    );
    if (!authorityExists.rows[0]?.exists) {
      throw new SetupValidationError("Selected licensing authority is not available.");
    }

    const existing = await query<{ id: string }>(
      `SELECT id
         FROM operator_licences
        WHERE operator_id = $1 AND licence_type = 'pho'
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [state.operator_id],
      client
    );
    const now = new Date().toISOString();
    const licenceId = existing.rows[0]?.id ?? randomUUID();

    if (existing.rows[0]) {
      // Wizard saves reset the licence to draft; post-setup edits keep the stored status and re-sync it below.
      await query(
        `UPDATE operator_licences
            SET licence_number = $2,
                licensing_authority_id = $3,
                valid_from = $4::date,
                valid_to = $5::date,
                status = CASE WHEN $9::boolean THEN status ELSE 'draft' END,
                updated_by_user_id = $6,
                updated_by_user_email = $7,
                updated_at = $8
          WHERE id = $1`,
        [
          licenceId,
          licence.licenceNumber,
          licence.licensingAuthorityId,
          licence.validFrom,
          licence.validTo,
          actor.userId || null,
          actor.email || null,
          now,
          Boolean(options?.postSetup)
        ],
        client
      );
    } else {
      await query(
        `INSERT INTO operator_licences
          (id, operator_id, licence_type, licence_number, licensing_authority_id, valid_from, valid_to, status, created_by_user_id, created_by_user_email, updated_by_user_id, updated_by_user_email, created_at, updated_at)
         VALUES ($1, $2, 'pho', $3, $4, $5::date, $6::date, 'draft', $7, $8, $7, $8, $9, $9)`,
        [
          licenceId,
          state.operator_id,
          licence.licenceNumber,
          licence.licensingAuthorityId,
          licence.validFrom,
          licence.validTo,
          actor.userId || null,
          actor.email || null,
          now
        ],
        client
      );
    }

    await query(
      `UPDATE system_setup_state
          SET last_edited_at = $2,
              last_edited_by_user_id = $3,
              last_edited_by_user_email = $4
        WHERE setup_key = $1`,
      [INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
      client
    );
    if (!options?.postSetup) {
      await writeSetupStep("pho_licence", actor, client);
    }
    const statusChange = options?.postSetup
      ? await syncPostSetupLicenceStatus(licenceId, actor, client)
      : null;
    if (options?.postSetup) {
      await appendOperatorConfigurationHistory(state.operator_id, "licence_saved", actor, client);
    }
    await appendSetupAuditEvent({
      eventName: existing.rows[0] ? "operator_licence_updated" : "operator_licence_created",
      actor,
      operatorId: state.operator_id,
      summary: "PHO licence saved.",
      metadata: {
        licenceId,
        licensingAuthorityId: licence.licensingAuthorityId,
        validFrom: licence.validFrom,
        validTo: licence.validTo,
        ...(statusChange ? { status: { before: statusChange.previousStatus, after: statusChange.status } } : {})
      },
      client
    });

    return licenceId;
  });
}

export function validateLicenceDocumentFile(file: {
  originalname: string;
  mimetype: string;
  size: number;
  buffer?: Buffer;
}): void {
  const allowedMime = new Set(["application/pdf", "image/jpeg", "image/png"]);
  if (!file || !file.buffer || file.size <= 0) {
    throw new SetupValidationError("Upload a non-empty licence document.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new SetupValidationError("Licence document must be 10 MB or smaller.");
  }
  if (!allowedMime.has(file.mimetype)) {
    throw new SetupValidationError("Only PDF, PNG, or JPEG licence documents are allowed.");
  }
  const content = file.buffer;
  const hasValidSignature =
    (file.mimetype === "application/pdf" && content.subarray(0, 5).toString("ascii") === "%PDF-") ||
    (file.mimetype === "image/png" && content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (file.mimetype === "image/jpeg" && content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff);
  if (!hasValidSignature) {
    throw new SetupValidationError("The uploaded file does not match a supported licence document format.");
  }
}

export async function saveOperatorLicenceDocument(
  actorInput: SetupActor,
  file: {
    originalname: string;
    mimetype: string;
    size: number;
    buffer: Buffer;
  },
  options?: SetupEditOptions
): Promise<void> {
  const actor = normalizeActor(actorInput);
  validateLicenceDocumentFile(file);

  await withTransaction(async (client) => {
    const state = await getSetupStateRow(client);
    if (!state?.operator_id) {
      throw new SetupValidationError("Complete licence details before uploading documents.");
    }
    assertSetupEditable(state.status, options);

    const licence = await getLatestLicence(state.operator_id, client);
    if (!licence) {
      throw new SetupValidationError("Create PHO licence details before document upload.");
    }

    const now = new Date().toISOString();
    await query(
      `UPDATE operator_licence_documents
          SET is_latest = FALSE,
              superseded_at = $2
        WHERE licence_id = $1
          AND is_latest = TRUE`,
      [licence.id, now],
      client
    );

    await query(
      `INSERT INTO operator_licence_documents
        (id, licence_id, original_filename, mime_type, byte_size, checksum, content, is_latest, uploaded_by_user_id, uploaded_by_user_email, uploaded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, $9, $10)`,
      [
        randomUUID(),
        licence.id,
        normalizeText(file.originalname) || "licence-document",
        file.mimetype,
        file.size,
        checksumSha256(file.buffer),
        file.buffer,
        actor.userId || null,
        actor.email || null,
        now
      ],
      client
    );

    await query(
      `INSERT INTO operator_licence_history
        (id, licence_id, event_type, actor_user_id, actor_user_email, previous_status, next_status, summary, metadata, occurred_at)
       VALUES ($1, $2, 'document_uploaded', $3, $4, NULL, NULL, $5, $6::jsonb, $7)`,
      [
        randomUUID(),
        licence.id,
        actor.userId || null,
        actor.email || null,
        "PHO licence document uploaded during initial setup.",
        JSON.stringify({
          mimeType: file.mimetype,
          byteSize: file.size
        }),
        now
      ],
      client
    );

    await query(
      `UPDATE system_setup_state
          SET last_edited_at = $2,
              last_edited_by_user_id = $3,
              last_edited_by_user_email = $4
        WHERE setup_key = $1`,
      [INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
      client
    );
    if (!options?.postSetup) {
      await writeSetupStep("licence_document", actor, client);
    }
    const statusChange = options?.postSetup
      ? await syncPostSetupLicenceStatus(licence.id, actor, client)
      : null;
    if (options?.postSetup) {
      await appendOperatorConfigurationHistory(state.operator_id, "licence_document_uploaded", actor, client);
    }
    await appendSetupAuditEvent({
      eventName: "operator_licence_document_uploaded",
      actor,
      operatorId: state.operator_id,
      summary: "PHO licence document uploaded.",
      metadata: {
        mimeType: file.mimetype,
        byteSize: file.size,
        ...(statusChange ? { status: { before: statusChange.previousStatus, after: statusChange.status } } : {})
      },
      client
    });
  });
}

async function upsertSystemTestAccount(input: {
  userId: string;
  roleKey: string;
  email: string;
  purpose: string;
  actor: SetupActor;
  client: Queryable;
}): Promise<void> {
  const now = new Date().toISOString();
  await query(
    `INSERT INTO system_test_accounts
      (id, user_id, role_key, email_normalized_snapshot, purpose, active, created_by_user_id, created_at, updated_at, deactivated_at, deactivated_by_user_id)
     VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $7, NULL, NULL)
     ON CONFLICT (user_id, role_key)
     DO UPDATE SET
       email_normalized_snapshot = EXCLUDED.email_normalized_snapshot,
       purpose = EXCLUDED.purpose,
       active = TRUE,
       updated_at = EXCLUDED.updated_at,
       deactivated_at = NULL,
       deactivated_by_user_id = NULL`,
    [
      randomUUID(),
      input.userId,
      input.roleKey,
      normalizeUserEmail(input.email),
      input.purpose,
      input.actor.userId || null,
      now
    ],
    input.client
  );
}

async function deactivateLegacyPrivilegedTestAccounts(actor: SetupActor, client: Queryable): Promise<void> {
  const roleRows = await query<{ id: number; key: string }>(
    `SELECT id, key FROM roles WHERE key IN ('superuser', 'admin')`,
    [],
    client
  );
  if (roleRows.rows.length === 0) {
    return;
  }

  for (const email of LEGACY_TEST_PRIVILEGED_EMAILS) {
    const userResult = await query<{ id: string }>(
      `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`,
      [normalizeUserEmail(email)],
      client
    );
    const user = userResult.rows[0];
    if (!user) {
      continue;
    }

    await query(
      `DELETE FROM user_roles
        WHERE user_id = $1
          AND role_id = ANY($2::int[])`,
      [user.id, roleRows.rows.map((row) => row.id)],
      client
    );

    const now = new Date().toISOString();
    for (const roleRow of roleRows.rows) {
      await query(
        `INSERT INTO system_test_accounts
          (id, user_id, role_key, email_normalized_snapshot, purpose, active, created_by_user_id, created_at, updated_at, deactivated_at, deactivated_by_user_id)
         VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, $7, $7, $6)
         ON CONFLICT (user_id, role_key)
         DO UPDATE SET
           active = FALSE,
           updated_at = EXCLUDED.updated_at,
           deactivated_at = EXCLUDED.deactivated_at,
           deactivated_by_user_id = EXCLUDED.deactivated_by_user_id`,
        [
          randomUUID(),
          user.id,
          roleRow.key,
          normalizeUserEmail(email),
          "Deprecated privileged test bootstrap account. Access removed after setup completion.",
          actor.userId || null,
          now
        ],
        client
      );
    }
  }
}

export async function ensureRequiredTestRolesExist(runner?: Queryable): Promise<void> {
  const required = Array.from(new Set(SYSTEM_TEST_ACCOUNT_DEFINITIONS.map((item) => item.roleKey)));
  const result = await query<{ key: string }>(
    `SELECT key FROM roles WHERE key = ANY($1::text[])`,
    [required],
    runner
  );
  const available = new Set(result.rows.map((row) => row.key));
  const missing = required.filter((role) => !available.has(role));
  if (missing.length > 0) {
    throw new MissingAuthRoleError(missing);
  }
}

async function provisionSystemTestAccountsInTransaction(
  actor: SetupActor,
  client: Queryable
): Promise<void> {
  await ensureRequiredTestRolesExist(client);
  const roleRows = await query<{ id: number; key: string }>(
    `SELECT id, key FROM roles WHERE key = ANY($1::text[])`,
    [SYSTEM_TEST_ACCOUNT_DEFINITIONS.map((item) => item.roleKey)],
    client
  );
  const roleByKey = new Map(roleRows.rows.map((row) => [row.key, row.id]));

  for (const account of SYSTEM_TEST_ACCOUNT_DEFINITIONS) {
    const roleId = roleByKey.get(account.roleKey);
    if (!roleId) {
      throw new MissingAuthRoleError([account.roleKey]);
    }

    const user = await createOrReuseAuthUserByEmail(account.email, client);
    await query(
      `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [user.id, roleId],
      client
    );

    await upsertSystemTestAccount({
      userId: user.id,
      roleKey: account.roleKey,
      email: account.email,
      purpose: account.purpose,
      actor,
      client
    });

    await appendSetupAuditEvent({
      eventName: "test_account_registered",
      actor,
      summary: `System test account ensured for ${account.roleKey}.`,
      metadata: {
        userId: user.id,
        email: normalizeUserEmail(account.email),
        roleKey: account.roleKey
      },
      client
    });
  }

  await deactivateLegacyPrivilegedTestAccounts(actor, client);
}

export async function provisionSystemTestAccounts(actorInput: SetupActor): Promise<void> {
  const actor = normalizeActor(actorInput);
  await withTransaction(async (client) => {
    await provisionSystemTestAccountsInTransaction(actor, client);
  });
}

export async function completeInitialSetup(actorInput: SetupActor): Promise<void> {
  const actor = normalizeActor(actorInput);
  await withTransaction(async (client) => {
    const state = await getSetupStateRow(client);
    if (!state?.operator_id) {
      throw new SetupValidationError("Operator profile is required before setup completion.");
    }
    if (state.status === "completed") {
      return;
    }

    const overview = await getSetupOverview(client);
    if (!overview.bootstrapCompleted) {
      throw new SetupValidationError("Complete superuser bootstrap before setup completion.");
    }
    if (!overview.operator) {
      throw new SetupValidationError("Complete operator profile before setup completion.");
    }
    validateOperatorProfile({
      legalName: overview.operator.legalName,
      tradingName: overview.operator.tradingName,
      licenceHolderName: overview.operator.licenceHolderName,
      status: "trial"
    });
    if (!overview.addresses.registeredPho || !overview.addressDetails.registeredPho) {
      throw new SetupValidationError("A valid registered PHO address is required.");
    }
    validateAddress(overview.addressDetails.registeredPho);
    if (!overview.addresses.operational || !overview.addressDetails.operational) {
      throw new SetupValidationError("Select a valid operational address from Google Places.");
    }
    validateAddress(overview.addressDetails.operational);
    if (!overview.licence) {
      throw new SetupValidationError("PHO licence details are required.");
    }
    const licence = validateLicence({
      licenceNumber: overview.licence.licenceNumber,
      licensingAuthorityId: overview.licence.licensingAuthorityId || "",
      validFrom: overview.licence.validFrom,
      validTo: overview.licence.validTo
    });
    const authority = await query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM licensing_authorities WHERE id = $1 AND active = TRUE
       ) AS exists`,
      [licence.licensingAuthorityId],
      client
    );
    if (!authority.rows[0]?.exists) {
      throw new SetupValidationError("Select an active licensing authority before completing setup.");
    }
    if (!overview.latestDocument) {
      throw new SetupValidationError("A valid PHO licence document is required.");
    }

    await ensureRequiredTestRolesExist(client);
    await provisionSystemTestAccountsInTransaction(actor, client);

    const now = new Date().toISOString();
    const licenceStatusBefore = await query<{ id: string; status: string }>(
      `SELECT id, status FROM operator_licences WHERE operator_id = $1 AND licence_type = 'pho'`,
      [state.operator_id],
      client
    );
    const pho = licenceStatusBefore.rows[0];
    if (!pho) {
      throw new SetupValidationError("PHO licence details are required.");
    }
    await query(
      `UPDATE operator_licences
          SET status = 'active',
              updated_at = $3,
              updated_by_user_id = $4,
              updated_by_user_email = $5
        WHERE id = $1 AND operator_id = $2 AND licence_type = 'pho'`,
      [pho.id, state.operator_id, now, actor.userId || null, actor.email || null],
      client
    );
    await appendSetupAuditEvent({
      eventName: "operator_licence_activated",
      actor,
      operatorId: state.operator_id,
      summary: "PHO operator licence activated on setup completion.",
      metadata: {
        licenceId: pho.id,
        status: { before: pho.status, after: "active" }
      },
      client
    });

    await query(
      `UPDATE system_setup_state
          SET status = 'completed',
              completed_at = $2,
              completed_by_user_id = $3,
              completed_by_user_email = $4,
              last_edited_at = $2,
              last_edited_by_user_id = $3,
              last_edited_by_user_email = $4
        WHERE setup_key = $1`,
      [INITIAL_SETUP_KEY, now, actor.userId || null, actor.email || null],
      client
    );

    await writeSetupStep("review_confirmation", actor, client);
    await writeSetupStep("completed", actor, client);
    await appendSetupAuditEvent({
      eventName: "initial_setup_completed",
      actor,
      operatorId: state.operator_id,
      summary: "Initial system setup completed; operator remains in trial status pending licence or subscription activation.",
      metadata: {
        operatorId: state.operator_id
      },
      client
    });
  });
}

export type CleanupTarget = "bookings@romanairporttransfers.co.uk" | "roman.petrlik@hotmail.com";
export const CLEANUP_TARGETS: CleanupTarget[] = [
  "bookings@romanairporttransfers.co.uk",
  "roman.petrlik@hotmail.com"
];

export async function deactivateLegacyOperationalAccounts(
  actorInput: SetupActor,
  targets: CleanupTarget[]
): Promise<void> {
  const actor = normalizeActor(actorInput);
  const normalizedTargets = Array.from(new Set(targets.map((target) => normalizeUserEmail(target))));
  if (normalizedTargets.length === 0) {
    return;
  }

  const overview = await getSetupOverview();
  if (!overview.setupCompleted) {
    throw new SetupValidationError("Legacy account cleanup is available only after setup completion.");
  }

  await withTransaction(async (client) => {
    const roleRows = await query<{ id: number }>(
      `SELECT id FROM roles WHERE key = ANY($1::text[])`,
      [["superuser", "admin", "staff", "tech_support", "driver"]],
      client
    );

    for (const targetEmail of normalizedTargets) {
      const userResult = await query<{ id: string; email: string }>(
        `SELECT id, email FROM users WHERE lower(email) = $1 LIMIT 1`,
        [targetEmail],
        client
      );
      const user = userResult.rows[0];
      if (!user) {
        continue;
      }

      if (roleRows.rows.length > 0) {
        await query(
          `DELETE FROM user_roles WHERE user_id = $1 AND role_id = ANY($2::int[])`,
          [user.id, roleRows.rows.map((row) => row.id)],
          client
        );
      }

      await appendSetupAuditEvent({
        eventName: "legacy_account_cleanup_deactivated",
        actor,
        summary: `Legacy operational account deactivated for setup cleanup: ${targetEmail}.`,
        metadata: {
          userId: user.id,
          email: targetEmail
        },
        client
      });
    }
  });
}

export async function isActiveRegisteredTestAccountByEmail(email: string): Promise<boolean> {
  const normalized = normalizeUserEmail(email);
  if (!normalized) {
    return false;
  }
  const result = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM system_test_accounts
       WHERE email_normalized_snapshot = $1
         AND active = TRUE
     ) AS exists`,
    [normalized]
  );
  return Boolean(result.rows[0]?.exists);
}

export function isTestSinkEnabled(): boolean {
  const mode = normalizeText(process.env.TEST_NOTIFICATION_SINK_MODE || "").toLowerCase();
  return mode === "mailpit" || mode === "internal";
}

export async function assertSafeNotificationSinkForTestEmail(email: string): Promise<void> {
  const normalized = normalizeUserEmail(email);
  const isDefinedSystemTestAddress = SYSTEM_TEST_ACCOUNT_DEFINITIONS.some(
    (account) => normalizeUserEmail(account.email) === normalized
  );
  const isTestAccount =
    isDefinedSystemTestAddress || (await isActiveRegisteredTestAccountByEmail(normalized));
  if (isTestAccount && !isTestSinkEnabled()) {
    throw new SetupValidationError(
      "Test-account notification sink is not configured. Set TEST_NOTIFICATION_SINK_MODE=mailpit (or internal) before requesting access codes for test accounts."
    );
  }
}

export async function listSetupAuditEvents(limit = 100): Promise<
  Array<{
    occurredAt: string;
    eventName: string;
    actorUserEmail: string | null;
    summary: string;
  }>
> {
  const result = await query<{
    occurred_at: string;
    event_name: string;
    actor_user_email: string | null;
    summary: string;
  }>(
    `SELECT occurred_at, event_name, actor_user_email, summary
       FROM system_setup_audit_events
      ORDER BY occurred_at DESC
      LIMIT $1`,
    [Math.max(1, Math.min(500, limit))]
  );

  return result.rows.map((row) => ({
    occurredAt: row.occurred_at,
    eventName: row.event_name,
    actorUserEmail: row.actor_user_email,
    summary: row.summary
  }));
}
