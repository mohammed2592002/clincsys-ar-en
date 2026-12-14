// Column mapping for the document tables. Shared by the app's write paths and
// the backup restore, so a platform record can never land in a column the
// table does not have.

export interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: any;
  pk: number;
}

// Filled from the live schema by loadTableSchemas() when a migration loads it.
export const tableSchemas: Record<string, ColumnInfo[]> = {};

// Rows stored as one JSON document: (id, [clinicId], [patientId], data, [createdAt]).
const JSON_DOCUMENT_TABLES = new Set([
  'clinics', 'users', 'patients', 'appointments', 'records', 'prescriptions',
  'custom_medications', 'custom_categories', 'inventory', 'billing', 'closings',
  'laboratories', 'lab_orders', 'lab_work_types', 'renewals', 'shifts', 'expenses',
  'system_settings', 'xrays', 'teeth', 'files',
  'finance_state', 'finance_meta', 'finance_receipts', 'finance_events',
  'finance_requests', 'finance_assignments',
]);

// Tables with columns of their own. announcements keeps content/isActive/
// bgColor/textColor and has no `data` column, so the document shape fails
// there - that is what broke a full-system restore at its last step.
const EXPLICIT_COLUMNS: Record<string, string[]> = {
  announcements: ['id', 'content', 'isActive', 'createdAt', 'bgColor', 'textColor'],
  superadmin_credentials: ['id', 'email', 'password', 'updatedAt'],
};

function explicitColumns(tableKey: string): ColumnInfo[] {
  const names = EXPLICIT_COLUMNS[tableKey];
  if (!names) return [];
  return names.map(name => ({ name, type: 'text', notnull: 0, dflt_value: null, pk: name === 'id' ? 1 : 0 }));
}

// A record can arrive with camelCase keys from the app or with the lowercase
// keys a Postgres read returns, so look for both.
function fieldValue(data: any, colName: string): any {
  if (!data || typeof data !== 'object') return undefined;
  const colNameLower = colName.toLowerCase();
  if (data[colName] !== undefined) return data[colName];
  const camelCaseName = colName.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
  if (data[camelCaseName] !== undefined) return data[camelCaseName];
  const snakeCaseName = colName.replace(/([A-Z])/g, "_$1").toLowerCase();
  if (data[snakeCaseName] !== undefined) return data[snakeCaseName];
  for (const key of Object.keys(data))
    if (key.toLowerCase() === colNameLower && data[key] !== undefined) return data[key];
  return undefined;
}

export function mapDataToColumns(tableName: string, finalId: string, data: any, clinicId?: string | null, patientId?: string | null, createdAt?: string) {
  const tableKey = tableName.toLowerCase();
  const live = tableSchemas[tableName] || tableSchemas[tableKey] || [];
  const columns = live.length ? live : explicitColumns(tableKey);

  if (columns.length === 0) {
    // Unknown table: refuse instead of writing a `data` column the table may not have.
    if (!JSON_DOCUMENT_TABLES.has(tableKey))
      throw new Error(`No column mapping for table "${tableName}" / لا يوجد تعيين أعمدة للجدول`);
    const isExcludedClinic = ['files', 'system_settings', 'announcements', 'superadmin_credentials'].includes(tableKey);
    const hasPatient = ['records', 'appointments', 'prescriptions', 'xrays', 'teeth'].includes(tableKey);
    const cols = ['id', 'data'];
    const vals: any[] = [finalId, JSON.stringify(data)];
    if (clinicId && !isExcludedClinic) { cols.push('clinicId'); vals.push(clinicId); }
    if (patientId && hasPatient) { cols.push('patientId'); vals.push(patientId); }
    if (createdAt && tableKey !== 'files') { cols.push('createdAt'); vals.push(createdAt); }
    return { cols, vals };
  }

  const cols: string[] = [];
  const vals: any[] = [];

  for (const col of columns) {
    const colName = col.name;
    const colNameLower = colName.toLowerCase();

    // 1. Primary keys or ID columns for legacy tables
    const isPrimaryKey = colNameLower === 'id' ||
      (tableKey === 'patients' && colNameLower === 'patient_id') ||
      (tableKey === 'appointments' && colNameLower === 'appointment_id') ||
      (tableKey === 'prescriptions' && colNameLower === 'prescription_id') ||
      (tableKey === 'records' && colNameLower === 'session_id');

    if (isPrimaryKey) {
      cols.push(colName);
      vals.push(finalId);
      continue;
    }

    // 2. data column
    if (colNameLower === 'data') {
      cols.push(colName);
      vals.push(JSON.stringify(data));
      continue;
    }

    // 3. clinic ID
    if (colNameLower === 'clinicid' || colNameLower === 'clinic_id') {
      cols.push(colName);
      vals.push(clinicId || fieldValue(data, 'clinicId') || '');
      continue;
    }

    // 4. patient ID
    if (colNameLower === 'patientid' || colNameLower === 'patient_id') {
      cols.push(colName);
      vals.push(patientId || fieldValue(data, 'patientId') || '');
      continue;
    }

    // 5. created at - a record that carries its own timestamp keeps it
    if (colNameLower === 'createdat' || colNameLower === 'created_at') {
      cols.push(colName);
      const own = fieldValue(data, 'createdAt');
      vals.push(own !== undefined && own !== null && own !== '' ? own : (createdAt || new Date().toISOString()));
      continue;
    }

    // 6. The table's own columns: read the value straight from the record
    const val = fieldValue(data, colName);

    if (val !== undefined) {
      cols.push(colName);
      if (colNameLower === 'isactive' && typeof val === 'boolean') {
        // announcements keeps isActive as an integer flag.
        vals.push(val ? 1 : 0);
      } else if (typeof val === 'object' && val !== null) {
        vals.push(JSON.stringify(val));
      } else {
        vals.push(val);
      }
    } else if (col.notnull && col.dflt_value === null) {
      // Column is NOT NULL and has no default value, we must provide a safe fallback default!
      cols.push(colName);
      const colTypeLower = col.type.toLowerCase();
      if (colTypeLower.includes('int') || colTypeLower.includes('dec') || colTypeLower.includes('num') || colTypeLower.includes('real') || colTypeLower.includes('double')) {
        vals.push(0);
      } else {
        vals.push('');
      }
    }
  }

  return { cols, vals };
}
