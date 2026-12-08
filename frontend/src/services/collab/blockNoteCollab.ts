import type { Block, BlockNoteEditor } from '@blocknote/core';
import { blocksToYXmlFragment, yXmlFragmentToBlocks } from '@blocknote/core/yjs';
import * as Y from 'yjs';

import { parseBlockNoteContent } from '../../utils/blocknoteContent';
import type { CollaborationContent, YjsProvider } from './yjsProvider';

const FRAGMENT_TO_CONTENT = Symbol('blocknote-fragment-to-content');
const CONTENT_TO_FRAGMENT = Symbol('blocknote-content-to-fragment');
const INITIAL_SEED = Symbol('blocknote-initial-seed');

/** BlockNote's Yjs fragment lives beside the backend canonical `content` map. */
export const COLLAB_FRAGMENT_NAME = 'blocknote';

type RawBlock = Record<string, unknown>;

export interface BlockNoteCollabBridgeOptions {
  editor: BlockNoteEditor;
  provider: YjsProvider;
  fragment: Y.XmlFragment;
  noteId: string;
}

export interface BlockNoteCollabBridge {
  synchronize: () => void;
  replaceContent: (content: CollaborationContent | null | undefined) => void;
  destroy: () => void;
}

/** JSON equality that ignores object key order but preserves array order. */
export function collaborationContentEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b)
      && a.length === b.length
      && a.every((item, index) => collaborationContentEqual(item, b[index]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
      && leftKeys.every(key => Object.prototype.hasOwnProperty.call(right, key)
        && collaborationContentEqual(left[key], right[key]));
  }
  return false;
}

function rawBlocks(content: CollaborationContent | null | undefined): RawBlock[] {
  if (!content || !Array.isArray(content.blocks)) return [];
  return content.blocks.filter((block): block is RawBlock => !!block && typeof block === 'object');
}

/**
 * BlockNote's converter accepts partial blocks at runtime. Keep valid persisted
 * IDs and assign deterministic fallback IDs so an initial fragment seed is
 * byte-identical in every client.
 */
