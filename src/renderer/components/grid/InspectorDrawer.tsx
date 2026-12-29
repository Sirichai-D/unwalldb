import React, { useState, useMemo } from 'react';
import { X, Copy, FileText, Code, MapPin, BarChart2, Check, AlertTriangle } from 'lucide-react';
import { binaryToHex, isBinaryValue } from '../../../shared/binary-value';
import type { TableColumnMeta, ColumnStatSummary } from '../../../shared/types/table';

export type InspectorTab = 'text' | 'json' | 'spatial' | 'stats';

export interface InspectorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  selectedCell: {
    rowIndex: number;
    column: TableColumnMeta;
    value: any;
  } | null;
  columnStats?: ColumnStatSummary;
  totalRows?: number;
}

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  isOpen,
  onClose,
  selectedCell,
  columnStats,
  totalRows = 0,
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>('text');
  const [wordWrap, setWordWrap] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);

  const cellString = useMemo(() => {
    if (!selectedCell || selectedCell.value === null || selectedCell.value === undefined) {
      return '';
    }
    const hex = binaryToHex(selectedCell.value);
    if (hex !== null) return hex;
    if (typeof selectedCell.value === 'object') {
      try {
        return JSON.stringify(selectedCell.value, null, 2);
      } catch {
        return String(selectedCell.value);
      }
    }
    return String(selectedCell.value);
  }, [selectedCell]);

  // Byte calculations via TextEncoder
  const byteStats = useMemo(() => {
    if (!cellString) return { bytes: 0, chars: 0, lines: 0, formattedSize: '0 B' };
    // binary is shown as hex, two characters per byte
    const bytes = isBinaryValue(selectedCell?.value)
      ? cellString.length / 2
      : new TextEncoder().encode(cellString).length;
    const chars = cellString.length;
    const lines = cellString.split('\n').length;

    let formattedSize = `${bytes} bytes`;
    if (bytes >= 1024 * 1024) {
      formattedSize = `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    } else if (bytes >= 1024) {
      formattedSize = `${(bytes / 1024).toFixed(2)} KB`;
    }

    return { bytes, chars, lines, formattedSize };
  }, [cellString, selectedCell]);

  // JSON parsing analysis
  const jsonAnalysis = useMemo(() => {
    // hex made of digits only would parse as a number and lose precision
    if (!cellString || isBinaryValue(selectedCell?.value)) return { isValid: false, parsed: null, error: null };
    try {
      const parsed = JSON.parse(cellString);
      return { isValid: true, parsed, error: null };
    } catch (err: any) {
      return { isValid: false, parsed: null, error: err.message };
    }
  }, [cellString, selectedCell]);

  // WKT Spatial parsing
  const spatialAnalysis = useMemo(() => {
    if (!cellString) return null;
    const trimmed = cellString.trim().toUpperCase();

    let type: 'POINT' | 'LINESTRING' | 'POLYGON' | 'UNKNOWN' = 'UNKNOWN';
    if (trimmed.startsWith('POINT')) type = 'POINT';
    else if (trimmed.startsWith('LINESTRING')) type = 'LINESTRING';
    else if (trimmed.startsWith('POLYGON')) type = 'POLYGON';

    if (type === 'UNKNOWN') return null;

    // Extract numbers: e.g. "100.5 13.75, 101.2 14.5"
    const coordMatches = cellString.match(/-?\d+(\.\d+)?\s+-?\d+(\.\d+)?/g);
    if (!coordMatches || coordMatches.length === 0) return null;

    const coords: [number, number][] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const match of coordMatches) {
      const parts = match.trim().split(/\s+/).map(Number);
      if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        const x = parts[0];
        const y = parts[1];
        coords.push([x, y]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    if (coords.length === 0) return null;

    // Handle single point or zero range
    const width = maxX - minX || 1;
    const height = maxY - minY || 1;
    const paddingX = width * 0.15;
    const paddingY = height * 0.15;

    const viewBoxX = minX - paddingX;
    const viewBoxY = minY - paddingY;
    const viewBoxWidth = width + paddingX * 2;
    const viewBoxHeight = height + paddingY * 2;

    return {
      type,
      coords,
      minX,
      maxX,
      minY,
      maxY,
      viewBox: `${viewBoxX} ${viewBoxY} ${viewBoxWidth} ${viewBoxHeight}`,
      invertedCoords: coords.map(([x, y]) => {
        // Invert Y coordinate so SVG displays right-side up
        const invertedY = maxY + minY - y;
        return [x, invertedY] as [number, number];
      }),
    };
  }, [cellString]);

  const handleCopy = (text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!isOpen) return null;

  return (
    <div className="inspector-drawer" data-testid="inspector-drawer">
      <div className="inspector-header">
        <div className="inspector-title">
          <span>Inspector</span>
          {selectedCell && (
            <span className="inspector-subtitle">
              [{selectedCell.column.name} : row {selectedCell.rowIndex + 1}]
            </span>
          )}
        </div>
        <button
          type="button"
          className="fluent-btn-icon-xs"
          onClick={onClose}
          data-testid="inspector-close-btn"
          title="Close Inspector (Ctrl+I)"
        >
          <X size={14} />
        </button>
      </div>

      {/* Tabs Bar */}
      <div className="inspector-tabs-bar">
        <button
          type="button"
          className={`inspector-tab-btn ${activeTab === 'text' ? 'active' : ''}`}
          onClick={() => setActiveTab('text')}
          data-testid="inspector-tab-text"
        >
          <FileText size={13} />
          <span>Text</span>
        </button>
        <button
          type="button"
          className={`inspector-tab-btn ${activeTab === 'json' ? 'active' : ''}`}
          onClick={() => setActiveTab('json')}
          data-testid="inspector-tab-json"
        >
          <Code size={13} />
          <span>JSON</span>
        </button>
        <button
          type="button"
          className={`inspector-tab-btn ${activeTab === 'spatial' ? 'active' : ''}`}
          onClick={() => setActiveTab('spatial')}
          data-testid="inspector-tab-spatial"
        >
          <MapPin size={13} />
          <span>Spatial</span>
        </button>
        <button
          type="button"
          className={`inspector-tab-btn ${activeTab === 'stats' ? 'active' : ''}`}
          onClick={() => setActiveTab('stats')}
          data-testid="inspector-tab-stats"
        >
          <BarChart2 size={13} />
          <span>Stats</span>
        </button>
      </div>

      {/* Tab Body */}
      <div className="inspector-body">
        {activeTab === 'text' && (
          <div className="inspector-tab-content text-tab">
            <div className="tab-toolbar">
              <label className="word-wrap-label">
                <input
                  type="checkbox"
                  checked={wordWrap}
                  onChange={(e) => setWordWrap(e.target.checked)}
                  data-testid="inspector-word-wrap-toggle"
                />
                <span>Word Wrap</span>
              </label>
              <button
                type="button"
                className="fluent-btn-subtle btn-xs"
                onClick={() => handleCopy(cellString)}
                data-testid="inspector-copy-text-btn"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <textarea
              readOnly
              className={`inspector-textarea ${wordWrap ? 'wrap' : 'nowrap'}`}
              value={cellString}
              placeholder="No content selected"
              data-testid="inspector-text-content"
            />

            <div className="inspector-telemetry-footer" data-testid="inspector-text-stats">
              <span>{byteStats.formattedSize}</span>
              <span>•</span>
              <span>{byteStats.chars} chars</span>
              <span>•</span>
              <span>{byteStats.lines} lines</span>
            </div>
          </div>
        )}

        {activeTab === 'json' && (
          <div className="inspector-tab-content json-tab">
            <div className="tab-toolbar">
              <span className={`json-badge ${jsonAnalysis.isValid ? 'badge-success' : 'badge-warn'}`}>
                {jsonAnalysis.isValid ? 'Valid JSON' : 'Plain Text / Invalid JSON'}
              </span>
              <button
                type="button"
                className="fluent-btn-subtle btn-xs"
                onClick={() =>
                  handleCopy(
                    jsonAnalysis.isValid
                      ? JSON.stringify(jsonAnalysis.parsed, null, 2)
                      : cellString
                  )
                }
                data-testid="inspector-copy-json-btn"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>Copy</span>
              </button>
            </div>

            {jsonAnalysis.error && (
              <div className="json-error-banner" data-testid="json-error-banner">
                <AlertTriangle size={13} />
                <span>{jsonAnalysis.error}</span>
              </div>
            )}

            <pre className="json-pre-viewer" data-testid="inspector-json-content">
              {jsonAnalysis.isValid
                ? JSON.stringify(jsonAnalysis.parsed, null, 2)
                : cellString || '(Empty)'}
            </pre>
          </div>
        )}

        {activeTab === 'spatial' && (
          <div className="inspector-tab-content spatial-tab">
            {spatialAnalysis ? (
              <div className="spatial-preview-container" data-testid="spatial-preview-container">
                <div className="tab-toolbar">
                  <span className="spatial-type-badge">{spatialAnalysis.type}</span>
                  <span className="spatial-points-count">{spatialAnalysis.coords.length} vertices</span>
                </div>

                <div className="svg-canvas-wrapper">
                  <svg
                    viewBox={spatialAnalysis.viewBox}
                    className="wkt-svg-preview"
                    data-testid="wkt-svg-element"
                  >
                    {spatialAnalysis.type === 'POINT' && (
                      <>
                        <line
                          x1={spatialAnalysis.coords[0][0] - 10}
                          y1={spatialAnalysis.invertedCoords[0][1]}
                          x2={spatialAnalysis.coords[0][0] + 10}
                          y2={spatialAnalysis.invertedCoords[0][1]}
                          stroke="rgba(0, 103, 184, 0.4)"
                          strokeWidth="1"
                        />
                        <line
                          x1={spatialAnalysis.coords[0][0]}
                          y1={spatialAnalysis.invertedCoords[0][1] - 10}
                          x2={spatialAnalysis.coords[0][0]}
                          y2={spatialAnalysis.invertedCoords[0][1] + 10}
                          stroke="rgba(0, 103, 184, 0.4)"
                          strokeWidth="1"
                        />
                        <circle
                          cx={spatialAnalysis.coords[0][0]}
                          cy={spatialAnalysis.invertedCoords[0][1]}
                          r={Math.max(1, (spatialAnalysis.maxX - spatialAnalysis.minX) * 0.05 || 4)}
                          fill="#0067b8"
                          stroke="#ffffff"
                          strokeWidth="1.5"
                          data-testid="wkt-point-circle"
                        />
                      </>
                    )}

                    {spatialAnalysis.type === 'LINESTRING' && (
                      <polyline
                        points={spatialAnalysis.invertedCoords.map(([x, y]) => `${x},${y}`).join(' ')}
                        fill="none"
                        stroke="#0067b8"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        data-testid="wkt-linestring-poly"
                      />
                    )}

                    {spatialAnalysis.type === 'POLYGON' && (
                      <polygon
                        points={spatialAnalysis.invertedCoords.map(([x, y]) => `${x},${y}`).join(' ')}
                        fill="rgba(0, 103, 184, 0.25)"
                        stroke="#0067b8"
                        strokeWidth="2"
                        strokeLinejoin="round"
                        data-testid="wkt-polygon-shape"
                      />
                    )}
                  </svg>
                </div>

                <div className="spatial-bounds-footer" data-testid="spatial-bounds-footer">
                  <div className="bounds-row">
                    <span>X: [{spatialAnalysis.minX}, {spatialAnalysis.maxX}]</span>
                  </div>
                  <div className="bounds-row">
                    <span>Y: [{spatialAnalysis.minY}, {spatialAnalysis.maxY}]</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="spatial-empty-state" data-testid="spatial-empty-state">
                <MapPin size={32} className="spatial-empty-icon" />
                <p>No WKT geometry detected</p>
                <small>Select a cell containing POINT, LINESTRING, or POLYGON to preview</small>
              </div>
            )}
          </div>
        )}

        {activeTab === 'stats' && (
          <div className="inspector-tab-content stats-tab" data-testid="inspector-stats-content">
            <div className="stats-column-header">
              <h3>{selectedCell?.column.name || 'No Column Selected'}</h3>
              <span className="stats-col-type">{selectedCell?.column.type || 'TEXT'}</span>
            </div>

            {columnStats ? (
              <div className="stats-metrics-list">
                <div className="metric-row">
                  <span className="metric-label">Total Rows</span>
                  <span className="metric-value">{totalRows.toLocaleString()}</span>
                </div>
                <div className="metric-row">
                  <span className="metric-label">Null Count</span>
                  <span className="metric-value">
                    {columnStats.nullCount.toLocaleString()} ({columnStats.nullPercentage}%)
                  </span>
                </div>

                <div className="null-progress-bar">
                  <div
                    className="null-progress-fill"
                    style={{ width: `${Math.min(100, columnStats.nullPercentage)}%` }}
                  />
                </div>

                <div className="metric-row">
                  <span className="metric-label">Unique Values</span>
                  <span className="metric-value">{columnStats.uniqueCount?.toLocaleString() ?? 'not computed'}</span>
                </div>

                {columnStats.min !== undefined && (
                  <div className="metric-row">
                    <span className="metric-label">Min</span>
                    <span className="metric-value">{String(columnStats.min)}</span>
                  </div>
                )}

                {columnStats.max !== undefined && (
                  <div className="metric-row">
                    <span className="metric-label">Max</span>
                    <span className="metric-value">{String(columnStats.max)}</span>
                  </div>
                )}

                {columnStats.sum !== undefined && (
                  <div className="metric-row">
                    <span className="metric-label">Sum</span>
                    <span className="metric-value">{columnStats.sum.toLocaleString()}</span>
                  </div>
                )}

                {columnStats.avg !== undefined && (
                  <div className="metric-row">
                    <span className="metric-label">Average</span>
                    <span className="metric-value">{columnStats.avg.toFixed(2)}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="stats-empty-state">
                <p>{selectedCell ? 'No statistics for this column' : 'Select a column to view profiling statistics'}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
