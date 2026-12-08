/**
 * BlockNote 富文本 blocks 规范化 — 确保 AI 写入/外部导入的 JSON 能被 BlockNote 正确渲染。
 */
import type { PartialBlock } from '@blocknote/core';

import { resolveAssetUrl } from '../services/client';

const BASE_PROPS = {
  textColor: 'default',
  backgroundColor: 'default',
  textAlignment: 'left',
} as const;

const VALID_BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'codeBlock',
  'quote',
  'image',
  'audio',
  'divider',
]);

type RawBlock = Record<string, unknown>;

function normalizeInlineContent(content: unknown): PartialBlock['content'] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .map(item => {
      if (item.type === 'link' && typeof item.href === 'string') {
        return {
          type: 'link' as const,
          href: item.href,
          content: normalizeInlineContent(item.content) as { type: 'text'; text: string; styles: Record<string, boolean> }[],
        };
      }
      return {
        type: 'text' as const,
        text: String(item.text ?? ''),
        styles: (item.styles && typeof item.styles === 'object' ? item.styles : {}) as Record<string, boolean>,
      };
    });
}

function defaultPropsForType(type: string, props: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...BASE_PROPS, ...props };
  if (type === 'heading' && merged.level == null) merged.level = 1;
  if (type === 'checkListItem' && merged.checked == null) merged.checked = false;
  return merged;
}

function normalizeImageProps(props: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {
    ...BASE_PROPS,
    name: String(props.name ?? ''),
    // 正文里存的可能是根绝对路径 /api/v1/...，渲染前按部署前缀改写（data URL 不受影响）
    url: resolveAssetUrl(String(props.url ?? '')),
    caption: String(props.caption ?? ''),
    showPreview: props.showPreview !== false,
  };
  if (typeof props.previewWidth === 'number' && Number.isFinite(props.previewWidth)) {
    normalized.previewWidth = props.previewWidth;
  }
  return normalized;
}

function normalizeAudioProps(props: Record<string, unknown>): Record<string, unknown> {
  return {
    backgroundColor: typeof props.backgroundColor === 'string' ? props.backgroundColor : 'default',
    name: String(props.name ?? ''),
    url: resolveAssetUrl(String(props.url ?? '')),
    caption: String(props.caption ?? ''),
    showPreview: props.showPreview !== false,
  };
}

/** 将 AI/外部 blocks 转为 BlockNote 可识别的 PartialBlock 列表（剥离自定义 id，补全 props）。 */
export function normalizeBlocksForBlockNote(raw: unknown): PartialBlock[] {
  let blocks: RawBlock[] = [];
  if (Array.isArray(raw)) {
    blocks = raw as RawBlock[];
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.blocks)) blocks = obj.blocks as RawBlock[];
  }
  if (blocks.length === 0) {
    return [{ type: 'paragraph', props: { ...BASE_PROPS } }];
  }

  return blocks.map(block => {
    const rawType = typeof block.type === 'string' ? block.type : 'paragraph';
    const type = VALID_BLOCK_TYPES.has(rawType) ? rawType : 'paragraph';
    const props = block.props && typeof block.props === 'object'
      ? (block.props as Record<string, unknown>)
      : {};

    if (type === 'image') {
      return {
        type: 'image',
        props: normalizeImageProps(props),
      } as PartialBlock;
    }

    if (type === 'audio') {
      return {
        type: 'audio',
        props: normalizeAudioProps(props),
      } as PartialBlock;
    }

    const normalized = {
      type: type as PartialBlock['type'],
      props: defaultPropsForType(type, props) as PartialBlock['props'],
      content: normalizeInlineContent(block.content),
    } as PartialBlock;
    // 不保留 AI 自定义 id / 空 children，避免 BlockNote 解析异常
    if (Array.isArray(block.children) && block.children.length > 0) {
      normalized.children = normalizeBlocksForBlockNote(block.children);
    }
    return normalized;
  });
}

export function parseBlockNoteContent(content?: Record<string, unknown>): PartialBlock[] | undefined {
  if (!content) return undefined;
  return normalizeBlocksForBlockNote(content);
}

/**
 * 将 Markdown / 纯文本转换为 BlockNote 块数组（统一支持代码块、1-6 级标题、待办清单、列表、引用与段落）。
 */
