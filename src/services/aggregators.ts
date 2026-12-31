import { query, withTransaction } from "../database/connection";
import { createBusinessCustomer, getBusinessCustomer, type BusinessCustomerInput } from "./business-customers";

export type AggregatorFormat = "ots";

export type AggregatorRecord = {
  id: string;
  customerId: string;
  name: string;
  importFormat: AggregatorFormat;
  active: boolean;
  createdAt: string;
};

type AggregatorRow = {
  id: string;
  customer_id: string;
  name: string | null;
  import_format: AggregatorFormat;
  active: boolean;
  created_at: Date | string;
};

const SELECT = `
  SELECT a.id, a.customer_id, COALESCE(bc.registered_name, c.company, c.given_name) AS name,
         a.import_format, a.active, a.created_at
    FROM aggregators a
    JOIN customers c ON c.id = a.customer_id
    LEFT JOIN business_customers bc ON bc.customer_id = a.customer_id`;

function fromRow(row: AggregatorRow): AggregatorRecord {
  return {
    id: row.id,
    customerId: row.customer_id,
    name: row.name ?? "Aggregator",
    importFormat: row.import_format,
    active: row.active,
    createdAt: new Date(row.created_at).toISOString()
  };
}

export async function listAggregators(onlyActive = false): Promise<AggregatorRecord[]> {
  const result = await query<AggregatorRow>(
    `${SELECT} ${onlyActive ? "WHERE a.active" : ""} ORDER BY lower(COALESCE(bc.registered_name, c.company, c.given_name))`
  );
  return result.rows.map(fromRow);
}

export async function getAggregator(id: string): Promise<AggregatorRecord | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const result = await query<AggregatorRow>(`${SELECT} WHERE a.id = $1`, [id]);
  return result.rows[0] ? fromRow(result.rows[0]) : null;
}

/** Creates the aggregator's business customer record (the invoice payer) and registers it as an aggregator. */
export async function createAggregator(
  input: BusinessCustomerInput,
  actorAccountId: string,
  format: AggregatorFormat = "ots"
): Promise<AggregatorRecord> {
  const customer = await createBusinessCustomer(input);
  const created = await withTransaction(async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO aggregators (customer_id, import_format, created_by_account_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [customer.id, format, actorAccountId]
    );
    return result.rows[0].id;
  });
  const record = await getAggregator(created);
  if (!record) throw new Error("Aggregator could not be loaded after creation.");
  return record;
}

export async function getAggregatorBusiness(aggregator: AggregatorRecord): Promise<BusinessCustomerInput | null> {
  return getBusinessCustomer(aggregator.customerId);
}

/** Existing non-cancelled booking with this aggregator reference, if any. */
export async function findAggregatorBookingByReference(
  aggregatorId: string,
  externalReference: string
): Promise<{ id: string; reference: string } | null> {
  const result = await query<{ id: string; reference: string }>(
    `SELECT id, reference FROM customer_bookings
      WHERE aggregator_id = $1 AND external_reference = $2 AND status <> 'Cancelled'
      LIMIT 1`,
    [aggregatorId, externalReference]
  );
  return result.rows[0] ?? null;
}
