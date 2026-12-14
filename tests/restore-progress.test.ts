// Regression test for the restore progress window.
//
// The bug: mapServerJob marked upload and validate as "done" whenever the job
// had failed, so a failed upload rendered as "upload done 0.0s / validate done
// 0.0s / restore aborted" and the user was told the restore failed when in fact
// the file never finished uploading. Job 5d20a94b from the demo (Traefik 60s
// read timeout) is reproduced here as the fixture.
//
//   npm run test:restore-progress
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { mapRestoreJob } from '../src/utils/restoreProgressMap';

const helpers = {
  t: (key: string) => key,
  fmtSize: (bytes: number) => (bytes / 1048576).toFixed(1) + ' MiB',
  fmtSecs: (ms: number) => (ms / 1000).toFixed(1),
  fileName: 'full-system-backup.json.gz',
};

const stage = (progress: any, key: string) => progress.stages.find((s: any) => s.key === key);

// ---- 1. the real failed upload from the demo ----
const failedUpload = {
  id: '5d20a94b-a2bf-4a24-90a5-ead08bfe8b59',
  state: 'failed',
  failedStage: 'upload',
  source: 'upload',
  uploadedBytes: 45785076,
  downloadedBytes: 0,
  completedClinics: 0,
  validatedClinics: 0,
  totalClinics: 1,
  uploadMs: 0,
  validationMs: 0,
  restoreMs: 0,
  totalMs: 60000,
  errors: ['aborted'],
};
const failed = mapRestoreJob(failedUpload, helpers);
assert.strictEqual(failed.status, 'failed');
assert.strictEqual(stage(failed, 'upload').state, 'error', 'a failed upload must not read as done');
assert.strictEqual(stage(failed, 'upload').detail, 'aborted', 'the real error belongs on the upload stage');
assert.notStrictEqual(stage(failed, 'validate').state, 'done', 'validation never ran, so it cannot be done');
assert.strictEqual(stage(failed, 'validate').state, 'waiting');
assert.strictEqual(stage(failed, 'restore').state, 'waiting');
assert.strictEqual(failed.nothingWritten, true);
console.log('PASS failed upload renders as an upload error, not a finished upload');

// ---- 2. a failure with no stage hint still never claims later stages finished ----
const failedUnknown = mapRestoreJob({ ...failedUpload, failedStage: undefined }, helpers);
assert.notStrictEqual(stage(failedUnknown, 'validate').state, 'done');
assert.notStrictEqual(stage(failedUnknown, 'restore').state, 'done');
console.log('PASS unknown failure stage never marks later stages done');

// ---- 3. server-side download progress ----
const downloading = mapRestoreJob({
  id: 'x', state: 'downloading', source: 'r2', objectBytes: 45785076, downloadedBytes: 22892538, errors: [],
}, helpers);
assert.strictEqual(downloading.status, 'running');
assert.strictEqual(stage(downloading, 'upload').state, 'running');
assert.ok(stage(downloading, 'upload').pct > 49 && stage(downloading, 'upload').pct < 51, 'download progress must show a real percentage');
console.log('PASS server download shows a real percentage on the upload stage');

// ---- 4. a completed job ----
const completed = mapRestoreJob({
  id: 'y', state: 'completed', source: 'r2', objectBytes: 100, downloadedBytes: 100, downloadMs: 2000,
  completedClinics: 2, validatedClinics: 2, totalClinics: 2, validationMs: 1000, restoreMs: 5000, totalMs: 8000,
  checksumVerified: true, sha256: 'a'.repeat(64),
  verifiedCounts: { patients: 4, appointments: 2, prescriptions: 1, shifts: 1, finance_receipts: 3, renewals: 0 },
  errors: [],
}, helpers);
assert.strictEqual(completed.status, 'completed');
for (const key of ['upload', 'validate', 'restore', 'verify']) assert.strictEqual(stage(completed, key).state, 'done', `${key} must be done`);
assert.ok(completed.counts && completed.counts.length >= 5, 'counts must be reported');
assert.ok((completed.reportLines || []).some((l) => l.startsWith('Checksum verified: yes')), 'the report must state the checksum check');
console.log('PASS completed job shows every stage done with counts and checksum evidence');

// ---- 5. both locales carry every key the progress UI asks for ----
const sources = ['src/utils/restoreProgressMap.ts', 'src/components/superadmin/RestoreProgress.tsx', 'src/components/superadmin/SystemBackupTab.tsx'];
const keys = new Set<string>();
for (const file of sources) {
  const text = fs.readFileSync(path.resolve(file), 'utf8');
  for (const match of text.matchAll(/superadmin\.restoreProgress\.([A-Za-z0-9_.]+)/g)) {
    const key = match[1].replace(/[.]+$/, '');
    if (key) keys.add(key);
  }
}
// Keys built from a template literal in the component.
for (const key of ['stages.upload', 'stages.validate', 'stages.restore', 'stages.verify']) keys.add(key);
for (const locale of ['ar', 'en']) {
  const dict = JSON.parse(fs.readFileSync(path.resolve(`src/locales/${locale}.json`), 'utf8'));
  const progress = dict?.superadmin?.restoreProgress || {};
  for (const key of keys) {
    const value = key.split('.').reduce<any>((node, part) => (node == null ? undefined : node[part]), progress);
    if (value && typeof value === 'object') continue; // section prefix, leaves are checked on their own
    assert.ok(typeof value === 'string' && value.length > 0, `${locale}.json is missing superadmin.restoreProgress.${key}`);
  }
}
console.log(`PASS locale coverage: ${keys.size} progress keys present in ar.json and en.json`);

console.log('ALL RESTORE-PROGRESS CHECKS PASSED');
