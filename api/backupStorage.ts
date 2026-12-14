// Dedicated object storage for full-system backup files.
//
// Why a separate bucket: backups are the one payload that used to travel
// browser -> server -> disk, which meant a slow uplink could exceed the
// reverse proxy's request-read timeout and kill the upload mid-body (Traefik
// answers 60s by default). Backups now go browser -> R2 directly with
// multipart presigned uploads, and the server only ever receives a small JSON
// request naming the object. Restore streams the object back down from R2.
//
// The bucket stays private: no public URL is ever built for these keys, the
// only way to read an object is a short-lived presigned URL or the server's
// own credentialed GetObject.
import crypto from 'node:crypto';
import {
  S3Client,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// 8 MiB keeps each browser->R2 request far under a minute on any usable link,
// and stays inside the 5-10 MB window S3/R2 multipart expects.
export const BACKUP_PART_SIZE = 8 * 1024 * 1024;
// 128 parts x 8 MiB = 1 GiB, the same ceiling the old single-request upload enforced.
export const BACKUP_MAX_PARTS = 128;
export const BACKUP_MAX_BYTES = BACKUP_PART_SIZE * BACKUP_MAX_PARTS;
export const BACKUP_PRESIGN_TTL_SECONDS = 900; // 15 minutes
export const BACKUP_RETENTION_COUNT = 3;

// backups/full-<Cairo date>-<Cairo HHmm>-<10 random hex>.json.gz
// Readable at a glance in the bucket listing, and the random tail keeps it from
// being guessable: backup keys live in a bucket that is also the public image
// bucket, so a key must never be derivable from a date, a clinic id or a sequence.
const BACKUP_KEY_RE = /^backups\/full-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{10}\.json\.gz$/;

// The clinic owner reads these names in Cairo, so the stamp is Cairo wall time,
// not UTC.
export function cairoStamp(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}-${get('hour')}${get('minute')}`;
}

export interface BackupStorage {
  client: S3Client;
  bucket: string;
}

// Returns null when the R2 credentials/endpoint are not configured, so callers
// can answer with a clear "not configured" message instead of a signing error.
export function getBackupStorage(): BackupStorage | null {
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const endpoint = (process.env.R2_ENDPOINT || '').trim();
  if (accessKeyId.length < 10 || secretAccessKey.length < 10 || !endpoint) return null;
  // Falls back to the app's existing bucket: backups then live under backups/.
  const bucket = (process.env.R2_BACKUP_BUCKET || process.env.R2_BUCKET_NAME || 'coredentsys-backups').trim();
  const client = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { client, bucket };
}

export function isBackupKey(key: unknown): key is string {
  return typeof key === 'string' && BACKUP_KEY_RE.test(key);
}

// Server-chosen key: the browser never picks where its bytes land.
// Shape: backups/full-2026-12-14-0245-3f9a2c7b1e.json.gz
export function buildBackupKey(_fileName?: string): string {
  const random = crypto.randomBytes(5).toString('hex'); // 10 lowercase hex chars
  return `backups/full-${cairoStamp()}-${random}.json.gz`;
}

export function partCountFor(sizeBytes: number): number {
  return Math.max(1, Math.ceil(sizeBytes / BACKUP_PART_SIZE));
}

export async function createMultipartBackup(
  storage: BackupStorage,
  key: string,
  declaredBytes: number
): Promise<{ uploadId: string; partSize: number; parts: { partNumber: number; url: string }[] }> {
  const created = await storage.client.send(
    new CreateMultipartUploadCommand({
      Bucket: storage.bucket,
      Key: key,
      ContentType: 'application/gzip',
      // No public access, and a marker so an operator can see what these objects are.
      Metadata: { 'backup-kind': 'full-system', 'declared-bytes': String(declaredBytes) },
    })
  );
  const uploadId = created.UploadId;
  if (!uploadId) throw new Error('R2 did not return an upload id');
  const count = partCountFor(declaredBytes);
  const parts: { partNumber: number; url: string }[] = [];
  for (let partNumber = 1; partNumber <= count; partNumber++) {
    const url = await getSignedUrl(
      storage.client,
      new UploadPartCommand({
        Bucket: storage.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: BACKUP_PRESIGN_TTL_SECONDS }
    );
    parts.push({ partNumber, url });
  }
  return { uploadId, partSize: BACKUP_PART_SIZE, parts };
}

// Authoritative part list straight from R2. The browser cannot always read the
// ETag of a part PUT (it is a non-safelisted response header, so a CORS rule
// without ExposeHeaders hides it), so the server asks R2 what it actually
// stored instead of trusting the client.
export async function listMultipartParts(
  storage: BackupStorage,
  key: string,
  uploadId: string
): Promise<{ partNumber: number; etag: string; size: number }[]> {
  const parts: { partNumber: number; etag: string; size: number }[] = [];
  let marker: string | undefined;
  do {
    const page = await storage.client.send(
      new ListPartsCommand({
        Bucket: storage.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumberMarker: marker,
        MaxParts: 1000,
      })
    );
    for (const part of page.Parts || []) {
      parts.push({ partNumber: Number(part.PartNumber), etag: String(part.ETag || ''), size: Number(part.Size || 0) });
    }
    marker = page.IsTruncated ? String(page.NextPartNumberMarker ?? '') : undefined;
  } while (marker);
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

export async function completeMultipartBackup(
  storage: BackupStorage,
  key: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[]
): Promise<void> {
  if (!parts.length) throw new Error('No uploaded parts were reported');
  const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].partNumber !== i + 1) throw new Error('Uploaded parts are not contiguous');
    if (!ordered[i].etag) throw new Error('A part is missing its ETag');
  }
  await storage.client.send(
    new CompleteMultipartUploadCommand({
      Bucket: storage.bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: ordered.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
      },
    })
  );
}

export async function abortMultipartBackup(
  storage: BackupStorage,
  key: string,
  uploadId: string
): Promise<void> {
  await storage.client.send(
    new AbortMultipartUploadCommand({ Bucket: storage.bucket, Key: key, UploadId: uploadId })
  );
}

export async function headBackupObject(storage: BackupStorage, key: string): Promise<{ bytes: number }> {
  const head = await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }));
  return { bytes: Number(head.ContentLength || 0) };
}

export async function openBackupObject(
  storage: BackupStorage,
  key: string
): Promise<{ body: NodeJS.ReadableStream; contentLength: number }> {
  const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }));
  if (!object.Body) throw new Error('The backup object has no body');
  return {
    body: object.Body as unknown as NodeJS.ReadableStream,
    contentLength: Number(object.ContentLength || 0),
  };
}

// Newest-first list of backup objects under the backups/ prefix.
export async function listBackups(storage: BackupStorage): Promise<{ key: string; lastModified: number; bytes: number }[]> {
  const items: { key: string; lastModified: number; bytes: number }[] = [];
  let token: string | undefined;
  do {
    const page = await storage.client.send(
      new ListObjectsV2Command({
        Bucket: storage.bucket,
        Prefix: 'backups/',
        ContinuationToken: token,
        MaxKeys: 1000,
      })
    );
    for (const object of page.Contents || []) {
      if (!object.Key || !isBackupKey(object.Key)) continue;
      items.push({
        key: object.Key,
        lastModified: object.LastModified ? object.LastModified.getTime() : 0,
        bytes: Number(object.Size || 0),
      });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return items.sort((a, b) => b.lastModified - a.lastModified);
}

// Keeps the newest N backup files and deletes the rest. Runs after a restore
// finishes, so a bucket never grows without bound even when nobody looks at it.
export async function pruneBackups(
  storage: BackupStorage,
  keep = BACKUP_RETENTION_COUNT
): Promise<string[]> {
  const all = await listBackups(storage);
  const doomed = all.slice(Math.max(0, keep));
  const deleted: string[] = [];
  for (const object of doomed) {
    try {
      await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: object.key }));
      deleted.push(object.key);
    } catch (error: any) {
      console.warn('[backup-storage] could not delete an old backup:', object.key, error?.message);
    }
  }
  return deleted;
}
