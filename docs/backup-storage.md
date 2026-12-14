# Full-system backups: direct browser -> R2, under the `backups/` prefix

Backup files (`.json.gz`) are uploaded **browser -> R2 directly** and restored by
streaming the object back down from R2. The file body never passes through the
app server, so no reverse-proxy timeout can kill an upload again.

They live under `backups/` in the app's own bucket (`R2_BUCKET_NAME`), unless
`R2_BACKUP_BUCKET` names a different one.

## Why this changed (Dec 14, 2026)

The old restore uploaded the whole file to `POST /api/system-restore` as one
request body. Traefik, the proxy in front of both apps, defaults
`transport.respondingTimeouts.readTimeout` to **60 s** — "the maximum duration
for reading the entire request, including the body"
(https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/).
`/etc/dokploy/traefik/traefik.yml` sets no `respondingTimeouts`, so the default
applied.

A 43.7 MiB backup needs ~6.1 Mbit/s of sustained upload to finish in 60 s. On a
slower link Traefik closed the socket mid-body, Node's request stream emitted
`aborted`, the restore job failed with `errors: ["aborted"]`, `uploadMs` stayed
0 (it is only set after the body completes), and nothing was written. Because
the upload `catch` only recorded the error on the job, the container log stayed
empty. Job `5d20a94b-a2bf-4a24-90a5-ead08bfe8b59` on demo is that failure.

## Flow

1. `POST /api/system-restore/r2/create` (superadmin) — `{fileName, size}`.
   The server picks the key, starts an S3 multipart upload and returns presigned
   URLs, one per 8 MiB part. Key shape (Cairo wall time, 10 random hex):

       backups/full-2026-12-14-0245-3f9a2c7b1e.json.gz
2. The browser PUTs each part straight to R2, three at a time, retrying a failed
   part on its own (`src/utils/backupUpload.ts`). Each part is hashed with
   SHA-256 while it is being sent.
3. `POST /api/system-restore/r2/start` (superadmin) — `{key, uploadId, parts,
   partHashes, sha256, size}`. The request is a few KB, so it can never hit a
   proxy timeout. The server completes the multipart upload and answers `202`
   with a job id immediately. It completes from **R2's own `ListParts` result**,
   not from the browser's ETags: a browser can only read the ETag of a part PUT
   when the bucket's CORS rule exposes that header, and this bucket's rule does
   not, so the server asks R2 what it actually stored.
4. The background job downloads the object from R2 into a private temp file,
   hashing as it goes, and only after the checksum matches does it validate and
   restore clinic by clinic, then verify row counts.
5. `POST /api/system-restore/r2/abort` (superadmin) — `{key, uploadId}` cleans up
   a cancelled or failed browser upload.

`POST /api/system-restore` (raw body) still exists for older clients and local
tests. It still carries the 60 s exposure; the UI no longer uses it.

## Security

- No public URL is ever built, stored or shown for a backup key. The only reads
  are short-lived presigned URLs (15 min) and the server's own credentialed
  `GetObject`.
- The bucket is the app's existing one, which is also the public image bucket
  (`R2_PUBLIC_URL`). That public domain covers every object in the bucket, so a
  backup object is reachable by anyone who knows its exact key. The mitigation is
  the key: `backups/full-<date>-<HHmm>-<10 hex>` is never listed, linked or
  logged to a browser, and 10 hex characters plus a date is not enumerable in
  practice. If that ever stops being good enough, point `R2_BACKUP_BUCKET` at a
  private bucket — the code needs no other change.
- Every presign/complete/abort endpoint is super-admin only, and the server
  chooses the key — the browser cannot name where its bytes land.
- Integrity: the server verifies the object size, each part's SHA-256 (always)
  and the whole-file SHA-256 (files up to 64 MiB) before any data is written. A
  mismatch fails the job with `Checksum mismatch` and writes nothing.
- Backups contain hashed clinic passwords, so the bucket must stay private and
  the key must be treated as a secret.

## Retention: newest 3, deleted by the job

`pruneBackups()` runs at the end of every restore job (success or failure): it
lists `backups/`, keeps the newest 3 objects and deletes the rest. It only
touches keys that match the backup key pattern, so clinic images in the same
bucket are never at risk.

Why a job cleanup instead of an R2 lifecycle rule: R2 lifecycle rules expire
objects by **age** or abort incomplete multipart uploads; they cannot express
"keep the newest N". A job cleanup is deterministic, keeps three real backups
whatever their age, and costs one `LIST` plus a `DELETE` per stale object.

One lifecycle rule is still worth adding, because a job cannot see uploads that
were abandoned before they ever reached the server: **abort incomplete multipart
uploads after 1 day** on the `backups/` prefix. That reclaims the storage of
half-finished uploads (closed laptop, lost connection).

## Cloudflare setup: nothing to change

The existing bucket already works. Verified on Dec 14, 2026 against
`coredentsys` (account `164371ba2c7b56b4c1968d64358d3791`), CORS preflight:

    OPTIONS .../coredentsys/backups/...   Origin: https://demo.coredentsys.cloud
    -> 204, Access-Control-Allow-Origin: https://demo.coredentsys.cloud
            Access-Control-Allow-Methods: GET, PUT, POST, DELETE, HEAD
            Access-Control-Allow-Headers: content-type
            Access-Control-Max-Age: 3600

Same answer for `https://coredentsys.cloud`. The rule does not expose `ETag`,
which is why the server completes uploads from `ListParts` instead of trusting
the browser's ETag — no CORS change is needed.

Optional only: bucket -> Settings -> **Object lifecycle rules** -> *Abort
incomplete multipart uploads after 1 day*, to reclaim abandoned uploads.

Set `R2_BACKUP_BUCKET` only if backups should live in a different bucket; by
default they go to `R2_BUCKET_NAME` under `backups/`.

## Tests

- `npm run test:backup-r2` — runs the real express routes and the real browser
  uploader against an in-memory S3 stand-in: key shape and bucket fallback, a
  small file whose part ETags are hidden from the browser (proves the ListParts
  path), a 12 MiB multi-part file, a corrupted upload (must fail before
  writing), the container log line, and retention keeping the newest 3.
- `npm run test:restore-progress` — the progress window's mapping: a failed
  upload must render as an upload error (never as "upload done"), download
  progress, a completed job, and every progress key present in `ar.json` and
  `en.json`.
