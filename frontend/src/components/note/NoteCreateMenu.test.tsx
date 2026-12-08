import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NoteCreateMenu } from './NoteCreateMenu';

type ButtonElement = React.ReactElement<{
  children?: React.ReactNode;
  onClick?: (event: React.MouseEvent) => void;
}>;

function findButton(node: React.ReactNode, label: string): ButtonElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return undefined;
  }
  if (!React.isValidElement<ButtonElement['props']>(node)) return undefined;
  if (node.type === 'button' && renderToStaticMarkup(node).includes(label)) {
    return node as ButtonElement;
  }
  return findButton(node.props.children, label);
}

describe('NoteCreateMenu template reachability', () => {
  it.each([false, true])('opens the template gallery from desktop/mobile menu (mobile=%s)', isMobile => {
    const onClose = vi.fn();
    const onOpenTemplateGallery = vi.fn();
    const menu = NoteCreateMenu({
      isMobile,
      onClose,
      onCreateNote: vi.fn(),
      onOpenDailyNote: vi.fn(),
      onImportDocument: vi.fn(),
      onOpenTemplateGallery,
    });

    const html = renderToStaticMarkup(menu);
    expect(html).toContain('新建笔记');
    expect(html).toContain('从模板创建…');

    const templateButton = findButton(menu, '从模板创建…');
    expect(templateButton).toBeDefined();
    templateButton?.props.onClick?.({} as React.MouseEvent);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenTemplateGallery).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('opens today note from desktop/mobile menu (mobile=%s)', isMobile => {
    const onClose = vi.fn();
    const onOpenDailyNote = vi.fn();
    const menu = NoteCreateMenu({
      isMobile,
      onClose,
      onCreateNote: vi.fn(),
      onOpenDailyNote,
      onImportDocument: vi.fn(),
      onOpenTemplateGallery: vi.fn(),
    });

    expect(renderToStaticMarkup(menu)).toContain('今日笔记');
    findButton(menu, '今日笔记')?.props.onClick?.({} as React.MouseEvent);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenDailyNote).toHaveBeenCalledTimes(1);
  });

  it('keeps ordinary note creation wired to the existing callback', () => {
    const onCreateNote = vi.fn();
    const menu = NoteCreateMenu({
      onClose: vi.fn(),
      onCreateNote,
      onOpenDailyNote: vi.fn(),
      onImportDocument: vi.fn(),
      onOpenTemplateGallery: vi.fn(),
    });

    findButton(menu, 'Markdown')?.props.onClick?.({} as React.MouseEvent);

    expect(onCreateNote).toHaveBeenCalledWith('markdown');
  });
});
