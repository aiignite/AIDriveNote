import { ExternalLink, Maximize2, RotateCcw, Trash2, X } from 'lucide-react';
import {
  CANVAS_COLORS,
  CANVAS_COLOR_FILLS,
  resolveCanvasColor,
  type CanvasEdge,
  type CanvasNode,
  type CanvasSide,
} from '../../services/note/canvas';

const NODE_TYPE_LABEL: Record<CanvasNode['type'], string> = {
  text: '文本',
  file: '笔记',
  link: '链接',
  group: '分组',
};

export interface CanvasInspectorPanelProps {
  selectedNodes: CanvasNode[];
  selectedNode: CanvasNode | null;
  selectedEdge: CanvasEdge | null;
  nodesById: ReadonlyMap<string, CanvasNode>;
  resolveNodeTitle: (node: CanvasNode) => string;
  safeExternalUrl: (value: string) => string | null;
  onClose: () => void;
  onFocusSelection: () => void;
  onBatchColor: (color?: string) => void;
  onUpdateNode: (id: string, updater: (node: CanvasNode) => CanvasNode, historyKey?: string) => void;
  onUpdateNodeGeometry: (id: string, field: 'x' | 'y' | 'width' | 'height', value: number) => void;
  onUpdateEdge: (id: string, patch: Partial<CanvasEdge>, historyKey?: string) => void;
  onOpenNoteNode: (node: CanvasNode) => void;
  onHistoryEnd?: () => void;
  onDeleteSelection: () => void;
}

