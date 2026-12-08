import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, LayoutGrid, Loader2, RefreshCw, Table2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  buildQueryBlock,
  loadQueryBlocks,
  type QueryBlockRenderResult,
} from '../../utils/noteQueryBlocks';

interface NoteQueryBlocksProps {
  markdown: string;
  isDark: boolean;
  onInsert?: (markdown: string) => void;
  /** 预览区的查询块结果；空数组时不渲染。 */
  compact?: boolean;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Markdown 正文中的 ```query 围栏会在这里渲染成真实表格/看板。 */
const NoteQueryBlocks: React.FC<NoteQueryBlocksProps> = ({ markdown, isDark, compact = false }) => {
  const [results, setResults] = useState<QueryBlockRenderResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setResults(await loadQueryBlocks(markdown));
    } catch (loadError) {
      setResults([]);
      setError(loadError instanceof Error ? loadError.message : '查询块加载失败');
    } finally {
      setLoading(false);
    }
  }, [markdown]);

  useEffect(() => { void load(); }, [load]);

  if (!results.length && !loading && !error) return null;

  const card = isDark ? 'border-gray-700 bg-gray-900/60' : 'border-gray-200 bg-white';
  const muted = isDark ? 'text-gray-400' : 'text-gray-500';

  return (
    <section className={`mt-3 space-y-3 ${compact ? '' : 'rounded-xl border p-3'}`} aria-label="查询块结果">
      <div className="flex items-center justify-between">
        <h3 className={`flex items-center gap-1.5 text-xs font-semibold ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
          {results[0]?.view === 'board' ? <LayoutGrid size={13} /> : <Table2 size={13} />}
          查询块结果
        </h3>
        <button type="button" onClick={() => void load()} disabled={loading} className={muted} aria-label="刷新查询块">
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </div>
      {error && (
        <p role="alert" className="flex items-start gap-1 rounded bg-red-50 p-2 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />{error}
        </p>
      )}
      {results.map(result => (
        <article key={result.id} className={`rounded-lg border p-2.5 ${card}`}>
          <p className={`mb-2 font-mono text-[10px] ${muted}`}>{result.filter}</p>
          {result.view === 'board' && result.groups?.length ? (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {result.groups.map(group => (
                <div key={group.key} className={`w-56 shrink-0 rounded-lg p-2 ${isDark ? 'bg-gray-800' : 'bg-gray-50'}`}>
                  <p className={`mb-1 text-[10px] font-semibold ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
                    {group.key} <span className="opacity-60">({group.items.length})</span>
                  </p>
                  {group.items.map(row => (
                    <Link key={row.noteId} to={`/note/${encodeURIComponent(row.noteId)}`} className="block truncate py-0.5 text-[10px] text-orange-600 hover:underline dark:text-orange-400">
                      {row.title}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          ) : result.rows.length === 0 ? (
            <p className={`text-[11px] ${muted}`}>没有匹配的笔记</p>
          ) : (
            <table className="w-full text-[11px]">
              <thead>
                <tr className={muted}>
                  <th className="py-1 text-left font-medium">笔记</th>
                  {result.columns.map(column => (
                    <th key={column} className="py-1 text-left font-medium">{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map(row => (
                  <tr key={row.noteId} className={`border-t ${isDark ? 'border-gray-800' : 'border-gray-100'}`}>
                    <td className="max-w-[200px] truncate py-1">
                      <Link to={`/note/${encodeURIComponent(row.noteId)}`} className="text-orange-600 hover:underline dark:text-orange-400">
                        {row.title}
                      </Link>
                    </td>
                    {result.columns.map(column => (
                      <td key={column} className="max-w-[160px] truncate py-1">{formatValue(row.properties?.[column])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </article>
      ))}
    </section>
  );
};

export { buildQueryBlock };
export default NoteQueryBlocks;
