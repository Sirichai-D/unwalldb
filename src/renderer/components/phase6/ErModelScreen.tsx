import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Network, LayoutGrid, PanelRightClose, PanelRightOpen, Hand, MousePointer2, Shapes, Square, SquareRoundCorner, Circle, Plus, Link2, Trash2, ZoomIn, ZoomOut, FilePlus2, Code2, Pencil, X, Save, FolderOpen, Undo2, Redo2, ChevronDown, Copy, Upload, Tag } from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { quoteIdentifier } from '../../../shared/sql/object-name';
import type { DataDictionaryFormat, ERDiagramEdge, ERDiagramModel, ERDiagramNode, ERDiagramZone } from '../../../shared/types/phase6';
import { StatusBanner, type BannerState } from './screen-shared';
import {
  ER_AUTO_LOAD_MAX_TABLES,
  ER_NODE_W,
  ER_ZONE_COLORS,
  ER_ZOOM_MAX,
  ER_ZOOM_START,
  ER_ZOOM_MIN,
  erAnchoredScroll,
  erFitView,
  erNodeHeight,
  erVisibleColumns,
  layoutErNodes,
  erLabelBox,
  erLines,
  moveErNodesOffEdges,
  erRectBetween,
  erTablesInZone,
  erTablesInZones,
  sameErModel,
} from './er-layout';
import { ErZones } from './ErZones';
import { isKey } from '../common/is-key';

/**
 * A 1:N line's head: a crow's foot in a 14x14 box, as long as the arrowhead, so the line's straight end runs into
 * its middle prong. The prongs meet at x=0 and fan out, curving, to the table's edge at x=14.
 */
const ER_CROWSFOOT_D = 'M0,7 L14,7 M0,7 Q7,7 13.5,1.5 M0,7 Q7,7 13.5,12.5';
// Short display form only; the stored type and the DDL keep the original.
const ER_TYPE_ALIASES: [RegExp, string][] = [
  [/^character varying\b/, 'varchar'],
  [/^character\b/, 'char'],
  [/^timestamp without time zone$/, 'timestamp'],
  [/^timestamp with time zone$/, 'timestamptz'],
  [/^time without time zone$/, 'time'],
  [/^double precision$/, 'double'],
  [/^integer$/, 'int'],
];
const shortErType = (type: string) =>
  ER_TYPE_ALIASES.reduce((t, [re, short]) => t.replace(re, short), type.toLowerCase());

const ER_ZONE_SHAPES: [ERDiagramZone['shape'], string, typeof Square][] = [
  ['rect', 'Rectangle', Square],
  ['rounded', 'Rounded', SquareRoundCorner],
  ['ellipse', 'Ellipse', Circle],
];

// Toolbar buttons that only change the view: they do not end placing (every other one does)
const ER_VIEW_BUTTONS = ['btn-er-zoom-out', 'btn-er-zoom-reset', 'btn-er-zoom-in', 'btn-er-fit'];

/** Writes a model file where the user chooses; saved is false when they cancel */
export type ErModelFileWriter = (content: string, defaultName: string) => Promise<{ saved: boolean; error?: string }>;

