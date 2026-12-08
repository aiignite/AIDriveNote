import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { bindUser, clearCache, readMemoryList, syncMemoryList } from './noteCache';
import { NoteOrganizeBanner } from '../../components/note/NoteEditorModals';

describe('noteCache instant left-menu memory snapshot', () => {
  it('hydrates 0ms memory snapshot for the active user and isolates across user switches', async () => {
    await clearCache();
    await bindUser('user-a');

    syncMemoryList(
      [
        {
          id: 'n-1',
          noteNo: 'NT2026000001',
          title: '架构笔记',
          noteType: 'markdown',
          previewText: '秒开缓存摘要',
          status: 'Active',
          isPinned: true,
          isDeleted: false,
        },
      ],
      [{ id: 'f-1', name: '工程目录', userId: 'user-a', sortOrder: 0 }],
      [{ id: 't-1', name: '核心', color: '#f97316' }],
      'user-a',
    );

    const hit = readMemoryList('user-a');
    expect(hit).not.toBeNull();
    expect(hit?.items).toHaveLength(1);
    expect(hit?.items[0].title).toBe('架构笔记');
    expect(hit?.folders[0].name).toBe('工程目录');

    // 其他账号读取必须严格隔离返回 null
    expect(readMemoryList('user-b')).toBeNull();

    // 切换账号后自动销毁旧账号内存快照
    await bindUser('user-b');
    expect(readMemoryList('user-a')).toBeNull();
  });
});

describe('NoteOrganizeBanner zero-layout-shift floating pill', () => {
  it('renders as an absolute bottom-right floating pill with per-note and global dismiss actions', () => {
    const html = renderToStaticMarkup(
      React.createElement(NoteOrganizeBanner, {
        isDark: false,
        missing: { title: true, tags: true, description: true },
        onDismiss: vi.fn(),
        onMuteAll: vi.fn(),
        onDeriveTitle: vi.fn(),
        onOpenTags: vi.fn(),
        onOpenDescription: vi.fn(),
      }),
    );

    expect(html).toContain('absolute bottom-3 right-4');
    expect(html).toContain('不再提示');
    expect(html).toContain('提取标题');
  });
});
