import { optionalActorUserId } from "../services/actor-reference";
import { query } from "../database/connection";
import { INITIAL_SETUP_KEY } from "../services/system-setup";

/**
 * Per-operator module licences. RideMatrix is currently one installation with one operator
 * (system_setup_state.operator_id); keying entitlements by operator id lets them move to a
 * multi-operator subscription model without schema changes.
 */

export async function currentOperatorId(): Promise<string | null> {
  const result = await query<{ operator_id: string | null }>(
    "SELECT operator_id FROM system_setup_state WHERE setup_key = $1 LIMIT 1",
    [INITIAL_SETUP_KEY]
  );
  return result.rows[0]?.operator_id ?? null;
}

export async function isModuleEnabled(operatorId: string | null, moduleKey: string): Promise<boolean> {
  if (!operatorId) return false;
  const result = await query<{ enabled: boolean }>(
    "SELECT enabled FROM operator_module_entitlements WHERE operator_id = $1 AND module_key = $2",
    [operatorId, moduleKey]
  );
  return result.rows[0]?.enabled === true;
}

export async function setModuleEnabled(input: {
  operatorId: string;
  moduleKey: string;
  enabled: boolean;
  actorUserId: string | null;
}): Promise<void> {
  await query(
    `INSERT INTO operator_module_entitlements (operator_id, module_key, enabled, updated_by_user_id, updated_at)
     VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
     ON CONFLICT (operator_id, module_key) DO UPDATE
       SET enabled = EXCLUDED.enabled, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = CURRENT_TIMESTAMP`,
    [input.operatorId, input.moduleKey, input.enabled, optionalActorUserId(input.actorUserId)]
  );
}
