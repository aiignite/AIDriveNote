import { notePropertyApi } from '../services/note/smartNotes';

export interface ParsedQueryBlock {
  id: string;
  filter: string;
  view: 'table' | 'board';
}

const QUERY_FENCE_RE = /```query(?::(table|board))?\s*\n([\s\S]*?)```/g;

/**
 * Query blocks are plain Markdown fences so they survive external editing and
 * sync. Only the filter and view mode are meaningful; spacing is normalized.
 */
export function parseQueryBlocks(markdown: string): ParsedQueryBlock[] {
  const blocks: ParsedQueryBlock[] = [];
  QUERY_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = QUERY_FENCE_RE.exec(markdown)) !== null) {
    const filter = match[2].trim();
    if (!filter) continue;
    blocks.push({
      id: `${match.index}:${filter}`,
      filter,
      view: match[1] === 'board' ? 'board' : 'table',
    });
  }
  return blocks;
}

export function buildQueryBlock(filter: string, view: 'table' | 'board' = 'table'): string {
  const suffix = view === 'board' ? ':board' : '';
  return `\`\`\`query${suffix}\n${filter.trim()}\n\`\`\``;
}

export interface QueryBlockRenderResult {
  id: string;
  filter: string;
  view: 'table' | 'board';
  columns: string[];
  rows: Array<{ noteId: string; title: string; properties: Record<string, unknown> }>;
  groups?: Array<{ key: string; items: Array<{ noteId: string; title: string; properties: Record<string, unknown> }> }>;
}

export async function loadQueryBlocks(markdown: string): Promise<QueryBlockRenderResult[]> {
  const blocks = parseQueryBlocks(markdown);
  return Promise.all(blocks.map(async block => {
    const result = await notePropertyApi.query(block.filter, block.view);
    const normalize = (row: { noteId: string; title: string; properties?: Record<string, unknown> }) => ({
      noteId: row.noteId,
      title: row.title,
      properties: row.properties ?? {},
    });
    return {
      id: block.id,
      filter: block.filter,
      view: block.view,
      columns: result.columns ?? [],
      rows: result.items.map(normalize),
      groups: result.groups?.map(group => ({ key: group.key, items: group.items.map(normalize) })),
    };
  }));
}
