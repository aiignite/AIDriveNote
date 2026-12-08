import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, {
  type Core,
  type ElementDefinition,
  type EventObject,
  type StylesheetJsonBlock,
} from 'cytoscape';
import { Filter, Focus, Loader2, Network, RefreshCw, TriangleAlert } from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import {
  filterGraph,
  graphDegrees,
  loadGlobalGraph,
  loadNoteGraph,
  type GraphDepth,
  type KnowledgeGraphData,
} from '../../services/note/graph';

interface KnowledgeGraphProps {
  noteId?: string;
  onOpenNote: (noteId: string) => void;
}

const NODE_COLORS: Record<string, string> = {
  note: '#f97316',
  concept: '#8b5cf6',
  entity: '#0ea5e9',
  topic: '#10b981',
  decision: '#eab308',
  tag: '#64748b',
};

const NODE_SHAPES: Record<string, string> = {
  note: 'round-rectangle',
  concept: 'ellipse',
  entity: 'round-diamond',
  topic: 'hexagon',
  decision: 'diamond',
  tag: 'tag',
};

function graphStyles(isDark: boolean): StylesheetJsonBlock[] {
  const labelColor = isDark ? '#e5e7eb' : '#374151';
  const edgeColor = isDark ? '#64748b' : '#94a3b8';
  return [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        'font-size': 11,
        'font-family': 'system-ui, sans-serif',
        color: labelColor,
        'text-wrap': 'wrap',
        'text-max-width': '116px',
        'text-valign': 'center',
        'text-halign': 'center',
        'border-width': 1.5,
        'border-color': isDark ? '#1f2937' : '#ffffff',
        'text-outline-color': isDark ? '#111827' : '#ffffff',
        'text-outline-width': 2,
      },
    },
    {
      selector: 'edge',
      style: {
        label: 'data(type)',
        'font-size': 9,
        'font-family': 'system-ui, sans-serif',
        color: isDark ? '#94a3b8' : '#64748b',
        'text-background-color': isDark ? '#111827' : '#ffffff',
        'text-background-opacity': 0.85,
        'text-background-padding': '2',
        'text-rotation': 'autorotate',
        'curve-style': 'bezier',
        width: 1.5,
        'line-color': edgeColor,
        'target-arrow-color': edgeColor,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.8,
        opacity: 0.85,
      },
    },
    {
      selector: '.root-node',
      style: {
        'border-width': 3,
        'border-color': '#f97316',
        'font-weight': 700,
      },
    },
    {
      selector: ':selected',
      style: {
        'border-width': 3,
        'border-color': '#2563eb',
      },
    },
  ];
}

