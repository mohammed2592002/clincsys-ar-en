// The superadmin dashboard polls /api/superadmin/analytics every 15 seconds and
// the endpoint counts "today" rows by a date that lives inside the JSON data
// column:
//   SELECT COUNT(*) FROM appointments WHERE json_extract(data,'$.date') = ? OR json_extract(data,'$.appointment_date') = ?
//   SELECT COUNT(*) FROM prescriptions WHERE createdAt LIKE ? OR json_extract(data,'$.date') = ?
//   SELECT data FROM billing WHERE createdAt LIKE ? OR json_extract(data,'$.date') = ?
// None of those had an index, so every poll read every row of the table
// (appointments holds ~1.47M rows: 4s on the demo database, 8-23s once a few
// polls overlap). These expression indexes let the planner turn each OR into a
// BitmapOr of index scans, and the LIKE branches into a range scan.

export interface DateIndexSpec {
  name: string;
  table: string;
  // Exact indexed expression, spelled the way the endpoint queries it.
  expression: string;
}

export const DATE_INDEXES: DateIndexSpec[] = [
  { name: 'idx_read_appointments_date_json', table: 'appointments', expression: "json_extract(data, '$.date')" },
  { name: 'idx_read_appointments_appointment_date_json', table: 'appointments', expression: "json_extract(data, '$.appointment_date')" },
  { name: 'idx_read_prescriptions_date_json', table: 'prescriptions', expression: "json_extract(data, '$.date')" },
  // createdAt LIKE 'YYYY-MM-DD%' is a prefix match, which needs pattern ops.
  { name: 'idx_read_prescriptions_createdat_pattern', table: 'prescriptions', expression: 'createdAt text_pattern_ops' },
  { name: 'idx_read_billing_date_json', table: 'billing', expression: "json_extract(data, '$.date')" },
  { name: 'idx_read_billing_createdat_pattern', table: 'billing', expression: 'createdAt text_pattern_ops' },
];

export const dateIndexName = (spec: DateIndexSpec) => spec.name;

export function dateIndexStatements(concurrently = true): string[] {
  const mode = concurrently ? 'CONCURRENTLY ' : '';
  return DATE_INDEXES.map(spec => `CREATE INDEX ${mode}IF NOT EXISTS ${spec.name} ON ${spec.table} (${spec.expression})`);
}

type Db = { getIsPostgres(): boolean; execute(sql: any): Promise<any> };

export interface DateIndexReport {
  applied: string[];
  alreadyPresent: string[];
  failed: { index: string; error: string }[];
  ms: number;
}

// Startup-only, idempotent, no data writes. CONCURRENTLY keeps the app usable
// while the 1.47M-row appointments index builds; it cannot run inside a
// transaction, so each statement is sent on its own.
export async function installDateIndexes(db: Db, log: (line: string) => void = line => console.info(line)): Promise<DateIndexReport> {
  const report: DateIndexReport = { applied: [], alreadyPresent: [], failed: [], ms: 0 };
  if (!db.getIsPostgres()) return report; // the JSON emulator has no query planner
  const started = Date.now();
  const names = new Set(DATE_INDEXES.map(spec => spec.name));

  // An interrupted CONCURRENTLY build leaves an INVALID index behind, and
  // IF NOT EXISTS would then skip it forever. Clear those first, but only the
  // indexes this installer owns.
  try {
    const invalid = (await db.execute(
      `SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid`
    )).rows.map((row: any) => String(row.name)).filter((name: string) => names.has(name));
    for (const name of invalid) {
      log('[date-indexes] ' + JSON.stringify({ stage: 'drop-invalid', index: name }));
      await db.execute(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
    }
  } catch (e: any) {
    log('[date-indexes] ' + JSON.stringify({ stage: 'invalid-scan', error: e?.message }));
  }

  let present = new Set<string>();
  try {
    present = new Set((await db.execute(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(ARRAY[${DATE_INDEXES.map(spec => `'${spec.name}'`).join(',')}])`
    )).rows.map((row: any) => String(row.indexname)));
  } catch (e: any) {
    log('[date-indexes] ' + JSON.stringify({ stage: 'existing-scan', error: e?.message }));
  }

  for (const spec of DATE_INDEXES) {
    if (present.has(spec.name)) { report.alreadyPresent.push(spec.name); continue; }
    const at = Date.now();
    try {
      await db.execute(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${spec.name} ON ${spec.table} (${spec.expression})`);
      report.applied.push(spec.name);
      log('[date-indexes] ' + JSON.stringify({ stage: 'index', index: spec.name, ms: Date.now() - at }));
    } catch (e: any) {
      report.failed.push({ index: spec.name, error: e?.message || String(e) });
      log('[date-indexes] ' + JSON.stringify({ stage: 'index-failed', index: spec.name, error: e?.message }));
    }
  }

  report.ms = Date.now() - started;
  log('[date-indexes] ' + JSON.stringify({
    stage: 'done', ms: report.ms, applied: report.applied.length,
    present: report.alreadyPresent.length, failed: report.failed.length,
  }));
  return report;
}
