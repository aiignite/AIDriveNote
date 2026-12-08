import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NoteTemplate } from '../../services/note';
import { TemplateCard } from './NoteTemplateGallery';

const template: NoteTemplate = {
  id: 'meeting-template',
  name: '会议纪要',
  noteType: 'markdown',
  description: '沉淀会议结论，并明确行动项、负责人和期限。',
  content: { text: '# 会议纪要' },
  isBuiltin: true,
  sortOrder: 10,
};

describe('NoteTemplateGallery selection', () => {
  it('renders a keyboard-reachable built-in template card', () => {
    const html = renderToStaticMarkup(
      <TemplateCard
        template={template}
        isDark={false}
        onSelect={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(html).toContain('会议纪要');
    expect(html).toContain('内置');
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="使用模板：会议纪要"');
  });

  it('passes the selected template to the existing create-from handler', () => {
    const onSelect = vi.fn();
    const card = TemplateCard({
      template,
      isDark: false,
      onSelect,
      onEdit: vi.fn(),
      onDelete: vi.fn(),
    }) as React.ReactElement<{ onClick: () => void }>;

    card.props.onClick();

    expect(onSelect).toHaveBeenCalledWith(template);
  });
});