export function CanvasInspectorPanel({
  selectedNodes,
  selectedNode,
  selectedEdge,
  nodesById,
  resolveNodeTitle,
  safeExternalUrl,
  onClose,
  onFocusSelection,
  onBatchColor,
  onUpdateNode,
  onUpdateNodeGeometry,
  onUpdateEdge,
  onOpenNoteNode,
  onHistoryEnd,
  onDeleteSelection,
}: CanvasInspectorPanelProps) {
  if (!selectedNode && !selectedEdge && selectedNodes.length <= 1) return null;

  const selectedNodeHex = selectedNode ? resolveCanvasColor(selectedNode.color) ?? '#f97316' : '#f97316';
  const selectedEdgeHex = selectedEdge ? resolveCanvasColor(selectedEdge.color) ?? '#64748b' : '#64748b';

  return (
    <aside
      className="safe-bottom absolute inset-x-0 bottom-0 z-20 max-h-[52dvh] overflow-y-auto rounded-t-2xl border border-gray-200 bg-white p-4 shadow-2xl dark:border-gray-700 dark:bg-gray-900 md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-80 md:rounded-none md:border-l md:border-t-0"
      aria-label="画布元素编辑"
    >
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
          {selectedNode ? `编辑${NODE_TYPE_LABEL[selectedNode.type]}节点` : selectedEdge ? '编辑连线' : `已选择 ${selectedNodes.length} 个节点`}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
          aria-label="关闭编辑面板"
        >
          <X size={16} />
        </button>
      </div>

      {selectedNodes.length > 1 && (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
            拖动任一选中节点可整体移动；使用方向键微调，Shift + 方向键每次移动 10 单位。
          </p>
          <div>
            <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">统一颜色</div>
            <div className="flex flex-wrap items-center gap-2">
              {CANVAS_COLORS.map(color => (
                <button
                  key={color}
                  type="button"
                  aria-label={`将选中节点设为颜色 ${color}`}
                  onClick={() => onBatchColor(color)}
                  className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                  style={{ backgroundColor: CANVAS_COLOR_FILLS[color] }}
                />
              ))}
              <input
                type="color"
                aria-label="批量自定义十六进制颜色"
                defaultValue="#f97316"
                onChange={event => onBatchColor(event.target.value)}
                className="h-8 w-8 cursor-pointer rounded-full border border-gray-200 bg-transparent p-0.5 dark:border-gray-700"
                title="自定义颜色 (#RRGGBB)"
              />
              <button
                type="button"
                onClick={() => onBatchColor(undefined)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 px-2 text-xs text-gray-500 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800"
                title="恢复默认配色"
              >
                <RotateCcw size={12} />清除
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onFocusSelection}
            className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-gray-200 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200"
          >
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
                value={selectedNode.text}
                onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'text' ? { ...node, text: event.target.value } : node, `text:${selectedNode.id}`)}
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
              <input
                value={selectedNode.label ?? ''}
                onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'group' ? { ...node, label: event.target.value } : node, `group-label:${selectedNode.id}`)}
                onBlur={onHistoryEnd}
                className="canvas-field"
              />
            </label>
          )}
          {selectedNode.type === 'file' && (
            <>
              <div className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                当前显示标题：<span className="font-semibold">{resolveNodeTitle(selectedNode)}</span>
              </div>
              <label className="block text-xs text-gray-500 dark:text-gray-400">
                笔记 ID / Obsidian 文件路径
                <input
                  value={selectedNode.file}
                  onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'file' ? { ...node, file: event.target.value } : node, `file:${selectedNode.id}`)}
                  onBlur={onHistoryEnd}
                  className="canvas-field"
                />
              </label>
              <label className="block text-xs text-gray-500 dark:text-gray-400">
                块锚点（可选）
                <input
                  value={selectedNode.subpath ?? ''}
                  onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'file' ? { ...node, subpath: event.target.value || undefined } : node, `subpath:${selectedNode.id}`)}
                  onBlur={onHistoryEnd}
                  className="canvas-field"
                  placeholder="#^block-id"
                />
              </label>
              <button
                type="button"
                onClick={() => onOpenNoteNode(selectedNode)}
                className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-orange-200 text-sm text-orange-700 dark:border-orange-800 dark:text-orange-300"
              >
                <ExternalLink size={15} />打开笔记
              </button>
            </>
          )}
          {selectedNode.type === 'link' && (
            <>
              <label className="block text-xs text-gray-500 dark:text-gray-400">
                链接名称
                <input
                  value={selectedNode.label ?? ''}
                  onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'link' ? { ...node, label: event.target.value } : node, `link-label:${selectedNode.id}`)}
                  onBlur={onHistoryEnd}
                  className="canvas-field"
                />
              </label>
              <label className="block text-xs text-gray-500 dark:text-gray-400">
                链接地址
                <input
                  value={selectedNode.url}
                  onChange={event => onUpdateNode(selectedNode.id, node => node.type === 'link' ? { ...node, url: event.target.value } : node, `link-url:${selectedNode.id}`)}
                  onBlur={onHistoryEnd}
                  className="canvas-field"
                />
              </label>
              {safeExternalUrl(selectedNode.url) ? (
                <a
                  href={safeExternalUrl(selectedNode.url)!}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-gray-200 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200"
                >
                  <ExternalLink size={15} />打开链接
                </a>
              ) : (
                <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                  仅支持打开 HTTP 或 HTTPS 链接
                </p>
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
                  min={field === 'width' ? 80 : field === 'height' ? 48 : undefined}
                  value={value}
                  onChange={event => onUpdateNodeGeometry(selectedNode.id, field, event.target.valueAsNumber)}
                  onBlur={onHistoryEnd}
                  className="canvas-field"
                  aria-label={`节点${label}`}
                />
              </label>
            ))}
          </div>
          <div>
            <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">颜色</div>
            <div className="flex flex-wrap items-center gap-2">
              {CANVAS_COLORS.map(color => (
                <button
                  key={color}
                  type="button"
                  aria-label={`颜色 ${color}`}
                  aria-pressed={selectedNode.color === color}
                  onClick={() => onUpdateNode(selectedNode.id, node => ({ ...node, color: node.color === color ? undefined : color }))}
                  className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                  style={{
                    backgroundColor: CANVAS_COLOR_FILLS[color],
                    outline: selectedNode.color === color ? '2px solid #f97316' : undefined,
                  }}
                />
              ))}
              <input
                type="color"
                aria-label="自定义节点十六进制颜色"
                value={selectedNodeHex}
                onChange={event => onUpdateNode(selectedNode.id, node => ({ ...node, color: event.target.value }), `node-color:${selectedNode.id}`)}
                onBlur={onHistoryEnd}
                className="h-8 w-8 cursor-pointer rounded-full border border-gray-200 bg-transparent p-0.5 dark:border-gray-700"
                title="自定义颜色 (#RRGGBB)"
              />
              {selectedNode.color && (
                <button
                  type="button"
                  onClick={() => onUpdateNode(selectedNode.id, node => ({ ...node, color: undefined }))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 px-2 text-xs text-gray-500 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800"
                  title="清除颜色"
                >
                  <RotateCcw size={12} />清除
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {selectedEdge && (() => {
        const fromNode = nodesById.get(selectedEdge.fromNode);
        const toNode = nodesById.get(selectedEdge.toNode);
        return (
          <div className="space-y-3">
            <label className="block text-xs text-gray-500 dark:text-gray-400">
              连线标签
              <input
                value={selectedEdge.label ?? ''}
                onChange={event => onUpdateEdge(selectedEdge.id, { label: event.target.value || undefined }, `edge-label:${selectedEdge.id}`)}
                onBlur={onHistoryEnd}
                className="canvas-field"
                placeholder="例如：支持、引用"
              />
            </label>
            <div className="rounded-lg bg-gray-50 p-2.5 text-xs text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              {fromNode ? resolveNodeTitle(fromNode) : selectedEdge.fromNode} → {toNode ? resolveNodeTitle(toNode) : selectedEdge.toNode}
            </div>
            <div>
              <div className="mb-1.5 text-xs text-gray-500 dark:text-gray-400">连线颜色</div>
              <div className="flex flex-wrap items-center gap-2">
                {CANVAS_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`连线颜色 ${color}`}
                    aria-pressed={selectedEdge.color === color}
                    onClick={() => onUpdateEdge(selectedEdge.id, { color: selectedEdge.color === color ? undefined : color })}
                    className="h-8 w-8 rounded-full border-2 border-white shadow-sm ring-1 ring-gray-200 dark:border-gray-900 dark:ring-gray-700"
                    style={{
                      backgroundColor: CANVAS_COLOR_FILLS[color],
                      outline: selectedEdge.color === color ? '2px solid #f97316' : undefined,
                    }}
                  />
                ))}
                <input
                  type="color"
                  aria-label="自定义连线十六进制颜色"
                  value={selectedEdgeHex}
                  onChange={event => onUpdateEdge(selectedEdge.id, { color: event.target.value }, `edge-color:${selectedEdge.id}`)}
                  onBlur={onHistoryEnd}
                  className="h-8 w-8 cursor-pointer rounded-full border border-gray-200 bg-transparent p-0.5 dark:border-gray-700"
                  title="自定义连线颜色 (#RRGGBB)"
                />
                {selectedEdge.color && (
                  <button
                    type="button"
                    onClick={() => onUpdateEdge(selectedEdge.id, { color: undefined })}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 px-2 text-xs text-gray-500 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800"
                  >
                    <RotateCcw size={12} />清除
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {(['fromSide', 'toSide'] as const).map(field => (
                <label key={field} className="text-xs text-gray-500 dark:text-gray-400">
                  {field === 'fromSide' ? '起点侧' : '终点侧'}
                  <select
                    value={selectedEdge[field] ?? (field === 'fromSide' ? 'right' : 'left')}
                    onChange={event => onUpdateEdge(selectedEdge.id, { [field]: event.target.value as CanvasSide })}
                    className="canvas-field"
                  >
                    {(['top', 'right', 'bottom', 'left'] as CanvasSide[]).map(side => (
                      <option key={side} value={side}>{side}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <input
                type="checkbox"
                checked={selectedEdge.fromEnd === 'arrow'}
                onChange={event => onUpdateEdge(selectedEdge.id, { fromEnd: event.target.checked ? 'arrow' : 'none' })}
                className="h-4 w-4 accent-orange-500"
              />
              起点显示箭头
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <input
                type="checkbox"
                checked={selectedEdge.toEnd === 'arrow'}
                onChange={event => onUpdateEdge(selectedEdge.id, { toEnd: event.target.checked ? 'arrow' : 'none' })}
                className="h-4 w-4 accent-orange-500"
              />
              终点显示箭头
            </label>
          </div>
        );
      })()}

      <button
        type="button"
        onClick={onDeleteSelection}
        className="mt-5 flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-50 text-sm text-red-600 hover:bg-red-100 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50"
      >
        <Trash2 size={15} />删除{selectedEdge ? '连线' : '节点'}
      </button>
    </aside>
  );
}
