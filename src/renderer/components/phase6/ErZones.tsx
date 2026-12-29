import React from 'react';
import type { ERDiagramZone } from '../../../shared/types/phase6';

type ZoneBox = Pick<ERDiagramZone, 'shape' | 'color' | 'x' | 'y' | 'width' | 'height'>;

const zoneStyle = (z: ZoneBox): React.CSSProperties => ({
  left: z.x,
  top: z.y,
  width: z.width,
  height: z.height,
  borderColor: z.color,
  // the colour at 15%: a tint in both themes, under the tables and lines
  background: `${z.color}26`,
  color: z.color,
});

/** The coloured areas behind an ER diagram's tables, and the one being drawn */
export function ErZones({
  zones,
  selectedId,
  draft,
  onZoneMouseDown,
}: {
  zones: ERDiagramZone[];
  selectedId: string | null;
  draft: ZoneBox | null;
  onZoneMouseDown: (e: React.MouseEvent, zone: ERDiagramZone, mode: 'move' | 'resize') => void;
}) {
  return (
    <>
      {zones.map((z) => (
        <div
          key={z.id}
          className={`p6-er-zone p6-er-zone-${z.shape}${z.id === selectedId ? ' is-selected' : ''}`}
          style={zoneStyle(z)}
          data-testid={`er-zone-${z.id}`}
          onMouseDown={(e) => onZoneMouseDown(e, z, 'move')}
        >
          <span className="p6-er-zone-label">{z.label}</span>
          {z.id === selectedId && (
            <span
              className="p6-er-zone-resize"
              title="Drag to resize"
              data-testid={`er-zone-resize-${z.id}`}
              onMouseDown={(e) => onZoneMouseDown(e, z, 'resize')}
            />
          )}
        </div>
      ))}
      {draft && <div className={`p6-er-zone p6-er-zone-${draft.shape} is-draft`} style={zoneStyle(draft)} data-testid="er-zone-draft" />}
    </>
  );
}
