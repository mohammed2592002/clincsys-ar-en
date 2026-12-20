import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {PGlite}=await import(process.env.PGLITE_MODULE_PATH ? pathToFileURL(resolve(process.env.PGLITE_MODULE_PATH)).href : '@electric-sql/pglite');
const output=await build({entryPoints:['api/dateIndexes.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {installDateIndexes,dateIndexStatements,DATE_INDEXES}=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));

// The statements index the exact expressions the analytics endpoint filters on,
// are idempotent, and build concurrently so a live table stays writable.
const statements=dateIndexStatements(true);
assert.equal(statements.length,DATE_INDEXES.length);
for(const spec of DATE_INDEXES){
  const statement=statements.find(s=>s.includes(` ${spec.name} `));
  assert(statement,`missing index statement for ${spec.name}`);
  assert.equal(statement,`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${spec.name} ON ${spec.table} (${spec.expression})`);
}
assert(!dateIndexStatements(false).some(s=>s.includes('CONCURRENTLY')));
// The two date spellings the appointments count ORs together must both be indexed.
assert(DATE_INDEXES.some(s=>s.table==='appointments'&&s.expression==="json_extract(data, '$.date')"));
assert(DATE_INDEXES.some(s=>s.table==='appointments'&&s.expression==="json_extract(data, '$.appointment_date')"));
assert(DATE_INDEXES.some(s=>s.table==='prescriptions'&&s.expression==='createdAt text_pattern_ops'));

// The JSON emulator has no planner: nothing is attempted there.
let touched=false;
const emulator=await installDateIndexes({getIsPostgres:()=>false,execute:async()=>{touched=true;return{rows:[]};}});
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
  await pg.exec(`
    CREATE FUNCTION json_extract(json_val jsonb, path text) RETURNS text
      AS $$ SELECT json_val->>replace(path, '$.', '') $$ LANGUAGE sql IMMUTABLE;
    CREATE TABLE appointments (id TEXT PRIMARY KEY, clinicId TEXT, data JSONB, createdAt TEXT);
    CREATE TABLE prescriptions (id TEXT PRIMARY KEY, clinicId TEXT, data JSONB, createdAt TEXT);
    CREATE TABLE billing (id TEXT PRIMARY KEY, clinicId TEXT, data JSONB, createdAt TEXT);
  `);
  const first=await installDateIndexes(db,line=>logs.push(line));
  assert.equal(first.failed.length,0,JSON.stringify(first.failed));
  assert.equal(first.applied.length,DATE_INDEXES.length);
  const indexes=(await pg.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND indexname LIKE 'idx_read_%'`)).rows as any[];
  assert.equal(indexes.length,DATE_INDEXES.length);
  const apptDate=indexes.find(i=>i.indexname==='idx_read_appointments_date_json');
  assert.ok(apptDate.indexdef.includes("'$.date'"),apptDate.indexdef);

  // The planner uses it: an equality lookup becomes an index scan, not a seq scan.
  await pg.exec(`INSERT INTO appointments (id, clinicId, data, createdAt)
    SELECT 'a'||g, 'c1', jsonb_build_object('date', CASE WHEN g=7 THEN '2026-12-20' ELSE '2025-01-01' END), '2026-12-20T10:00:00Z'
    FROM generate_series(1,500) g;`);
  const plan=(await pg.query(`EXPLAIN SELECT COUNT(*) FROM appointments WHERE json_extract(data,'$.date') = '2026-12-20' OR json_extract(data,'$.appointment_date') = '2026-12-20'`)).rows as any[];
  const planText=plan.map(r=>Object.values(r).join(' ')).join('\n');
  assert.match(planText,/idx_read_appointments_date_json/);
  assert.doesNotMatch(planText,/Seq Scan/);

  // Second boot: everything already there, nothing rebuilt, no failures.
  const second=await installDateIndexes(db,line=>logs.push(line));
  assert.deepEqual(second.applied,[]);
  assert.equal(second.alreadyPresent.length,DATE_INDEXES.length);
  assert.equal(second.failed.length,0);

  // A dropped index is rebuilt on the next boot.
  await pg.exec('DROP INDEX idx_read_appointments_date_json');
  const third=await installDateIndexes(db,line=>logs.push(line));
  assert.deepEqual(third.applied,['idx_read_appointments_date_json']);

  console.log('PASS date indexes: '+DATE_INDEXES.length+' expressions, concurrent and idempotent, real Postgres build, planner uses the appointments date index, second boot rebuilds nothing, emulator untouched');
}finally{
  await pg.close();
}
