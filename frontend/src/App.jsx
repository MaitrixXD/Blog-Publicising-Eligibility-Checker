import React, { useState, useMemo, useRef, useEffect } from 'react';
import InputPanel from './components/InputPanel.jsx';
import ControlsBar from './components/ControlsBar.jsx';
import WebsiteList from './components/WebsiteList.jsx';
import DetailInspector from './components/DetailInspector.jsx';

export default function App() {
  const [job, setJob] = useState(null);
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [filter, setFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('original');
  const [search, setSearch] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const eventSourceRef = useRef(null);

  useEffect(() => {
    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, []);

  function connectSse(jobId) {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    eventSourceRef.current = es;

    const handleUpdate = (e) => {
      const payload = JSON.parse(e.data);
      setJob((prev) => ({ ...(prev || {}), ...payload }));
      if (Array.isArray(payload.items)) {
        setItems(payload.items);
        if (!selectedId && payload.items.length > 0) {
          setSelectedId(payload.items[0].id);
        }
      }
    };

    es.addEventListener('snapshot', handleUpdate);
    es.addEventListener('batch_completed', handleUpdate);

    const handleTerminal = (e) => {
      handleUpdate(e);
      es.close();
      eventSourceRef.current = null;
    };

    es.addEventListener('job_completed', handleTerminal);
    es.addEventListener('job_cancelled', handleTerminal);
    es.addEventListener('job_failed', (e) => {
      handleTerminal(e);
      const payload = JSON.parse(e.data);
      if (payload.error) setError(payload.error);
    });

    es.onerror = () => {
      // Browser EventSource automatically retries on transient network hiccups
    };
  }

  async function handleStartAnalysis({ urlsText, csvFile }) {
    setError(null);
    setSubmitting(true);
    setItems([]);
    setSelectedId(null);

    try {
      let res;
      if (csvFile) {
        const formData = new FormData();
        formData.append('file', csvFile);
        res = await fetch('/api/analyze', { method: 'POST', body: formData });
      } else {
        res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urlsText }),
        });
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to start analysis.');
      }

      setJob(data);
      connectSse(data.jobId);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!job?.jobId) return;
    try {
      const res = await fetch(`/api/jobs/${job.jobId}/cancel`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        setJob((prev) => ({ ...(prev || {}), ...data }));
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleResume() {
    if (!job?.jobId) return;
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${job.jobId}/resume`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to resume job.');
      }
      setJob((prev) => ({ ...(prev || {}), ...data }));
      connectSse(job.jobId);
    } catch (err) {
      setError(err.message);
    }
  }

  const counts = useMemo(() => {
    const c = { ALL: items.length, YES: 0, NO: 0, UNCERTAIN: 0 };
    for (const item of items) {
      if (item.finalEligibility === 'YES') c.YES++;
      else if (item.finalEligibility === 'NO') c.NO++;
      else c.UNCERTAIN++;
    }
    return c;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = items.filter((item) => {
      if (filter !== 'ALL' && item.finalEligibility !== filter) return false;
      if (!q) return true;
      const domain = (item.domain || '').toLowerCase();
      const url = (item.url || '').toLowerCase();
      const cat = (item.aiPrediction?.websiteCategory || '').toLowerCase();
      return domain.includes(q) || url.includes(q) || cat.includes(q);
    });

    if (sortBy === 'confidence_desc') {
      list = [...list].sort((a, b) => (b.finalConfidence ?? 0) - (a.finalConfidence ?? 0));
    } else if (sortBy === 'confidence_asc') {
      list = [...list].sort((a, b) => (a.finalConfidence ?? 0) - (b.finalConfidence ?? 0));
    } else {
      list = [...list].sort((a, b) => (a.originalIndex ?? 0) - (b.originalIndex ?? 0));
    }
    return list;
  }, [items, filter, sortBy, search]);

  const selectedItem = useMemo(
    () => filteredItems.find((i) => i.id === selectedId) || filteredItems[0] || null,
    [filteredItems, selectedId]
  );

  function handleExportCsv() {
    if (!job?.jobId) return;
    window.location.href = `/api/jobs/${job.jobId}/export?filter=${encodeURIComponent(filter)}`;
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1>Blog Publishing Eligibility Checker</h1>
          <p className="subtitle">
            Playwright + Browserless Discovery · Gemini Interpretation · Deterministic JS Verification
          </p>
        </div>
      </header>

      <InputPanel
        job={job}
        submitting={submitting}
        error={error}
        onStart={handleStartAnalysis}
        onCancel={handleCancel}
        onResume={handleResume}
      />

      {items.length > 0 && (
        <section className="dashboard-section">
          <ControlsBar
            filter={filter}
            onFilterChange={setFilter}
            counts={counts}
            sortBy={sortBy}
            onSortChange={setSortBy}
            search={search}
            onSearchChange={setSearch}
            onExportCsv={handleExportCsv}
          />

          <div className="two-column-dashboard">
            <WebsiteList
              items={filteredItems}
              selectedId={selectedItem?.id}
              onSelect={setSelectedId}
            />
            <DetailInspector item={selectedItem} />
          </div>
        </section>
      )}
    </div>
  );
}