export function markdownTextToBlocks(text: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const lines = text.split(/\r?\n/);
  let idx = 0;

  while (idx < lines.length) {
    const rawLine = lines[idx];
    const fenceMatch = rawLine.match(/^\s*(```|~~~)([\w+-]*)\s*$/);
    if (fenceMatch) {
      const fenceToken = fenceMatch[1];
      const language = fenceMatch[2] || 'text';
      const codeLines: string[] = [];
      idx += 1;
      const closeRe = new RegExp(`^\\s*${fenceToken}\\s*$`);
      while (idx < lines.length && !closeRe.test(lines[idx])) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      if (idx < lines.length) idx += 1;
      blocks.push({
        type: 'codeBlock',
        props: { ...BASE_PROPS, language },
        content: [{ type: 'text', text: codeLines.join('\n'), styles: {} }],
      });
      continue;
    }

    const line = rawLine.replace(/\s+$/, '');
    idx += 1;
    if (!line.trim()) continue;

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push({
        type: 'heading',
        props: { ...BASE_PROPS, level: Math.min(3, heading[1].length) },
        content: [{ type: 'text', text: heading[2].trim(), styles: {} }],
      });
      continue;
    }
    const check = line.match(/^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/);
    if (check) {
      blocks.push({
        type: 'checkListItem',
        props: { ...BASE_PROPS, checked: check[1].toLowerCase() === 'x' },
        content: [{ type: 'text', text: check[2].trim(), styles: {} }],
      });
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      blocks.push({
        type: 'bulletListItem',
        props: { ...BASE_PROPS },
        content: [{ type: 'text', text: bullet[1].trim(), styles: {} }],
      });
      continue;
    }
    const num = line.match(/^\s*\d+\.\s+(.*)$/);
    if (num) {
      blocks.push({
        type: 'numberedListItem',
        props: { ...BASE_PROPS },
        content: [{ type: 'text', text: num[1].trim(), styles: {} }],
      });
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push({
        type: 'quote',
        props: { ...BASE_PROPS },
        content: [{ type: 'text', text: quote[1].trim(), styles: {} }],
      });
      continue;
    }
    blocks.push({
      type: 'paragraph',
      props: { ...BASE_PROPS },
      content: [{ type: 'text', text: line.trim(), styles: {} }],
    });
  }

  return blocks.length > 0
    ? blocks
    : [{ type: 'paragraph', props: { ...BASE_PROPS }, content: [] }];
}

/**
 * 从不同笔记类型内容中统计字数 / 节点数。
 */
export function calcNoteStats(noteType: string, content: unknown): string {
  if (!content) return '';
  try {
    if (noteType === 'markdown') {
      const text = typeof content === 'string'
        ? content
        : String((content as Record<string, unknown>)?.text ?? '');
      const stripped = text.replace(/```[\s\S]*?```|`[^`]*`|#+\s|[*_~>[\]()!]/g, '').trim();
      return `${stripped.length} 字符`;
    }
    if (noteType === 'rich_text') {
      const blocks = Array.isArray(content)
        ? content
        : (Array.isArray((content as Record<string, unknown>)?.blocks)
            ? ((content as Record<string, unknown>).blocks as unknown[])
            : []);
      const countText = (block: unknown): number => {
        if (!block || typeof block !== 'object') return 0;
        const record = block as Record<string, unknown>;
        let count = 0;
        if (Array.isArray(record.content)) {
          for (const item of record.content) {
            if (item && typeof item === 'object') {
              count += String((item as Record<string, unknown>).text ?? '').length;
            }
          }
        }
        if (Array.isArray(record.children)) {
          for (const child of record.children) count += countText(child);
        }
        return count;
      };
      const total = blocks.reduce<number>((acc, item) => acc + countText(item), 0);
      return `${total} 字符`;
    }
    if (noteType === 'mindmap') {
      const countNodes = (node: unknown): number => {
        if (!node || typeof node !== 'object') return 0;
        const record = node as Record<string, unknown>;
        let count = 1;
        if (Array.isArray(record.children)) {
          for (const child of record.children) count += countNodes(child);
        }
        return count;
      };
      const nodeCount = Math.max(0, countNodes(content) - 1);
      return `${nodeCount} 个节点`;
    }
  } catch {
    /* ignore */
  }
  return '';
}
