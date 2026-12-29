import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MIGRATIONS } from "../database/migrations";
import {
  actorUserId,
  assertActorUserId,
  clearActorLabelCache,
  deriveShortName,
  FORMER_USER_LABEL,
  resolveActorLabels,
  SYSTEM_ACTOR_LABEL,
  UNKNOWN_USER_LABEL
} from "./actor-reference";

const SRC_ROOT = path.resolve(__dirname, "..");
const LEGACY_EMAIL_COLUMN = String.raw`(?:actor|[a-z_]*_by)(?:_user)?_email`;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

const productionFiles = sourceFiles(SRC_ROOT).filter(
  (file) => !file.endsWith(path.join("database", "migrations.ts")) && !file.endsWith("actor-reference.ts")
);

test("actorUserId accepts user IDs and rejects e-mail addresses", () => {
  assert.equal(actorUserId({ id: "a0000000-0000-0000-0000-000000000001" }), "a0000000-0000-0000-0000-000000000001");
  assert.equal(actorUserId({ id: 42 }), "42");
  assert.equal(actorUserId(null), null);
  assert.equal(actorUserId({}), null);
  assert.throws(() => assertActorUserId("staff@example.com"));
  assert.throws(() => actorUserId({ id: "staff@example.com" }));
});

test("short names are derived from the e-mail local part only as a read-time fallback", () => {
  assert.equal(deriveShortName("roman.petrlik@example.com"), "Roman P");
  assert.equal(deriveShortName("dispatcher@example.com"), "Dispatcher");
  assert.equal(deriveShortName("1234@example.com"), UNKNOWN_USER_LABEL);
});

test("resolveActorLabels resolves IDs and legacy e-mails in one query and never returns an e-mail", async () => {
  clearActorLabelCache();
  const queries: unknown[][] = [];
  const db = {
    query: async (_text: string, params?: unknown[]) => {
      queries.push(params ?? []);
      return {
        rows: [
          { id: "u1", email: "roman.petrlik@example.com", display_name: null, short_name: "Roman P" },
          { id: "u2", email: "jane.doe@example.com", display_name: null, short_name: null }
        ]
      };
    }
  };
  const resolve = await resolveActorLabels(
    [
      { userId: "u1" },
      { userId: "u1" },
      { userId: "gone" },
      { legacyEmail: "Jane.Doe@example.com" },
      { legacyEmail: "nobody@example.com" },
      { legacyEmail: "system" },
      {}
    ],
    db
  );
  assert.equal(queries.length, 1);
  assert.equal(resolve({ userId: "u1" }), "Roman P");
  assert.equal(resolve({ userId: "gone" }), FORMER_USER_LABEL);
  assert.equal(resolve({ legacyEmail: "Jane.Doe@example.com" }), "Jane D");
  assert.equal(resolve({ legacyEmail: "nobody@example.com" }), UNKNOWN_USER_LABEL);
  assert.equal(resolve({ legacyEmail: "system" }), SYSTEM_ACTOR_LABEL);
  assert.equal(resolve({}), SYSTEM_ACTOR_LABEL);
  clearActorLabelCache();
});

test("guard: no production code inserts or updates legacy actor e-mail columns", () => {
  const writeColumns = new RegExp(String.raw`INSERT\s+INTO\s+[\w."]+\s*\([^)]*\b${LEGACY_EMAIL_COLUMN}\b`, "gis");
  const assignment = new RegExp(String.raw`(?<![\w.])${LEGACY_EMAIL_COLUMN}\s*=\s*(?:\$|COALESCE|EXCLUDED|NULLIF|'|lower)`, "gi");
  const offenders: string[] = [];
  for (const file of productionFiles) {
    const text = fs.readFileSync(file, "utf8");
    if (writeColumns.test(text) || assignment.test(text)) offenders.push(path.relative(SRC_ROOT, file));
    writeColumns.lastIndex = 0;
    assignment.lastIndex = 0;
  }
  assert.deepEqual(offenders, [], "Audit rows must store *_user_id only; legacy e-mail columns are read-only.");
});

test("guard: no production code passes an e-mail address as an audit actor", () => {
  const emailAsActor = /\b(?:actor|createdBy|updatedBy|deletedBy|archivedBy|resolvedBy|grantedBy|importedBy)\w*\s*[:=]\s*[\w$.?]*\.email\b/g;
  const offenders: string[] = [];
  for (const file of productionFiles) {
    const text = fs.readFileSync(file, "utf8");
    const match = text.match(emailAsActor);
    if (match) offenders.push(`${path.relative(SRC_ROOT, file)}: ${match[0]}`);
  }
  assert.deepEqual(offenders, []);
});

test("migration 0088 is additive and keeps the legacy e-mail columns", () => {
  const migration = MIGRATIONS.find((item) => item.id === "0088_audit_actor_user_ids");
  assert.ok(migration);
  assert.doesNotMatch(migration.sql, /DROP\s+COLUMN|DELETE\s+FROM|DROP\s+TABLE/i);
  assert.match(migration.sql, /ADD COLUMN IF NOT EXISTS/);
  assert.match(migration.sql, /DROP NOT NULL/);
});
