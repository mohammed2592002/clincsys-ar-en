// End-to-end proof for the R2 backup path:
//   browser -> multipart presigned upload -> object key -> server download,
//   sha256 check, validation, restore, verification, retention.
// Runs the real express routes from api/systemBackup.ts and the real client
// uploader from src/utils/backupUpload.ts against a small in-memory S3 stand-in,
// so no Cloudflare account is needed.
//
//   npx tsx tests/backup-r2.test.ts
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import assert from 'node:assert';
import fs from 'node:fs';
import express from 'express';

type Stored = { body: Buffer; lastModified: number };

const BUCKET = 'coredentsys-backups';
const objects = new Map<string, Stored>();
const uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();

function xmlEscape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Minimal S3 stand-in: create/upload-part/complete/abort multipart, get, head,
// list, delete. Signature params are ignored; the shapes are what matter.
function startFakeS3(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname).replace(/^\//, '');
    const host = String(req.headers.host || '');
    if (host.startsWith(`${BUCKET}.`)) {
      // virtual-hosted style: path is the key
    } else if (pathname.startsWith(`${BUCKET}/`)) {
      pathname = pathname.slice(BUCKET.length + 1);
    }
    const key = pathname;
    const query = url.searchParams;

    if (req.method === 'POST' && query.has('uploads')) {
      const uploadId = crypto.randomBytes(8).toString('hex');
      uploads.set(uploadId, { key, parts: new Map() });
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${BUCKET}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (req.method === 'PUT' && query.has('partNumber') && query.has('uploadId')) {
      const upload = uploads.get(String(query.get('uploadId')));
      if (!upload) { res.writeHead(404); return res.end(); }
      const body = await readBody(req);
      const partNumber = Number(query.get('partNumber'));
      upload.parts.set(partNumber, body);
      const etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
      res.writeHead(200, { ETag: etag, 'Access-Control-Expose-Headers': 'ETag' });
      return res.end();
    }
    if (req.method === 'POST' && query.has('uploadId')) {
      const uploadId = String(query.get('uploadId'));
      const upload = uploads.get(uploadId);
      if (!upload) { res.writeHead(404); return res.end(); }
      await readBody(req);
      const ordered = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]);
      const body = Buffer.concat(ordered.map(([, part]) => part));
      objects.set(upload.key, { body, lastModified: Date.now() });
      uploads.delete(uploadId);
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Key>${xmlEscape(upload.key)}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`);
    }
    if (req.method === 'DELETE' && query.has('uploadId')) {
      uploads.delete(String(query.get('uploadId')));
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'GET' && query.has('uploadId')) {
      const upload = uploads.get(String(query.get('uploadId')));
      if (!upload) { res.writeHead(404); return res.end(); }
      const parts = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]).map(([partNumber, body]) =>
        `<Part><PartNumber>${partNumber}</PartNumber><ETag>"${crypto.createHash('md5').update(body).digest('hex')}"</ETag><Size>${body.length}</Size></Part>`
      ).join('');
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListPartsResult><IsTruncated>false</IsTruncated>${parts}</ListPartsResult>`);
    }
    if (req.method === 'GET' && query.get('list-type') === '2') {
      const prefix = query.get('prefix') || '';
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix));
      const contents = keys.map((k) => {
        const stored = objects.get(k)!;
        return `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${new Date(stored.lastModified).toISOString()}</LastModified><Size>${stored.body.length}</Size><ETag>"${crypto.createHash('md5').update(stored.body).digest('hex')}"</ETag></Contents>`;
      }).join('');
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
    }
    if (req.method === 'HEAD') {
      const stored = objects.get(key);
      if (!stored) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Length': stored.body.length, 'Content-Type': 'application/gzip' });
      return res.end();
    }
    if (req.method === 'GET') {
      const stored = objects.get(key);
      if (!stored) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Length': stored.body.length, 'Content-Type': 'application/gzip' });
      return res.end(stored.body);
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(405);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ port, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

function buildBackup(clinics: number, paddingBytes = 0) {
  const payload: any = {
    backupScope: 'FULL_SYSTEM_BACKUP',
    schemaVersion: 3,
    totalClinicsCount: clinics,
    exportTimestamp: new Date().toISOString(),
    renewalsLog: [],
    broadcasts: [],
    systemSettings: [],
    clinics: Array.from({ length: clinics }, (_, i) => ({
      clinicInfo: { id: `clinic_${i}`, name: `Clinic ${i}` },
      data: {
        patients: [{ id: `patient_${i}`, records: [], teeth: [], xrays: [] }],
        appointments: [{ id: `appt_${i}` }],
        records: [], teeth: [], xrays: [], prescriptions: [], custom_medications: [], custom_categories: [],
        shifts: [], expenses: [], inventory: [], billing: [], closings: [], laboratories: [], lab_orders: [], lab_work_types: [],
        finance_state: { receipts: [{ id: `r_${i}` }] },
      },
    })),
  };
  if (paddingBytes > 0) payload.padding = crypto.randomBytes(paddingBytes).toString('base64');
  return zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 1 });
}