/** 有笔记时显示 1–2 跳局部图谱，无笔记时显示当前用户的全局图谱。 */
export function KnowledgeGraph({ noteId, onOpenNote }: KnowledgeGraphProps) {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const onOpenNoteRef = useRef(onOpenNote);
  onOpenNoteRef.current = onOpenNote;

  const [depth, setDepth] = useState<GraphDepth>(1);
  const [reloadToken, setReloadToken] = useState(0);
  const [graph, setGraph] = useState<KnowledgeGraphData>({ nodes: [], edges: [] });
  const [source, setSource] = useState<'remote' | 'fallback'>('remote');
  const [warning, setWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTypes, setSelectedTypes] = useState<Set<string> | null>(null);
  const [minDegree, setMinDegree] = useState(0);
  const [hideIsolated, setHideIsolated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedTypes(null);
    const request = noteId ? loadNoteGraph(noteId, depth) : loadGlobalGraph();
    void request
      .then(result => {
        if (cancelled) return;
        setGraph(result.graph);
        setSource(result.source);
        setWarning(result.warning ?? null);
      })
      .catch(() => {
        if (!cancelled) setError('图谱加载失败，请重试');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [noteId, depth, reloadToken]);

  const types = useMemo(
    () => [...new Set(graph.nodes.map(node => node.type))].sort((a, b) => a.localeCompare(b)),
    [graph.nodes],
  );
  const visibleGraph = useMemo(() => filterGraph(graph, {
    types: selectedTypes ?? undefined,
    minDegree,
    hideIsolated,
  }), [graph, selectedTypes, minDegree, hideIsolated]);
  const degrees = useMemo(() => graphDegrees(graph), [graph]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!visibleGraph.nodes.length) {
      cyRef.current?.destroy();
      cyRef.current = null;
      return;
    }

    const elements: ElementDefinition[] = [
      ...visibleGraph.nodes.map(node => ({
        data: {
          id: node.id,
          label: node.label,
          type: node.type,
          degree: degrees.get(node.id) ?? 0,
        },
        classes: noteId && node.id === noteId ? 'root-node' : '',
        style: {
          'background-color': NODE_COLORS[node.type] ?? NODE_COLORS.note,
          shape: NODE_SHAPES[node.type] ?? 'ellipse',
          width: 42 + Math.min(degrees.get(node.id) ?? 0, 5) * 4,
          height: 42 + Math.min(degrees.get(node.id) ?? 0, 5) * 4,
        },
      })),
      ...visibleGraph.edges.map(edge => ({
        data: { id: edge.id, source: edge.source, target: edge.target, type: edge.type },
      })),
    ];

    const cy = cytoscape({
      container,
      elements,
      style: graphStyles(isDark),
      layout: {
        name: 'cose',
        animate: false,
        randomize: true,
        nodeRepulsion: 12000,
        idealEdgeLength: 130,
        nodeOverlap: 24,
        padding: 50,
        fit: true,
      },
      minZoom: 0.2,
      maxZoom: 3,
      wheelSensitivity: 0.25,
      selectionType: 'single',
    });
    cyRef.current = cy;

    const handleTap = (event: EventObject) => {
      const node = event.target;
      if (!node.isNode()) return;
      const graphNode = visibleGraph.nodes.find(item => item.id === node.id());
      const targetNoteId = graphNode?.noteId ?? (graphNode?.type === 'note' ? graphNode.id : undefined);
      if (targetNoteId) onOpenNoteRef.current(targetNoteId);
    };
    cy.on('tap', 'node', handleTap);
    const frame = window.requestAnimationFrame(() => {
      cy.resize();
      cy.fit(undefined, 55);
    });

    return () => {
      window.cancelAnimationFrame(frame);
      cy.off('tap', 'node', handleTap);
      cy.destroy();
      if (cyRef.current === cy) cyRef.current = null;
    };
  }, [visibleGraph, degrees, noteId, isDark]);

  const fitGraph = useCallback(() => {
    cyRef.current?.fit(undefined, 55);
  }, []);

  const focusRoot = useCallback(() => {
    const cy = cyRef.current;
    if (!cy || !noteId) return;
    const root = cy.getElementById(noteId);
    if (!root.length) return;
    cy.animate({ center: { eles: root }, zoom: Math.max(cy.zoom(), 1.15) }, { duration: 220 });
  }, [noteId]);

  const toggleType = (type: string) => {
    setSelectedTypes(current => {
      const next = new Set(current ?? types);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-gray-50 dark:bg-gray-950" aria-label="知识图谱">
      <div className="shrink-0 border-b border-gray-200 bg-white px-3 py-2.5 dark:border-gray-800 dark:bg-gray-900">
        <div className="flex flex-wrap items-center gap-2">
          {noteId && (
            <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 dark:border-gray-700 dark:bg-gray-800" aria-label="图谱跳数">
              {([1, 2] as const).map(value => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={depth === value}
                  onClick={() => setDepth(value)}
                  className={`min-h-8 rounded-md px-3 text-xs font-medium transition-colors ${
                    depth === value
                      ? 'bg-orange-500 text-white shadow-sm'
                      : 'text-gray-600 hover:bg-white dark:text-gray-300 dark:hover:bg-gray-700'
                  }`}
                >
                  {value} 跳
                </button>
              ))}
            </div>
          )}

          <label className="flex min-h-9 items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
            <Filter size={14} />
            <span className="sr-only">最小度数</span>
            <select
              value={minDegree}
              onChange={event => setMinDegree(Number(event.target.value))}
              className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
              aria-label="最小度数"
            >
              <option value={0}>全部度数</option>
              <option value={1}>度数 ≥ 1</option>
              <option value={2}>度数 ≥ 2</option>
              <option value={3}>度数 ≥ 3</option>
            </select>
          </label>

          <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1 text-xs text-gray-600 dark:text-gray-300">
            <input
              type="checkbox"
              checked={hideIsolated}
              onChange={event => setHideIsolated(event.target.checked)}
              className="h-4 w-4 accent-orange-500"
            />
            隐藏孤立节点
          </label>

          <div className="ml-auto flex items-center gap-1">
            {noteId && (
              <button type="button" onClick={focusRoot} className="graph-icon-button" title="定位当前笔记" aria-label="定位当前笔记">
                <Focus size={16} />
              </button>
            )}
            <button type="button" onClick={fitGraph} className="graph-icon-button" title="适应视图" aria-label="适应视图">
              <Network size={16} />
            </button>
            <button
              type="button"
              onClick={() => setReloadToken(value => value + 1)}
              disabled={loading}
              className="graph-icon-button disabled:opacity-50"
              title="刷新图谱"
              aria-label="刷新图谱"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {types.length > 0 && (
          <div className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedTypes(null)}
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] ${
                selectedTypes === null
                  ? 'border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-700 dark:bg-orange-950/40 dark:text-orange-300'
                  : 'border-gray-200 text-gray-500 dark:border-gray-700 dark:text-gray-400'
              }`}
            >
              全部类型
            </button>
            {types.map(type => (
              <button
                key={type}
                type="button"
                aria-pressed={selectedTypes?.has(type) ?? true}
                onClick={() => toggleType(type)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${
                  selectedTypes?.has(type)
                    ? 'border-gray-300 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200'
                    : 'border-gray-200 text-gray-400 opacity-60 dark:border-gray-800 dark:text-gray-500'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: NODE_COLORS[type] ?? '#64748b' }} />
                {type}
              </button>
            ))}
            <span className="ml-auto shrink-0 pl-2 text-[11px] text-gray-400">
              {visibleGraph.nodes.length} 节点 · {visibleGraph.edges.length} 关系
            </span>
          </div>
        )}
      </div>

      {warning && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <TriangleAlert size={14} />
          {warning}
          <span className="ml-auto text-[10px] opacity-70">{source === 'fallback' ? '反链降级' : '接口数据'}</span>
        </div>
      )}
      {error && (
        <div className="flex shrink-0 items-center gap-2 bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/30 dark:text-red-300">
          {error}
          <button type="button" className="underline" onClick={() => setReloadToken(value => value + 1)}>重试</button>
        </div>
      )}

      <div className="relative min-h-[320px] flex-1 overflow-hidden">
        <div ref={containerRef} className="h-full w-full" />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-white/75 text-sm text-gray-500 backdrop-blur-sm dark:bg-gray-950/75 dark:text-gray-300">
            <Loader2 size={18} className="animate-spin" />
            {noteId ? '正在加载局部图谱…' : '正在加载全局图谱…'}
          </div>
        )}
        {!loading && !error && !visibleGraph.nodes.length && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-gray-500 dark:text-gray-400">
            <Network size={30} className="text-gray-300 dark:text-gray-700" />
            <p>{noteId ? '当前筛选下没有可显示的节点' : '暂无可显示的全局图谱节点'}</p>
            <button
              type="button"
              className="rounded-lg border border-gray-200 px-3 py-2 text-xs dark:border-gray-700"
              onClick={() => { setSelectedTypes(null); setMinDegree(0); setHideIsolated(false); }}
            >
              清除筛选
            </button>
          </div>
        )}
        {!loading && visibleGraph.nodes.length > 0 && (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-white/85 px-2.5 py-1.5 text-[10px] text-gray-500 shadow-sm backdrop-blur dark:bg-gray-900/85 dark:text-gray-400">
            点击节点打开笔记 · 拖拽平移 · 滚轮/双指缩放
          </div>
        )}
      </div>

      <style>{`
        .graph-icon-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 34px;
          height: 34px;
          border-radius: 8px;
          color: #64748b;
        }
        .graph-icon-button:hover { background: rgba(148, 163, 184, .15); color: #f97316; }
      `}</style>
    </section>
  );
}

export default KnowledgeGraph;