/** ER Diagram & Data Dictionary: its state, and what its tab shows */
export function useErModelScreen({ isOpen, sessionId, database, initialTab, active, dialect, writeModelFile }: {
  isOpen: boolean;
  sessionId: string;
  database: string;
  /** Changing it starts the window afresh, as opening does */
  initialTab: string;
  /** Its tab is the one shown */
  active: boolean;
  dialect: DatabaseDialect;
  /** Without it a model file is downloaded, and a cancelled save cannot be told from a done one */
  writeModelFile?: ErModelFileWriter;
}) {
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<BannerState | null>(null);
  // ER Diagram & Dictionary state
  const [erModel, setErModel] = useState<ERDiagramModel | null>(null);
  // as last loaded or saved
  const [savedErModel, setSavedErModel] = useState<ERDiagramModel | null>(null);
  const isDirty = useMemo(() => !sameErModel(erModel, savedErModel), [erModel, savedErModel]);
  const [dictFormat, setDictFormat] = useState<DataDictionaryFormat>('html');
  const [dictPreview, setDictPreview] = useState<string>('');
  const [erZoom, setErZoom] = useState<number>(ER_ZOOM_START);
  const [showAddTableForm, setShowAddTableForm] = useState<boolean>(false);
  const [newTableName, setNewTableName] = useState<string>('');
  const [newTableColsText, setNewTableColsText] = useState<string>('');
  const [editingErTable, setEditingErTable] = useState<string | null>(null);
  const [editTableName, setEditTableName] = useState<string>('');
  const [editTableColsText, setEditTableColsText] = useState<string>('');
  const [showAddRelForm, setShowAddRelForm] = useState<boolean>(false);
  const [relSourceTable, setRelSourceTable] = useState<string>('');
  const [relSourceCol, setRelSourceCol] = useState<string>('id');
  const [relTargets, setRelTargets] = useState<
    Array<{ targetTable: string; targetColumn: string; relationType: '1:1' | '1:N' }>
  >([{ targetTable: '', targetColumn: 'id', relationType: '1:N' }]);
  const [erDdlPreview, setErDdlPreview] = useState<string>('');
  const [erUndoStack, setErUndoStack] = useState<ERDiagramModel[]>([]);
  const [erRedoStack, setErRedoStack] = useState<ERDiagramModel[]>([]);
  const [erMenu, setErMenu] = useState<'open' | 'export' | 'zone' | null>(null);
  const [showDictExport, setShowDictExport] = useState<boolean>(false);
  const [showNewDiagramConfirm, setShowNewDiagramConfirm] = useState<boolean>(false);
  const [showLoadErPicker, setShowLoadErPicker] = useState<boolean>(false);
  const [erPickerMode, setErPickerMode] = useState<'load' | 'add'>('load');
  const [erPickerTables, setErPickerTables] = useState<string[]>([]);
  const [selectedErPickerTables, setSelectedErPickerTables] = useState<string[]>([]);
  const [erPickerSearch, setErPickerSearch] = useState<string>('');
  const loadModelInputRef = useRef<HTMLInputElement | null>(null);
  const [draggingNode, setDraggingNode] = useState<{
    tableName: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved?: boolean;
  } | null>(null);
  const erCanvasRef = useRef<HTMLDivElement | null>(null);
  const erInnerRef = useRef<HTMLDivElement | null>(null);
  /** A dialog the diagram is not part of is open: the diagram's keys are not for it. One in a hidden (inert) tab does not count. */
  const behindDialog = () =>
    [...document.querySelectorAll('[aria-modal="true"]')].some((el) => !el.contains(erCanvasRef.current) && !el.closest('[inert]'));
  // Refs, as the wheel and key listeners outlive a render and several steps can come before the next one:
  // the zoom asked for, the zoom on the screen, and the scroll to set once the new zoom is on the screen
  const erZoomWantedRef = useRef(ER_ZOOM_START);
  const erZoomShownRef = useRef(ER_ZOOM_START);
  const erScrollRef = useRef<{ left: number; top: number } | null>(null);
  const applyErScroll = () => {
    const canvas = erCanvasRef.current;
    if (canvas && erScrollRef.current) {
      canvas.scrollLeft = erScrollRef.current.left;
      canvas.scrollTop = erScrollRef.current.top;
    }
    erScrollRef.current = null;
  };
  useLayoutEffect(() => {
    erZoomShownRef.current = erZoom;
    applyErScroll();
  }, [erZoom]);
  /** Zooms around a point of the screen, or the middle of the canvas */
  const zoomErTo = (zoom: number, at?: { clientX: number; clientY: number }) => {
    const next = Math.min(ER_ZOOM_MAX, Math.max(ER_ZOOM_MIN, zoom));
    if (next === erZoomWantedRef.current) return;
    erZoomWantedRef.current = next;
    const canvas = erCanvasRef.current;
    if (canvas) {
      const r = canvas.getBoundingClientRect();
      const offset = at
        ? { x: at.clientX - r.left - canvas.clientLeft, y: at.clientY - r.top - canvas.clientTop }
        : { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
      const shown = erZoomShownRef.current;
      const point = { x: (canvas.scrollLeft + offset.x) / shown, y: (canvas.scrollTop + offset.y) / shown };
      erScrollRef.current = erAnchoredScroll(point, offset, next);
    }
    setErZoom(next);
  };
  const zoomErBy = (step: number, at?: { clientX: number; clientY: number }) =>
    zoomErTo(Number((erZoomWantedRef.current + step).toFixed(1)), at);
  const fitEr = () => {
    const canvas = erCanvasRef.current;
    const fit = erModel && canvas && erFitView(erModel.nodes, erModel.edges, erModel.zones ?? [], canvas.clientWidth, canvas.clientHeight);
    if (!fit) return;
    erScrollRef.current = erAnchoredScroll(fit, { x: 0, y: 0 }, fit.zoom);
    erZoomWantedRef.current = fit.zoom;
    // the same zoom draws nothing anew
    if (fit.zoom === erZoomShownRef.current) applyErScroll();
    setErZoom(fit.zoom);
  };

  // Tables just added follow the mouse over the diagram until a click drops them; each keeps its place in the group
  const [placing, setPlacing] = useState<Record<string, [number, number]> | null>(null);
  // A press that dropped tables or scrolled the diagram: its click must not also reach a table's buttons
  const suppressClickRef = useRef(false);

  // Select (default) or Hand: the hand drags the diagram around; Ctrl + drag does it with any tool
  const [erTool, setErTool] = useState<'select' | 'hand' | 'zone'>('select');
  // The relationship the form changes; null while it adds new ones
  const [editingRelId, setEditingRelId] = useState<string | null>(null);
  // The relationship whose line stands out, picked in the side panel or on the diagram
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const fillAddRelForm = (source: ERDiagramNode, sourceColumn: string, target: ERDiagramNode) => {
    setEditingRelId(null);
    setRelSourceTable(source.tableName);
    setRelSourceCol(sourceColumn);
    setRelTargets([{ targetTable: target.tableName, targetColumn: target.columns[0]?.name || 'id', relationType: '1:N' }]);
  };
  /** A table's own button: from that table, on its first FK column, to the first other table */
  const startAddRelFrom = (source: ERDiagramNode) => {
    const target = erModel?.nodes.find((n) => n.tableName !== source.tableName);
    if (!target) return;
    const fk = source.columns.find((c) => c.isForeignKey) ?? source.columns[0];
    fillAddRelForm(source, fk?.name || 'id', target);
    setShowAddRelForm(true);
  };
  const [erShowLabels, setErShowLabels] = useState(() => localStorage.getItem('unwalldb:er-show-labels') !== 'false');
  const toggleErLabels = () => {
    localStorage.setItem('unwalldb:er-show-labels', String(!erShowLabels));
    setErShowLabels(!erShowLabels);
  };
  /** The form, filled in with one relationship, to change it */
  const startEditRel = (edge: ERDiagramEdge) => {
    setRelSourceTable(edge.sourceTable);
    setRelSourceCol(edge.sourceColumn);
    setRelTargets([{ targetTable: edge.targetTable, targetColumn: edge.targetColumn, relationType: edge.relationType }]);
    setEditingRelId(edge.id);
    setSelectedRelId(edge.id);
    setShowAddRelForm(true);
  };
  const [erShowRelPanel, setErShowRelPanel] = useState(() => localStorage.getItem('unwalldb:er-rel-panel') !== 'false');
  const toggleErRelPanel = () => {
    localStorage.setItem('unwalldb:er-rel-panel', String(!erShowRelPanel));
    setErShowRelPanel(!erShowRelPanel);
  };
  const [panning, setPanning] = useState(false);
  const startPan = (startX: number, startY: number) => {
    const canvas = erCanvasRef.current;
    if (!canvas) return;
    const left = canvas.scrollLeft;
    const top = canvas.scrollTop;
    setPanning(true);
    // on the window, so the pan goes on when the mouse leaves the canvas
    const onMove = (ev: MouseEvent) => {
      canvas.scrollLeft = left - (ev.clientX - startX);
      canvas.scrollTop = top - (ev.clientY - startY);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setPanning(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Zones: coloured areas behind the tables. The Zone tool draws one with the chosen shape and colour.
  const [zoneStyle, setZoneStyle] = useState<{ shape: ERDiagramZone['shape']; color: string }>({ shape: 'rounded', color: ER_ZONE_COLORS[0] });
  const [zoneDraft, setZoneDraft] = useState<Omit<ERDiagramZone, 'id' | 'label'> | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const cancelDrawRef = useRef<(() => void) | null>(null);
  const zoneLabelEditRef = useRef(false);

  const startDrawZone = (clientX: number, clientY: number) => {
    const start = toDiagram(clientX, clientY);
    const style = zoneStyle;
    const rectTo = (ev: MouseEvent) => {
      const p = toDiagram(ev.clientX, ev.clientY);
      return erRectBetween(start.x, start.y, Math.max(0, p.x), Math.max(0, p.y));
    };
    setZoneDraft({ ...style, x: start.x, y: start.y, width: 0, height: 0 });
    const onMove = (ev: MouseEvent) => setZoneDraft({ ...style, ...rectTo(ev) });
    const stop = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      cancelDrawRef.current = null;
      setZoneDraft(null);
      setErTool('select');
    };
    const onUp = (ev: MouseEvent) => {
      const rect = rectTo(ev);
      stop();
      const model = erModelRef.current;
      // a click or a tiny drag draws nothing
      if (!model || rect.width < 20 || rect.height < 20) return;
      pushErUndo(model);
      const zones = model.zones ?? [];
      const zone: ERDiagramZone = { id: `zone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, ...style, ...rect, label: `Zone ${zones.length + 1}` };
      setErModel({ ...model, zones: [...zones, zone] });
      setSelectedZoneId(zone.id);
    };
    cancelDrawRef.current = stop;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag a zone, with the tables wholly inside it, or resize it from its corner; one undo step per drag
  const startZoneDrag = (e: React.MouseEvent, zone: ERDiagramZone, mode: 'move' | 'resize') => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedZoneId(zone.id);
    const model = erModelRef.current;
    if (!model) return;
    const carried = new Map(
      (mode === 'move' ? erTablesInZone(zone, model.nodes, model.edges) : []).map((name) => {
        const n = model.nodes.find((m) => m.tableName === name)!;
        return [name, { x: n.x, y: n.y }];
      })
    );
    let moved = false;
    const onMove = (ev: MouseEvent) => {
      let dx = (ev.clientX - e.clientX) / erZoom;
      let dy = (ev.clientY - e.clientY) / erZoom;
      if (!moved) {
        if (dx === 0 && dy === 0) return;
        moved = true;
        pushErUndo(model);
      }
      if (mode === 'move') {
        // the zone and its tables stop together at the top and left edge
        dx = Math.max(dx, -zone.x, ...[...carried.values()].map((p) => 8 - p.x));
        dy = Math.max(dy, -zone.y, ...[...carried.values()].map((p) => 8 - p.y));
      }
      setErModel((prev) =>
        prev
          ? {
              ...prev,
              zones: (prev.zones ?? []).map((z) =>
                z.id !== zone.id
                  ? z
                  : mode === 'resize'
                    ? { ...z, width: Math.max(40, zone.width + dx), height: Math.max(30, zone.height + dy) }
                    : { ...z, x: zone.x + dx, y: zone.y + dy }
              ),
              nodes: prev.nodes.map((n) => {
                const at = carried.get(n.tableName);
                return at ? { ...n, x: at.x + dx, y: at.y + dy } : n;
              }),
            }
          : prev
      );
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const updateZone = (id: string, patch: Partial<ERDiagramZone>, withUndo = true) => {
    if (!erModel) return;
    if (withUndo) pushErUndo(erModel);
    setErModel({ ...erModel, zones: (erModel.zones ?? []).map((z) => (z.id === id ? { ...z, ...patch } : z)) });
  };
  const deleteZone = (id: string) => {
    if (!erModel) return;
    pushErUndo(erModel);
    setErModel({ ...erModel, zones: (erModel.zones ?? []).filter((z) => z.id !== id) });
    setSelectedZoneId(null);
  };
  const selectedZone = erModel?.zones?.find((z) => z.id === selectedZoneId) ?? null;
  // First shown at the top left of what the diagram shows, until the mouse moves over it
  const startPlacing = (nodes: ERDiagramNode[]): ERDiagramNode[] => {
    if (nodes.length === 0) return nodes;
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const offsets: Record<string, [number, number]> = Object.fromEntries(nodes.map((n) => [n.tableName, [n.x - minX, n.y - minY]]));
    setPlacing(offsets);
    const canvas = erCanvasRef.current;
    const left = (canvas ? canvas.scrollLeft / erZoom : 0) + 20;
    const top = (canvas ? canvas.scrollTop / erZoom : 0) + 20;
    return nodes.map((n) => ({ ...n, x: left + offsets[n.tableName][0], y: top + offsets[n.tableName][1] }));
  };
  // A point on the screen in diagram units (scroll and zoom taken out)
  const toDiagram = (clientX: number, clientY: number) => {
    const r = erInnerRef.current?.getBoundingClientRect();
    return r ? { x: (clientX - r.left) / erZoom, y: (clientY - r.top) / erZoom } : { x: 0, y: 0 };
  };
  const movePlacing = (clientX: number, clientY: number) => {
    if (!placing) return;
    const p = toDiagram(clientX, clientY);
    // the pointer on the left of the first table's header, away from its edit and remove buttons
    const x = Math.max(8, p.x - 16);
    const y = Math.max(8, p.y - 12);
    setErModel((prev) =>
      prev
        ? { ...prev, nodes: prev.nodes.map((n) => (placing[n.tableName] ? { ...n, x: x + placing[n.tableName][0], y: y + placing[n.tableName][1] } : n)) }
        : prev
    );
  };
  // Dropped: other tables move off the new tables' lines; no undo step of its own (adding was one)
  const finishPlacing = () => {
    if (!placing) return;
    const placed = Object.keys(placing);
    setPlacing(null);
    setBanner(null); // the "click to place" hint is done
    setErModel((prev) => {
      if (!prev) return prev;
      // neither the new tables nor the tables in a zone are pushed aside
      const pinned = new Set([...placed, ...erTablesInZones(prev.zones, prev.nodes, prev.edges)]);
      return { ...prev, nodes: moveErNodesOffEdges(prev.nodes, prev.edges, pinned) };
    });
  };

  useEffect(() => {
    if (isOpen) {
      setBanner(null);
      setIsBusy(false);
    }
  }, [isOpen, sessionId, database, initialTab]);

  // Load the diagram once per open when the ER tab shows up empty
  const erAutoLoadedRef = useRef(false);
  const erModelRef = useRef(erModel);
  erModelRef.current = erModel;
  useEffect(() => {
    if (!isOpen) {
      erAutoLoadedRef.current = false;
      return;
    }
    if (!active || erAutoLoadedRef.current || erModel || !sessionId || !database) return;
    if (!window.unwalldbApi?.phase6?.buildERDiagram || !window.unwalldbApi.table?.listObjects) return;
    erAutoLoadedRef.current = true;
    void window.unwalldbApi.table
      .listObjects(sessionId, database)
      .then((objs) => {
        const tables = objs.filter((o) => o.kind === 'table').map((o) => o.name);
        if (tables.length > ER_AUTO_LOAD_MAX_TABLES) openErLoadPicker(tables);
        else if (tables.length > 0) void executeLoadErDiagram(tables, true);
      })
      .catch(() => {});
  }, [isOpen, active, sessionId, database]);

  const phase6Api = window.unwalldbApi?.phase6;

  // ER Diagram & Data Dictionary handlers
  const executeLoadErDiagram = async (selectedTables?: string[], onlyIfEmpty = false) => {
    if (!phase6Api?.buildERDiagram || isBusy) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await phase6Api.buildERDiagram(sessionId, database);
      let finalModel = res;
      if (selectedTables && selectedTables.length > 0 && res.success) {
        const allowSet = new Set(selectedTables);
        const filteredNodes = res.nodes.filter((n) => allowSet.has(n.tableName));
        const filteredEdges = res.edges.filter(
          (e) => allowSet.has(e.sourceTable) && allowSet.has(e.targetTable)
        );
        finalModel = { ...res, nodes: filteredNodes, edges: filteredEdges };
      }
      if (finalModel.success) finalModel = { ...finalModel, nodes: moveErNodesOffEdges(layoutErNodes(finalModel.nodes, finalModel.edges), finalModel.edges) };
      // an automatic load must not replace a diagram started in the meantime
      if (onlyIfEmpty && erModelRef.current) return;
      // a failed load leaves the current diagram, its history and the DDL preview alone
      if (!finalModel.success) {
        setBanner({ type: 'error', message: finalModel.error || 'Failed to build ER Diagram.' });
        return;
      }
      clearErHistory();
      setErModel(finalModel);
      setSavedErModel(finalModel);
      setErDdlPreview('');
      setBanner({
        type: 'success',
        message: `Loaded ER Diagram: ${finalModel.nodes.length} table(s), ${finalModel.edges.length} relationship(s).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const openErLoadPicker = (tables: string[]) => {
    setErPickerMode('load');
    setErPickerTables(tables);
    setSelectedErPickerTables(tables);
    setErPickerSearch('');
    setShowLoadErPicker(true);
  };

  const confirmReplaceEr = (source: string) =>
    (!erModel?.nodes.length && !erModel?.zones?.length) ||
    window.confirm(`Replace the current diagram with ${source}? Unsaved changes will be lost.`);

  const handleLoadErDiagram = async () => {
    if (!phase6Api?.buildERDiagram || isBusy) return;
    if (!confirmReplaceEr(database || 'the database schema')) return;
    if (sessionId && database && window.unwalldbApi?.table?.listObjects) {
      try {
        const objs = await window.unwalldbApi.table.listObjects(sessionId, database);
        const tablesOnly = objs.filter((o) => o.kind === 'table').map((o) => o.name);
        if (tablesOnly.length > 0) {
          openErLoadPicker(tablesOnly);
          return;
        }
      } catch {}
    }
    await executeLoadErDiagram();
  };

  const handleOpenAddDbTablesPicker = async () => {
    if (isBusy) return;
    if (!sessionId || !database || !window.unwalldbApi?.table?.listObjects) {
      setBanner({ type: 'error', message: 'Connect to a database first to add existing tables.' });
      return;
    }
    try {
      const objs = await window.unwalldbApi.table.listObjects(sessionId, database);
      const tablesOnly = objs.filter((o) => o.kind === 'table').map((o) => o.name);
      if (tablesOnly.length === 0) {
        setBanner({ type: 'error', message: `No tables found in "${database}".` });
        return;
      }
      // only the tables not in the diagram yet (names as the diagram's tables are named, see executeAddDbTables)
      const inDiagram = new Set(erModel?.nodes.map((n) => n.tableName));
      const notShown = tablesOnly.filter((t) => !inDiagram.has(t));
      if (notShown.length === 0) {
        setBanner({ type: 'success', message: `Every table of "${database}" is already in the diagram.` });
        return;
      }
      setErPickerMode('add');
      setErPickerTables(notShown);
      setSelectedErPickerTables([]);
      setErPickerSearch('');
      setShowLoadErPicker(true);
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to list database tables.' });
    }
  };

  const executeAddDbTables = async (tablesToAdd: string[]) => {
    if (!phase6Api?.buildERDiagram || isBusy || tablesToAdd.length === 0) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await phase6Api.buildERDiagram(sessionId, database);
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Failed to load table schemas.' });
        return;
      }
      const baseModel: ERDiagramModel = erModel || {
        success: true,
        database: database || res.database,
        dialect,
        nodes: [],
        edges: [],
        ddlScript: '',
        executionTimeMs: 0,
      };
      if (erModel) pushErUndo(erModel);
      const existingNames = new Set(baseModel.nodes.map((n) => n.tableName));
      const addSet = new Set(tablesToAdd);
      const added = res.nodes.filter((n) => addSet.has(n.tableName) && !existingNames.has(n.tableName));
      const mergedNames = new Set([...existingNames, ...added.map((n) => n.tableName)]);
      const existingEdgeIds = new Set(baseModel.edges.map((e) => e.id));
      const newEdges = res.edges.filter(
        (e) =>
          !existingEdgeIds.has(e.id) &&
          mergedNames.has(e.sourceTable) &&
          mergedNames.has(e.targetTable)
      );
      const edges = [...baseModel.edges, ...newEdges];
      // laid out by the columns each table shows, which depend on its relationships
      const newNodes = startPlacing(layoutErNodes(added, edges));
      setErModel({ ...baseModel, nodes: [...baseModel.nodes, ...newNodes], edges });
      setBanner({
        type: 'success',
        message: `Added ${newNodes.length} table(s): move the mouse over the diagram and click to place.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const cloneEr = (model: ERDiagramModel) => JSON.parse(JSON.stringify(model)) as ERDiagramModel;

  // a new edit: remember the previous state and drop whatever could have been redone
  const pushErUndo = (snapshot: ERDiagramModel | null) => {
    if (!snapshot) return;
    const cloned = cloneEr(snapshot);
    setErUndoStack((prev) => [...prev.slice(-29), cloned]);
    setErRedoStack([]);
  };

  const clearErHistory = () => {
    setErUndoStack([]);
    setErRedoStack([]);
  };

  const handleUndoEr = () => {
    if (erUndoStack.length === 0) return;
    const prevModel = erUndoStack[erUndoStack.length - 1];
    if (erModel) {
      const current = cloneEr(erModel);
      setErRedoStack((prev) => [...prev.slice(-29), current]);
    }
    setErUndoStack((prev) => prev.slice(0, -1));
    setErModel(prevModel);
    setBanner({ type: 'success', message: 'Undid last ER Diagram action.' });
  };

  const handleRedoEr = () => {
    if (erRedoStack.length === 0) return;
    const nextModel = erRedoStack[erRedoStack.length - 1];
    if (erModel) {
      // not pushErUndo: that would clear the rest of the redo stack
      const current = cloneEr(erModel);
      setErUndoStack((prev) => [...prev.slice(-29), current]);
    }
    setErRedoStack((prev) => prev.slice(0, -1));
    setErModel(nextModel);
    setBanner({ type: 'success', message: 'Redid last ER Diagram action.' });
  };

  useEffect(() => {
    if (!isOpen || !active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const isUndo = isKey(e, 'z') && !e.shiftKey;
      const isRedo = (isKey(e, 'y') && !e.shiftKey) || (isKey(e, 'z') && e.shiftKey);
      if ((!isUndo && !isRedo) || behindDialog()) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((isUndo ? erUndoStack : erRedoStack).length > 0) {
        e.preventDefault();
        if (isUndo) handleUndoEr();
        else handleRedoEr();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, active, erModel, erUndoStack, erRedoStack]);

  useEffect(() => {
    setErMenu(null);
  }, [isOpen, active]);

  // Toolbar menus close on Escape and outside click. Capture phase, so Escape
  // closes only the menu and not the surrounding dialog.
  useEffect(() => {
    if (!erMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setErMenu(null);
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.p6-er-menu-anchor')) setErMenu(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [erMenu]);

  // Escape cancels a zone being drawn and leaves the Zone tool; Delete removes the selected zone.
  // Capture phase, so Escape does not also close the dialog.
  const zoneKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  zoneKeyRef.current = (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || behindDialog()) return;
    if (e.key === 'Escape' && erTool === 'zone') {
      e.preventDefault();
      e.stopPropagation();
      if (cancelDrawRef.current) cancelDrawRef.current();
      else setErTool('select');
    } else if (e.key === 'Delete' && selectedZoneId && erTool !== 'zone') {
      e.preventDefault();
      deleteZone(selectedZoneId);
    }
  };
  useEffect(() => {
    if (!isOpen || !active || (erTool !== 'zone' && !selectedZoneId)) return;
    const onKeyDown = (e: KeyboardEvent) => zoneKeyRef.current(e);
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, active, erTool, selectedZoneId]);

  // an undo, a load or a new diagram took the tables being placed away
  useEffect(() => {
    if (placing && !erModel?.nodes.some((n) => placing[n.tableName])) setPlacing(null);
  }, [erModel, placing]);

  // Escape drops the tables being placed where they are, and does not close the dialog
  const placingKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  placingKeyRef.current = (e) => {
    if (e.key !== 'Escape' || behindDialog()) return;
    e.preventDefault();
    e.stopPropagation();
    finishPlacing();
  };
  useEffect(() => {
    if (!active || !placing) return;
    const onKeyDown = (e: KeyboardEvent) => placingKeyRef.current(e);
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, Boolean(placing)]);

  // Ctrl + = / - / 0 zoom the diagram (by key position, so any keyboard layout works) instead of the whole window
  useEffect(() => {
    if (!isOpen || !active || !erModel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || behindDialog()) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomErBy(0.1);
      else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomErBy(-0.1);
      else if (e.code === 'Digit0' || e.code === 'Numpad0') zoomErTo(ER_ZOOM_START);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, active, erModel]);

  // Ctrl + mouse wheel zooms too; a native listener, since React's wheel listener cannot prevent the scroll
  const hasErModel = Boolean(erModel);
  useEffect(() => {
    const canvas = erCanvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomErBy(e.deltaY < 0 ? 0.1 : -0.1, e);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [hasErModel, active, isOpen]);

  const handleAutoLayoutEr = () => {
    if (!erModel) return;
    pushErUndo(erModel);
    setErModel({ ...erModel, nodes: moveErNodesOffEdges(layoutErNodes(erModel.nodes, erModel.edges), erModel.edges) });
  };

  const createBlankErDiagram = () => {
    clearErHistory();
    setSavedErModel(null);
    setErModel({
      success: true,
      database: database || 'new_model',
      dialect,
      nodes: [],
      edges: [],
      ddlScript: '',
      executionTimeMs: 0,
    });
    setErDdlPreview('');
    setNewTableName('');
    setNewTableColsText('');
    setShowAddTableForm(true);
    setBanner({ type: 'success', message: 'Created new blank ER Diagram. Use "New Table" to design entities.' });
  };

  const handleNewBlankErDiagram = () => {
    const hasStartedModel = Boolean(erModel && (erModel.nodes.length > 0 || erModel.edges.length > 0 || erModel.zones?.length));
    if (hasStartedModel) {
      setShowNewDiagramConfirm(true);
      return;
    }
    createBlankErDiagram();
  };

  const handleAddErTable = () => {
    const tName = newTableName.trim();
    if (!tName) return;
    const baseModel: ERDiagramModel = erModel || {
      success: true,
      database: database || 'new_model',
      dialect,
      nodes: [],
      edges: [],
      ddlScript: '',
      executionTimeMs: 0,
    };
    if (baseModel.nodes.some((n) => n.tableName.toLowerCase() === tName.toLowerCase())) {
      setBanner({ type: 'error', message: `Table "${tName}" already exists in diagram.` });
      return;
    }
    const cols = newTableColsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((part) => {
        const [colName, colType = 'VARCHAR(255)', ...flags] = part.split(':').map((x) => x.trim());
        const upperFlags = flags.map((f) => f.toUpperCase());
        return {
          name: colName,
          type: colType,
          isPrimaryKey: upperFlags.includes('PK'),
          isForeignKey: upperFlags.includes('FK'),
          nullable: !upperFlags.includes('PK') && !upperFlags.includes('NOTNULL'),
        };
      });
    const newNode: ERDiagramNode = {
      tableName: tName,
      x: 0,
      y: 0,
      width: 210,
      height: Math.max(90, 40 + cols.length * 22),
      columns: cols.length > 0 ? cols : [{ name: 'id', type: 'INT', isPrimaryKey: true, isForeignKey: false, nullable: false }],
    };
    if (erModel) pushErUndo(erModel);
    setErModel({ ...baseModel, nodes: [...baseModel.nodes, ...startPlacing([newNode])] });
    setNewTableName('');
    setNewTableColsText('');
    setShowAddTableForm(false);
    setBanner({ type: 'success', message: `Added table "${tName}": move the mouse over the diagram and click to place.` });
  };

  // Show every column of a table, or only the first ones and the linked ones; a view choice, not an undo step
  const toggleErColumns = (tableName: string) =>
    setErModel((prev) =>
      prev ? { ...prev, nodes: prev.nodes.map((n) => (n.tableName === tableName ? { ...n, expanded: !n.expanded } : n)) } : prev
    );

  const handleDeleteErTable = (tableName: string) => {
    if (!erModel) return;
    pushErUndo(erModel);
    if (editingErTable === tableName) setEditingErTable(null);
    setErModel({
      ...erModel,
      nodes: erModel.nodes.filter((n) => n.tableName !== tableName),
      edges: erModel.edges.filter((e) => e.sourceTable !== tableName && e.targetTable !== tableName),
    });
  };

  const handleStartEditErTable = (node: ERDiagramNode) => {
    setEditingErTable(node.tableName);
    setEditTableName(node.tableName);
    const colsStr = node.columns
      .map((c) => {
        const flags: string[] = [];
        if (c.isPrimaryKey) flags.push('PK');
        if (c.isForeignKey) flags.push('FK');
        if (!c.nullable && !c.isPrimaryKey) flags.push('NOTNULL');
        return [c.name, c.type, ...flags].join(':');
      })
      .join(', ');
    setEditTableColsText(colsStr);
  };

  const handleSaveEditErTable = () => {
    if (!erModel || !editingErTable) return;
    const nextName = editTableName.trim();
    if (!nextName) return;
    if (
      nextName.toLowerCase() !== editingErTable.toLowerCase() &&
      erModel.nodes.some((n) => n.tableName.toLowerCase() === nextName.toLowerCase())
    ) {
      setBanner({ type: 'error', message: `Table "${nextName}" already exists in diagram.` });
      return;
    }
    const cols = editTableColsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((part) => {
        const [colName, colType = 'VARCHAR(255)', ...flags] = part.split(':').map((x) => x.trim());
        const upperFlags = flags.map((f) => f.toUpperCase());
        return {
          name: colName,
          type: colType,
          isPrimaryKey: upperFlags.includes('PK'),
          isForeignKey: upperFlags.includes('FK'),
          nullable: !upperFlags.includes('PK') && !upperFlags.includes('NOTNULL'),
        };
      });
    const nextNodes = erModel.nodes.map((n) =>
      n.tableName === editingErTable
        ? {
            ...n,
            tableName: nextName,
            height: Math.max(76, 28 + cols.length * 24),
            columns: cols.length > 0 ? cols : n.columns,
          }
        : n
    );
    const nextEdges = erModel.edges.map((e) => ({
      ...e,
      sourceTable: e.sourceTable === editingErTable ? nextName : e.sourceTable,
      targetTable: e.targetTable === editingErTable ? nextName : e.targetTable,
    }));
    pushErUndo(erModel);
    setErModel({ ...erModel, nodes: nextNodes, edges: nextEdges });
    setEditingErTable(null);
    setBanner({ type: 'success', message: `Updated table "${nextName}".` });
  };

  const handleDeleteErEdge = (edgeId: string) => {
    if (!erModel) return;
    pushErUndo(erModel);
    setErModel({
      ...erModel,
      edges: erModel.edges.filter((e) => e.id !== edgeId),
    });
    if (editingRelId === edgeId) setShowAddRelForm(false);
  };

  const handleAddErRelation = () => {
    if (!erModel || !relSourceTable) return;
    const srcCol = relSourceCol.trim() || 'id';
    const validTargets = relTargets.filter(
      (t) => t.targetTable && t.targetTable !== relSourceTable && t.targetColumn.trim()
    );
    if (validTargets.length === 0) {
      setBanner({ type: 'error', message: 'Select at least one valid target table and column (different from source).' });
      return;
    }
    const newEdges = validTargets.map((t, i) => ({
      id: `rel_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      constraintName: `fk_${relSourceTable}_${t.targetTable}_${srcCol}`,
      sourceTable: relSourceTable,
      sourceColumn: srcCol,
      targetTable: t.targetTable,
      targetColumn: t.targetColumn.trim(),
      relationType: t.relationType,
    }));
    const nextNodes = erModel.nodes.map((n) =>
      n.tableName === relSourceTable
        ? {
            ...n,
            columns: n.columns.map((c) => (c.name === srcCol ? { ...c, isForeignKey: true } : c)),
          }
        : n
    );
    pushErUndo(erModel);
    const edges = [...erModel.edges, ...newEdges];
    // one undo takes back the relationship and the tables moved off its line
    setErModel({ ...erModel, nodes: moveErNodesOffEdges(nextNodes, edges, erTablesInZones(erModel.zones, nextNodes, edges)), edges });
    setShowAddRelForm(false);
    setBanner({
      type: 'success',
      message: `Added ${newEdges.length} relationship(s) from ${relSourceTable}.${srcCol}.`,
    });
  };

  const handleSaveErRelation = () => {
    const old = erModel?.edges.find((e) => e.id === editingRelId);
    if (!erModel || !old || !relSourceTable) return;
    const srcCol = relSourceCol.trim() || 'id';
    const t = relTargets[0];
    if (!t || !t.targetTable || t.targetTable === relSourceTable || !t.targetColumn.trim()) {
      setBanner({ type: 'error', message: 'Select a valid target table and column (different from source).' });
      return;
    }
    const autoName = (src: string, tgt: string, col: string) => `fk_${src}_${tgt}_${col}`;
    const changed: ERDiagramEdge = {
      ...old,
      // a name made from the old tables and column is made again from the new ones; one the user gave stays
      constraintName:
        old.constraintName === autoName(old.sourceTable, old.targetTable, old.sourceColumn)
          ? autoName(relSourceTable, t.targetTable, srcCol)
          : old.constraintName,
      sourceTable: relSourceTable,
      sourceColumn: srcCol,
      targetTable: t.targetTable,
      targetColumn: t.targetColumn.trim(),
      relationType: t.relationType,
    };
    const edges = erModel.edges.map((e) => (e.id === old.id ? changed : e));
    // the FK mark moves to the new column, and leaves the old one unless another relationship starts there
    const oldStillUsed = edges.some((e) => e.sourceTable === old.sourceTable && e.sourceColumn === old.sourceColumn);
    const nextNodes = erModel.nodes.map((n) =>
      n.tableName === relSourceTable || n.tableName === old.sourceTable
        ? {
            ...n,
            columns: n.columns.map((c) =>
              n.tableName === relSourceTable && c.name === srcCol
                ? { ...c, isForeignKey: true }
                : n.tableName === old.sourceTable && c.name === old.sourceColumn && !oldStillUsed
                  ? { ...c, isForeignKey: false }
                  : c
            ),
          }
        : n
    );
    pushErUndo(erModel);
    setErModel({ ...erModel, nodes: moveErNodesOffEdges(nextNodes, edges, erTablesInZones(erModel.zones, nextNodes, edges)), edges });
    setShowAddRelForm(false);
    setEditingRelId(null);
    setBanner({ type: 'success', message: `Updated relationship ${relSourceTable}.${srcCol} → ${changed.targetTable}.${changed.targetColumn}.` });
  };

  const handleExportErSvg = () => {
    if (!erModel) return;
    const escapeXml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const lines = erLines(erModel.nodes, erModel.edges);
    const edgeSvgs = lines
      .map(
        ({ edge, g }) => `<g><path d="${g.pathD}" fill="none" stroke="#4ea6ff" stroke-width="1.8" marker-end="url(${edge.relationType === '1:N' ? '#er-crowsfoot' : '#er-arrow'})"/>
<circle cx="${g.x1}" cy="${g.y1}" r="3.5" fill="#4ea6ff"/></g>`
      )
      .join('\n');
    // after every line, so none runs over a label
    const labelSvgs = (erShowLabels ? lines : [])
      .map(({ edge, g }) => {
        const text = `${edge.sourceColumn} -> ${edge.targetColumn} (${edge.relationType})`;
        const b = erLabelBox(g, text);
        return `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="3" fill="#161616" fill-opacity="0.8"/>
<text x="${g.labelX}" y="${g.labelY}" fill="#f2cc60" font-size="11" font-family="Segoe UI, sans-serif" text-anchor="middle">${escapeXml(text)}</text>`;
      })
      .join('\n');
    const nodeSvgs = erModel.nodes
      .map((node) => {
        const w = node.width || 210;
        // as on screen: the shown columns, and the "more" row
        const shown = erVisibleColumns(node, erModel.edges);
        const h = 28 + (shown.columns.length + (shown.hiddenCount ? 1 : 0)) * 24;
        const more = shown.hiddenCount
          ? `\n<text x="${node.x + 8}" y="${node.y + 28 + shown.columns.length * 24 + 16}" fill="#999999" font-size="11" font-family="Segoe UI, sans-serif">… ${shown.hiddenCount} more columns</text>`
          : '';
        const cols = shown.columns
          .map(
            (c, i) =>
              `<text x="${node.x + 8}" y="${node.y + 28 + i * 24 + 16}" fill="#f3f3f3" font-size="11" font-family="Segoe UI, sans-serif">${escapeXml(c.name)}${c.isPrimaryKey ? ' [PK]' : ''}${c.isForeignKey ? ' [FK]' : ''}</text>
<text x="${node.x + w - 8}" y="${node.y + 28 + i * 24 + 16}" fill="#999999" font-size="11" font-family="Segoe UI, sans-serif" text-anchor="end">${escapeXml(shortErType(c.type))}</text>`
          )
          .join('\n');
        return `<rect x="${node.x}" y="${node.y}" width="${w}" height="${h}" rx="6" fill="#252526" stroke="#454545"/>
<rect x="${node.x}" y="${node.y}" width="${w}" height="28" rx="6" fill="#0078d4"/>
<text x="${node.x + 8}" y="${node.y + 18}" fill="#ffffff" font-size="12" font-weight="600" font-family="Segoe UI, sans-serif">${escapeXml(node.tableName)}</text>
${cols}${more}`;
      })
      .join('\n');
    const zoneSvgs = (erModel.zones ?? [])
      .map((z) => {
        const c = escapeXml(z.color);
        const paint = `fill="${c}" fill-opacity="0.15" stroke="${c}" stroke-width="1.5"`;
        const shape =
          z.shape === 'ellipse'
            ? `<ellipse cx="${z.x + z.width / 2}" cy="${z.y + z.height / 2}" rx="${z.width / 2}" ry="${z.height / 2}" ${paint}/>`
            : `<rect x="${z.x}" y="${z.y}" width="${z.width}" height="${z.height}" rx="${z.shape === 'rounded' ? 16 : 2}" ${paint}/>`;
        const labelX = z.shape === 'ellipse' ? z.x + z.width / 2 : z.x + 10;
        const anchor = z.shape === 'ellipse' ? ' text-anchor="middle"' : '';
        return `${shape}
<text x="${labelX}" y="${z.y + 20}" fill="${c}" font-size="12" font-weight="600" font-family="Segoe UI, sans-serif"${anchor}>${escapeXml(z.label)}</text>`;
      })
      .join('\n');
    const svgDoc = `<svg xmlns="http://www.w3.org/2000/svg" width="${erCanvasWidth}" height="${erCanvasHeight}" style="background:#161616">
<defs><marker id="er-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#4ea6ff"/></marker>
<marker id="er-crowsfoot" viewBox="0 0 14 14" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" refX="14" refY="7" orient="auto" overflow="visible"><path d="${ER_CROWSFOOT_D}" fill="none" stroke="#4ea6ff" stroke-width="1.8" stroke-linecap="round"/></marker></defs>
${zoneSvgs}
${edgeSvgs}
${labelSvgs}
${nodeSvgs}
</svg>`;
    const blob = new Blob([svgDoc], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${erModel.database || 'er_diagram'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    setBanner({ type: 'success', message: 'Exported ER Diagram as SVG.' });
  };

  const buildErDdlSql = (): string => {
    if (!erModel || erModel.nodes.length === 0) return '';
    const q = (id: string) => quoteIdentifier(id, dialect);
    return erModel.nodes
      .map((node) => {
        const colDefs = node.columns.map((c) => {
          const parts = [`  ${q(c.name)} ${c.type}`];
          if (!c.nullable || c.isPrimaryKey) parts.push('NOT NULL');
          if (c.isPrimaryKey) parts.push('PRIMARY KEY');
          return parts.join(' ');
        });
        const fkDefs = erModel.edges
          .filter((e) => e.sourceTable === node.tableName)
          .map(
            (e) =>
              `  CONSTRAINT ${q(e.constraintName)} FOREIGN KEY (${q(e.sourceColumn)}) REFERENCES ${q(e.targetTable)} (${q(e.targetColumn)})`
          );
        return `CREATE TABLE ${q(node.tableName)} (\n${[...colDefs, ...fkDefs].join(',\n')}\n);`;
      })
      .join('\n\n');
  };

  const handleGenerateErDdl = () => {
    const sql = buildErDdlSql();
    if (!sql) return;
    setErDdlPreview(sql);
  };

  const handleSaveErDdl = () => {
    const sql = erDdlPreview.trim() || buildErDdlSql();
    if (!sql || !erModel) return;
    if (!erDdlPreview.trim()) setErDdlPreview(sql);
    const blob = new Blob([sql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${erModel.database || 'schema'}.sql`;
    a.click();
    URL.revokeObjectURL(url);
    setBanner({ type: 'success', message: `Saved DDL script (${erModel.database || 'schema'}.sql).` });
  };

  const handleCopyErDdl = async () => {
    try {
      await navigator.clipboard.writeText(erDdlPreview);
      setBanner({ type: 'success', message: 'Copied DDL script to clipboard.' });
    } catch (err: any) {
      setBanner({ type: 'error', message: `Could not copy DDL script: ${err?.message || String(err)}` });
    }
  };

  /** False if the diagram is still not saved */
  const handleSaveErModel = async (): Promise<boolean> => {
    if (!erModel) return true;
    const payload = JSON.stringify(
      {
        format: 'unwalldb-er-model',
        version: 1,
        savedAt: new Date().toISOString(),
        database: erModel.database,
        dialect: erModel.dialect,
        nodes: erModel.nodes,
        edges: erModel.edges,
        zones: erModel.zones ?? [],
      },
      null,
      2
    );
    const fileName = `${erModel.database || 'model'}.craftmodel`;
    if (writeModelFile) {
      try {
        // a database name can hold what a file name cannot
        const res = await writeModelFile(payload, fileName.replace(/[\\/:*?"<>|]/g, '_'));
        if (!res.saved) {
          if (res.error) setBanner({ type: 'error', message: `Could not save the ER Model: ${res.error}` });
          return false;
        }
      } catch (err: any) {
        setBanner({ type: 'error', message: `Could not save the ER Model: ${err?.message || String(err)}` });
        return false;
      }
    } else {
      const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
    setSavedErModel(erModel);
    setBanner({ type: 'success', message: `Saved ER Model (${erModel.nodes.length} table(s), ${erModel.edges.length} relationship(s)).` });
    // anything changed while the file was written is not in it
    return sameErModel(erModelRef.current, erModel);
  };

  const handleLoadErModelFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await loadErModelText(file.name, () => file.text());
  };

  // The app's own dialog, so it opens in the folder last used like every other one
  const handlePickErModelFile = async () => {
    const pick = window.unwalldbApi?.dialog?.pickOpenFile;
    const read = window.unwalldbApi?.query?.openSqlFile;
    if (!pick || !read) return loadModelInputRef.current?.click();
    const picked = await pick({
      title: 'Load ER Model',
      filters: [{ name: 'ER Model', extensions: ['craftmodel', 'json'] }],
    });
    if (picked.canceled || !picked.filePath) return;
    const filePath = picked.filePath;
    await loadErModelText(filePath.split(/[\\/]/).pop() || filePath, async () => {
      const res = await read(filePath);
      if (!res.success) throw new Error(res.error);
      return res.content ?? '';
    });
  };

  const loadErModelText = async (name: string, readText: () => Promise<string>) => {
    try {
      const text = await readText();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        setBanner({ type: 'error', message: 'Invalid model file format: missing nodes or edges.' });
        return;
      }
      if (!confirmReplaceEr(name)) return;
      clearErHistory();
      const loaded: ERDiagramModel = {
        success: true,
        database: parsed.database || database || 'loaded_model',
        dialect: parsed.dialect || dialect,
        nodes: parsed.nodes,
        edges: parsed.edges,
        // files saved before zones have none
        zones: Array.isArray(parsed.zones) ? parsed.zones : [],
        ddlScript: '',
        executionTimeMs: 0,
      };
      setErModel(loaded);
      setSavedErModel(loaded);
      setErDdlPreview('');
      setBanner({
        type: 'success',
        message: `Loaded ER Model "${name}" (${parsed.nodes.length} table(s), ${parsed.edges.length} relationship(s)).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: `Failed to load model file: ${err?.message || String(err)}` });
    }
  };

  const handleExportDictionary = async () => {
    if (!phase6Api?.exportDataDictionary || isBusy) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await phase6Api.exportDataDictionary({
        sessionId,
        database,
        format: dictFormat,
      });
      if (res.contentPreview) setDictPreview(res.contentPreview);
      setBanner(
        res.success
          ? {
              type: 'success',
              message: `Exported Data Dictionary (${res.format.toUpperCase()}) for ${res.tableCount} table(s)${res.filePath ? ` to ${res.filePath}` : ''}.`,
            }
          : { type: 'error', message: res.error || 'Data Dictionary export failed.' }
      );
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  // Tables being placed do not count, so the canvas does not grow and shrink with the mouse; it gets room for them instead
  const placingNodes = placing && erModel ? erModel.nodes.filter((n) => placing[n.tableName]) : [];
  const stillNodes = erModel?.nodes.filter((n) => !placingNodes.includes(n)) ?? [];
  const placingX = Math.min(...placingNodes.map((n) => n.x));
  const placingY = Math.min(...placingNodes.map((n) => n.y));
  const erCanvasWidth = erModel
    ? Math.max(680, ...stillNodes.map((n) => n.x + (n.width || 200) + 40), ...(erModel.zones ?? []).map((z) => z.x + z.width + 40)) +
      Math.max(0, ...placingNodes.map((n) => n.x - placingX + (n.width || 200) + 40))
    : 680;
  const erCanvasHeight = erModel
    ? Math.max(280, ...stillNodes.map((n) => n.y + erNodeHeight(n, erModel.edges) + 40), ...(erModel.zones ?? []).map((z) => z.y + z.height + 40)) +
      Math.max(0, ...placingNodes.map((n) => n.y - placingY + erNodeHeight(n, erModel.edges) + 40))
    : 280;
  // the "click to place" label: above the tables, or beside them when the top of the canvas would cut it off
  const placingLabelBeside = (placingY * erZoom) - (erCanvasRef.current?.scrollTop ?? 0) < 28;
  const erLinesShown = erModel ? erLines(erModel.nodes, erModel.edges) : [];

  const view = (
    <>
          <div className="p6-form-grid p6-er-tab">
            <div
              className="p6-er-toolbar"
              data-testid="er-toolbar"
              onClickCapture={(e) => {
                const button = (e.target as HTMLElement).closest<HTMLElement>('button');
                if (!placing || !button || ER_VIEW_BUTTONS.includes(button.dataset.testid ?? '')) return;
                // drawn before the button's own handler runs, which then works on the diagram as dropped
                flushSync(finishPlacing);
              }}
            >
              <div className="p6-er-group" role="group" aria-label="Diagram">
                <button
                  type="button"
                  className="p6-btn"
                  disabled={isBusy}
                  onClick={handleNewBlankErDiagram}
                  data-testid="btn-new-er-diagram"
                >
                  <FilePlus2 size={13} /> New
                </button>
                <div className="p6-er-menu-anchor">
                  <button
                    type="button"
                    className="p6-btn p6-btn-primary"
                    aria-haspopup="menu"
                    aria-expanded={erMenu === 'open'}
                    onClick={() => setErMenu((m) => (m === 'open' ? null : 'open'))}
                    data-testid="btn-er-open-menu"
                  >
                    <FolderOpen size={13} /> Open <ChevronDown size={12} />
                  </button>
                  {erMenu === 'open' && (
                    <div className="p6-er-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="p6-btn"
                        disabled={isBusy}
                        onClick={() => {
                          setErMenu(null);
                          void handleLoadErDiagram();
                        }}
                        data-testid="btn-load-er-diagram"
                      >
                        <Network size={13} /> From Database…
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="p6-btn"
                        disabled={isBusy}
                        onClick={() => {
                          setErMenu(null);
                          void handlePickErModelFile();
                        }}
                        data-testid="btn-er-load-model"
                      >
                        <FolderOpen size={13} /> From File…
                      </button>
                    </div>
                  )}
                </div>
                <input
                  ref={loadModelInputRef}
                  type="file"
                  accept=".craftmodel,.json"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleLoadErModelFile(e)}
                  data-testid="input-er-load-model-file"
                />
              </div>

              <div className="p6-er-group" role="group" aria-label="Edit">
                <button
                  type="button"
                  className="p6-btn"
                  disabled={isBusy}
                  title="Add tables that already exist in the database"
                  onClick={() => void handleOpenAddDbTablesPicker()}
                  data-testid="btn-er-add-table"
                >
                  <Plus size={13} /> Add Existing Table
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={isBusy}
                  title="Draw a new table (not created in the database until you run the SQL script)"
                  onClick={() => {
                    setShowAddTableForm((v) => {
                      const next = !v;
                      if (next) {
                        setNewTableName('');
                        setNewTableColsText('');
                      }
                      return next;
                    });
                  }}
                  data-testid="btn-er-create-table"
                >
                  <Plus size={13} /> New Table
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={!erModel || erModel.nodes.length < 2}
                  onClick={() => {
                    if (erModel && erModel.nodes.length >= 2) {
                      fillAddRelForm(erModel.nodes[0], erModel.nodes[0].columns[0]?.name || 'id', erModel.nodes[1]);
                    }
                    setShowAddRelForm((v) => (editingRelId ? true : !v));
                  }}
                  data-testid="btn-er-add-relation"
                >
                  <Link2 size={13} /> Add Relationship
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={!erModel}
                  onClick={handleAutoLayoutEr}
                  data-testid="btn-auto-layout-er"
                >
                  <LayoutGrid size={13} /> Auto Layout
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={erUndoStack.length === 0}
                  onClick={handleUndoEr}
                  title="Undo (Ctrl+Z)"
                  aria-label="Undo"
                  data-testid="btn-er-undo"
                >
                  <Undo2 size={13} />
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={erRedoStack.length === 0}
                  onClick={handleRedoEr}
                  title="Redo (Ctrl+Y)"
                  aria-label="Redo"
                  data-testid="btn-er-redo"
                >
                  <Redo2 size={13} />
                </button>
              </div>

              <div className="p6-er-group" role="group" aria-label="View">
                <button
                  type="button"
                  className={`p6-btn${erTool === 'select' ? ' p6-btn-active' : ''}`}
                  title="Select: move tables"
                  aria-pressed={erTool === 'select'}
                  onClick={() => setErTool('select')}
                  data-testid="btn-er-tool-select"
                >
                  <MousePointer2 size={13} />
                </button>
                <button
                  type="button"
                  className={`p6-btn${erTool === 'hand' ? ' p6-btn-active' : ''}`}
                  title="Hand: drag to scroll the diagram (or hold Ctrl and drag)"
                  aria-pressed={erTool === 'hand'}
                  onClick={() => setErTool('hand')}
                  data-testid="btn-er-tool-hand"
                >
                  <Hand size={13} />
                </button>
                <div className="p6-er-menu-anchor">
                  <button
                    type="button"
                    className={`p6-btn${erTool === 'zone' ? ' p6-btn-active' : ''}`}
                    title="Zone: draw a coloured area to group tables"
                    aria-haspopup="menu"
                    aria-expanded={erMenu === 'zone'}
                    onClick={() => setErMenu((m) => (m === 'zone' ? null : 'zone'))}
                    data-testid="btn-er-zone-menu"
                  >
                    <Shapes size={13} />
                    <ChevronDown size={11} />
                  </button>
                  {erMenu === 'zone' && (
                    <div className="p6-er-menu p6-er-zone-menu" role="menu">
                      <div className="p6-er-swatches" role="group" aria-label="Zone colour">
                        {ER_ZONE_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className="p6-er-swatch"
                            style={{ background: c }}
                            aria-label={`Colour ${c}`}
                            aria-pressed={zoneStyle.color === c}
                            onClick={() => setZoneStyle((st) => ({ ...st, color: c }))}
                            data-testid={`btn-er-zone-color-${c.slice(1)}`}
                          />
                        ))}
                      </div>
                      {ER_ZONE_SHAPES.map(([shape, label, Icon]) => (
                        <button
                          key={shape}
                          type="button"
                          role="menuitem"
                          className="p6-btn"
                          onClick={() => {
                            setZoneStyle((st) => ({ ...st, shape }));
                            setErTool('zone');
                            setSelectedZoneId(null);
                            setErMenu(null);
                          }}
                          data-testid={`btn-er-zone-shape-${shape}`}
                        >
                          <Icon size={13} style={{ color: zoneStyle.color }} /> {label}
                        </button>
                      ))}
                      <span className="p6-er-menu-hint">Pick a colour and a shape, then drag on the diagram</span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="p6-btn"
                  title="Zoom Out (Ctrl + - or Ctrl + wheel)"
                  onClick={() => zoomErBy(-0.1)}
                  data-testid="btn-er-zoom-out"
                >
                  <ZoomOut size={13} />
                </button>
                <button
                  type="button"
                  className="p6-btn p6-er-zoom-label"
                  title={`Reset zoom to ${ER_ZOOM_START * 100}% (Ctrl + 0)`}
                  onClick={() => zoomErTo(ER_ZOOM_START)}
                  data-testid="btn-er-zoom-reset"
                >
                  {Math.round(erZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  title="Zoom In (Ctrl + + or Ctrl + wheel)"
                  onClick={() => zoomErBy(0.1)}
                  data-testid="btn-er-zoom-in"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  title="Fit: show the whole diagram"
                  disabled={!erModel?.nodes.length && !erModel?.zones?.length}
                  onClick={fitEr}
                  data-testid="btn-er-fit"
                >
                  Fit
                </button>
                <button
                  type="button"
                  className={`p6-btn${erShowLabels ? ' p6-btn-active' : ''}`}
                  title={erShowLabels ? 'Hide relationship labels' : 'Show relationship labels'}
                  aria-pressed={erShowLabels}
                  onClick={toggleErLabels}
                  data-testid="btn-er-toggle-labels"
                >
                  <Tag size={13} />
                </button>
              </div>

              <div className="p6-er-menu-anchor p6-er-export">
                <button
                  type="button"
                  className="p6-btn"
                  aria-haspopup="menu"
                  aria-expanded={erMenu === 'export'}
                  onClick={() => setErMenu((m) => (m === 'export' ? null : 'export'))}
                  data-testid="btn-er-export-menu"
                >
                  <Upload size={13} /> Export <ChevronDown size={12} />
                </button>
                {erMenu === 'export' && (
                  <div className="p6-er-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="p6-btn"
                      disabled={!erModel || erModel.nodes.length === 0}
                      onClick={() => {
                        setErMenu(null);
                        handleGenerateErDdl();
                      }}
                      data-testid="btn-er-generate-ddl"
                    >
                      <Code2 size={13} /> SQL Script (.sql)…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="p6-btn"
                      disabled={!erModel}
                      onClick={() => {
                        setErMenu(null);
                        void handleSaveErModel();
                      }}
                      data-testid="btn-er-save-model"
                    >
                      <Save size={13} /> Model File (.craftmodel)…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="p6-btn"
                      disabled={!erModel || erModel.nodes.length === 0}
                      onClick={() => {
                        setErMenu(null);
                        handleExportErSvg();
                      }}
                      data-testid="btn-er-export-svg"
                    >
                      <Upload size={13} /> Image (.svg)…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="p6-btn"
                      onClick={() => {
                        setErMenu(null);
                        setShowDictExport((v) => !v);
                      }}
                      data-testid="btn-er-export-dictionary-menu"
                    >
                      <Upload size={13} /> Data Dictionary (whole database)…
                    </button>
                  </div>
                )}
              </div>
            </div>

            {showDictExport && (
              <div className="p6-actions-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <select
                  className="p6-select"
                  value={dictFormat}
                  onChange={(e) => setDictFormat(e.target.value as DataDictionaryFormat)}
                  data-testid="select-dict-format"
                >
                  <option value="html">HTML (.html)</option>
                  <option value="markdown">Markdown (.md)</option>
                  <option value="xlsx">Excel (.xlsx)</option>
                </select>
                <button
                  type="button"
                  className="p6-btn"
                  disabled={isBusy}
                  onClick={handleExportDictionary}
                  data-testid="btn-export-dictionary"
                >
                  <Upload size={13} /> Export
                </button>
              </div>
            )}

            {showLoadErPicker && (
              <div className="p6-modal-backdrop" data-testid="er-load-tables-dialog" role="dialog" aria-modal="true">
                <div className="p6-modal-dialog" style={{ width: 520, maxWidth: '94vw' }}>
                  <h4 style={{ margin: '0 0 8px' }}>
                    {erPickerMode === 'add' ? 'Add Existing Tables to ER Diagram' : 'Select Tables for ER Diagram'}
                  </h4>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <input
                      type="text"
                      className="p6-input"
                      style={{ flex: 1 }}
                      placeholder="Filter tables..."
                      value={erPickerSearch}
                      onChange={(e) => setErPickerSearch(e.target.value)}
                      data-testid="input-er-picker-search"
                    />
                    <button
                      type="button"
                      className="p6-btn p6-btn-sm"
                      onClick={() => setSelectedErPickerTables([...erPickerTables])}
                      data-testid="btn-er-picker-select-all"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="p6-btn p6-btn-sm"
                      onClick={() => setSelectedErPickerTables([])}
                      data-testid="btn-er-picker-clear"
                    >
                      Clear
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
                      gap: '6px 12px',
                      maxHeight: 240,
                      overflowY: 'auto',
                      padding: 8,
                      border: '1px solid var(--fluent-divider, #333333)',
                      borderRadius: 6,
                      marginBottom: 12,
                    }}
                  >
                    {erPickerTables
                      .filter((t) => !erPickerSearch.trim() || t.toLowerCase().includes(erPickerSearch.trim().toLowerCase()))
                      .map((tbl) => (
                        <label key={tbl} className="p6-checkbox-row">
                          <input
                            type="checkbox"
                            checked={selectedErPickerTables.includes(tbl)}
                            onChange={() =>
                              setSelectedErPickerTables((prev) =>
                                prev.includes(tbl) ? prev.filter((x) => x !== tbl) : [...prev, tbl]
                              )
                            }
                          />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tbl}</span>
                        </label>
                      ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="p6-btn"
                      onClick={() => setShowLoadErPicker(false)}
                      data-testid="btn-er-picker-cancel"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="p6-btn p6-btn-primary"
                      disabled={selectedErPickerTables.length === 0 || isBusy}
                      onClick={() => {
                        setShowLoadErPicker(false);
                        if (erPickerMode === 'add') {
                          void executeAddDbTables(selectedErPickerTables);
                        } else {
                          void executeLoadErDiagram(selectedErPickerTables);
                        }
                      }}
                      data-testid="btn-er-confirm-load-tables"
                    >
                      {erPickerMode === 'add'
                        ? `Add Table (${selectedErPickerTables.length})`
                        : `Load ER Diagram (${selectedErPickerTables.length})`}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showNewDiagramConfirm && (
              <div className="p6-modal-backdrop" data-testid="er-new-diagram-confirm" role="dialog" aria-modal="true">
                <div className="p6-modal-dialog" style={{ width: 420, maxWidth: '92vw' }}>
                  <h4 style={{ margin: '0 0 8px' }}>New ER Diagram</h4>
                  <p style={{ margin: '0 0 12px', fontSize: 13 }}>
                    Do you want to save the current model before creating a new diagram?
                  </p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="p6-btn"
                      onClick={() => setShowNewDiagramConfirm(false)}
                      data-testid="btn-er-new-cancel"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="p6-btn"
                      onClick={() => {
                        setShowNewDiagramConfirm(false);
                        createBlankErDiagram();
                      }}
                      data-testid="btn-er-new-dont-save"
                    >
                      Don&apos;t Save
                    </button>
                    <button
                      type="button"
                      className="p6-btn p6-btn-primary"
                      disabled={!erModel}
                      onClick={async () => {
                        setShowNewDiagramConfirm(false);
                        if (await handleSaveErModel()) createBlankErDiagram();
                      }}
                      data-testid="btn-er-new-save"
                    >
                      Save &amp; New
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showAddTableForm && (
              <div className="p6-card" data-testid="er-add-table-form" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="p6-field" style={{ flex: '1 1 160px' }}>
                  <label>Table Name</label>
                  <input
                    className="p6-input"
                    placeholder="e.g. orders"
                    value={newTableName}
                    onChange={(e) => setNewTableName(e.target.value)}
                    data-testid="input-er-new-table-name"
                  />
                </div>
                <div className="p6-field" style={{ flex: '2 1 280px' }}>
                  <label>Columns (name:type:PK/FK, comma-separated)</label>
                  <input
                    className="p6-input"
                    placeholder="e.g. id:INT:PK, name:VARCHAR(100)"
                    value={newTableColsText}
                    onChange={(e) => setNewTableColsText(e.target.value)}
                    data-testid="input-er-new-table-cols"
                  />
                </div>
                <button type="button" className="p6-btn p6-btn-primary" onClick={handleAddErTable} data-testid="btn-er-confirm-add-table">
                  Add
                </button>
              </div>
            )}

            {editingErTable && (
              <div className="p6-card" data-testid="er-edit-table-form" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="p6-field" style={{ flex: '1 1 160px' }}>
                  <label>Edit Table Name</label>
                  <input
                    className="p6-input"
                    value={editTableName}
                    onChange={(e) => setEditTableName(e.target.value)}
                    data-testid="input-er-edit-table-name"
                  />
                </div>
                <div className="p6-field" style={{ flex: '2 1 280px' }}>
                  <label>Columns (name:type:PK/FK, comma-separated)</label>
                  <input
                    className="p6-input"
                    value={editTableColsText}
                    onChange={(e) => setEditTableColsText(e.target.value)}
                    data-testid="input-er-edit-table-cols"
                  />
                </div>
                <button type="button" className="p6-btn p6-btn-primary" onClick={handleSaveEditErTable} data-testid="btn-er-save-edit-table">
                  Save Table
                </button>
                <button type="button" className="p6-btn" onClick={() => setEditingErTable(null)}>
                  Cancel
                </button>
              </div>
            )}

            {showAddRelForm && erModel && (() => {
              const srcNode = erModel.nodes.find((n) => n.tableName === relSourceTable);
              return (
                <div className="p6-card" data-testid="er-add-rel-form" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <div className="p6-field">
                      <label>Source Table</label>
                      <select
                        className="p6-select"
                        data-testid="select-er-rel-source-table"
                        value={relSourceTable}
                        onChange={(e) => {
                          const nextTbl = e.target.value;
                          setRelSourceTable(nextTbl);
                          const nextNode = erModel.nodes.find((n) => n.tableName === nextTbl);
                          if (nextNode && nextNode.columns.length > 0) {
                            setRelSourceCol(nextNode.columns[0].name);
                          }
                        }}
                      >
                        {erModel.nodes.map((n) => (
                          <option key={n.tableName} value={n.tableName}>{n.tableName}</option>
                        ))}
                      </select>
                    </div>
                    <div className="p6-field">
                      <label>Source Column</label>
                      <input
                        className="p6-input"
                        list="er-src-cols-list"
                        style={{ width: 140 }}
                        data-testid="input-er-rel-source-col"
                        value={relSourceCol}
                        onChange={(e) => setRelSourceCol(e.target.value)}
                      />
                      <datalist id="er-src-cols-list">
                        {(srcNode?.columns || []).map((c) => (
                          <option key={c.name} value={c.name} />
                        ))}
                      </datalist>
                    </div>
                    {!editingRelId && <button
                      type="button"
                      className="p6-btn"
                      data-testid="btn-er-add-target-row"
                      onClick={() => {
                        const fallbackTarget = erModel.nodes.find((n) => n.tableName !== relSourceTable) || erModel.nodes[0];
                        setRelTargets((prev) => [
                          ...prev,
                          {
                            targetTable: fallbackTarget?.tableName || '',
                            targetColumn: fallbackTarget?.columns[0]?.name || 'id',
                            relationType: '1:N',
                          },
                        ]);
                      }}
                    >
                      <Plus size={13} /> Add Target
                    </button>}
                  </div>

                  {relTargets.map((tgt, idx) => {
                    const tgtNode = erModel.nodes.find((n) => n.tableName === tgt.targetTable);
                    return (
                      <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                        <div className="p6-field">
                          <label>Target Table{editingRelId ? '' : ` #${idx + 1}`}</label>
                          <select
                            className="p6-select"
                            data-testid={`select-er-rel-target-table-${idx}`}
                            value={tgt.targetTable}
                            onChange={(e) => {
                              const nextTbl = e.target.value;
                              const nextNode = erModel.nodes.find((n) => n.tableName === nextTbl);
                              setRelTargets((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        targetTable: nextTbl,
                                        targetColumn: nextNode?.columns[0]?.name || item.targetColumn,
                                      }
                                    : item
                                )
                              );
                            }}
                          >
                            {erModel.nodes
                              .filter((n) => n.tableName !== relSourceTable)
                              .map((n) => (
                                <option key={n.tableName} value={n.tableName}>{n.tableName}</option>
                              ))}
                          </select>
                        </div>
                        <div className="p6-field">
                          <label>Target Column</label>
                          <input
                            className="p6-input"
                            list={`er-tgt-cols-list-${idx}`}
                            style={{ width: 140 }}
                            data-testid={`input-er-rel-target-col-${idx}`}
                            value={tgt.targetColumn}
                            onChange={(e) =>
                              setRelTargets((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, targetColumn: e.target.value } : item))
                              )
                            }
                          />
                          <datalist id={`er-tgt-cols-list-${idx}`}>
                            {(tgtNode?.columns || []).map((c) => (
                              <option key={c.name} value={c.name} />
                            ))}
                          </datalist>
                        </div>
                        <div className="p6-field">
                          <label>Cardinality</label>
                          <select
                            className="p6-select"
                            value={tgt.relationType}
                            onChange={(e) =>
                              setRelTargets((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, relationType: e.target.value as '1:1' | '1:N' } : item
                                )
                              )
                            }
                          >
                            <option value="1:N">1:N</option>
                            <option value="1:1">1:1</option>
                          </select>
                        </div>
                        {relTargets.length > 1 && (
                          <button
                            type="button"
                            className="p6-btn"
                            title="Remove target"
                            onClick={() => setRelTargets((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <div className="p6-actions-row">
                    {editingRelId ? (
                      <button
                        type="button"
                        className="p6-btn p6-btn-primary"
                        data-testid="btn-er-confirm-edit-rel"
                        onClick={handleSaveErRelation}
                      >
                        Save
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="p6-btn p6-btn-primary"
                        data-testid="btn-er-confirm-add-rel"
                        onClick={handleAddErRelation}
                      >
                        Connect ({relTargets.length})
                      </button>
                    )}
                    <button type="button" className="p6-btn" onClick={() => setShowAddRelForm(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              );
            })()}

            {erModel && (
              <div className="p6-er-main">
              <div
                className="p6-er-canvas"
                data-testid="er-diagram-canvas"
                ref={erCanvasRef}
                style={{ cursor: placing ? 'copy' : panning ? 'grabbing' : erTool === 'hand' ? 'grab' : erTool === 'zone' ? 'crosshair' : undefined }}
                onMouseDown={(e) => {
                  // a press outside every zone (and not on its resize corner) unselects it
                  if (!(e.target as HTMLElement).closest('.p6-er-zone')) setSelectedZoneId(null);
                }}
                onMouseDownCapture={(e) => {
                  suppressClickRef.current = false;
                  const canvas = e.currentTarget;
                  const r = canvas.getBoundingClientRect();
                  // a press on the canvas's own scrollbars (past its client area) is theirs
                  const onScrollbar =
                    canvas.clientWidth > 0 &&
                    (e.clientX - r.left - canvas.clientLeft >= canvas.clientWidth || e.clientY - r.top - canvas.clientTop >= canvas.clientHeight);
                  if (onScrollbar) return;
                  if (e.button !== 0) return;
                  if (e.ctrlKey || (erTool === 'hand' && !placing)) {
                    // the press scrolls the diagram; it does not drag a table or press its buttons
                    e.preventDefault();
                    e.stopPropagation();
                    suppressClickRef.current = true;
                    startPan(e.clientX, e.clientY);
                    return;
                  }
                  if (erTool === 'zone' && !placing) {
                    e.preventDefault();
                    e.stopPropagation();
                    suppressClickRef.current = true;
                    startDrawZone(e.clientX, e.clientY);
                    return;
                  }
                  if (!placing) return;
                  // the click drops the tables; it does not also start dragging one
                  e.preventDefault();
                  e.stopPropagation();
                  movePlacing(e.clientX, e.clientY);
                  suppressClickRef.current = true;
                  finishPlacing();
                }}
                onClickCapture={(e) => {
                  if (!suppressClickRef.current) return;
                  suppressClickRef.current = false;
                  e.stopPropagation();
                }}
                onMouseMove={(e) => {
                  if (placing) return movePlacing(e.clientX, e.clientY);
                  if (!draggingNode) return;
                  const dx = (e.clientX - draggingNode.startX) / erZoom;
                  const dy = (e.clientY - draggingNode.startY) / erZoom;
                  if (!draggingNode.moved) {
                    if (dx === 0 && dy === 0) return;
                    pushErUndo(erModel);
                    setDraggingNode({ ...draggingNode, moved: true });
                  }
                  setErModel((prev) =>
                    prev
                      ? {
                          ...prev,
                          nodes: prev.nodes.map((n) =>
                            n.tableName === draggingNode.tableName
                              ? { ...n, x: Math.max(8, draggingNode.origX + dx), y: Math.max(8, draggingNode.origY + dy) }
                              : n
                          ),
                        }
                      : prev
                  );
                }}
                onMouseUp={() => setDraggingNode(null)}
                onMouseLeave={() => setDraggingNode(null)}
              >
                {/* room around the diagram, so there is always somewhere to scroll it with the hand */}
                <div aria-hidden style={{ position: 'absolute', left: 0, top: 0, width: erCanvasWidth * erZoom + 1200, height: erCanvasHeight * erZoom + 800, pointerEvents: 'none' }} />
                <div ref={erInnerRef} style={{ transform: `scale(${erZoom})`, transformOrigin: '0 0', position: 'relative', width: erCanvasWidth, height: erCanvasHeight }}>
                  <ErZones zones={erModel.zones ?? []} selectedId={selectedZoneId} draft={zoneDraft} onZoneMouseDown={startZoneDrag} />
                  <svg
                    className="p6-er-svg"
                    width={erCanvasWidth}
                    height={erCanvasHeight}
                  >
                    <defs>
                      <marker
                        id="er-arrow"
                        markerWidth="8"
                        markerHeight="8"
                        refX="7"
                        refY="4"
                        orient="auto"
                      >
                        <path d="M0,0 L8,4 L0,8 Z" style={{ fill: 'var(--fluent-accent-primary)' }} />
                      </marker>
                      {/* 1:N's head, in place of the arrowhead; turned with the line */}
                      <marker
                        id="er-crowsfoot"
                        viewBox="0 0 14 14"
                        markerUnits="userSpaceOnUse"
                        markerWidth="14"
                        markerHeight="14"
                        refX="14"
                        refY="7"
                        orient="auto"
                        overflow="visible"
                      >
                        <path d={ER_CROWSFOOT_D} fill="none" strokeWidth={1.8} strokeLinecap="round" style={{ stroke: 'var(--fluent-accent-primary)' }} />
                      </marker>
                    </defs>
                    {erLinesShown.map(({ edge, g }) => (
                      <g key={edge.id} className="p6-er-edge">
                        <path
                          d={g.pathD}
                          fill="none"
                          className={`p6-er-edge-line${selectedRelId === edge.id ? ' p6-er-edge-selected' : ''}`}
                          data-testid={`er-edge-line-${edge.id}`}
                          style={{ stroke: 'var(--fluent-accent-primary)' }}
                          strokeWidth={1.8}
                          markerEnd={edge.relationType === '1:N' ? 'url(#er-crowsfoot)' : 'url(#er-arrow)'}
                        />
                        <circle cx={g.x1} cy={g.y1} r={3.5} style={{ fill: 'var(--fluent-accent-primary)' }} />
                        <path
                          d={g.pathD}
                          className="p6-er-edge-hit"
                          data-testid={`er-edge-hit-${edge.id}`}
                          // 12px on the screen at any zoom
                          strokeWidth={12 / erZoom}
                          onClick={() => setSelectedRelId(edge.id)}
                          onDoubleClick={() => startEditRel(edge)}
                          data-fluent-tooltip={`${edge.sourceTable}.${edge.sourceColumn} → ${edge.targetTable}.${edge.targetColumn} (${edge.relationType})`}
                        />
                      </g>
                    ))}
                    {/* after every line, so none runs over a label */}
                    {erShowLabels && erLinesShown.map(({ edge, g }) => {
                      const text = `${edge.sourceColumn} → ${edge.targetColumn} (${edge.relationType})`;
                      return (
                        <g key={edge.id}>
                          <rect {...erLabelBox(g, text)} rx={3} fillOpacity={0.8} style={{ fill: 'var(--fluent-bg-canvas, #161616)' }} />
                          <text
                            x={g.labelX}
                            y={g.labelY}
                            style={{ fill: 'var(--fluent-text-primary)' }}
                            fontSize="11"
                            textAnchor="middle"
                          >
                            {text}
                          </text>
                        </g>
                      );
                    })}
                  </svg>

                  {erModel.nodes.map((node) => (
                    <div
                      key={node.tableName}
                      className={`p6-er-node${placing?.[node.tableName] ? ' is-placing' : ''}`}
                      style={{
                        left: node.x,
                        top: node.y,
                        width: node.width || 210,
                        cursor: 'grab',
                      }}
                      onMouseDown={(e) => {
                        if ((e.target as HTMLElement).closest('button')) return;
                        setDraggingNode({
                          tableName: node.tableName,
                          startX: e.clientX,
                          startY: e.clientY,
                          origX: node.x,
                          origY: node.y,
                        });
                      }}
                    >
                      <div className="p6-er-node-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>{node.tableName}</span>
                        <div style={{ display: 'inline-flex', gap: 2, alignItems: 'center' }}>
                          <button
                            type="button"
                            title={`Add a relationship from ${node.tableName}`}
                            data-testid={`btn-er-add-relation-${node.tableName}`}
                            disabled={erModel.nodes.length < 2}
                            onClick={() => startAddRelFrom(node)}
                            className="p6-er-node-btn"
                          >
                            <Link2 size={14} />
                          </button>
                          <button
                            type="button"
                            title={`Edit ${node.tableName}`}
                            data-testid={`btn-er-edit-table-${node.tableName}`}
                            onClick={() => handleStartEditErTable(node)}
                            className="p6-er-node-btn"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            title={`Remove ${node.tableName}`}
                            onClick={() => handleDeleteErTable(node.tableName)}
                            className="p6-er-node-btn"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      {(() => {
                        const shown = erVisibleColumns(node, erModel.edges);
                        return (
                          <>
                            {shown.columns.map((col) => (
                              <div key={col.name} className="p6-er-node-col">
                                <span>
                                  {col.name}{' '}
                                  {col.isPrimaryKey && <span className="p6-badge-pk">PK</span>}{' '}
                                  {col.isForeignKey && <span className="p6-badge-fk">FK</span>}
                                </span>
                                <span title={col.type} style={{ color: 'var(--fluent-text-secondary, #999999)' }}>
                                  {shortErType(col.type)}
                                </span>
                              </div>
                            ))}
                            {shown.canCollapse && (
                              <button
                                type="button"
                                className="p6-er-node-more"
                                data-testid={`btn-er-columns-${node.tableName}`}
                                title={node.expanded ? 'Show only the first and the linked columns' : 'Show all columns'}
                                onClick={() => toggleErColumns(node.tableName)}
                              >
                                {node.expanded ? 'Show fewer columns' : `… ${shown.hiddenCount} more column${shown.hiddenCount === 1 ? '' : 's'}`}
                              </button>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  ))}
                  {placingNodes.length > 0 && (
                    <div
                      className="p6-er-placing-hint"
                      style={
                        placingLabelBeside
                          ? { left: Math.max(...placingNodes.map((n) => n.x + (n.width || ER_NODE_W))), top: placingY, transform: `scale(${1 / erZoom}) translate(8px, 0)` }
                          : { left: placingX, top: placingY, transform: `scale(${1 / erZoom}) translate(0, calc(-100% - 6px))` }
                      }
                    >
                      Click to place · Esc to drop
                    </div>
                  )}
                </div>
              </div>
              {erShowRelPanel ? (
                <div className="p6-er-rel-panel" data-testid="er-rel-panel">
                  <div className="p6-er-rel-panel-title">
                    <span>Relationships ({erModel.edges.length})</span>
                    <button
                      type="button"
                      className="p6-er-rel-panel-btn"
                      title="Hide the relationships panel"
                      aria-label="Hide the relationships panel"
                      onClick={toggleErRelPanel}
                      data-testid="btn-er-hide-rel-panel"
                    >
                      <PanelRightClose size={14} />
                    </button>
                  </div>
                  {erModel.edges.length === 0 ? (
                    <div className="p6-er-rel-empty">None yet. Use Add Relationship or a table's link button.</div>
                  ) : (
                    <div className="p6-er-rel-list">
                      {erModel.edges.map((edge) => (
                        <div
                          key={edge.id}
                          className={`p6-er-rel-row${selectedRelId === edge.id ? ' p6-er-rel-row-selected' : ''}`}
                          data-testid={`er-rel-row-${edge.id}`}
                          title="Double-click to edit"
                          onClick={() => setSelectedRelId(edge.id)}
                          onDoubleClick={() => startEditRel(edge)}
                        >
                          <span className="p6-er-rel-text">
                            {edge.sourceTable}.{edge.sourceColumn} → {edge.targetTable}.{edge.targetColumn} ({edge.relationType})
                          </span>
                          <button
                            type="button"
                            className="p6-er-rel-remove"
                            title="Remove relationship"
                            aria-label="Remove relationship"
                            data-testid={`btn-er-rel-remove-${edge.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteErEdge(edge.id);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p6-er-rel-strip" data-testid="er-rel-strip">
                  <button
                    type="button"
                    className="p6-er-rel-panel-btn"
                    title="Show the relationships panel"
                    aria-label="Show the relationships panel"
                    onClick={toggleErRelPanel}
                    data-testid="btn-er-show-rel-panel"
                  >
                    <PanelRightOpen size={14} />
                  </button>
                  <span className="p6-er-rel-strip-count" title={`${erModel.edges.length} relationship(s)`}>
                    {erModel.edges.length}
                  </span>
                </div>
              )}
              </div>
            )}

            {selectedZone && (
              <div className="p6-actions-row p6-er-zone-bar" data-testid="er-zone-bar">
                <span className="p6-er-zone-bar-title">Zone</span>
                <input
                  className="p6-input"
                  value={selectedZone.label}
                  aria-label="Zone name"
                  onFocus={() => (zoneLabelEditRef.current = false)}
                  onChange={(e) => {
                    // one undo step for the whole rename, not one per letter
                    updateZone(selectedZone.id, { label: e.target.value }, !zoneLabelEditRef.current);
                    zoneLabelEditRef.current = true;
                  }}
                  data-testid="input-er-zone-label"
                />
                {ER_ZONE_SHAPES.map(([shape, label, Icon]) => (
                  <button
                    key={shape}
                    type="button"
                    className={`p6-btn${selectedZone.shape === shape ? ' p6-btn-active' : ''}`}
                    title={label}
                    aria-pressed={selectedZone.shape === shape}
                    onClick={() => selectedZone.shape !== shape && updateZone(selectedZone.id, { shape })}
                  >
                    <Icon size={13} />
                  </button>
                ))}
                <div className="p6-er-swatches" role="group" aria-label="Zone colour">
                  {ER_ZONE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className="p6-er-swatch"
                      style={{ background: c }}
                      aria-label={`Colour ${c}`}
                      aria-pressed={selectedZone.color === c}
                      onClick={() => selectedZone.color !== c && updateZone(selectedZone.id, { color: c })}
                    />
                  ))}
                </div>
                <button type="button" className="p6-btn" onClick={() => deleteZone(selectedZone.id)} data-testid="btn-er-zone-delete">
                  <Trash2 size={13} /> Delete Zone
                </button>
              </div>
            )}

            {erDdlPreview && (
              <div>
                <div className="p6-actions-row" style={{ justifyContent: 'flex-end', gap: 6, marginBottom: 4 }}>
                  <button
                    type="button"
                    className="p6-btn p6-btn-sm"
                    disabled={!erModel || erModel.nodes.length === 0}
                    onClick={handleSaveErDdl}
                    data-testid="btn-er-save-ddl"
                  >
                    <Save size={13} /> Save to File…
                  </button>
                  <button
                    type="button"
                    className="p6-btn p6-btn-sm"
                    onClick={() => void handleCopyErDdl()}
                    data-testid="btn-er-copy-ddl"
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
                <pre className="p6-pre-box" data-testid="er-ddl-preview-box">
                  {erDdlPreview}
                </pre>
              </div>
            )}

            {dictPreview && (
              <pre className="p6-pre-box" data-testid="dict-preview-box">
                {dictPreview}
              </pre>
            )}
          </div>
      <StatusBanner banner={banner} onClose={() => setBanner(null)} />
    </>
  );

  return { view, isBusy, isDirty, save: handleSaveErModel };
}
