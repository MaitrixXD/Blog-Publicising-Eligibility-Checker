import React from 'react';

export default function WebsiteList({ items, selectedId, onSelect }) {
  if (items.length === 0) {
    return (
      <div className="card website-list empty-state">
        <p>No websites match the current filter.</p>
      </div>
    );
  }

  return (
    <div className="card website-list">
      {items.map((item) => {
        const isSelected = item.id === selectedId;
        const badge = (item.finalEligibility || 'UNCERTAIN').toLowerCase();
        return (
          <button
            key={item.id}
            type="button"
            className={`site-card ${isSelected ? 'selected' : ''}`}
            onClick={() => onSelect(item.id)}
          >
            <div className="site-card-top">
              <span className="site-domain">{item.domain}</span>
              <span className={`badge badge-${badge}`}>{item.finalEligibility}</span>
            </div>
            <div className="site-url-sub">{item.url}</div>
            <div className="site-card-meta">
              <span>{item.aiPrediction?.websiteCategory || item.technicalStatus || '—'}</span>
              <span>
                {item.finalPublishingMethod} · {item.finalConfidence ?? 0}%
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
