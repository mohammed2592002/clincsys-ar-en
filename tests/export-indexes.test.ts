import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {PGlite}=await import(process.env.PGLITE_MODULE_PATH ? pathToFileURL(resolve(process.env.PGLITE_MODULE_PATH)).href : '@electric-sql/pglite');
const output=await build({entryPoints:['api/exportIndexes.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {installExportIndexes,exportIndexStatements,EXPORT_INDEX_TABLES,exportIndexName}=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));

// The statements are idempotent, concurrent, and keyed exactly the way the
// export pages rows: (clinicId, id).
const statements=exportIndexStatements(true);
assert.equal(statements.length,EXPORT_INDEX_TABLES.length);
for(const table of EXPORT_INDEX_TABLES){
  const statement=statements.find(s=>s.includes(` ${exportIndexName(table)} `));
  assert(statement,`missing index statement for ${table}`);
  assert.match(statement,new RegExp(`^CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_export_${table}_clinic_id ON ${table} \\(clinicId, id\\)$`));
}
assert(!exportIndexStatements(false).some(s=>s.includes('CONCURRENTLY')));

// The JSON emulator has no planner: nothing is attempted there.
let touched=false;
const emulator=await installExportIndexes({getIsPostgres:()=>false,execute:async()=>{touched=true;return{rows:[]};}});
assert.equal(touched,false);
assert.deepEqual(emulator.applied,[]);

const pg=new PGlite();
const db={getIsPostgres:()=>true,execute:async (q:any)=>{
  const sql=typeof q==='string'?q:q.sql;
  const args=typeof q==='string'?[]:(q.args||[]);
  if(!args.length) return pg.query(sql);
  let n=0;return pg.query(sql.replace(/\?/g,()=>'$'+(++n)),args);
}};
const logs:string[]=[];
try{
  const ddl=EXPORT_INDEX_TABLES.map(t=>`CREATE TABLE ${t} (id TEXT PRIMARY KEY, clinicId TEXT, data TEXT, createdAt TEXT);`).join('\n');
  await pg.exec(ddl+'\nCREATE INDEX idx_patients_clinicid ON patients (clinicId);');
  const first=await installExportIndexes(db,line=>logs.push(line));
  assert.equal(first.failed.length,0,JSON.stringify(first.failed));
  assert.equal(first.applied.length,EXPORT_INDEX_TABLES.length);
  const indexes=(await pg.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND indexname LIKE 'idx_export_%'`)).rows as any[];
  assert.equal(indexes.length,EXPORT_INDEX_TABLES.length);
  const patientsIndex=indexes.find(i=>i.indexname==='idx_export_patients_clinic_id');
  assert.match(patientsIndex.indexdef,/\(clinicid, id\)/);

  // Second boot: everything already there, nothing rebuilt, no failures.
  const second=await installExportIndexes(db,line=>logs.push(line));
  assert.deepEqual(second.applied,[]);
  assert.equal(second.alreadyPresent.length,EXPORT_INDEX_TABLES.length);
  assert.equal(second.failed.length,0);

  // A leftover INVALID index from an interrupted build is replaced, not skipped.
  await pg.exec('DROP INDEX idx_export_appointments_clinic_id');
  const invalidThird=await installExportIndexes(db,line=>logs.push(line));
  assert.deepEqual(invalidThird.applied,['idx_export_appointments_clinic_id']);

  console.log('PASS export indexes: (clinicId, id) statements for all '+EXPORT_INDEX_TABLES.length+' paged tables, concurrent and idempotent, real Postgres build, second boot rebuilds nothing, emulator untouched');
}finally{
  await pg.close();
}
