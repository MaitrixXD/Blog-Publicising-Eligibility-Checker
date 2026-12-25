import React from 'react';

export default function DetailInspector({ item }) {
  if (!item) {
    return (
      <div className="card detail-inspector empty-state">
        <p>Select a website from the left column to inspect reasoning and evidence.</p>
      </div>
    );
  }

  const ai = item.aiPrediction;
  const badge = (item.finalEligibility || 'UNCERTAIN').toLowerCase();
  const evidence = item.verifiedEvidence || [];

  const displayUrl = /^https?:\/\//i.test(item.finalUrl || '') ? item.finalUrl : item.url;

  return (
    <div className="card detail-inspector">
      <div className="inspector-header">
        <div>
          <h2>{item.domain}</h2>
          <a href={displayUrl} target="_blank" rel="noreferrer" className="ext-link">
            {displayUrl}
          </a>
        </div>
        <div className="inspector-badges">
          <span className={`badge badge-${badge}`}>{item.finalEligibility}</span>
          <span className="confidence-pill">{item.finalConfidence ?? 0}% confidence</span>
        </div>
      </div>

      <div className="meta-grid">
        <div>
          <span className="meta-label">Category</span>
          <strong>{ai?.websiteCategory || 'N/A'}</strong>
        </div>
        <div>
          <span className="meta-label">Publishing Method</span>
          <strong>{item.finalPublishingMethod || 'UNKNOWN'}</strong>
        </div>
        <div>
          <span className="meta-label">Editorial Email</span>
          <strong>{ai?.editorialEmail || 'None found'}</strong>
        </div>
        <div>
          <span className="meta-label">HTTP / Tech Status</span>
          <strong>
            {item.httpStatus ?? 'N/A'} ({item.technicalStatus || 'OK'})
          </strong>
        </div>
      </div>

      {ai?.websiteDescription && (
        <div className="inspector-block">
          <h3>Website Description</h3>
          <p>{ai.websiteDescription}</p>
        </div>
      )}

      {ai?.reasoning && (
        <div className="inspector-block">
          <h3>Gemini Reasoning</h3>
          <p>{ai.reasoning}</p>
        </div>
      )}

      {(item.verificationNotes?.length > 0 || item.rejectionReasons?.length > 0) && (
        <div className="inspector-block">
          <h3>Deterministic JS Verification</h3>
          {item.rejectionReasons?.length > 0 && (
            <div className="reason-tags">
              {item.rejectionReasons.map((r) => (
                <span key={r} className="reason-tag">{r}</span>
              ))}
            </div>
          )}
          {item.verificationNotes?.length > 0 && (
            <ul className="notes-list">
              {item.verificationNotes.map((n, idx) => (
                <li key={idx}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="inspector-block">
        <h3>Evidence ({item.verifiedEvidenceCount ?? 0} verified)</h3>
        {evidence.length === 0 ? (
          <p className="hint">No evidence items recorded.</p>
        ) : (
          <ul className="evidence-list">
            {evidence.map((ev, idx) => (
              <li key={idx} className={`evidence-item ${ev.verified ? 'verified' : 'unverified'}`}>
                <div className="evidence-top">
                  <span className="evidence-type">{ev.sourceType}</span>
                  <span className={`verify-tag ${ev.verified ? 'ok' : 'warn'}`}>
                    {ev.verified ? 'Verified in source' : 'Unverified'}
                  </span>
                </div>
                <p className="evidence-excerpt">"{ev.excerpt}"</p>
                {ev.sourceUrl && (
                  <a href={ev.sourceUrl} target="_blank" rel="noreferrer" className="ext-link small">
                    Source: {ev.sourceUrl}
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {item.discoveredSourceUrls?.length > 0 && (
        <div className="inspector-block">
          <h3>Discovered Internal Pages</h3>
          <ul className="notes-list">
            {item.discoveredSourceUrls.map((u) => (
              <li key={u}>
                <a href={u} target="_blank" rel="noreferrer" className="ext-link small">
                  {u}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
