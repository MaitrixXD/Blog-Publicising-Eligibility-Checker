import React, { useState } from 'react';

export default function InputPanel({ job, submitting, error, onStart, onCancel, onResume }) {
  const [urlsText, setUrlsText] = useState('');
  const [csvFile, setCsvFile] = useState(null);

  const isRunning = job && (job.status === 'queued' || job.status === 'running');
  const canResume =
    job &&
    (job.status === 'cancelled' || job.status === 'failed') &&
    (job.currentBatchIndex ?? 0) < (job.batchesCount ?? 0);

  const completed = job?.completedCount ?? 0;
  const total = job?.totalCount ?? 0;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  function handleSubmit(e) {
    e.preventDefault();
    if (!csvFile && !urlsText.trim()) return;
    onStart({ urlsText, csvFile });
  }

  return (
    <section className="card input-panel">
      <form onSubmit={handleSubmit} className="input-form">
        <div className="input-grid">
          <div>
            <label htmlFor="urls-textarea" className="field-label">
              Paste Website URLs (one per line or comma-separated)
            </label>
            <textarea
              id="urls-textarea"
              rows={4}
              placeholder="https://example.com&#10;https://another-site.io/blog"
              value={urlsText}
              onChange={(e) => {
                setUrlsText(e.target.value);
                if (e.target.value.trim()) setCsvFile(null);
              }}
              disabled={submitting || isRunning}
            />
          </div>

          <div className="csv-upload-box">
            <label htmlFor="csv-file" className="field-label">
              Or Upload CSV File
            </label>
            <input
              id="csv-file"
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0] || null;
                setCsvFile(file);
                if (file) setUrlsText('');
              }}
              disabled={submitting || isRunning}
            />
            {csvFile && <span className="file-pill">Selected: {csvFile.name}</span>}
            <p className="hint">Auto-detects url / website / domain column. Batches of 5.</p>
          </div>
        </div>

        <div className="actions-row">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || isRunning || (!csvFile && !urlsText.trim())}
          >
            {submitting ? 'Starting…' : isRunning ? 'Analyzing…' : 'Analyze Websites'}
          </button>

          {isRunning && (
            <button type="button" className="btn btn-danger" onClick={onCancel}>
              Cancel Job
            </button>
          )}

          {canResume && (
            <button type="button" className="btn btn-secondary" onClick={onResume}>
              Resume Job
            </button>
          )}
        </div>
      </form>

      {error && <div className="alert alert-error">{error}</div>}

      {job && (
        <div className="progress-box">
          <div className="progress-header">
            <span>
              Status: <strong className={`status-text status-${job.status}`}>{job.status.toUpperCase()}</strong>
              {' · '}Batch {Math.min(job.currentBatchIndex ?? 0, job.batchesCount ?? 0)} of {job.batchesCount ?? 0}
            </span>
            <span>
              {completed} / {total} websites ({pct}%)
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          {Array.isArray(job.invalidInputs) && job.invalidInputs.length > 0 && (
            <p className="hint">
              Skipped {job.invalidInputs.length} invalid input(s).
            </p>
          )}
        </div>
      )}
    </section>
  );
}
