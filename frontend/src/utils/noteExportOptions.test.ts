import { describe, expect, it } from 'vitest';
import { getExportOptions } from './noteExportOptions';

describe('export options cover every note type', () => {
  it('offers document exports for rich_text and markdown', () => {
    for (const type of ['rich_text', 'markdown']) {
      const formats = getExportOptions(type).map(option => option.format);
      expect(formats).toEqual(expect.arrayContaining(['pdf', 'docx', 'html', 'markdown']));
    }
  });

  it('offers image/vector exports for mindmap and flowchart', () => {
    for (const type of ['mindmap', 'flowchart']) {
      const formats = getExportOptions(type).map(option => option.format);
      expect(formats).toEqual(expect.arrayContaining(['png', 'svg', 'pdf']));
    }
    expect(getExportOptions('mindmap').map(option => option.format)).toContain('xmind');
    expect(getExportOptions('flowchart').map(option => option.format)).toContain('xml');
  });

  it('never offers an export for uploaded documents (download-only)', () => {
    expect(getExportOptions('document')).toEqual([]);
  });
});
