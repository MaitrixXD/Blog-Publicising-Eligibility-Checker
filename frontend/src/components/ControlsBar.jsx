import React from 'react';

const FILTERS = ['ALL', 'YES', 'NO', 'UNCERTAIN'];

export default function ControlsBar({
  filter,
  onFilterChange,
  counts,
  sortBy,
  onSortChange,
  search,
  onSearchChange,
  onExportCsv,
}) {
  return (
    <div className="card controls-bar">
      <div className="filter-pills">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className={`pill-btn ${filter === f ? 'active' : ''} pill-${f.toLowerCase()}`}
            onClick={() => onFilterChange(f)}
          >
            {f} <span className="pill-count">{counts[f] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="controls-right">
        <input
          type="search"
          className="search-input"
          placeholder="Search domain or category..."
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
        />

        <select
          className="sort-select"
          value={sortBy}
          onChange={(e) => onSortChange(e.target.value)}
        >
          <option value="original">Sort: Original Order</option>
          <option value="confidence_desc">Sort: Confidence (High → Low)</option>
          <option value="confidence_asc">Sort: Confidence (Low → High)</option>
        </select>

        <button type="button" className="btn btn-secondary" onClick={onExportCsv}>
          Export Excel (CSV)
        </button>
      </div>
    </div>
  );
}