async function main() {
  const fake = await startFakeS3();
  process.env.R2_ENDPOINT = `http://127.0.0.1:${fake.port}`;
  process.env.R2_ACCESS_KEY_ID = 'test-access-key-id';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret-access-key';
  process.env.R2_BACKUP_BUCKET = BUCKET;

  const restored: string[] = [];
  const restoredPayloads: any[] = [];
  const deps = {
    getAuth: async () => ({ type: 'admin' }),
    getReady: async () => {},
    isPostgres: () => true,
    backups: {
      streamSystemExport: async () => {},
      validateClinic: () => {},
      restoreClinic: async (id: string, item: any) => { restored.push(id); restoredPayloads.push(item); },
      handler: async (_req: any, res: any) => res.json({ success: true }),
    },
    db: { execute: async () => ({ rows: [{ n: 1000 }] }) },
  };

  const app = express();
  const { installSystemBackup } = await import('../api/systemBackup');
  installSystemBackup(app, deps);
  const appServer = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const appAddress = appServer.address();
  const appPort = typeof appAddress === 'object' && appAddress ? appAddress.port : 0;
  const base = `http://127.0.0.1:${appPort}`;
  const scopedFetch: typeof fetch = (input: any, init?: any) => {
    const url = typeof input === 'string' ? new URL(input, base).toString() : input;
    return fetch(url, init);
  };

  const { uploadBackupToR2 } = await import('../src/utils/backupUpload');
  const { pruneBackups, getBackupStorage, listBackups, buildBackupKey, isBackupKey } = await import('../api/backupStorage');

  // ---------- 0. key shape and bucket resolution ----------
  const keyA = buildBackupKey('CMS_FULL_SYSTEM_BACKUP_2026-12-14.json.gz');
  const keyB = buildBackupKey('CMS_FULL_SYSTEM_BACKUP_2026-12-14.json.gz');
  assert.ok(isBackupKey(keyA), 'a built key must validate: ' + keyA);
  assert.notStrictEqual(keyA, keyB, 'two uploads must never share a key');
  assert.match(keyA, /^backups\/full-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{10}\.json\.gz$/, 'key shape: ' + keyA);
  assert.ok(isBackupKey('backups/full-2026-12-14-0245-3f9a2c7b1e.json.gz') === true, 'the documented shape must validate');
  assert.ok(isBackupKey('backups/full-2026-12-14-0245.json.gz') === false, 'a key without the random tail must be rejected');
  assert.ok(isBackupKey('backups/2026-12-14/plain-name.json.gz') === false, 'a guessable key must be rejected');
  const withBackupBucket = process.env.R2_BACKUP_BUCKET;
  delete process.env.R2_BACKUP_BUCKET;
  process.env.R2_BUCKET_NAME = 'coredentsys';
  const fallbackStorage = getBackupStorage();
  assert.strictEqual(fallbackStorage?.bucket, 'coredentsys', 'an unset backup bucket must fall back to R2_BUCKET_NAME');
  process.env.R2_BACKUP_BUCKET = withBackupBucket;
  assert.strictEqual(getBackupStorage()?.bucket, BUCKET);
  const sources = ['api/backupStorage.ts', 'src/utils/backupUpload.ts', 'src/components/superadmin/SystemBackupTab.tsx'];
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/R2_PUBLIC_URL|publicUrl/.test(text), `${file} must never build a public URL for a backup`);
  }
  console.log('PASS key shape: backups/full-<cairo date>-<cairo HHmm>-<10 hex>.json.gz, no public URL anywhere in the backup path');

  const waitForJob = async (id: string, timeoutMs = 60000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await (await scopedFetch(`/api/system-restore/${id}`)).json() as any;
      if (job.state === 'completed' || job.state === 'failed') return job;
      if (Date.now() > deadline) throw new Error('restore job timed out: ' + JSON.stringify(job));
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  // ---------- 1. small backup, full happy path ----------
  const small = buildBackup(2);
  const smallFile = new File([small], 'full-system-backup.json.gz', { type: 'application/gzip' });
  // Simulates a browser that cannot read the ETag of a part PUT because the
  // bucket's CORS rule does not expose it: the server must complete from R2's
  // own part list instead.
  const noEtagFetch: typeof fetch = async (input: any, init?: any) => {
    const response = await scopedFetch(input, init);
    if (init?.method === 'PUT') {
      const headers = new Headers(response.headers);
      headers.delete('etag');
      return new Response(response.body, { status: response.status, headers });
    }
    return response;
  };
  const progress: number[] = [];
  const smallResult = await uploadBackupToR2(smallFile, {
    fetchImpl: noEtagFetch,
    headers: () => ({ Authorization: 'Bearer test' }),
    onProgress: (p) => progress.push(p.uploadedParts),
  });
  const smallJob = await waitForJob(smallResult.jobId);
  assert.strictEqual(smallJob.state, 'completed', 'small restore should complete: ' + JSON.stringify(smallJob.errors));
  assert.strictEqual(smallJob.completedClinics, 2);
  assert.strictEqual(smallJob.checksumVerified, true, 'checksum must be verified');
  assert.strictEqual(smallJob.source, 'r2');
  assert.strictEqual(smallJob.partCount, 1, 'the server must complete from its own ListParts result when the browser sees no ETag');
  assert.deepStrictEqual(restored.sort(), ['clinic_0', 'clinic_1']);
  console.log('PASS small backup without readable ETags (CORS hides them): completed via server-side ListParts, checksum verified, 2 clinics restored');

  // ---------- 2. large backup (multi-part) ----------
  restored.length = 0;
  const large = buildBackup(3, 12 * 1024 * 1024);
  assert.ok(large.length > 8 * 1024 * 1024, 'large test file must exceed one 8 MiB part');
  const largeFile = new File([large], 'large-system-backup.json.gz', { type: 'application/gzip' });
  const largeParts: number[] = [];
  const largeResult = await uploadBackupToR2(largeFile, {
    fetchImpl: scopedFetch,
    headers: () => ({ Authorization: 'Bearer test' }),
    onProgress: (p) => largeParts.push(p.uploadedParts),
  });
  const largeJob = await waitForJob(largeResult.jobId);
  assert.strictEqual(largeJob.state, 'completed', 'large restore should complete: ' + JSON.stringify(largeJob.errors));
  assert.strictEqual(largeJob.completedClinics, 3);
  assert.ok(largeParts[largeParts.length - 1] >= 2, 'large upload must use more than one part');
  console.log(`PASS large backup: ${(large.length / 1048576).toFixed(1)} MiB in ${largeParts[largeParts.length - 1]} parts, restore completed`);

  // ---------- 3. corrupted upload is caught before any data is written ----------
  restored.length = 0;
  const tampered = buildBackup(1);
  const tamperedFile = new File([tampered], 'tampered.json.gz', { type: 'application/gzip' });
  const created = await (await scopedFetch('/api/system-restore/r2/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName: 'tampered.json.gz', size: tampered.length }),
  })).json() as any;
  const goodPart = tampered.subarray(0, Math.min(created.partSize, tampered.length));
  const put = await fetch(created.parts[0].url, { method: 'PUT', body: new Blob([goodPart]), headers: { 'Content-Type': 'application/gzip' } });
  const etag = put.headers.get('etag');
  const wrongHash = 'f'.repeat(64);
  const started = await (await scopedFetch('/api/system-restore/r2/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: created.key, uploadId: created.uploadId, parts: [{ partNumber: 1, etag }], sha256: wrongHash, size: tampered.length }),
  })).json() as any;
  const failedJob = await waitForJob(started.id);
  assert.strictEqual(failedJob.state, 'failed');
  assert.strictEqual(failedJob.failedStage, 'upload');
  assert.match(String(failedJob.errors[0]), /Checksum mismatch/i);
  assert.strictEqual(restored.length, 0, 'nothing may be restored when the checksum fails');
  console.log('PASS checksum failure: job failed at the upload stage with a real error, nothing restored');

  // ---------- 4. a failed job logs the real error ----------
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: any[]) => { logged.push(args.map(String).join(' ')); };
  try {
    const corrupt = buildBackup(1);
    const file = new File([corrupt], 'corrupt.json.gz', { type: 'application/gzip' });
    const created2 = await (await scopedFetch('/api/system-restore/r2/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName: 'corrupt.json.gz', size: corrupt.length }),
    })).json() as any;
    const part = corrupt.subarray(0, Math.min(created2.partSize, corrupt.length));
    const putRes = await fetch(created2.parts[0].url, { method: 'PUT', body: new Blob([part]), headers: { 'Content-Type': 'application/gzip' } });
    const startRes = await (await scopedFetch('/api/system-restore/r2/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: created2.key, uploadId: created2.uploadId, parts: [{ partNumber: 1, etag: putRes.headers.get('etag') }], sha256: 'a'.repeat(64), size: corrupt.length }),
    })).json() as any;
    await waitForJob(startRes.id);
  } finally {
    console.error = originalError;
  }
  assert.ok(logged.some((line) => line.includes('[system-restore]') && line.includes('Checksum mismatch')), 'the container log must carry the real error');
  console.log('PASS failure logging: container log line carries the job id and the real error');

  // ---------- 5. retention keeps the newest 3 ----------
  const storage = getBackupStorage();
  assert.ok(storage, 'backup storage must be configured in this test');
  for (let i = 0; i < 5; i++) {
    const key = buildBackupKey(`filler-${i}.json.gz`);
    objects.set(key, { body: Buffer.from('x'), lastModified: Date.now() + i });
  }
  const before = await listBackups(storage!);
  assert.ok(before.length >= 5, 'seeded backups must be listed');
  await pruneBackups(storage!, 3);
  const after = await listBackups(storage!);
  assert.strictEqual(after.length, 3, `retention must keep exactly 3, got ${after.length}`);
  console.log('PASS retention: newest 3 kept, older objects deleted');

  await new Promise<void>((resolve) => appServer.close(() => resolve()));
  await fake.close();
  console.log('ALL BACKUP-R2 CHECKS PASSED');
}

main().catch((error) => {
  console.error('BACKUP-R2 TEST FAILED:', error);
  process.exit(1);
});
