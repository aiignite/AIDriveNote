import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  Check,
  Clipboard,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderPlus,
  Grid3X3,
  Hand,
  ImageDown,
  Keyboard,
  LayoutGrid,
  Link2,
  Loader2,
  Magnet,
  Map as MapIcon,
  Maximize2,
  Minus,
  MousePointer2,
  MoveHorizontal,
  MoveVertical,
  Pencil,
  Plus,
  BringToFront,
  SendToBack,
  Redo2,
  Save,
  Search,
  Settings2,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useApp } from '../../contexts/AppContext';
import { noteApi, type Note } from '../../services/note/note';
import {
  alignCanvasNodes,
  autoLayoutCanvasNodes,
  canvasBounds,
  canvasViewportRect,
  closestCanvasSide,
  distributeCanvasNodes,
  duplicateCanvasNodes,
  expandGroupSelection,
  groupCanvasNodes,
  moveCanvasNodes,
  nodeIntersectsRect,
  reorderCanvasNodes,
  resizeCanvasNode,
  snapCanvasNode,
  snapCanvasPoint,
  visibleCanvasNodeIds,
  type CanvasAlignment,
  type CanvasAutoLayout,
  type ResizeHandle,
} from '../../utils/canvasGeometry';
import {
  CANVAS_COLORS,
  cloneCanvasDocument,
  createCanvasEdge,
  createFileNode,
  createGroupNode,
  createLinkNode,
  createTextNode,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode,
  type CanvasSide,
} from '../../services/note/canvas';
import { downloadCanvasPng, downloadCanvasSvg } from '../../utils/canvasExport';

export type CanvasSaveState = 'local' | 'saving' | 'synced' | 'error';

interface JsonCanvasProps {
  canvasId: string;
  canvas: CanvasDocument;
  onChange: (canvas: CanvasDocument, options?: { historyKey?: string }) => void;
  onHistoryEnd?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onOpenNote: (noteId: string) => void;
  onImportFile: (file: File) => Promise<void>;
  onExport: () => void;
  onSync: () => Promise<void>;
  saveState: CanvasSaveState;
  saveError?: string | null;
  fitToken?: number;
}

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

interface Point {
  x: number;
  y: number;
}

interface CanvasContextMenu {
  x: number;
  y: number;
  world: Point;
  kind: 'canvas' | 'node' | 'edge';
  nodeId?: string;
  edgeId?: string;
}

type Selection = { kind: 'nodes'; ids: Set<string> } | { kind: 'edge'; id: string } | null;
type CanvasTool = 'select' | 'pan';

type Interaction =
  | { kind: 'pan'; pointerId: number; start: Point; viewport: Viewport }
  | { kind: 'marquee'; pointerId: number; start: Point; current: Point; additive: boolean; base: Set<string> }
  | { kind: 'drag'; pointerId: number; ids: Set<string>; start: Point; origins: Map<string, Point>; moved: boolean }
  | { kind: 'resize'; pointerId: number; nodeId: string; handle: ResizeHandle; start: Point; origin: CanvasNode; moved: boolean }
  | { kind: 'connect'; pointerId: number; fromNode: string; fromSide: CanvasSide; start: Point; current: Point }
  | { kind: 'reconnect'; pointerId: number; edgeId: string; end: 'from' | 'to'; anchorNodeId: string; start: Point; current: Point }
  | { kind: 'tap'; pointerId: number; nodeId: string; start: Point; moved: boolean }
  | { kind: 'pinch'; startDistance: number; startScale: number; worldCenter: Point; screenCenter: Point };

const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const ALIGNMENTS: { value: CanvasAlignment; label: string }[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '水平居中' },
  { value: 'right', label: '右对齐' },
  { value: 'top', label: '顶对齐' },
  { value: 'middle', label: '垂直居中' },
  { value: 'bottom', label: '底对齐' },
];

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2.5;
const COLOR_FILLS: Record<string, string> = {
  '1': '#ef4444',
  '2': '#f97316',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#06b6d4',
  '6': '#a855f7',
};
const NODE_TYPE_LABEL: Record<CanvasNode['type'], string> = {
  text: '文本',
  file: '笔记',
  link: '链接',
  group: '分组',
};

const CANVAS_GRID_SIZE = 24;
const CANVAS_SETTINGS_KEY = 'aidrivenote.canvas.view-settings';

interface CanvasViewSettings {
  showGrid: boolean;
  snapToGrid: boolean;
  showMinimap: boolean;
}

const DEFAULT_VIEW_SETTINGS: CanvasViewSettings = {
  showGrid: true,
  snapToGrid: false,
  showMinimap: true,
};

const SHORTCUT_GROUPS = [
  {
    title: '编辑',
    items: [
      ['撤销 / 重做', '⌘/Ctrl Z · ⇧ ⌘/Ctrl Z'],
      ['复制 / 粘贴 / 副本', '⌘/Ctrl C · V · D'],
      ['删除所选', 'Delete'],
      ['就地编辑节点 / 连线', '双击 · E'],
    ],
  },
  {
    title: '视图',
    items: [
      ['适应画布 / 聚焦选区', '0 · F'],
      ['缩放', '+ · −'],
      ['搜索画布', '⌘/Ctrl K'],
      ['临时平移', '空格 + 拖拽'],
      ['网格 / 吸附 / 小地图', 'G · S · M'],
    ],
  },
  {
    title: '选择',
    items: [
      ['全选', '⌘/Ctrl A'],
      ['多选', 'Shift + 点击'],
      ['框选', '拖拽空白处'],
      ['微调 / 快速微调', '方向键 · Shift + 方向键'],
    ],
  },
] as const;

