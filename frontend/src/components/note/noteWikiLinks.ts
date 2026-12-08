/** Markdown 双链预览：只转换 AST 中的普通文本，不改写正文源码。 */

interface WikiNoteTarget {
  id: string;
  title: string;
  noteNo?: string;
}

interface MdastText {
  type: 'text';
  value: string;
}

interface MdastLink {
  type: 'link';
  url: string;
  children: MdastText[];
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hProperties?: Record<string, string> };
}

type WikiNode = MdastNode | MdastText | MdastLink;
type WikiResolver = (target: string) => string | undefined;

const WIKI_LINK_RE = /\[\[([^[\]\n]+)\]\]/g;
const SKIPPED_PARENTS = new Set(['code', 'inlineCode', 'link', 'linkReference']);

/**
 * 建立双链目标索引：编号精确匹配优先；标题仅在唯一匹配时跳转，避免重名误跳。
 */
export function createWikiLinkResolver(notes: WikiNoteTarget[]): WikiResolver {
  const byNoteNo = new Map<string, WikiNoteTarget>();
  const byTitle = new Map<string, WikiNoteTarget[]>();

  for (const note of notes) {
    if (note.noteNo) byNoteNo.set(note.noteNo, note);
    const matches = byTitle.get(note.title) ?? [];
    matches.push(note);
    byTitle.set(note.title, matches);
  }

  return (target: string) => {
    const value = target.trim();
    const numbered = byNoteNo.get(value);
    if (numbered) return numbered.id;
    const titled = byTitle.get(value);
    return titled?.length === 1 ? titled[0].id : undefined;
  };
}

/** 将单个文本节点拆成普通文本与站内链接；未解析片段原样保留。 */
function transformWikiText(text: string, resolve: WikiResolver): WikiNode[] {
  const nodes: WikiNode[] = [];
  let cursor = 0;
  WIKI_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = WIKI_LINK_RE.exec(text)) !== null) {
    if (match.index > cursor) {
      nodes.push({ type: 'text', value: text.slice(cursor, match.index) });
    }
    const id = resolve(match[1]);
    if (id) {
      nodes.push({
        type: 'link',
        url: `/note/${id}`,
        children: [{ type: 'text', value: match[1] }],
        data: {
          hProperties: {
            'data-note-wiki-link': '',
            'data-note-id': id,
          },
        },
      });
    } else {
      nodes.push({ type: 'text', value: match[0] });
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push({ type: 'text', value: text.slice(cursor) });
  }
  return nodes;
}

/** 递归转换 Markdown AST，跳过代码、公式节点及已有链接。 */
function transformWikiChildren(node: MdastNode, resolve: WikiResolver): void {
  if (!node.children || SKIPPED_PARENTS.has(node.type)) return;

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];
    if (child.type === 'text' && typeof child.value === 'string') {
      const transformed = transformWikiText(child.value, resolve) as MdastNode[];
      node.children.splice(index, 1, ...transformed);
      index += transformed.length - 1;
      continue;
    }
    transformWikiChildren(child, resolve);
  }
}

/**
 * rehype 前使用的 Markdown AST 插件；闭包持有当前可见笔记索引。
 */
export function remarkWikiLinks(resolve: WikiResolver) {
  return (tree: unknown): void => {
    if (!tree || typeof tree !== 'object') return;
    transformWikiChildren(tree as MdastNode, resolve);
  };
}

interface WikiClickTarget {
  closest(selector: string): { getAttribute(name: string): string | null } | null;
}

/** 仅接管带双链标记的站内链接，其他链接继续使用默认行为。 */
export function handleWikiLinkClick(
  event: { preventDefault(): void },
  target: EventTarget | null,
  navigate: (to: string) => void,
): void {
  const element = target as WikiClickTarget | null;
  const anchor = element?.closest?.('a[data-note-wiki-link]');
  const id = anchor?.getAttribute('data-note-id');
  if (!id) return;
  event.preventDefault();
  navigate(`/note/${id}`);
}
