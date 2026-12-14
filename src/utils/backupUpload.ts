/**
 * Browser -> R2 multipart upload for full-system backup files.
 *
 * The file never passes through the app server, so a slow uplink cannot hit the
 * reverse proxy's request-read timeout: each request here is one 8 MiB part
 * straight to R2, and only a small JSON handshake goes to the app.
 */

export interface BackupUploadProgress {
  sentBytes: number;
  totalBytes: number;
  uploadedParts: number;
  totalParts: number;
}

export interface BackupUploadResult {
  jobId: string;
  key: string;
}

export interface BackupUploadOptions {
  onProgress?: (progress: BackupUploadProgress) => void;
  signal?: AbortSignal;
  // Injectable for tests; the browser uses the real fetch and session headers.
  fetchImpl?: typeof fetch;
  headers?: () => Record<string, string>;
}

let cachedAuthHeaders: (() => Record<string, string>) | null = null;
async function resolveHeaders(provided?: () => Record<string, string>): Promise<() => Record<string, string>> {
  if (provided) return provided;
  if (cachedAuthHeaders) return cachedAuthHeaders;
  const client = await import('../dbClient');
  cachedAuthHeaders = client.authHeaders;
  return cachedAuthHeaders;
}

const CONCURRENCY = 3;
const MAX_PART_ATTEMPTS = 3;
// Above this size the whole-file digest is skipped; the per-part digests still
// verify every byte, and they never hold more than one part in memory.
const WHOLE_FILE_HASH_LIMIT = 64 * 1024 * 1024;
const PART_PUT_TIMEOUT_MS = 180000;

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function jsonRequest(url: string, body: any, doFetch: typeof fetch, headers: () => Record<string, string>): Promise<any> {
  const response = await doFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers() },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.message || `Request failed (${response.status}) / فشل الطلب`);
  }
  return payload;
}

async function putPart(url: string, chunk: Blob, doFetch: typeof fetch, signal?: AbortSignal): Promise<string> {
  let lastError: any = null;
  for (let attempt = 1; attempt <= MAX_PART_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new Error('Upload cancelled / تم إلغاء الرفع');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PART_PUT_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);
    try {
      const response = await doFetch(url, {
        method: 'PUT',
        body: chunk,
        headers: { 'Content-Type': 'application/gzip' },
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Part upload failed (${response.status}) ${text.slice(0, 200)}`);
      }
      // A browser cannot read ETag unless the bucket's CORS rule exposes it.
      // That is fine: the server completes the upload from R2's own part list.
      return response.headers.get('ETag') || response.headers.get('etag') || '';
    } catch (error: any) {
      lastError = error;
      if (signal?.aborted) throw new Error('Upload cancelled / تم إلغاء الرفع');
      if (attempt < MAX_PART_ATTEMPTS) await new Promise((r) => setTimeout(r, 400 * attempt));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastError || new Error('Part upload failed');
}

export async function uploadBackupToR2(file: File, options: BackupUploadOptions = {}): Promise<BackupUploadResult> {
  const { onProgress, signal } = options;
  const doFetch = options.fetchImpl || fetch;
  const headers = await resolveHeaders(options.headers);
  const created = await jsonRequest('/api/system-restore/r2/create', { fileName: file.name, size: file.size }, doFetch, headers);
  const key: string = created.key;
  const uploadId: string = created.uploadId;
  const partSize: number = created.partSize;
  const parts: { partNumber: number; url: string }[] = created.parts || [];
  if (!key || !uploadId || !parts.length) throw new Error('The server did not return an upload plan / لم يرجع السيرفر خطة رفع');

  const totalBytes = file.size;
  let sentBytes = 0;
  let uploadedParts = 0;
  const report = () => onProgress?.({ sentBytes, totalBytes, uploadedParts, totalParts: parts.length });

  const partHashes: string[] = new Array(parts.length).fill('');
  const etags: { partNumber: number; etag: string }[] = [];

  const uploadOne = async (part: { partNumber: number; url: string }) => {
    const start = (part.partNumber - 1) * partSize;
    const end = Math.min(start + partSize, totalBytes);
    const chunk = file.slice(start, end);
    const buffer = await chunk.arrayBuffer();
    partHashes[part.partNumber - 1] = await sha256Hex(buffer);
    const etag = await putPart(part.url, new Blob([buffer], { type: 'application/gzip' }), doFetch, signal);
    if (etag) etags.push({ partNumber: part.partNumber, etag });
    sentBytes += chunk.size;
    uploadedParts += 1;
    report();
  };

  report();
  try {
    const queue = [...parts];
    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (;;) {
        const next = queue.shift();
        if (!next) return;
        await uploadOne(next);
      }
    });
    await Promise.all(workers);

    let sha256: string | null = null;
    if (totalBytes <= WHOLE_FILE_HASH_LIMIT) {
      sha256 = await sha256Hex(await file.arrayBuffer());
    }

    const started = await jsonRequest('/api/system-restore/r2/start', {
      key,
      uploadId,
      parts: etags,
      partHashes,
      sha256,
      size: totalBytes,
      fileName: file.name,
    }, doFetch, headers);
    if (!started?.id) throw new Error('The server did not start the restore / لم يبدأ السيرفر الاستعادة');
    return { jobId: started.id, key };
  } catch (error) {
    // Leave nothing behind in the bucket when the upload or the handshake fails.
    try {
      await doFetch('/api/system-restore/r2/abort', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers() },
        body: JSON.stringify({ key, uploadId }),
      });
    } catch { /* best effort */ }
    throw error;
  }
}