function loadViewSettings(): CanvasViewSettings {
  if (typeof window === 'undefined') return DEFAULT_VIEW_SETTINGS;
  try {
    const saved = JSON.parse(window.localStorage.getItem(CANVAS_SETTINGS_KEY) ?? '{}') as Partial<CanvasViewSettings>;
    return {
      showGrid: typeof saved.showGrid === 'boolean' ? saved.showGrid : true,
      snapToGrid: typeof saved.snapToGrid === 'boolean' ? saved.snapToGrid : false,
      showMinimap: typeof saved.showMinimap === 'boolean' ? saved.showMinimap : true,
    };
  } catch {
    return DEFAULT_VIEW_SETTINGS;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function nodeCenter(node: CanvasNode): Point {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function sidePoint(node: CanvasNode, side: CanvasSide = 'right'): Point {
  switch (side) {
    case 'top': return { x: node.x + node.width / 2, y: node.y };
    case 'right': return { x: node.x + node.width, y: node.y + node.height / 2 };
    case 'bottom': return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left': return { x: node.x, y: node.y + node.height / 2 };
  }
}

function sideVector(side: CanvasSide): Point {
  switch (side) {
    case 'top': return { x: 0, y: -1 };
    case 'right': return { x: 1, y: 0 };
    case 'bottom': return { x: 0, y: 1 };
    case 'left': return { x: -1, y: 0 };
  }
}

function edgePath(edge: CanvasEdge, nodes: Map<string, CanvasNode>): string {
  const from = nodes.get(edge.fromNode);
  const to = nodes.get(edge.toNode);
  if (!from || !to) return '';
  const fromSide = edge.fromSide ?? 'right';
  const toSide = edge.toSide ?? 'left';
  const start = sidePoint(from, fromSide);
  const end = sidePoint(to, toSide);
  const startVector = sideVector(fromSide);
  const endVector = sideVector(toSide);
  const bend = Math.max(70, distance(start, end) * 0.45);
  const control1 = { x: start.x + startVector.x * bend, y: start.y + startVector.y * bend };
  const control2 = { x: end.x - endVector.x * bend, y: end.y - endVector.y * bend };
  return `M ${start.x} ${start.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${end.x} ${end.y}`;
}

function nodeTitle(node: CanvasNode, notes: Map<string, Note>): string {
  if (node.type === 'text') return node.text || '空白文本';
  if (node.type === 'file') return notes.get(node.file)?.title ?? node.file;
  if (node.type === 'link') return node.label || node.url;
  return node.label || '未命名分组';
}

function isNoteReference(file: string, notes: Map<string, Note>): boolean {
  return notes.has(file) || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(file);
}

function safeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function safeCanvasId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'default';
}

/** 纯 React/SVG 的 JSON Canvas 1.0 无限画布，不依赖白板 SDK。 */
export function JsonCanvas({
  canvasId,
  canvas,
  onChange,
  onOpenNote,
  onImportFile,
  onExport,
  onSync,
  saveState,
  saveError,
  fitToken = 0,
  onHistoryEnd,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}: JsonCanvasProps) {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const svgRef = useRef<SVGSVGElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const viewportRef = useRef<Viewport>({ x: 80, y: 80, scale: 1 });
  const pointersRef = useRef(new Map<number, Point>());
  const interactionRef = useRef<Interaction | null>(null);
  const gridId = `canvas-grid-${useId().replace(/:/g, '')}`;
  const arrowId = `canvas-arrow-${gridId}`;
  const arrowStartId = `canvas-arrow-start-${gridId}`;

  const [viewport, setViewport] = useState<Viewport>({ x: 80, y: 80, scale: 1 });
  viewportRef.current = viewport;
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [selection, setSelection] = useState<Selection>(null);
  const [tool, setTool] = useState<CanvasTool>('select');
  const spacePressedRef = useRef(false);
  const [marquee, setMarquee] = useState<{ start: Point; current: Point } | null>(null);
  const [connectionPreview, setConnectionPreview] = useState<{ fromNode: string; fromSide: CanvasSide; current: Point } | null>(null);
  const [edgeReconnectPreview, setEdgeReconnectPreview] = useState<{
    edgeId: string;
    end: 'from' | 'to';
    anchorNodeId: string;
    current: Point;
    targetNodeId?: string;
    targetSide?: CanvasSide;
  } | null>(null);
  const [editingNode, setEditingNode] = useState<{ id: string; draft: string } | null>(null);
  const [editingEdge, setEditingEdge] = useState<{ id: string; draft: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteQuery, setNoteQuery] = useState('');
  const [importing, setImporting] = useState(false);
  const [exportingImage, setExportingImage] = useState(false);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenu | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [viewSettings, setViewSettings] = useState<CanvasViewSettings>(loadViewSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const [clipboardCount, setClipboardCount] = useState(0);
  const clipboardRef = useRef<CanvasDocument | null>(null);

  const nodesById = useMemo(() => new Map(canvas.nodes.map(node => [node.id, node])), [canvas.nodes]);
  const notesById = useMemo(() => new Map(notes.map(note => [note.id, note])), [notes]);
  const selectedNodeIds = useMemo(
    () => selection?.kind === 'nodes' ? selection.ids : new Set<string>(),
    [selection],
  );
  const selectedNodes = useMemo(
    () => canvas.nodes.filter(node => selectedNodeIds.has(node.id)),
    [canvas.nodes, selectedNodeIds],
  );
  const selectedNode = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const selectedEdge = selection?.kind === 'edge' ? canvas.edges.find(edge => edge.id === selection.id) ?? null : null;
  const viewportWorldRect = useMemo(
    () => canvasSize.width > 0 && canvasSize.height > 0
      ? canvasViewportRect(viewport, canvasSize, 160)
      : null,
    [canvasSize, viewport],
  );
  const requiredVisibleNodeIds = useMemo(() => {
    const ids = new Set(selectedNodeIds);
    if (editingNode) ids.add(editingNode.id);
    if (connectionPreview) ids.add(connectionPreview.fromNode);
    return ids;
  }, [selectedNodeIds, editingNode, connectionPreview]);
  const visibleNodeIds = useMemo(
    () => viewportWorldRect
      ? visibleCanvasNodeIds(canvas.nodes, viewportWorldRect, requiredVisibleNodeIds)
      : null,
    [canvas.nodes, viewportWorldRect, requiredVisibleNodeIds],
  );
  const visibleNodes = useMemo(
    () => visibleNodeIds ? canvas.nodes.filter(node => visibleNodeIds.has(node.id)) : canvas.nodes,
    [canvas.nodes, visibleNodeIds],
  );
  const visibleEdges = useMemo(
    () => visibleNodeIds
      ? canvas.edges.filter(edge => visibleNodeIds.has(edge.fromNode) || visibleNodeIds.has(edge.toNode))
      : canvas.edges,
    [canvas.edges, visibleNodeIds],
  );
  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    if (!query) return [];
    return canvas.nodes.filter(node => nodeTitle(node, notesById).toLocaleLowerCase().includes(query)).slice(0, 12);
  }, [canvas.nodes, notesById, searchQuery]);
  const minimap = useMemo(() => {
    const bounds = canvasBounds(canvas.nodes);
    if (!bounds) return null;
    const padding = 120;
    return {
      ...bounds,
      x: bounds.x - padding,
      y: bounds.y - padding,
      width: bounds.width + padding * 2,
      height: bounds.height + padding * 2,
    };
  }, [canvas.nodes]);

  const clientPoint = useCallback((event: { clientX: number; clientY: number }): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  }, []);

  const screenToWorld = useCallback((point: Point): Point => {
    const view = viewportRef.current;
    return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
  }, []);

  const zoomAt = useCallback((factor: number, center?: Point) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const target = center ?? { x: (rect?.width ?? 800) / 2, y: (rect?.height ?? 600) / 2 };
    setViewport(current => {
      const scale = clamp(current.scale * factor, MIN_ZOOM, MAX_ZOOM);
      const worldX = (target.x - current.x) / current.scale;
      const worldY = (target.y - current.y) / current.scale;
      return { scale, x: target.x - worldX * scale, y: target.y - worldY * scale };
    });
  }, []);

  const fitNodes = useCallback((nodes: CanvasNode[]) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const bounds = canvasBounds(nodes);
    if (!bounds) {
      setViewport({ x: 70, y: 70, scale: 1 });
      return;
    }
    const padding = rect.width < 640 ? 30 : 70;
    const scale = clamp(
      Math.min((rect.width - padding * 2) / Math.max(1, bounds.width), (rect.height - padding * 2) / Math.max(1, bounds.height)),
      MIN_ZOOM,
      1.25,
    );
    setViewport({
      scale,
      x: rect.width / 2 - (bounds.x + bounds.width / 2) * scale,
      y: rect.height / 2 - (bounds.y + bounds.height / 2) * scale,
    });
  }, []);

  const fitCanvas = useCallback(() => fitNodes(canvasRef.current.nodes), [fitNodes]);
  const focusSelection = useCallback(() => {
    const ids = selection?.kind === 'nodes' ? selection.ids : null;
    fitNodes(ids?.size ? canvasRef.current.nodes.filter(node => ids.has(node.id)) : canvasRef.current.nodes);
  }, [fitNodes, selection]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(fitCanvas);
    return () => window.cancelAnimationFrame(frame);
  }, [canvasId, fitToken, fitCanvas]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const measure = () => setCanvasSize({ width: svg.clientWidth, height: svg.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    contextMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const close = () => setContextMenu(null);
    const closeOutside = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    window.addEventListener('resize', close);
    document.addEventListener('pointerdown', closeOutside, true);
    return () => {
      window.removeEventListener('resize', close);
      document.removeEventListener('pointerdown', closeOutside, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CANVAS_SETTINGS_KEY, JSON.stringify(viewSettings));
    } catch {
      return;
    }
  }, [viewSettings]);

  useEffect(() => {
    if (!settingsOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!settingsRef.current?.contains(target as Node) && !(target instanceof Element && target.closest('[data-canvas-settings-trigger]'))) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [settingsOpen]);

  useEffect(() => {
    clipboardRef.current = null;
    setClipboardCount(0);
    setEditingNode(null);
    setEditingEdge(null);
    setSearchOpen(false);
    setSearchQuery('');
    setContextMenu(null);
    setConnectionPreview(null);
    setEdgeReconnectPreview(null);
  }, [canvasId, fitToken]);

  useEffect(() => {
    if (!selection) return;
    const exists = selection.kind === 'nodes'
      ? canvas.nodes.some(node => selection.ids.has(node.id))
      : canvas.edges.some(edge => edge.id === selection.id);
    if (!exists) setSelection(null);
  }, [canvas.nodes, canvas.edges, selection]);

  useEffect(() => {
    if (editingEdge && !canvas.edges.some(edge => edge.id === editingEdge.id)) setEditingEdge(null);
  }, [canvas.edges, editingEdge]);

  useEffect(() => {
    if (!notePickerOpen) return;
    let cancelled = false;
    setNotesLoading(true);
    setNotesError(null);
    void noteApi.list({ limit: 100 })
      .then(result => { if (!cancelled) setNotes(result.items); })
      .catch(() => { if (!cancelled) setNotesError('笔记列表加载失败，请稍后重试'); })
      .finally(() => { if (!cancelled) setNotesLoading(false); });
    return () => { cancelled = true; };
  }, [notePickerOpen]);

  const commitCanvas = useCallback((next: CanvasDocument, historyKey?: string) => {
    onChange(next, historyKey ? { historyKey } : undefined);
  }, [onChange]);

  const toggleViewSetting = useCallback((key: keyof CanvasViewSettings) => {
    setViewSettings(current => ({ ...current, [key]: !current[key] }));
  }, []);

  const updateNode = useCallback((id: string, updater: (node: CanvasNode) => CanvasNode, historyKey?: string) => {
    const current = canvasRef.current;
    commitCanvas({ ...current, nodes: current.nodes.map(node => node.id === id ? updater(node) : node) }, historyKey);
  }, [commitCanvas]);

  const updateNodeGeometry = useCallback((id: string, field: 'x' | 'y' | 'width' | 'height', value: number) => {
    const finite = Number.isFinite(value) ? Math.round(value) : 0;
    updateNode(id, node => {
      if (field === 'x') return { ...node, x: finite };
      if (field === 'y') return { ...node, y: finite };
      if (field === 'width') return { ...node, width: Math.max(1, finite) };
      return { ...node, height: Math.max(1, finite) };
    }, `geometry:${id}:${field}`);
  }, [updateNode]);

  const updateEdge = useCallback((id: string, patch: Partial<CanvasEdge>, historyKey?: string) => {
    const current = canvasRef.current;
    commitCanvas({ ...current, edges: current.edges.map(edge => edge.id === id ? { ...edge, ...patch } : edge) }, historyKey);
  }, [commitCanvas]);

  const commitSelection = useCallback((next: CanvasDocument, ids: Set<string>) => {
    commitCanvas(next);
    setSelection({ kind: 'nodes', ids });
  }, [commitCanvas]);

  const deleteSelection = useCallback(() => {
    if (!selection) return;
    const current = canvasRef.current;
    if (selection.kind === 'nodes') {
      commitCanvas({
        ...current,
        nodes: current.nodes.filter(node => !selection.ids.has(node.id)),
        edges: current.edges.filter(edge => !selection.ids.has(edge.fromNode) && !selection.ids.has(edge.toNode)),
      });
      if (connectFrom && selection.ids.has(connectFrom)) setConnectFrom(null);
    } else {
      commitCanvas({ ...current, edges: current.edges.filter(edge => edge.id !== selection.id) });
    }
    setSelection(null);
  }, [selection, connectFrom, commitCanvas]);

  const copySelection = useCallback(() => {
    if (selection?.kind !== 'nodes') return;
    const current = canvasRef.current;
    const nodes = current.nodes.filter(node => selection.ids.has(node.id));
    if (!nodes.length) return;
    const ids = new Set(nodes.map(node => node.id));
    clipboardRef.current = {
      nodes,
      edges: current.edges.filter(edge => ids.has(edge.fromNode) && ids.has(edge.toNode)),
    };
    setClipboardCount(nodes.length);
    toast.success(`已复制 ${nodes.length} 个节点`);
  }, [selection]);

  const pasteClipboard = useCallback(() => {
    if (!clipboardRef.current?.nodes.length) return;
    const copied = cloneCanvasDocument(clipboardRef.current);
    const current = canvasRef.current;
    commitSelection(
      { nodes: [...current.nodes, ...copied.nodes], edges: [...current.edges, ...copied.edges] },
      new Set(copied.nodes.map(node => node.id)),
    );
    setConnectFrom(null);
    clipboardRef.current = copied;
    setClipboardCount(copied.nodes.length);
    toast.success(`已粘贴 ${copied.nodes.length} 个节点`);
  }, [commitSelection]);

  const duplicateSelection = useCallback(() => {
    if (selection?.kind !== 'nodes') return;
    const result = duplicateCanvasNodes(canvasRef.current, selection.ids);
    commitSelection(result.document, result.nodeIds);
    setConnectFrom(null);
    toast.success(`已创建 ${result.nodeIds.size} 个节点副本`);
  }, [selection, commitSelection]);

  const nudgeSelection = useCallback((dx: number, dy: number) => {
    if (selection?.kind !== 'nodes') return;
    commitSelection(moveCanvasNodes(canvasRef.current, selection.ids, { x: dx, y: dy }), selection.ids);
  }, [selection, commitSelection]);

  const applyLayout = useCallback((operation: (document: CanvasDocument) => CanvasDocument) => {
    if (selection?.kind !== 'nodes') return;
    commitSelection(operation(canvasRef.current), selection.ids);
  }, [selection, commitSelection]);

  const applyAutoLayout = useCallback((mode: CanvasAutoLayout) => {
    if (selection?.kind !== 'nodes') return;
    const result = autoLayoutCanvasNodes(canvasRef.current, selection.ids, mode);
    if (result === canvasRef.current) return;
    commitSelection(result, selection.ids);
    fitNodes(result.nodes.filter(node => selection.ids.has(node.id)));
    toast.success('已整理所选节点');
  }, [selection, commitSelection, fitNodes]);

  const addNodeAt = useCallback((node: CanvasNode, point: Point) => {
    const positioned = { ...node, x: point.x - node.width / 2, y: point.y - node.height / 2 };
    const finalNode = viewSettings.snapToGrid ? snapCanvasNode(positioned, CANVAS_GRID_SIZE) : positioned;
    const current = canvasRef.current;
    commitCanvas({ ...current, nodes: [...current.nodes, finalNode] });
    setSelection({ kind: 'nodes', ids: new Set([finalNode.id]) });
    setConnectFrom(null);
  }, [commitCanvas, viewSettings.snapToGrid]);

  const addNodeAtCenter = useCallback((node: CanvasNode) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const center = screenToWorld({ x: (rect?.width ?? 800) / 2, y: (rect?.height ?? 600) / 2 });
    addNodeAt(node, center);
  }, [addNodeAt, screenToWorld]);

  const exportImage = useCallback(async (format: 'png' | 'svg') => {
    if (!canvasRef.current.nodes.length) {
      toast.error('请先添加节点再导出图像');
      return;
    }
    setExportingImage(true);
    setContextMenu(null);
    try {
      const filename = `${safeCanvasId(canvasId)}.${format}`;
      if (format === 'svg') downloadCanvasSvg(canvasRef.current, filename, { dark: isDark });
      else await downloadCanvasPng(canvasRef.current, filename, { dark: isDark, scale: 2 });
      toast.success(`已导出 ${format.toUpperCase()} 图像`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '图像导出失败');
    } finally {
      setExportingImage(false);
    }
  }, [canvasId, isDark]);

  const handleContextMenu = useCallback((event: ReactMouseEvent<SVGSVGElement>) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const point = clientPoint(event);
    const element = event.target instanceof Element ? event.target : null;
    const nodeId = element?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? undefined;
    const edgeId = element?.closest('[data-edge-id]')?.getAttribute('data-edge-id') ?? undefined;
    if (nodeId) {
      const ids = selection?.kind === 'nodes' && selection.ids.has(nodeId)
        ? selection.ids
        : expandGroupSelection(canvasRef.current, new Set([nodeId]));
      setSelection({ kind: 'nodes', ids });
    } else if (edgeId) {
      setSelection({ kind: 'edge', id: edgeId });
    }
    setSearchOpen(false);
    setContextMenu({
      x: clamp(point.x, 8, Math.max(8, rect.width - 236)),
      y: clamp(point.y, 8, Math.max(8, rect.height - 48)),
      world: screenToWorld(point),
      kind: nodeId ? 'node' : edgeId ? 'edge' : 'canvas',
      nodeId,
      edgeId,
    });
  }, [clientPoint, screenToWorld, selection]);

  const beginEditing = useCallback((node: CanvasNode) => {
    if (node.type !== 'text' && node.type !== 'group') return;
    setSelection({ kind: 'nodes', ids: new Set([node.id]) });
    setEditingNode({ id: node.id, draft: node.type === 'text' ? node.text : node.label ?? '' });
  }, []);

  const finishEditing = useCallback((cancel = false) => {
    const editing = editingNode;
    setEditingNode(null);
    if (!editing || cancel) return;
    updateNode(editing.id, node => node.type === 'text'
      ? { ...node, text: editing.draft }
      : node.type === 'group' ? { ...node, label: editing.draft } : node);
  }, [editingNode, updateNode]);

  const beginEdgeEditing = useCallback((edge: CanvasEdge) => {
    setSelection({ kind: 'edge', id: edge.id });
    setEditingEdge({ id: edge.id, draft: edge.label ?? '' });
  }, []);

  const finishEdgeEditing = useCallback((cancel = false) => {
    const editing = editingEdge;
    setEditingEdge(null);
    if (!editing || cancel) return;
    updateEdge(editing.id, { label: editing.draft.trim() || undefined });
  }, [editingEdge, updateEdge]);

  const connectNodes = useCallback((fromNode: string, toNode: string, fromSide: CanvasSide = 'right', toSide?: CanvasSide) => {
    if (fromNode === toNode) return;
    const current = canvasRef.current;
    if (current.edges.some(edge => edge.fromNode === fromNode && edge.toNode === toNode)) {
      toast.error('这两个节点已经存在连线');
      return;
    }
    const from = current.nodes.find(node => node.id === fromNode);
    const target = current.nodes.find(node => node.id === toNode);
    const resolvedToSide = toSide ?? (from && target ? closestCanvasSide(target, nodeCenter(from)) : 'left');
    const edge = createCanvasEdge(fromNode, toNode, fromSide, resolvedToSide);
    commitCanvas({ ...current, edges: [...current.edges, edge] });
    setSelection({ kind: 'edge', id: edge.id });
    setConnectFrom(null);
    toast.success('已创建连线');
  }, [commitCanvas]);

  const handleNodeActivate = useCallback((nodeId: string) => {
    if (connectFrom === '__start__') {
      setConnectFrom(nodeId);
      setSelection({ kind: 'nodes', ids: new Set([nodeId]) });
      return;
    }
    if (!connectFrom) {
      setSelection({ kind: 'nodes', ids: new Set([nodeId]) });
      return;
    }
    connectNodes(connectFrom, nodeId);
  }, [connectFrom, connectNodes]);

  const beginPointer = useCallback((event: ReactPointerEvent, nodeId?: string) => {
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    const point = clientPoint(event);
    pointersRef.current.set(event.pointerId, point);
    svgRef.current?.setPointerCapture(event.pointerId);

    if (pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()];
      const screenCenter = midpoint(first, second);
      interactionRef.current = {
        kind: 'pinch',
        startDistance: Math.max(1, distance(first, second)),
        startScale: viewportRef.current.scale,
        worldCenter: screenToWorld(screenCenter),
        screenCenter,
      };
      setMarquee(null);
      return;
    }

    if (nodeId) {
      if (connectFrom) {
        interactionRef.current = { kind: 'tap', pointerId: event.pointerId, nodeId, start: point, moved: false };
        return;
      }
      const current = canvasRef.current;
      const base = selection?.kind === 'nodes' ? selection.ids : new Set<string>();
      let ids: Set<string>;
      if (event.shiftKey) {
        ids = new Set(base);
        const affected = expandGroupSelection(current, new Set([nodeId]));
        const remove = affected.has(nodeId) && [...affected].every(id => ids.has(id));
        affected.forEach(id => remove ? ids.delete(id) : ids.add(id));
      } else {
        ids = base.has(nodeId) ? base : expandGroupSelection(current, new Set([nodeId]));
      }
      setSelection(ids.size ? { kind: 'nodes', ids } : null);
      const origins = new Map(current.nodes.filter(node => ids.has(node.id)).map(node => [node.id, { x: node.x, y: node.y }]));
      if (origins.size) {
        interactionRef.current = {
          kind: 'drag', pointerId: event.pointerId, ids,
          start: point, origins, moved: false,
        };
      }
      return;
    }

    const shouldPan = tool === 'pan' || spacePressedRef.current || event.button === 1 || event.pointerType === 'touch';
    if (shouldPan) {
      setSelection(null);
      interactionRef.current = {
        kind: 'pan', pointerId: event.pointerId, start: point,
        viewport: { ...viewportRef.current },
      };
      return;
    }
    const base = event.shiftKey && selection?.kind === 'nodes' ? selection.ids : new Set<string>();
    if (!event.shiftKey) setSelection(null);
    interactionRef.current = { kind: 'marquee', pointerId: event.pointerId, start: point, current: point, additive: event.shiftKey, base };
    setMarquee({ start: point, current: point });
  }, [clientPoint, connectFrom, screenToWorld, selection, tool]);

  const beginResize = useCallback((event: ReactPointerEvent, node: CanvasNode, handle: ResizeHandle) => {
    event.stopPropagation();
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointersRef.current.set(event.pointerId, clientPoint(event));
    svgRef.current?.setPointerCapture(event.pointerId);
    interactionRef.current = {
      kind: 'resize', pointerId: event.pointerId, nodeId: node.id,
      handle, start: clientPoint(event), origin: node, moved: false,
    };
  }, [clientPoint]);

  const beginConnect = useCallback((event: ReactPointerEvent, nodeId: string, fromSide: CanvasSide) => {
    event.stopPropagation();
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = clientPoint(event);
    pointersRef.current.set(event.pointerId, point);
    svgRef.current?.setPointerCapture(event.pointerId);
    setSelection({ kind: 'nodes', ids: new Set([nodeId]) });
    setConnectFrom(null);
    setConnectionPreview({ fromNode: nodeId, fromSide, current: screenToWorld(point) });
    interactionRef.current = { kind: 'connect', pointerId: event.pointerId, fromNode: nodeId, fromSide, start: point, current: point };
  }, [clientPoint, screenToWorld]);

  const beginEdgeReconnect = useCallback((event: ReactPointerEvent, edge: CanvasEdge, end: 'from' | 'to') => {
    event.stopPropagation();
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = clientPoint(event);
    pointersRef.current.set(event.pointerId, point);
    svgRef.current?.setPointerCapture(event.pointerId);
    const anchorNodeId = end === 'from' ? edge.toNode : edge.fromNode;
    setSelection({ kind: 'edge', id: edge.id });
    setEdgeReconnectPreview({ edgeId: edge.id, end, anchorNodeId, current: screenToWorld(point) });
    interactionRef.current = { kind: 'reconnect', pointerId: event.pointerId, edgeId: edge.id, end, anchorNodeId, start: point, current: point };
  }, [clientPoint, screenToWorld]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    const point = clientPoint(event);
    pointersRef.current.set(event.pointerId, point);
    const interaction = interactionRef.current;
    if (!interaction) return;

    if (interaction.kind === 'pinch') {
      const [first, second] = [...pointersRef.current.values()];
      if (!first || !second) return;
      const screenCenter = midpoint(first, second);
      const scale = clamp(interaction.startScale * distance(first, second) / interaction.startDistance, MIN_ZOOM, MAX_ZOOM);
      setViewport({
        scale,
        x: screenCenter.x - interaction.worldCenter.x * scale,
        y: screenCenter.y - interaction.worldCenter.y * scale,
      });
      return;
    }

    if (interaction.pointerId !== event.pointerId) return;
    const delta = { x: point.x - interaction.start.x, y: point.y - interaction.start.y };
    if (interaction.kind === 'pan') {
      setViewport({ ...interaction.viewport, x: interaction.viewport.x + delta.x, y: interaction.viewport.y + delta.y });
      return;
    }
    if (interaction.kind === 'marquee') {
      interaction.current = point;
      setMarquee({ start: interaction.start, current: point });
      const start = screenToWorld(interaction.start);
      const end = screenToWorld(point);
      const rect = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
      const ids = new Set(interaction.base);
      canvasRef.current.nodes.forEach(node => { if (nodeIntersectsRect(node, rect)) ids.add(node.id); });
      setSelection(ids.size ? { kind: 'nodes', ids } : null);
      return;
    }
    if (interaction.kind === 'connect') {
      interaction.current = point;
      setConnectionPreview({ fromNode: interaction.fromNode, fromSide: interaction.fromSide, current: screenToWorld(point) });
      return;
    }
    if (interaction.kind === 'reconnect') {
      interaction.current = point;
      const world = screenToWorld(point);
      const targetNodeId = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? undefined;
      const target = targetNodeId ? canvasRef.current.nodes.find(node => node.id === targetNodeId) : undefined;
      setEdgeReconnectPreview({
        edgeId: interaction.edgeId,
        end: interaction.end,
        anchorNodeId: interaction.anchorNodeId,
        current: world,
        targetNodeId,
        targetSide: target ? closestCanvasSide(target, world) : undefined,
      });
      return;
    }
    if (Math.hypot(delta.x, delta.y) > 3) interaction.moved = true;
    const scale = viewportRef.current.scale;
    if (interaction.kind === 'drag') {
      const current = canvasRef.current;
      commitCanvas({
        ...current,
        nodes: current.nodes.map(node => {
          const origin = interaction.origins.get(node.id);
          if (!origin) return node;
          const position = { x: origin.x + delta.x / scale, y: origin.y + delta.y / scale };
          const snapped = viewSettings.snapToGrid ? snapCanvasPoint(position, CANVAS_GRID_SIZE) : position;
          return { ...node, x: snapped.x, y: snapped.y };
        }),
      }, `drag:${event.pointerId}:${[...interaction.ids].sort().join(',')}`);
      return;
    }
    if (interaction.kind === 'resize') {
      updateNode(interaction.nodeId, node => {
        const resized = resizeCanvasNode(
          interaction.origin,
          interaction.handle,
          { x: delta.x / scale, y: delta.y / scale },
        );
        return viewSettings.snapToGrid ? snapCanvasNode(resized, CANVAS_GRID_SIZE) : resized;
      }, `resize:${interaction.nodeId}:${event.pointerId}`);
    }
  }, [clientPoint, commitCanvas, screenToWorld, updateNode, viewSettings.snapToGrid]);

  const endPointer = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    const interaction = interactionRef.current;
    if (interaction && interaction.kind === 'tap' && interaction.pointerId === event.pointerId && !interaction.moved) {
      handleNodeActivate(interaction.nodeId);
    }
    if (interaction?.kind === 'connect' && interaction.pointerId === event.pointerId) {
      const targetId = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-node-id]')?.getAttribute('data-node-id');
      const target = targetId ? canvasRef.current.nodes.find(node => node.id === targetId) : undefined;
      if (target && target.id !== interaction.fromNode) {
        connectNodes(interaction.fromNode, target.id, interaction.fromSide, closestCanvasSide(target, screenToWorld(clientPoint(event))));
      }
      setConnectionPreview(null);
    }
    if (interaction?.kind === 'reconnect' && interaction.pointerId === event.pointerId) {
      const targetNodeId = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest('[data-node-id]')?.getAttribute('data-node-id');
      const target = targetNodeId ? canvasRef.current.nodes.find(node => node.id === targetNodeId) : undefined;
      if (target && target.id !== interaction.anchorNodeId) {
        const targetSide = closestCanvasSide(target, screenToWorld(clientPoint(event)));
        updateEdge(interaction.edgeId, interaction.end === 'from'
          ? { fromNode: target.id, fromSide: targetSide }
          : { toNode: target.id, toSide: targetSide });
      }
      setEdgeReconnectPreview(null);
    }
    if (interaction && 'moved' in interaction && interaction.moved) onHistoryEnd?.();
    pointersRef.current.delete(event.pointerId);
    interactionRef.current = null;
    setMarquee(null);
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  }, [clientPoint, connectNodes, handleNodeActivate, onHistoryEnd, screenToWorld, updateEdge]);

  const handleWheel = useCallback((event: ReactWheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    zoomAt(event.deltaY < 0 ? 1.12 : 1 / 1.12, clientPoint(event));
  }, [clientPoint, zoomAt]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === 'Escape') {
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (contextMenu) setContextMenu(null);
        else {
          finishEditing(true);
          finishEdgeEditing(true);
          interactionRef.current = null;
          pointersRef.current.clear();
          setSelection(null);
          setConnectFrom(null);
          setConnectionPreview(null);
          setEdgeReconnectPreview(null);
          setNotePickerOpen(false);
          setSearchOpen(false);
        }
        event.preventDefault();
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (!mod && event.key.toLowerCase() === 'g') {
        toggleViewSetting('showGrid');
        return;
      }
      if (!mod && event.key.toLowerCase() === 's') {
        toggleViewSetting('snapToGrid');
        return;
      }
      if (!mod && event.key.toLowerCase() === 'm') {
        toggleViewSetting('showMinimap');
        return;
      }
      if (event.key === '?') {
        setShortcutsOpen(true);
        return;
      }
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(value => !value);
        return;
      }
      if (event.code === 'Space') {
        spacePressedRef.current = true;
        event.preventDefault();
        return;
      }
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) onRedo?.();
        else onUndo?.();
      } else if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        onRedo?.();
      } else if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        const ids = new Set(canvasRef.current.nodes.map(node => node.id));
        setSelection(ids.size ? { kind: 'nodes', ids } : null);
      } else if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(value => !value);
      } else if (!mod && event.key.toLowerCase() === 'v') {
        setTool('select');
      } else if (!mod && event.key.toLowerCase() === 'h') {
        setTool('pan');
      } else if (mod && event.key.toLowerCase() === 'c' && selection) {
        event.preventDefault();
        copySelection();
      } else if (mod && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        pasteClipboard();
      } else if (mod && event.key.toLowerCase() === 'd' && selection) {
        event.preventDefault();
        duplicateSelection();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selection) {
          event.preventDefault();
          deleteSelection();
        }
      } else if (event.key.toLowerCase() === 'v') {
        setTool('select');
      } else if (event.key.toLowerCase() === 'h') {
        setTool('pan');
      } else if (event.key === '0') {
        fitCanvas();
      } else if (event.key.toLowerCase() === 'f') {
        focusSelection();
      } else if (event.key.toLowerCase() === 'e' && selectedNodes.length === 1) {
        beginEditing(selectedNodes[0]);
      } else if (event.key.toLowerCase() === 'e' && selectedEdge) {
        beginEdgeEditing(selectedEdge);
      } else if (event.key === '+' || event.key === '=') {
        zoomAt(1.15);
      } else if (event.key === '-') {
        zoomAt(1 / 1.15);
      } else if (event.key.startsWith('Arrow') && selection?.kind === 'nodes') {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        nudgeSelection(
          event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
          event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0,
        );
      }
    };
    const releaseSpace = (event: KeyboardEvent) => {
      if (event.code === 'Space') spacePressedRef.current = false;
    };
    const blur = () => { spacePressedRef.current = false; };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('keyup', releaseSpace);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('keyup', releaseSpace);
      window.removeEventListener('blur', blur);
    };
  }, [contextMenu, settingsOpen, shortcutsOpen, selection, selectedNodes, deleteSelection, finishEditing, finishEdgeEditing, beginEditing, beginEdgeEditing, focusSelection, fitCanvas, zoomAt, onUndo, onRedo, copySelection, pasteClipboard, duplicateSelection, nudgeSelection, toggleViewSetting]);

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      await onImportFile(file);
    } finally {
      setImporting(false);
    }
  };

  const openNoteNode = (node: CanvasNode) => {
    if (node.type !== 'file') return;
    if (isNoteReference(node.file, notesById)) onOpenNote(node.file);
    else toast('这是从 Obsidian 导入的文件路径，可在编辑面板中替换为 AIDriveNote 笔记');
  };

  const filteredNotes = useMemo(() => {
    const query = noteQuery.trim().toLocaleLowerCase();
    if (!query) return notes;
    return notes.filter(note => `${note.title} ${note.noteNo ?? ''}`.toLocaleLowerCase().includes(query));
  }, [notes, noteQuery]);

  const renderNode = (node: CanvasNode) => {
    const selected = selectedNodeIds.has(node.id);
    const connecting = connectFrom === node.id;
    const editing = editingNode?.id === node.id;
    const color = node.color ? COLOR_FILLS[node.color] ?? undefined : undefined;
    const isGroup = node.type === 'group';
    const title = nodeTitle(node, notesById);
    const textColor = color ? '#ffffff' : isDark ? '#e5e7eb' : '#374151';
    const handleSize = 9 / viewport.scale;
    const handlePoints: Record<ResizeHandle, Point> = {
      nw: { x: 0, y: 0 }, n: { x: node.width / 2, y: 0 }, ne: { x: node.width, y: 0 },
      e: { x: node.width, y: node.height / 2 }, se: { x: node.width, y: node.height },
      s: { x: node.width / 2, y: node.height }, sw: { x: 0, y: node.height }, w: { x: 0, y: node.height / 2 },
    };
    const cursors: Record<ResizeHandle, string> = {
      nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize',
      se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize',
    };
    return (
      <g
        key={node.id}
        data-node-id={node.id}
        transform={`translate(${node.x} ${node.y})`}
        onPointerDown={event => { event.stopPropagation(); if (!editing) beginPointer(event, node.id); }}
        onDoubleClick={() => {
          if (node.type === 'text' || node.type === 'group') beginEditing(node);
          else if (node.type === 'file') openNoteNode(node);
          else {
            const url = safeExternalUrl(node.url);
            if (url) window.open(url, '_blank', 'noopener,noreferrer');
          }
        }}
        role="button"
        tabIndex={0}
        aria-label={`${NODE_TYPE_LABEL[node.type]}：${title}`}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.stopPropagation();
            handleNodeActivate(node.id);
          }
        }}
        style={{ cursor: connectFrom ? 'crosshair' : tool === 'pan' || spacePressedRef.current ? 'grab' : 'move', touchAction: 'none' }}
        className="outline-none"
      >
        <rect
          width={node.width}
          height={node.height}
          rx={isGroup ? 16 : 12}
          fill={isGroup ? color ?? (isDark ? '#64748b' : '#94a3b8') : color ?? (isDark ? '#1f2937' : '#ffffff')}
          fillOpacity={isGroup ? 0.09 : 1}
          stroke={selected || connecting ? '#f97316' : color ?? (isDark ? '#4b5563' : '#d1d5db')}
          strokeWidth={(selected || connecting ? 2.5 : 1.25) / viewport.scale}
          strokeDasharray={isGroup ? `${7 / viewport.scale} ${5 / viewport.scale}` : undefined}
          style={isGroup ? undefined : { filter: 'drop-shadow(0 3px 7px rgba(15,23,42,.08))' }}
        />
        {isGroup ? (
          editing ? (
            <foreignObject x={10} y={7} width={Math.max(1, node.width - 20)} height={34}>
              <input
                autoFocus
                value={editingNode.draft}
                onPointerDown={event => event.stopPropagation()}
                onChange={event => setEditingNode({ id: node.id, draft: event.target.value })}
                onBlur={() => finishEditing()}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.key === 'Escape') finishEditing(true);
                  if (event.key === 'Enter') finishEditing();
                }}
                className="h-8 w-full rounded-md border border-orange-400 bg-white px-2 text-xs font-semibold text-gray-800 outline-none"
                aria-label="分组名称"
              />
            </foreignObject>
          ) : (
            <text x={14} y={25} fill={isDark ? '#cbd5e1' : '#475569'} fontSize={12} fontWeight={600}>
              {node.label || '未命名分组'}
            </text>
          )
        ) : (
          <>
            <rect x={11} y={11} width={node.type === 'file' ? 42 : 36} height={20} rx={6} fill={isDark ? '#374151' : '#f3f4f6'} fillOpacity={color ? 0.9 : 1} />
            <text x={19} y={25} fill={isDark ? '#d1d5db' : '#6b7280'} fontSize={10}>
              {NODE_TYPE_LABEL[node.type]}
            </text>
            <foreignObject x={13} y={40} width={Math.max(1, node.width - 26)} height={Math.max(1, node.height - 53)}>
              {editing && node.type === 'text' ? (
                <textarea
                  autoFocus
                  value={editingNode.draft}
                  onPointerDown={event => event.stopPropagation()}
                  onChange={event => setEditingNode({ id: node.id, draft: event.target.value })}
                  onBlur={() => finishEditing()}
                  onKeyDown={event => {
                    event.stopPropagation();
                    if (event.key === 'Escape') finishEditing(true);
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) finishEditing();
                  }}
                  className="h-full w-full resize-none overflow-auto rounded-lg border border-orange-400 bg-white p-2 text-sm leading-6 text-gray-800 outline-none"
                  aria-label="文本内容"
                />
              ) : (
                <div
                  style={{
                    height: '100%',
                    overflow: 'hidden',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    fontSize: 14,
                    lineHeight: 1.6,
                    color: textColor,
                    userSelect: 'none',
                    pointerEvents: 'none',
                  }}
                >
                  {node.type === 'text' && (node.text || '双击就地编辑文本')}
                  {node.type === 'file' && (
                    <div>
                      <div style={{ fontWeight: 600, marginBottom: 8 }}>{title}</div>
                      {node.subpath && <div style={{ fontSize: 12, opacity: 0.65 }}>块：{node.subpath}</div>}
                    </div>
                  )}
                  {node.type === 'link' && (
                    <div>
                      <div style={{ fontWeight: 600, marginBottom: 8 }}>{node.label || '外部链接'}</div>
                      <div style={{ fontSize: 12, opacity: 0.65 }}>{node.url}</div>
                    </div>
                  )}
                </div>
              )}
            </foreignObject>
          </>
        )}
        {selected && (
          <rect x={-4 / viewport.scale} y={-4 / viewport.scale} width={node.width + 8 / viewport.scale} height={node.height + 8 / viewport.scale} rx={15 / viewport.scale} fill="none" stroke="#f97316" strokeOpacity={0.22} strokeWidth={4 / viewport.scale} pointerEvents="none" />
        )}
        {selected && selectedNodes.length === 1 && !editing && RESIZE_HANDLES.map(handle => (
          <rect
            key={handle}
            x={handlePoints[handle].x - handleSize / 2}
            y={handlePoints[handle].y - handleSize / 2}
            width={handleSize}
            height={handleSize}
            rx={2 / viewport.scale}
            fill="white"
            stroke="#f97316"
            strokeWidth={1.5 / viewport.scale}
            style={{ cursor: cursors[handle] }}
            onPointerDown={event => beginResize(event, node, handle)}
          />
        ))}
        {(selected || connectFrom) && !isGroup && (['top', 'right', 'bottom', 'left'] as CanvasSide[]).map(side => {
          const point = sidePoint(node, side);
          return (
            <circle
              key={side}
              cx={point.x - node.x}
              cy={point.y - node.y}
              r={4.5 / viewport.scale}
              fill="white"
              stroke="#f97316"
              strokeWidth={1.5 / viewport.scale}
              style={{ cursor: 'crosshair' }}
              onPointerDown={event => beginConnect(event, node.id, side)}
              aria-label={`从${side}侧创建连线`}
            />
          );
        })}
      </g>
    );
  };

  const saveLabel = saveState === 'synced'
    ? '已同步'
    : saveState === 'saving'
      ? '保存中'
      : saveState === 'error'
        ? '保存失败'
        : '仅本地';

  const contextNode = contextMenu?.nodeId ? nodesById.get(contextMenu.nodeId) ?? null : null;
  const contextEdge = contextMenu?.edgeId ? canvas.edges.find(edge => edge.id === contextMenu.edgeId) ?? null : null;
  const mobileToolbarVisible = !selectedNode
    && !selectedEdge
    && selectedNodes.length <= 1
    && !searchOpen
    && !settingsOpen
    && !shortcutsOpen
    && !contextMenu
    && !notePickerOpen
    && !connectFrom;

  const menuButton = (label: string, icon: ReactNode, action: () => void, danger = false, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={() => { action(); setContextMenu(null); }}
      className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-40 ${danger ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40' : 'text-gray-700 hover:bg-orange-50 dark:text-gray-200 dark:hover:bg-orange-950/30'}`}
    >
      {icon}<span className="truncate">{label}</span>
    </button>
  );

  const menuSeparator = <div className="my-1 h-px bg-gray-100 dark:bg-gray-800" />;

  return (
    <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-gray-100 dark:bg-gray-950" aria-label="JSON Canvas 画布">
      <div className="no-scrollbar safe-x flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-gray-200 bg-white py-2 dark:border-gray-800 dark:bg-gray-900">
        <button type="button" className="canvas-icon-button" onClick={onUndo} disabled={!canUndo} aria-label="撤销" title="撤销（⌘/Ctrl+Z）"><Undo2 size={17} /></button>
        <button type="button" className="canvas-icon-button" onClick={onRedo} disabled={!canRedo} aria-label="重做" title="重做（⌘/Ctrl+Shift+Z）"><Redo2 size={17} /></button>
        <span className="mx-1 h-6 w-px shrink-0 bg-gray-200 dark:bg-gray-700" />
        <button type="button" className={`canvas-icon-button ${tool === 'select' ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`} onClick={() => setTool('select')} aria-label="选择工具" aria-pressed={tool === 'select'} title="选择与框选（V）"><MousePointer2 size={16} /></button>
        <button type="button" className={`canvas-icon-button ${tool === 'pan' ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`} onClick={() => setTool('pan')} aria-label="平移工具" aria-pressed={tool === 'pan'} title="平移画布（空格+拖拽）"><Hand size={16} /></button>
        <span className="mx-1 h-6 w-px shrink-0 bg-gray-200 dark:bg-gray-700" />
        <button type="button" className="canvas-tool-button" onClick={() => addNodeAtCenter(createTextNode(0, 0))} title="新增文本">
          <Type size={16} /><span>文本</span>
        </button>
        <button type="button" className="canvas-tool-button" onClick={() => { setNoteQuery(''); setNotePickerOpen(true); }} title="新增笔记">
          <StickyNote size={16} /><span>笔记</span>
        </button>
        <button type="button" className="canvas-tool-button" onClick={() => addNodeAtCenter(createGroupNode(0, 0))} title="新增分组">
          <FolderPlus size={16} /><span>分组</span>
        </button>
        <button type="button" className="canvas-tool-button" onClick={() => addNodeAtCenter(createLinkNode(0, 0))} title="新增链接">
          <ExternalLink size={16} /><span>链接</span>
        </button>
        <button
          type="button"
          aria-pressed={Boolean(connectFrom)}
          className={`canvas-tool-button ${connectFrom ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' : ''}`}
          onClick={() => { setConnectFrom(current => current ? null : '__start__'); setSelection(null); }}
          title="连线：依次点击起点和终点"
        >
          <Link2 size={16} /><span>{connectFrom ? '取消连线' : '连线'}</span>
        </button>
        <span className="mx-1 h-6 w-px shrink-0 bg-gray-200 dark:bg-gray-700" />
        <button type="button" className="canvas-icon-button" onClick={() => zoomAt(1 / 1.2)} aria-label="缩小" title="缩小"><Minus size={17} /></button>
        <span className="w-11 shrink-0 text-center text-[11px] tabular-nums text-gray-400">{Math.round(viewport.scale * 100)}%</span>
        <button type="button" className="canvas-icon-button" onClick={() => zoomAt(1.2)} aria-label="放大" title="放大"><Plus size={17} /></button>
        <button type="button" className="canvas-icon-button" onClick={fitCanvas} aria-label="适应画布" title="适应画布（0）"><Maximize2 size={16} /></button>
        <button type="button" className="canvas-icon-button" onClick={focusSelection} aria-label="聚焦选区" title="聚焦选区（F）"><BringToFront size={16} /></button>
        <button type="button" className={`canvas-icon-button ${searchOpen ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`} onClick={() => setSearchOpen(value => !value)} aria-label="搜索画布" aria-pressed={searchOpen} title="搜索画布（⌘/Ctrl+K）"><Search size={16} /></button>
        <button
          type="button"
          data-canvas-settings-trigger
          className={`canvas-icon-button ${settingsOpen ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`}
          onClick={() => setSettingsOpen(value => !value)}
          aria-label="画布显示设置"
          aria-expanded={settingsOpen}
          title="画布显示设置"
        >
          <Settings2 size={16} />
        </button>
        <span className="mx-1 h-6 w-px shrink-0 bg-gray-200 dark:bg-gray-700" />
        <button type="button" className="canvas-icon-button" onClick={copySelection} disabled={selection?.kind !== 'nodes'} aria-label="复制节点" title="复制节点（⌘/Ctrl+C）"><Copy size={16} /></button>
        <button type="button" className="canvas-icon-button" onClick={pasteClipboard} disabled={!clipboardCount} aria-label="粘贴节点" title="粘贴节点（⌘/Ctrl+V）"><Clipboard size={16} /></button>
        <button type="button" className="canvas-icon-button" onClick={duplicateSelection} disabled={selection?.kind !== 'nodes'} aria-label="创建副本" title="创建副本（⌘/Ctrl+D）"><FileText size={16} /></button>
        <span className="mx-1 h-6 w-px shrink-0 bg-gray-200 dark:bg-gray-700" />
        <button type="button" className="canvas-tool-button" onClick={() => fileInputRef.current?.click()} disabled={importing} title="导入 Obsidian .canvas">
          {importing ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}<span>导入</span>
        </button>
        <button type="button" className="canvas-tool-button" onClick={onExport} title="导出 Obsidian .canvas">
          <Download size={16} /><span>导出</span>
        </button>
        <button type="button" className="canvas-tool-button" onClick={() => void exportImage('png')} disabled={exportingImage || !canvas.nodes.length} title="导出 PNG 图像">
          {exportingImage ? <Loader2 size={16} className="animate-spin" /> : <ImageDown size={16} />}<span>PNG</span>
        </button>
        <button type="button" className="canvas-tool-button ml-auto" onClick={() => void onSync()} disabled={saveState === 'saving'} title="保存并尝试同步到后端">
          {saveState === 'saving' ? <Loader2 size={16} className="animate-spin" /> : saveState === 'synced' ? <Check size={16} /> : <Save size={16} />}
          <span>{saveLabel}</span>
        </button>
        <input ref={fileInputRef} type="file" accept=".canvas,application/json" className="hidden" onChange={event => void handleImport(event)} />
      </div>

      {connectFrom && (
        <div className="flex shrink-0 items-center gap-2 bg-orange-50 px-3 py-2 text-xs text-orange-800 dark:bg-orange-950/40 dark:text-orange-200">
          <Link2 size={14} />
          {connectFrom === '__start__' ? '请选择连线起点' : '请选择连线终点'}
          <button type="button" className="ml-auto underline" onClick={() => setConnectFrom(null)}>取消</button>
        </div>
      )}
      {saveState === 'error' && saveError && (
        <div className="flex shrink-0 items-center gap-2 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <CloudOff size={14} /><span className="truncate">{saveError}</span>
        </div>
      )}

      <div className="relative min-h-[280px] flex-1 overflow-hidden">
        <svg
          ref={svgRef}
          className="h-full w-full select-none"
          style={{ touchAction: 'none' }}
          onPointerDown={event => { setContextMenu(null); beginPointer(event); }}
          onPointerMove={handlePointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onWheel={handleWheel}
          onContextMenu={handleContextMenu}
          role="application"
          aria-label="无限画布：拖拽空白处平移，滚轮或双指缩放"
          data-canvas-width={canvasSize.width}
          data-canvas-height={canvasSize.height}
        >
          <defs>
            <pattern id={gridId} patternUnits="userSpaceOnUse" x={viewport.x} y={viewport.y} width={24 * viewport.scale} height={24 * viewport.scale}>
              <circle cx={1} cy={1} r={1} fill={isDark ? '#374151' : '#cbd5e1'} />
            </pattern>
            <marker id={arrowId} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
            <marker id={arrowStartId} viewBox="0 0 10 10" refX={1} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
              <path d="M 10 0 L 0 5 L 10 10 z" fill="context-stroke" />
            </marker>
          </defs>
          <rect width="100%" height="100%" fill={isDark ? '#111827' : '#f3f4f6'} />
          {viewSettings.showGrid && <rect width="100%" height="100%" fill={`url(#${gridId})`} />}
          <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
            {visibleNodes.filter(node => node.type === 'group').map(renderNode)}
            {visibleEdges.map(edge => {
              const path = edgePath(edge, nodesById);
              const from = nodesById.get(edge.fromNode);
              const to = nodesById.get(edge.toNode);
              if (!path || !from || !to) return null;
              const selected = selection?.kind === 'edge' && selection.id === edge.id;
              const color = edge.color ? COLOR_FILLS[edge.color] ?? (isDark ? '#94a3b8' : '#64748b') : (isDark ? '#94a3b8' : '#64748b');
              const labelPoint = midpoint(nodeCenter(from), nodeCenter(to));
              const editing = editingEdge?.id === edge.id;
              return (
                <g
                  key={edge.id}
                  data-edge-id={edge.id}
                  data-from-side={edge.fromSide ?? 'right'}
                  data-to-side={edge.toSide ?? 'left'}
                  onPointerDown={event => event.stopPropagation()}
                  onClick={() => setSelection({ kind: 'edge', id: edge.id })}
                  onDoubleClick={event => { event.stopPropagation(); beginEdgeEditing(edge); }}
                  style={{ cursor: 'pointer' }}
                >
                  <path d={path} fill="none" stroke="transparent" strokeWidth={16 / viewport.scale} />
                  <path
                    d={path}
                    fill="none"
                    stroke={selected ? '#f97316' : color}
                    strokeWidth={selected ? 3 : 1.8}
                    markerEnd={edge.toEnd === 'arrow' ? `url(#${arrowId})` : undefined}
                    markerStart={edge.fromEnd === 'arrow' ? `url(#${arrowStartId})` : undefined}
                  />
                  {(edge.label || editing) && (editing ? (
                    <foreignObject x={labelPoint.x - 90} y={labelPoint.y - 34} width={180} height={30}>
                      <input
                        autoFocus
                        value={editingEdge.draft}
                        onPointerDown={event => event.stopPropagation()}
                        onChange={event => setEditingEdge({ id: edge.id, draft: event.target.value })}
                        onBlur={() => finishEdgeEditing()}
                        onKeyDown={event => {
                          event.stopPropagation();
                          if (event.key === 'Escape') finishEdgeEditing(true);
                          if (event.key === 'Enter') finishEdgeEditing();
                        }}
                        className="h-7 w-full rounded-md border border-orange-400 bg-white px-2 text-center text-[11px] text-gray-800 shadow-sm outline-none"
                        aria-label="连线标签"
                        placeholder="输入连线标签"
                      />
                    </foreignObject>
                  ) : (
                    <text x={labelPoint.x} y={labelPoint.y - 8} textAnchor="middle" fontSize={11} fill={isDark ? '#cbd5e1' : '#475569'} stroke={isDark ? '#111827' : '#f3f4f6'} strokeWidth={4} paintOrder="stroke">
                      {edge.label}
                    </text>
                  ))}
                </g>
              );
            })}
            {visibleNodes.filter(node => node.type !== 'group').map(renderNode)}
            {selectedEdge && (['from', 'to'] as const).map(end => {
              const node = nodesById.get(end === 'from' ? selectedEdge.fromNode : selectedEdge.toNode);
              if (!node) return null;
              const side = (end === 'from' ? selectedEdge.fromSide : selectedEdge.toSide)
                ?? (end === 'from' ? 'right' : 'left');
              const point = sidePoint(node, side);
              return (
                <circle
                  key={`${selectedEdge.id}-${end}`}
                  data-edge-endpoint={end}
                  cx={point.x}
                  cy={point.y}
                  r={6 / viewport.scale}
                  fill="white"
                  stroke="#f97316"
                  strokeWidth={2 / viewport.scale}
                  style={{ cursor: 'crosshair' }}
                  onPointerDown={event => beginEdgeReconnect(event, selectedEdge, end)}
                  aria-label={`拖动连线${end === 'from' ? '起点' : '终点'}`}
                />
              );
            })}
            {edgeReconnectPreview && (() => {
              const edge = canvas.edges.find(item => item.id === edgeReconnectPreview.edgeId);
              const anchor = nodesById.get(edgeReconnectPreview.anchorNodeId);
              if (!edge || !anchor) return null;
              const anchorSide = (edgeReconnectPreview.end === 'from' ? edge.toSide : edge.fromSide)
                ?? (edgeReconnectPreview.end === 'from' ? 'left' : 'right');
              const start = sidePoint(anchor, anchorSide);
              const target = edgeReconnectPreview.targetNodeId
                ? nodesById.get(edgeReconnectPreview.targetNodeId)
                : undefined;
              const end = target && edgeReconnectPreview.targetSide
                ? sidePoint(target, edgeReconnectPreview.targetSide)
                : edgeReconnectPreview.current;
              const bend = Math.max(60, distance(start, end) * 0.4);
              return (
                <>
                  <path
                    d={`M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`}
                    fill="none"
                    stroke="#f97316"
                    strokeWidth={2 / viewport.scale}
                    strokeDasharray={`${6 / viewport.scale} ${4 / viewport.scale}`}
                    pointerEvents="none"
                  />
                  {target && (
                    <rect
                      x={target.x - 6 / viewport.scale}
                      y={target.y - 6 / viewport.scale}
                      width={target.width + 12 / viewport.scale}
                      height={target.height + 12 / viewport.scale}
                      rx={12 / viewport.scale}
                      fill="#f97316"
                      fillOpacity={0.08}
                      stroke="#f97316"
                      strokeWidth={2 / viewport.scale}
                      strokeDasharray={`${5 / viewport.scale} ${3 / viewport.scale}`}
                      pointerEvents="none"
                    />
                  )}
                </>
              );
            })()}
            {connectionPreview && (() => {
              const from = nodesById.get(connectionPreview.fromNode);
              if (!from) return null;
              const start = sidePoint(from, connectionPreview.fromSide);
              const end = connectionPreview.current;
              const bend = Math.max(60, distance(start, end) * 0.4);
              const startVector = sideVector(connectionPreview.fromSide);
              const length = Math.max(1, distance(start, end));
              const control1 = { x: start.x + startVector.x * bend, y: start.y + startVector.y * bend };
              const control2 = { x: end.x - (end.x - start.x) / length * bend, y: end.y - (end.y - start.y) / length * bend };
              return <path d={`M ${start.x} ${start.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${end.x} ${end.y}`} fill="none" stroke="#f97316" strokeWidth={2 / viewport.scale} strokeDasharray={`${6 / viewport.scale} ${4 / viewport.scale}`} pointerEvents="none" />;
            })()}
          </g>
          {marquee && (
            <rect
              x={Math.min(marquee.start.x, marquee.current.x)}
              y={Math.min(marquee.start.y, marquee.current.y)}
              width={Math.abs(marquee.current.x - marquee.start.x)}
              height={Math.abs(marquee.current.y - marquee.start.y)}
              fill="#f97316"
              fillOpacity={0.1}
              stroke="#f97316"
              strokeWidth={1}
              pointerEvents="none"
            />
          )}
        </svg>

        {searchOpen && (
          <div className="absolute left-3 right-3 top-3 z-20 mx-auto max-w-lg overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900">
            <div className="flex items-center gap-2 border-b border-gray-100 px-3 dark:border-gray-800">
              <Search size={16} className="text-orange-500" />
              <input
                autoFocus
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') setSearchOpen(false);
                  if (event.key === 'Enter' && searchResults[0]) {
                    const node = searchResults[0];
                    setSelection({ kind: 'nodes', ids: new Set([node.id]) });
                    fitNodes([node]);
                    setSearchOpen(false);
                  }
                }}
                className="h-11 min-w-0 flex-1 bg-transparent text-sm text-gray-800 outline-none dark:text-gray-100"
                placeholder="搜索节点、笔记或链接…"
                aria-label="搜索画布节点"
              />
              <button type="button" onClick={() => setSearchOpen(false)} className="rounded p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭搜索"><X size={15} /></button>
            </div>
            {searchQuery.trim() && (
              <div className="max-h-72 overflow-y-auto p-1.5">
                {!searchResults.length && <p className="px-3 py-5 text-center text-sm text-gray-400">没有匹配的节点</p>}
                {searchResults.map(node => (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => {
                      setSelection({ kind: 'nodes', ids: new Set([node.id]) });
                      fitNodes([node]);
                      setSearchOpen(false);
                    }}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-orange-50 dark:hover:bg-orange-950/30"
                  >
                    <span className="rounded bg-gray-100 px-2 py-0.5 text-[10px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">{NODE_TYPE_LABEL[node.type]}</span>
                    <span className="truncate text-sm text-gray-700 dark:text-gray-200">{nodeTitle(node, notesById)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {settingsOpen && (
          <div
            ref={settingsRef}
            role="menu"
            aria-label="画布显示设置"
            className="absolute right-3 top-3 z-30 w-60 rounded-xl border border-gray-200 bg-white p-1.5 shadow-2xl dark:border-gray-700 dark:bg-gray-900"
            onPointerDown={event => event.stopPropagation()}
          >
            <div className="px-3 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">显示与效率</div>
            {([
              { key: 'showGrid', label: '显示网格', icon: <Grid3X3 size={15} /> },
              { key: 'snapToGrid', label: '吸附到 24 网格', icon: <Magnet size={15} /> },
              { key: 'showMinimap', label: '显示小地图', icon: <MapIcon size={15} /> },
            ] as const).map(item => (
              <button
                key={item.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={viewSettings[item.key]}
                onClick={() => toggleViewSetting(item.key)}
                className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-gray-700 hover:bg-orange-50 dark:text-gray-200 dark:hover:bg-orange-950/30"
              >
                {item.icon}<span>{item.label}</span>
                {viewSettings[item.key] && <Check size={15} className="ml-auto text-orange-500" />}
              </button>
            ))}
            <div className="my-1 h-px bg-gray-100 dark:bg-gray-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => { setSettingsOpen(false); setShortcutsOpen(true); }}
              className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-gray-700 hover:bg-orange-50 dark:text-gray-200 dark:hover:bg-orange-950/30"
            >
              <Keyboard size={15} /><span>快捷键帮助</span><kbd className="ml-auto rounded border border-gray-200 px-1.5 py-0.5 text-[10px] text-gray-400 dark:border-gray-700">?</kbd>
            </button>
          </div>
        )}

        {contextMenu && (
          <div
            ref={contextMenuRef}
            role="menu"
            aria-label="画布上下文菜单"
            className="absolute z-30 max-h-[calc(100%-16px)] w-56 overflow-y-auto rounded-xl border border-gray-200 bg-white p-1.5 shadow-2xl dark:border-gray-700 dark:bg-gray-900"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={event => event.stopPropagation()}
            onContextMenu={event => event.preventDefault()}
            onKeyDown={event => {
              const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
              const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                buttons[(current + direction + buttons.length) % buttons.length]?.focus();
              } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                buttons[event.key === 'Home' ? 0 : buttons.length - 1]?.focus();
              }
            }}
          >
            <div className="px-3 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
              {contextMenu.kind === 'node' ? '节点' : contextMenu.kind === 'edge' ? '连线' : '画布'}
            </div>
            {contextMenu.kind === 'canvas' && (
              <>
                {menuButton('新增文本', <Type size={15} />, () => addNodeAt(createTextNode(0, 0), contextMenu.world))}
                {menuButton('新增笔记', <StickyNote size={15} />, () => { setNoteQuery(''); setNotePickerOpen(true); })}
                {menuButton('新增分组', <FolderPlus size={15} />, () => addNodeAt(createGroupNode(0, 0), contextMenu.world))}
                {menuButton('新增链接', <ExternalLink size={15} />, () => addNodeAt(createLinkNode(0, 0), contextMenu.world))}
                {menuSeparator}
                {menuButton('粘贴节点', <Clipboard size={15} />, pasteClipboard, false, !clipboardCount)}
                {menuButton('全选节点', <LayoutGrid size={15} />, () => {
                  const ids = new Set(canvasRef.current.nodes.map(node => node.id));
                  setSelection(ids.size ? { kind: 'nodes', ids } : null);
                }, false, !canvas.nodes.length)}
                {menuButton('适应画布', <Maximize2 size={15} />, fitCanvas, false, !canvas.nodes.length)}
                {menuSeparator}
                {menuButton('导出 PNG 图像', <ImageDown size={15} />, () => void exportImage('png'), false, exportingImage || !canvas.nodes.length)}
                {menuButton('导出 SVG 图像', <Download size={15} />, () => void exportImage('svg'), false, exportingImage || !canvas.nodes.length)}
                {menuButton('导出 .canvas', <FileText size={15} />, onExport)}
              </>
            )}
            {contextMenu.kind === 'node' && contextNode && (
              <>
                {(contextNode.type === 'text' || contextNode.type === 'group') && menuButton('就地编辑', <Pencil size={15} />, () => beginEditing(contextNode))}
                {contextNode.type === 'file' && menuButton('打开笔记', <ExternalLink size={15} />, () => openNoteNode(contextNode))}
                {contextNode.type === 'link' && menuButton('打开链接', <ExternalLink size={15} />, () => {
                  const url = safeExternalUrl(contextNode.url);
                  if (url) window.open(url, '_blank', 'noopener,noreferrer');
                  else toast.error('仅支持打开 HTTP 或 HTTPS 链接');
                })}
                {menuSeparator}
                {menuButton('复制', <Copy size={15} />, copySelection)}
                {menuButton('创建副本', <FileText size={15} />, duplicateSelection)}
                {menuButton('置于顶层', <BringToFront size={15} />, () => applyLayout(document => reorderCanvasNodes(document, selectedNodeIds, 'front')))}
                {menuButton('置于底层', <SendToBack size={15} />, () => applyLayout(document => reorderCanvasNodes(document, selectedNodeIds, 'back')))}
                {selectedNodes.length > 1 && menuButton('网格整理所选节点', <LayoutGrid size={15} />, () => applyAutoLayout('grid'))}
                {menuSeparator}
                {menuButton('删除', <Trash2 size={15} />, deleteSelection, true)}
              </>
            )}
            {contextMenu.kind === 'edge' && contextEdge && (
              <>
                {menuButton('编辑标签', <Pencil size={15} />, () => beginEdgeEditing(contextEdge))}
                {menuButton(contextEdge.toEnd === 'arrow' ? '移除箭头' : '添加箭头', <Link2 size={15} />, () => updateEdge(contextEdge.id, { toEnd: contextEdge.toEnd === 'arrow' ? 'none' : 'arrow' }))}
                {menuButton('反转方向', <MoveHorizontal size={15} />, () => updateEdge(contextEdge.id, {
                  fromNode: contextEdge.toNode,
                  toNode: contextEdge.fromNode,
                  fromSide: contextEdge.toSide ?? 'left',
                  toSide: contextEdge.fromSide ?? 'right',
                  fromEnd: contextEdge.toEnd,
                  toEnd: contextEdge.fromEnd,
                }))}
                {menuSeparator}
                {menuButton('删除连线', <Trash2 size={15} />, deleteSelection, true)}
              </>
            )}
          </div>
        )}

        {selectedNodes.length > 1 && (
          <div className="absolute left-1/2 top-3 z-10 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-xl border border-gray-200 bg-white/95 p-1.5 shadow-lg backdrop-blur dark:border-gray-700 dark:bg-gray-900/95">
            <span className="shrink-0 px-2 text-xs font-medium text-gray-500">{selectedNodes.length} 个节点</span>
            <select defaultValue="" aria-label="对齐方式" onChange={event => {
              const alignment = event.target.value as CanvasAlignment;
              if (alignment) applyLayout(document => alignCanvasNodes(document, selectedNodeIds, alignment));
              event.target.value = '';
            }} className="canvas-field !mt-0 !h-9 !w-28 !py-1">
              <option value="" disabled>对齐</option>
              {ALIGNMENTS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <select defaultValue="" aria-label="整理布局" onChange={event => {
              const layout = event.target.value as CanvasAutoLayout;
              if (layout) applyAutoLayout(layout);
              event.target.value = '';
            }} className="canvas-field !mt-0 !h-9 !w-28 !py-1">
              <option value="" disabled>整理</option>
              <option value="grid">网格整理</option>
              <option value="horizontal">横向流程</option>
              <option value="vertical">纵向流程</option>
            </select>
            <button type="button" className="canvas-icon-button" title="水平等距分布" aria-label="水平等距分布" onClick={() => applyLayout(document => distributeCanvasNodes(document, selectedNodeIds, 'horizontal'))}><MoveHorizontal size={16} /></button>
            <button type="button" className="canvas-icon-button" title="垂直等距分布" aria-label="垂直等距分布" onClick={() => applyLayout(document => distributeCanvasNodes(document, selectedNodeIds, 'vertical'))}><MoveVertical size={16} /></button>
            <button type="button" className="canvas-icon-button" title="创建分组" aria-label="创建分组" onClick={() => {
              const result = groupCanvasNodes(canvasRef.current, selectedNodeIds);
              if (!result) return;
              commitSelection(result.document, new Set([result.groupId]));
              toast.success('已创建分组');
            }}><FolderPlus size={16} /></button>
            <button type="button" className="canvas-icon-button" title="置于顶层" aria-label="置于顶层" onClick={() => applyLayout(document => reorderCanvasNodes(document, selectedNodeIds, 'front'))}><BringToFront size={16} /></button>
            <button type="button" className="canvas-icon-button" title="置于底层" aria-label="置于底层" onClick={() => applyLayout(document => reorderCanvasNodes(document, selectedNodeIds, 'back'))}><SendToBack size={16} /></button>
          </div>
        )}

        {minimap && viewSettings.showMinimap && (
          <svg
            viewBox={`${minimap.x} ${minimap.y} ${minimap.width} ${minimap.height}`}
            className={`absolute right-3 z-10 h-24 w-40 cursor-pointer rounded-lg border border-gray-200 bg-white/85 shadow-md backdrop-blur dark:border-gray-700 dark:bg-gray-900/85 ${mobileToolbarVisible ? 'bottom-[calc(7.5rem+env(safe-area-inset-bottom))] md:bottom-3' : 'bottom-3'}`}
            role="img"
            aria-label="画布小地图，点击可导航"
            onPointerDown={event => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              const worldX = minimap.x + (event.clientX - rect.left) / rect.width * minimap.width;
              const worldY = minimap.y + (event.clientY - rect.top) / rect.height * minimap.height;
              const canvasRect = svgRef.current?.getBoundingClientRect();
              setViewport(current => ({
                ...current,
                x: (canvasRect?.width ?? 800) / 2 - worldX * current.scale,
                y: (canvasRect?.height ?? 600) / 2 - worldY * current.scale,
              }));
            }}
          >
            {canvas.nodes.map(node => (
              <rect key={node.id} x={node.x} y={node.y} width={node.width} height={node.height} rx={8} fill={selectedNodeIds.has(node.id) ? '#f97316' : isDark ? '#64748b' : '#94a3b8'} fillOpacity={node.type === 'group' ? 0.25 : 0.75} />
            ))}
            <rect
              x={-viewport.x / viewport.scale}
              y={-viewport.y / viewport.scale}
              width={(svgRef.current?.clientWidth ?? 800) / viewport.scale}
              height={(svgRef.current?.clientHeight ?? 600) / viewport.scale}
              fill="#f97316"
              fillOpacity={0.08}
              stroke="#f97316"
              strokeWidth={minimap.width / 160}
            />
          </svg>
        )}

        {!canvas.nodes.length && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-gray-400">
            <FileText size={32} className="text-gray-300 dark:text-gray-700" />
            <p>从文本、笔记或分组开始，也可以导入 Obsidian .canvas</p>
          </div>
        )}
        <div className="pointer-events-none absolute bottom-3 left-3 hidden rounded-lg bg-white/85 px-2.5 py-1.5 text-[10px] text-gray-500 shadow-sm backdrop-blur dark:bg-gray-900/85 dark:text-gray-400 sm:block">
          拖拽框选 · Shift 多选 · 空格平移 · 双击编辑 · 右键更多操作 · F 聚焦 · Delete 删除{viewSettings.snapToGrid ? ' · 网格吸附开' : ''}
        </div>

        {mobileToolbarVisible && (
          <>
            <div className="pointer-events-none absolute bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-white/80 px-3 py-1 text-[10px] text-gray-500 shadow-sm backdrop-blur dark:bg-gray-900/85 dark:text-gray-400 md:hidden">
              双指缩放 · 拖拽空白平移 · 点按工具切换
            </div>
            <div
              role="toolbar"
              aria-label="画布移动端快捷操作"
              className="absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-0.5 rounded-2xl border border-gray-200 bg-white/95 p-1.5 shadow-xl backdrop-blur dark:border-gray-700 dark:bg-gray-900/95 md:hidden"
              style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
              onPointerDown={event => event.stopPropagation()}
            >
              <button
                type="button"
                className={`canvas-icon-button !h-11 !w-11 ${tool === 'pan' ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`}
                onClick={() => setTool(current => current === 'select' ? 'pan' : 'select')}
                aria-label={tool === 'select' ? '切换为平移工具' : '切换为选择工具'}
                aria-pressed={tool === 'pan'}
                title={tool === 'select' ? '切换为平移工具' : '切换为选择工具'}
              >
                {tool === 'select' ? <MousePointer2 size={19} /> : <Hand size={19} />}
              </button>
              <button type="button" className="canvas-icon-button !h-11 !w-11 bg-orange-500 text-white hover:bg-orange-600 hover:text-white" onClick={() => addNodeAtCenter(createTextNode(0, 0))} aria-label="移动端新增文本" title="新增文本"><Plus size={20} /></button>
              <span className="mx-0.5 h-6 w-px bg-gray-200 dark:bg-gray-700" />
              <button type="button" className="canvas-icon-button !h-11 !w-11" onClick={onUndo} disabled={!canUndo} aria-label="移动端撤销" title="撤销"><Undo2 size={19} /></button>
              <button type="button" className="canvas-icon-button !h-11 !w-11" onClick={onRedo} disabled={!canRedo} aria-label="移动端重做" title="重做"><Redo2 size={19} /></button>
              <button type="button" className="canvas-icon-button !h-11 !w-11" onClick={fitCanvas} disabled={!canvas.nodes.length} aria-label="移动端适应画布" title="适应画布"><Maximize2 size={19} /></button>
              <button type="button" className={`canvas-icon-button !h-11 !w-11 ${searchOpen ? 'bg-orange-100 text-orange-600 dark:bg-orange-950/50' : ''}`} onClick={() => setSearchOpen(true)} aria-label="移动端搜索画布" aria-pressed={searchOpen} title="搜索画布"><Search size={19} /></button>
            </div>
          </>
        )}
      </div>

      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/35 p-4 backdrop-blur-sm"
          onPointerDown={event => { if (event.target === event.currentTarget) setShortcutsOpen(false); }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="canvas-shortcuts-title" className="max-h-[85dvh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-gray-200 bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900 sm:p-6">
            <div className="mb-5 flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-50 text-orange-600 dark:bg-orange-950/40 dark:text-orange-300"><Keyboard size={20} /></span>
              <div>
                <h2 id="canvas-shortcuts-title" className="text-base font-semibold text-gray-900 dark:text-white">画布快捷键</h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">熟练使用快捷键，让思路不被工具打断</p>
              </div>
              <button type="button" autoFocus onClick={() => setShortcutsOpen(false)} className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭快捷键帮助"><X size={18} /></button>
            </div>
            <div className="grid gap-5 sm:grid-cols-3">
              {SHORTCUT_GROUPS.map(group => (
                <section key={group.title}>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-orange-600 dark:text-orange-400">{group.title}</h3>
                  <div className="space-y-1.5">
                    {group.items.map(([label, keys]) => (
                      <div key={label} className="rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-800/70">
                        <div className="text-sm text-gray-700 dark:text-gray-200">{label}</div>
                        <div className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">{keys}</div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}

      {(selectedNode || selectedEdge || selectedNodes.length > 1) && (
        <aside className="safe-bottom absolute inset-x-0 bottom-0 z-20 max-h-[52dvh] overflow-y-auto rounded-t-2xl border border-gray-200 bg-white p-4 shadow-2xl dark:border-gray-700 dark:bg-gray-900 md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-80 md:rounded-none md:border-l md:border-t-0" aria-label="画布元素编辑">
          <div className="mb-3 flex items-center gap-2">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
              {selectedNode ? `编辑${NODE_TYPE_LABEL[selectedNode.type]}节点` : selectedEdge ? '编辑连线' : `已选择 ${selectedNodes.length} 个节点`}
            </h2>
            <button type="button" onClick={() => setSelection(null)} className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭编辑面板"><X size={16} /></button>
          </div>

          {selectedNodes.length > 1 && (
            <div className="space-y-3">
              <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">拖动任一选中节点可整体移动；使用方向键微调，Shift + 方向键每次移动 10 单位。</p>
              <div>
                <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">统一颜色</div>
                <div className="flex gap-2">
                  {CANVAS_COLORS.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`将选中节点设为颜色 ${color}`}
                      onClick={() => {
                        const current = canvasRef.current;
                        commitSelection({ ...current, nodes: current.nodes.map(node => selectedNodeIds.has(node.id) ? { ...node, color } : node) }, selectedNodeIds);
                      }}
                      className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                      style={{ backgroundColor: COLOR_FILLS[color] }}
                    />
                  ))}
                </div>
              </div>
              <button type="button" onClick={focusSelection} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-gray-200 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200">
                <Maximize2 size={15} />聚焦所选节点
              </button>
            </div>
          )}

          {selectedNode && (
            <div className="space-y-3">
              {selectedNode.type === 'text' && (
                <label className="block text-xs text-gray-500 dark:text-gray-400">
                  文本内容
                  <textarea
                    autoFocus
                    value={selectedNode.text}
                    onChange={event => updateNode(selectedNode.id, node => node.type === 'text' ? { ...node, text: event.target.value } : node, `text:${selectedNode.id}`)}
                    onBlur={onHistoryEnd}
                    rows={7}
                    className="mt-1.5 w-full resize-y rounded-lg border border-gray-200 bg-white p-2.5 text-sm leading-6 text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
                    placeholder="输入文本…"
                  />
                </label>
              )}
              {selectedNode.type === 'group' && (
                <label className="block text-xs text-gray-500 dark:text-gray-400">
                  分组名称
                  <input value={selectedNode.label ?? ''} onChange={event => updateNode(selectedNode.id, node => node.type === 'group' ? { ...node, label: event.target.value } : node, `group-label:${selectedNode.id}`)} onBlur={onHistoryEnd} className="canvas-field" />
                </label>
              )}
              {selectedNode.type === 'file' && (
                <>
                  <label className="block text-xs text-gray-500 dark:text-gray-400">
                    笔记 ID / Obsidian 文件路径
                    <input value={selectedNode.file} onChange={event => updateNode(selectedNode.id, node => node.type === 'file' ? { ...node, file: event.target.value } : node, `file:${selectedNode.id}`)} onBlur={onHistoryEnd} className="canvas-field" />
                  </label>
                  <label className="block text-xs text-gray-500 dark:text-gray-400">
                    块锚点（可选）
                    <input value={selectedNode.subpath ?? ''} onChange={event => updateNode(selectedNode.id, node => node.type === 'file' ? { ...node, subpath: event.target.value || undefined } : node, `subpath:${selectedNode.id}`)} onBlur={onHistoryEnd} className="canvas-field" placeholder="#^block-id" />
                  </label>
                  <button type="button" onClick={() => openNoteNode(selectedNode)} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-orange-200 text-sm text-orange-700 dark:border-orange-800 dark:text-orange-300">
                    <ExternalLink size={15} />打开笔记
                  </button>
                </>
              )}
              {selectedNode.type === 'link' && (
                <>
                  <label className="block text-xs text-gray-500 dark:text-gray-400">
                    链接名称
                    <input value={selectedNode.label ?? ''} onChange={event => updateNode(selectedNode.id, node => node.type === 'link' ? { ...node, label: event.target.value } : node, `link-label:${selectedNode.id}`)} onBlur={onHistoryEnd} className="canvas-field" />
                  </label>
                  <label className="block text-xs text-gray-500 dark:text-gray-400">
                    链接地址
                    <input value={selectedNode.url} onChange={event => updateNode(selectedNode.id, node => node.type === 'link' ? { ...node, url: event.target.value } : node, `link-url:${selectedNode.id}`)} onBlur={onHistoryEnd} className="canvas-field" />
                  </label>
                  {safeExternalUrl(selectedNode.url) ? (
                    <a href={safeExternalUrl(selectedNode.url)!} target="_blank" rel="noreferrer" className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-gray-200 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200"><ExternalLink size={15} />打开链接</a>
                  ) : (
                    <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">仅支持打开 HTTP 或 HTTPS 链接</p>
                  )}
                </>
              )}
              <div className="grid grid-cols-2 gap-3">
                {([
                  ['X', 'x', selectedNode.x],
                  ['Y', 'y', selectedNode.y],
                  ['宽', 'width', selectedNode.width],
                  ['高', 'height', selectedNode.height],
                ] as const).map(([label, field, value]) => (
                  <label key={field} className="block text-xs text-gray-500 dark:text-gray-400">
                    {label}
                    <input
                      type="number"
                      step={1}
                      min={field === 'width' || field === 'height' ? 1 : undefined}
                      value={value}
                      onChange={event => updateNodeGeometry(selectedNode.id, field, event.target.valueAsNumber)}
                      onBlur={onHistoryEnd}
                      className="canvas-field"
                      aria-label={`节点${label}`}
                    />
                  </label>
                ))}
              </div>
              <div>
                <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">颜色</div>
                <div className="flex gap-2">
                  {CANVAS_COLORS.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`颜色 ${color}`}
                      aria-pressed={selectedNode.color === color}
                      onClick={() => updateNode(selectedNode.id, node => ({ ...node, color: node.color === color ? undefined : color }))}
                      className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                      style={{ backgroundColor: COLOR_FILLS[color], outline: selectedNode.color === color ? '2px solid #f97316' : undefined }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {selectedEdge && (
            <div className="space-y-3">
              <label className="block text-xs text-gray-500 dark:text-gray-400">
                连线标签
                <input value={selectedEdge.label ?? ''} onChange={event => updateEdge(selectedEdge.id, { label: event.target.value || undefined }, `edge-label:${selectedEdge.id}`)} onBlur={onHistoryEnd} className="canvas-field" placeholder="例如：支持、引用" />
              </label>
              <div className="rounded-lg bg-gray-50 p-2.5 text-xs text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                {nodeTitle(nodesById.get(selectedEdge.fromNode)!, notesById)} → {nodeTitle(nodesById.get(selectedEdge.toNode)!, notesById)}
              </div>
              <div>
                <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">连线颜色</div>
                <div className="flex gap-2">
                  {CANVAS_COLORS.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`连线颜色 ${color}`}
                      aria-pressed={selectedEdge.color === color}
                      onClick={() => updateEdge(selectedEdge.id, { color: selectedEdge.color === color ? undefined : color })}
                      className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                      style={{ backgroundColor: COLOR_FILLS[color], outline: selectedEdge.color === color ? '2px solid #f97316' : undefined }}
                    />
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {(['fromSide', 'toSide'] as const).map(field => (
                  <label key={field} className="text-xs text-gray-500 dark:text-gray-400">
                    {field === 'fromSide' ? '起点侧' : '终点侧'}
                    <select value={selectedEdge[field] ?? (field === 'fromSide' ? 'right' : 'left')} onChange={event => updateEdge(selectedEdge.id, { [field]: event.target.value as CanvasSide })} className="canvas-field">
                      {(['top', 'right', 'bottom', 'left'] as CanvasSide[]).map(side => <option key={side} value={side}>{side}</option>)}
                    </select>
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                <input type="checkbox" checked={selectedEdge.fromEnd === 'arrow'} onChange={event => updateEdge(selectedEdge.id, { fromEnd: event.target.checked ? 'arrow' : 'none' })} className="h-4 w-4 accent-orange-500" />
                起点显示箭头
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                <input type="checkbox" checked={selectedEdge.toEnd === 'arrow'} onChange={event => updateEdge(selectedEdge.id, { toEnd: event.target.checked ? 'arrow' : 'none' })} className="h-4 w-4 accent-orange-500" />
                终点显示箭头
              </label>
            </div>
          )}

          <button type="button" onClick={deleteSelection} className="mt-5 flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-50 text-sm text-red-600 hover:bg-red-100 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50">
            <Trash2 size={15} />删除{selectedNode ? '节点' : '连线'}
          </button>
        </aside>
      )}

      {notePickerOpen && (
        <div className="absolute inset-0 z-30 bg-black/25" onClick={() => setNotePickerOpen(false)}>
          <div
            className="safe-bottom absolute inset-x-0 bottom-0 flex max-h-[72dvh] flex-col rounded-t-2xl bg-white shadow-2xl dark:bg-gray-900 md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-96 md:rounded-none"
            onClick={event => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="选择笔记"
          >
            <div className="flex items-center gap-2 border-b border-gray-200 p-4 dark:border-gray-800">
              <StickyNote size={18} className="text-orange-500" />
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">添加到画布的笔记</h2>
              <button type="button" onClick={() => setNotePickerOpen(false)} className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" aria-label="关闭笔记选择"><X size={16} /></button>
            </div>
            <div className="border-b border-gray-200 p-3 dark:border-gray-800">
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input autoFocus value={noteQuery} onChange={event => setNoteQuery(event.target.value)} className="w-full rounded-lg border border-gray-200 bg-gray-50 py-2.5 pl-9 pr-3 text-sm dark:border-gray-700 dark:bg-gray-800" placeholder="搜索笔记标题或编号" aria-label="搜索笔记" />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {notesLoading && <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-400"><Loader2 size={16} className="animate-spin" />加载笔记…</div>}
              {notesError && <div className="py-8 text-center text-sm text-red-500">{notesError}</div>}
              {!notesLoading && !notesError && !filteredNotes.length && <div className="py-8 text-center text-sm text-gray-400">没有匹配的笔记</div>}
              {!notesLoading && filteredNotes.map(note => (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => {
                    addNodeAtCenter(createFileNode(0, 0, note.id));
                    setNotes(current => current.some(item => item.id === note.id) ? current : [...current, note]);
                    setNotePickerOpen(false);
                  }}
                  className="flex min-h-14 w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-orange-50 dark:hover:bg-orange-950/30"
                >
                  <FileText size={16} className="mt-0.5 shrink-0 text-orange-500" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-gray-800 dark:text-gray-100">{note.title}</span>
                    <span className="mt-0.5 block text-[11px] text-gray-400">{note.noteNo || note.noteType}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <style>{`
        .canvas-tool-button {
          display: inline-flex;
          min-height: 36px;
          flex-shrink: 0;
          align-items: center;
          gap: 6px;
          border-radius: 8px;
          padding: 0 10px;
          color: #64748b;
          font-size: 12px;
          white-space: nowrap;
        }
        .canvas-tool-button:hover { background: rgba(148,163,184,.15); color: #f97316; }
        .canvas-tool-button:disabled { opacity: .5; cursor: default; }
        .canvas-icon-button {
          display: inline-flex;
          width: 34px;
          height: 34px;
          flex-shrink: 0;
          align-items: center;
          justify-content: center;
          border-radius: 8px;
          color: #64748b;
        }
        .canvas-icon-button:hover { background: rgba(148,163,184,.15); color: #f97316; }
        .canvas-icon-button:disabled { opacity: .35; cursor: default; }
        .canvas-field {
          display: block;
          width: 100%;
          min-height: 40px;
          margin-top: 6px;
          border-radius: 8px;
          border: 1px solid #e5e7eb;
          background: white;
          padding: 8px 10px;
          color: #374151;
          font-size: 14px;
        }
        .dark .canvas-field { border-color: #374151; background: #1f2937; color: #e5e7eb; }
      `}</style>
    </section>
  );
}

export default JsonCanvas;