function toBlocks(editor: BlockNoteEditor, content: CollaborationContent | null | undefined): Block[] {
  const normalized = parseBlockNoteContent(content ?? undefined) ?? [];
  const raw = rawBlocks(content);
  const used = new Set<string>();
  const seed = JSON.stringify(content ?? {});

  const attachIds = (blocks: Block[], source: RawBlock[], path: string): Block[] => blocks.map((block, index) => {
    const sourceBlock = source[index] ?? {};
    const persistedId = typeof sourceBlock.id === 'string' ? sourceBlock.id : '';
    let id = persistedId;
    if (!id || used.has(id)) {
      let suffix = 1;
      id = `collab-${hashString(`${seed}:${path}:${index}`)}`;
      while (used.has(id)) id = `collab-${hashString(`${seed}:${path}:${index}:${suffix++}`)}`;
    }
    used.add(id);
    const childrenSource = Array.isArray(sourceBlock.children)
      ? sourceBlock.children.filter((child): child is RawBlock => !!child && typeof child === 'object')
      : [];
    return {
      ...block,
      id,
      children: attachIds(block.children ?? [], childrenSource, `${path}.${index}`),
    } as Block;
  });

  return attachIds(normalized as Block[], raw, 'root');
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Keep the backend's canonical Y.Map("content") and BlockNote's XmlFragment in
 * the same Y.Doc. Fragment edits project to JSON; JSON-only changes update the
 * fragment. Origin checks prevent remote fragment updates from being projected
 * back before their accompanying canonical update arrives.
 */
export function createBlockNoteCollabBridge(options: BlockNoteCollabBridgeOptions): BlockNoteCollabBridge {
  const { editor, provider, fragment, noteId } = options;
  let destroyed = false;
  let projecting = false;
  let applyingContent = false;
  let contentTimer: ReturnType<typeof setTimeout> | null = null;

  const fragmentContent = (): CollaborationContent => ({
    blocks: yXmlFragmentToBlocks(editor, fragment),
  });

  const projectFragment = (): void => {
    if (destroyed || projecting || applyingContent || provider.readOnly) return;
    const next = fragmentContent();
    if (collaborationContentEqual(next, provider.derivedContent())) return;
    projecting = true;
    try {
      provider.applyRevision(next, FRAGMENT_TO_CONTENT);
    } finally {
      projecting = false;
    }
  };

  const applyContent = (content: CollaborationContent | null | undefined): void => {
    if (destroyed || provider.readOnly || applyingContent) return;
    const next = collaborationContentEqual(content ?? {}, provider.derivedContent())
      ? content ?? {}
      : provider.derivedContent();
    if (collaborationContentEqual(fragmentContent(), next)) return;
    applyingContent = true;
    try {
      provider.transact(
        () => { blocksToYXmlFragment(editor, toBlocks(editor, next), fragment); },
        CONTENT_TO_FRAGMENT,
      );
    } finally {
      applyingContent = false;
    }
  };

  const seedFragment = (content: CollaborationContent): void => {
    if (destroyed || provider.readOnly || fragment.length > 0) return;
    const rootKey = Array.from(provider.doc.share.entries())
      .find(([, value]) => (value as unknown) === fragment)?.[0];
    if (!rootKey) return;
    const seedClientId = hashString(`${noteId}:${rootKey}`) || 1;
    // A local client must never use the deterministic seed author's ID.
    if (provider.doc.clientID === seedClientId) provider.doc.clientID = (seedClientId + 1) >>> 0;
    const seedDoc = new Y.Doc();
    seedDoc.clientID = seedClientId;
    try {
      blocksToYXmlFragment(editor, toBlocks(editor, content), seedDoc.getXmlFragment(rootKey));
      applyingContent = true;
      // Every client may broadcast this identical update; Yjs de-duplicates the
      // shared structs, avoiding independently-authored initial fragments.
      provider.applyUpdate(Y.encodeStateAsUpdate(seedDoc), INITIAL_SEED);
    } finally {
      applyingContent = false;
      seedDoc.destroy();
    }
  };

  const scheduleContentSync = (content: CollaborationContent): void => {
    if (destroyed || projecting || applyingContent || provider.readOnly) return;
    if (collaborationContentEqual(content, fragmentContent())) return;
    if (contentTimer !== null) clearTimeout(contentTimer);
    // A normal remote edit carries fragment then canonical updates. Coalesce
    // them before deciding that this is a legacy/content-only projection.
    contentTimer = setTimeout(() => {
      contentTimer = null;
      if (!destroyed && !collaborationContentEqual(provider.derivedContent(), fragmentContent())) {
        applyContent(provider.derivedContent());
      }
    }, 40);
  };

  const onFragmentUpdate = (_events: Y.YEvent<any>[], transaction: Y.Transaction): void => {
    const origin = transaction.origin;
    if (destroyed || applyingContent || origin === INITIAL_SEED || origin === CONTENT_TO_FRAGMENT) return;
    // Remote fragment edits already represent the author's BlockNote state.
    // Wait for the canonical map update instead of authoring a competing one.
    if (provider.isRemoteOrigin(origin)) return;
    projectFragment();
  };

  fragment.observeDeep(onFragmentUpdate);
  const unsubscribeContent = provider.observe(scheduleContentSync);

  const synchronize = (): void => {
    if (destroyed || provider.readOnly) return;
    const hasCanonical = provider.doc.share.has('content');
    const canonical = provider.derivedContent();
    if (!hasCanonical && fragment.length > 0) {
      projectFragment();
      return;
    }
    if (!hasCanonical || collaborationContentEqual(canonical, fragmentContent())) return;
    if (fragment.length === 0) seedFragment(canonical);
    else applyContent(canonical);
  };

  void provider.ready.then(synchronize);

  return {
    synchronize,
    replaceContent: content => {
      if (destroyed || provider.readOnly) return;
      editor.replaceBlocks(editor.document, toBlocks(editor, content));
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (contentTimer !== null) clearTimeout(contentTimer);
      contentTimer = null;
      unsubscribeContent();
      fragment.unobserveDeep(onFragmentUpdate);
    },
  };
}
