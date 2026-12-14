import type { ProgressStage, RestoreProgressState } from '../components/superadmin/RestoreProgress';

// Turns a server restore job into the progress window's state.
//
// This used to live inside the component and marked upload/validate as "done"
// whenever the job had failed, which made a failed upload look like a restore
// that aborted after a successful upload. Every stage now reports its own real
// state and the error lands on the stage that failed (job.failedStage).
export interface MapHelpers {
  t: (key: string, options?: any) => string;
  fmtSize: (bytes: number) => string;
  fmtSecs: (ms: number) => string;
  fileName?: string | null;
}

export function mapRestoreJob(job: any, helpers: MapHelpers): RestoreProgressState {
    const { t, fmtSize, fmtSecs } = helpers;
    const total = Number(job.totalClinics) || Number(job.validatedClinics) || 1;
    const state = String(job.state || '');
    const done = state === 'completed';
    const failed = state === 'failed';
    const failedStage = String(job.failedStage || '');
    const cDetail = (n: number) => t('superadmin.restoreProgress.clinicOf', { n, total });
    const firstError = job.errors?.[0];
    const uploadRunning = state === 'uploading' || state === 'downloading';
    const uploadDone = !uploadRunning && (state === 'validating' || state === 'restoring' || done || (failed && failedStage !== 'upload' && failedStage !== ''));
    const validateDone = state === 'restoring' || done || (failed && (failedStage === 'restore' || failedStage === 'verify'));
    const waitingDetail = (fallback: string) => (failed ? t('superadmin.restoreProgress.notStarted') : fallback);
    const storedBytes = Number(job.objectBytes || job.declaredBytes || 0);
    const uploadDetail = () => {
      if (state === 'uploading') return t('superadmin.restoreProgress.uploadingNow');
      if (state === 'downloading') return t('superadmin.restoreProgress.downloadingOnServer', { done: fmtSize(Number(job.downloadedBytes || 0)), total: fmtSize(storedBytes) });
      if (failed && failedStage === 'upload') return firstError || t('superadmin.restoreProgress.uploadFailed');
      if (uploadDone) return t('superadmin.restoreProgress.doneInSecs', { s: fmtSecs(job.uploadMs ?? job.downloadMs ?? 0) });
      return undefined;
    };
    const stages: ProgressStage[] = [
      {
        key: 'upload',
        state: uploadRunning ? 'running' : failed && failedStage === 'upload' ? 'error' : uploadDone ? 'done' : 'waiting',
        detail: uploadDetail(),
        pct: state === 'downloading' && storedBytes ? (100 * Number(job.downloadedBytes || 0)) / storedBytes : undefined,
      },
      {
        key: 'validate',
        state: state === 'validating' ? 'running' : failed && failedStage === 'validating' ? 'error' : validateDone ? 'done' : 'waiting',
        detail: state === 'validating' ? cDetail(job.validatedClinics || 0)
          : failed && failedStage === 'validating' ? firstError || t('superadmin.restoreProgress.uploadFailed')
          : validateDone ? t('superadmin.restoreProgress.doneInSecs', { s: fmtSecs(job.validationMs || 0) })
          : waitingDetail(t('superadmin.restoreProgress.waitingUpload')),
        pct: state === 'validating' ? (100 * (job.validatedClinics || 0)) / total : undefined,
      },
      {
        key: 'restore',
        state: state === 'restoring' ? 'running' : failed && failedStage === 'restore' ? 'error' : done ? 'done' : 'waiting',
        detail: state === 'restoring' ? cDetail(job.completedClinics || 0)
          : failed && failedStage === 'restore' ? firstError
          : done ? t('superadmin.restoreProgress.clinicsWritten', { n: job.completedClinics })
          : waitingDetail(t('superadmin.restoreProgress.waitingValidate')),
        pct: state === 'restoring' ? (100 * (job.completedClinics || 0)) / total : undefined,
      },
      {
        key: 'verify',
        state: done ? 'done' : failed && failedStage === 'verify' ? 'error' : state === 'restoring' && (job.completedClinics || 0) >= total ? 'running' : 'waiting',
        detail: done ? t('superadmin.restoreProgress.verifyDone')
          : failed && failedStage === 'verify' ? firstError
          : waitingDetail(t('superadmin.restoreProgress.verifyHint')),
      },
    ];
    const counts = done && job.verifiedCounts ? [
      { labelKey: 'superadmin.restoreProgress.count.clinics', value: job.completedClinics },
      { labelKey: 'superadmin.restoreProgress.count.patients', value: job.verifiedCounts.patients },
      { labelKey: 'superadmin.restoreProgress.count.appointments', value: job.verifiedCounts.appointments },
      { labelKey: 'superadmin.restoreProgress.count.prescriptions', value: job.verifiedCounts.prescriptions },
      { labelKey: 'superadmin.restoreProgress.count.shifts', value: job.verifiedCounts.shifts },
      { labelKey: 'superadmin.restoreProgress.count.receipts', value: job.verifiedCounts.finance_receipts },
      { labelKey: 'superadmin.restoreProgress.count.subscriptions', value: job.verifiedCounts.renewals },
    ].filter(c => typeof c.value === 'number') : undefined;
    return {
      source: 'server',
      status: done ? 'completed' : failed ? 'failed' : 'running',
      fileName: helpers.fileName || 'full-system-backup.json.gz',
      fileSizeLabel: job.uploadedBytes ? fmtSize(job.uploadedBytes) : storedBytes ? fmtSize(storedBytes) : undefined,
      stages,
      error: failed ? firstError : undefined,
      nothingWritten: failed && (job.completedClinics || 0) === 0,
      partialNote: failed && (job.completedClinics || 0) > 0 ? t('superadmin.restoreProgress.partialNote', { n: job.completedClinics }) : undefined,
      counts,
      reportLines: [
        `System restore job ${job.id}`,
        `Status: ${job.state}`,
        `Source: ${job.source || 'upload'}`,
        ...(job.objectKey ? [`Object: ${job.objectKey}`] : []),
        ...(job.source === 'r2' ? [`Download: ${fmtSecs(job.downloadMs || 0)}s (${job.downloadedBytes || 0} bytes)`, `Checksum verified: ${job.checksumVerified ? 'yes' : 'no'}${job.sha256 ? ` (sha256 ${job.sha256})` : ''}`] : []),
        `Upload: ${fmtSecs(job.uploadMs || 0)}s (${job.uploadedBytes} bytes)`,
        `Validation: ${fmtSecs(job.validationMs || 0)}s (${job.validatedClinics}/${total})`,
        `Restore: ${fmtSecs(job.restoreMs || 0)}s (${job.completedClinics}/${total})`,
        `Total: ${fmtSecs(job.totalMs || 0)}s`,
        `Peak process RSS: ${fmtSize(job.peakRssBytes || 0)}`,
        `Min free host RAM: ${fmtSize(job.minFreeHostBytes || 0)}`,
        ...(job.failedStage ? [`Failed at: ${job.failedStage}`] : []),
        ...(job.superadminCredentialsFilled ? ['Superadmin account was missing and was filled from file; a live account is never replaced'] : []),
        ...(job.errors || []).map((e: string) => `Error: ${e}`),
        ...(job.verifiedCounts ? Object.entries(job.verifiedCounts).map(([k, v]) => `${k}: ${v}`) : []),
      ],
    };
  }
