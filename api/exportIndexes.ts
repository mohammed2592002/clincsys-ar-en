// Every export, restore and clinic backup pages a table with
//   WHERE clinicId = ? AND id > ? ORDER BY id ASC LIMIT n
// With only a single-column clinicId index, Postgres has to read the clinic's
// whole range and sort it for every page, so the work grows with the square of
// the rows per clinic. A (clinicId, id) index lets each page continue straight
// from the last id it returned.

export const EXPORT_INDEX_TABLES = [
  'appointments', 'patients', 'prescriptions', 'records', 'shifts', 'expenses',
  'inventory', 'billing', 'lab_orders', 'teeth', 'xrays', 'closings',
  'laboratories', 'lab_work_types', 'custom_medications', 'custom_categories',
];

export const exportIndexName = (table: string) => `idx_export_${table}_clinic_id`;

export function exportIndexStatements(concurrently = true): string[] {
  const mode = concurrently ? 'CONCURRENTLY ' : '';
  return EXPORT_INDEX_TABLES.map(table => `CREATE INDEX ${mode}IF NOT EXISTS ${exportIndexName(table)} ON ${table} (clinicId, id)`);
}

type Db = { getIsPostgres(): boolean; execute(sql: any): Promise<any> };

export interface ExportIndexReport {
  applied: string[];
  alreadyPresent: string[];
  failed: { index: string; error: string }[];
  ms: number;
}

// Startup-only, idempotent, no data writes. CONCURRENTLY keeps the app usable
// while the bigger tables build; it cannot run inside a transaction, so each
// statement is sent on its own.
export async function installExportIndexes(db: Db, log: (line: string) => void = line => console.info(line)): Promise<ExportIndexReport> {
  const report: ExportIndexReport = { applied: [], alreadyPresent: [], failed: [], ms: 0 };
  if (!db.getIsPostgres()) return report; // the JSON emulator has no query planner
  const started = Date.now();

  // An interrupted CONCURRENTLY build leaves an INVALID index behind, and
  // IF NOT EXISTS would then skip it forever. Clear those first.
  try {
    const invalid = (await db.execute(
      `SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid`
    )).rows.map((row: any) => String(row.name)).filter((name: string) => name.startsWith('idx_export_'));
    for (const name of invalid) {
      log('[export-indexes] ' + JSON.stringify({ stage: 'drop-invalid', index: name }));
      await db.execute(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
    }
  } catch (e: any) {
    log('[export-indexes] ' + JSON.stringify({ stage: 'invalid-scan', error: e?.message }));
  }

  let present = new Set<string>();
  try {
    present = new Set((await db.execute(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_export_%'`
    )).rows.map((row: any) => String(row.indexname)));
  } catch (e: any) {
    log('[export-indexes] ' + JSON.stringify({ stage: 'existing-scan', error: e?.message }));
  }

  for (const table of EXPORT_INDEX_TABLES) {
    const name = exportIndexName(table);
    if (present.has(name)) { report.alreadyPresent.push(name); continue; }
    const at = Date.now();
    try {
      await db.execute(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON ${table} (clinicId, id)`);
      report.applied.push(name);
      log('[export-indexes] ' + JSON.stringify({ stage: 'index', index: name, ms: Date.now() - at }));
    } catch (e: any) {
      report.failed.push({ index: name, error: e?.message || String(e) });
      log('[export-indexes] ' + JSON.stringify({ stage: 'index-failed', index: name, error: e?.message }));
    }
  }

  report.ms = Date.now() - started;
  log('[export-indexes] ' + JSON.stringify({
    stage: 'done', ms: report.ms, applied: report.applied.length,
    present: report.alreadyPresent.length, failed: report.failed.length,
  }));
  return report;
}
