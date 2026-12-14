import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
// Real Postgres, in process, with the platform table shapes the restore writes.
const {PGlite}=await import(process.env.PGLITE_MODULE_PATH ? pathToFileURL(resolve(process.env.PGLITE_MODULE_PATH)).href : '@electric-sql/pglite');
const output=await build({entryPoints:['src/utils/columnMap.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {mapDataToColumns}=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));

const pg=new PGlite();
const run=async (sql:string,args:any[]=[])=>{let n=0;return pg.query(sql.replace(/\?/g,()=>'$'+(++n)),args);};
const insert=async (table:string,{cols,vals}:{cols:string[],vals:any[]})=>run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(()=>'?').join(', ')})`,vals);
const update=async (table:string,{cols,vals}:{cols:string[],vals:any[]},id:string)=>{
  const pairs=cols.map((c,i)=>({c,v:vals[i]})).filter(x=>x.c.toLowerCase()!=='id');
  await run(`UPDATE ${table} SET ${pairs.map(p=>p.c+' = ?').join(', ')} WHERE id = ?`,[...pairs.map(p=>p.v),id]);
};

try {
  await pg.exec(`
    CREATE TABLE announcements (id TEXT PRIMARY KEY, content TEXT, bgColor TEXT, textColor TEXT, isActive INTEGER, createdAt TEXT);
    CREATE TABLE superadmin_credentials (id TEXT PRIMARY KEY, email TEXT, password TEXT, updatedAt TEXT);
    CREATE TABLE renewals (id TEXT PRIMARY KEY, clinicId TEXT, data TEXT, createdAt TEXT);
    CREATE TABLE system_settings (id TEXT PRIMARY KEY, data TEXT, createdAt TEXT);
  `);

  // 1. A broadcast row lands in the table's own columns - the case that failed a
  //    real restore with: column "data" of relation "announcements" does not exist
  const broadcast={id:'ann_1',content:'عرض جديد للعيادات',bgColor:'#112233',textColor:'#ffffff',isActive:1,createdAt:'2026-12-01T09:00:00.000Z'};
  const mapped=mapDataToColumns('announcements',broadcast.id,broadcast,undefined,undefined,broadcast.createdAt);
  assert.deepEqual(mapped.cols.map(c=>c.toLowerCase()),['id','content','isactive','createdat','bgcolor','textcolor']);
  assert(!mapped.cols.some(c=>c.toLowerCase()==='data'));
  await insert('announcements',mapped);
  let rows=(await pg.query('SELECT * FROM announcements')).rows as any[];
  assert.equal(rows.length,1);
  assert.equal(rows[0].content,broadcast.content);
  assert.equal(Number(rows[0].isactive),1);
  assert.equal(rows[0].bgcolor,'#112233');
  assert.equal(rows[0].createdat,'2026-12-01T09:00:00.000Z');

  // 2. Restoring over an existing announcement (the update path put() uses) keeps
  //    every value exactly as the backup carried it
  const existing=rows[0];
  const backupRow={...broadcast,content:'محتوى محدث',isActive:0,bgColor:'#abcdef',textColor:'#000000'};
  const merged={...existing,...backupRow,id:existing.id};
  await update('announcements',mapDataToColumns('announcements',merged.id,merged,undefined,undefined,new Date().toISOString()),merged.id);
  rows=(await pg.query('SELECT * FROM announcements')).rows as any[];
  assert.equal(rows[0].content,'محتوى محدث');
  assert.equal(Number(rows[0].isactive),0);
  assert.equal(rows[0].bgcolor,'#abcdef');
  assert.equal(rows[0].textcolor,'#000000');
  assert.equal(rows[0].createdat,'2026-12-01T09:00:00.000Z');

  // 3. A boolean isActive (a backup written from the local driver) still stores as a flag
  await update('announcements',mapDataToColumns('announcements','ann_1',{...backupRow,isActive:true},undefined,undefined,new Date().toISOString()),'ann_1');
  rows=(await pg.query('SELECT * FROM announcements')).rows as any[];
  assert.equal(Number(rows[0].isactive),1);

  // 4. Platform credentials have their own columns too
  const creds=mapDataToColumns('superadmin_credentials','main',{id:'main',email:'admin@gmail.com',password:'scrypt$salt$hash',updatedAt:'2026-12-01T09:00:00.000Z'});
  assert.deepEqual(creds.cols,['id','email','password','updatedAt']);

  // 5. Document tables keep the JSON shape they have always had
  const renewal=mapDataToColumns('renewals','ren_1',{id:'ren_1',amount:500},'clinic_1',undefined,'2026-12-01T09:00:00.000Z');
  assert.deepEqual(renewal.cols,['id','data','clinicId','createdAt']);
  assert.equal(JSON.parse(renewal.vals[1]).amount,500);
  await insert('renewals',renewal);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM renewals')).rows[0].n,1);
  const setting=mapDataToColumns('system_settings','site',{id:'site',brand:'fixture'},undefined,undefined,'2026-12-01T09:00:00.000Z');
  assert.deepEqual(setting.cols,['id','data','createdAt']);
  await insert('system_settings',setting);

  // 6. An unknown table fails loudly instead of writing a `data` column
  assert.throws(()=>mapDataToColumns('some_new_table','x',{id:'x'}),/No column mapping for table "some_new_table"/);

  console.log('PASS column map: announcements and platform credentials write their own columns (insert and update, boolean isActive, timestamp preserved), document tables keep the JSON shape, unknown table refuses instead of writing a data column');
} finally {
  await pg.close();
}
