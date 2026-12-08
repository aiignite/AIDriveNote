import type { CanvasDocument, CanvasEdge, CanvasNode, CanvasSide } from '../services/note/canvas';
import { canvasBounds } from './canvasGeometry';

const COLOR_FILLS: Record<string, string> = {
  '1': '#ef4444',
  '2': '#f97316',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#06b6d4',
  '6': '#a855f7',
};

const NODE_TYPE_LABEL: Record<CanvasNode['type'], string> = {
  text: '文本',
  file: '笔记',
  link: '链接',
  group: '分组',
};

export interface CanvasSvgOptions {
  dark?: boolean;
  padding?: number;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function nodeTitle(node: CanvasNode): string {
  if (node.type === 'text') return node.text;
  if (node.type === 'file') return node.file.split('/').pop() || node.file;
  if (node.type === 'link') return node.label || node.url;
  return node.label || '未命名分组';
}

function textWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const char of text) units += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(char) ? 1 : 0.56;
  return units * fontSize;
}

function wrapText(value: string, maxWidth: number, fontSize: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = '';
    for (const char of paragraph) {
      const next = line + char;
      if (line && textWidth(next, fontSize) > maxWidth) {
        lines.push(line);
        line = char;
      } else {
        line = next;
      }
      if (lines.length >= maxLines) return lines;
    }
    lines.push(line);
    if (lines.length >= maxLines) return lines;
  }
  return lines;
}

function sidePoint(node: CanvasNode, side: CanvasSide) {
  switch (side) {
    case 'top': return { x: node.x + node.width / 2, y: node.y };
    case 'right': return { x: node.x + node.width, y: node.y + node.height / 2 };
    case 'bottom': return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left': return { x: node.x, y: node.y + node.height / 2 };
  }
}

function sideVector(side: CanvasSide) {
  switch (side) {
    case 'top': return { x: 0, y: -1 };
    case 'right': return { x: 1, y: 0 };
    case 'bottom': return { x: 0, y: 1 };
    case 'left': return { x: -1, y: 0 };
  }
}

function edgePath(edge: CanvasEdge, nodes: Map<string, CanvasNode>): string {
  const from = nodes.get(edge.fromNode);
  const to = nodes.get(edge.toNode);
  if (!from || !to) return '';
  const fromSide = edge.fromSide ?? 'right';
  const toSide = edge.toSide ?? 'left';
  const start = sidePoint(from, fromSide);
  const end = sidePoint(to, toSide);
  const fromVector = sideVector(fromSide);
  const toVector = sideVector(toSide);
  const bend = Math.max(70, Math.hypot(end.x - start.x, end.y - start.y) * 0.45);
  const control1 = { x: start.x + fromVector.x * bend, y: start.y + fromVector.y * bend };
  const control2 = { x: end.x - toVector.x * bend, y: end.y - toVector.y * bend };
  return `M ${start.x} ${start.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${end.x} ${end.y}`;
}

function renderNode(node: CanvasNode, originX: number, originY: number, dark: boolean): string {
  const color = node.color ? COLOR_FILLS[node.color] : undefined;
  const isGroup = node.type === 'group';
  const fill = isGroup ? color ?? (dark ? '#64748b' : '#94a3b8') : color ?? (dark ? '#1f2937' : '#ffffff');
  const textColor = color ? '#ffffff' : dark ? '#e5e7eb' : '#374151';
  const mutedColor = color ? '#ffffff' : dark ? '#94a3b8' : '#6b7280';
  const parts = [
    `<g transform="translate(${node.x - originX} ${node.y - originY})">`,
    `<rect width="${node.width}" height="${node.height}" rx="${isGroup ? 16 : 12}" fill="${fill}" fill-opacity="${isGroup ? 0.09 : 1}" stroke="${color ?? (dark ? '#4b5563' : '#d1d5db')}" stroke-width="1.25"${isGroup ? ' stroke-dasharray="7 5"' : ''}/>`,
  ];

  if (isGroup) {
    parts.push(`<text x="14" y="25" fill="${dark ? '#cbd5e1' : '#475569'}" font-size="12" font-weight="600">${escapeXml(node.label || '未命名分组')}</text>`);
  } else {
    parts.push(
      `<rect x="11" y="11" width="${node.type === 'file' ? 42 : 36}" height="20" rx="6" fill="${dark ? '#374151' : '#f3f4f6'}" fill-opacity="${color ? 0.9 : 1}"/>`,
      `<text x="19" y="25" fill="${dark ? '#d1d5db' : '#6b7280'}" font-size="10">${NODE_TYPE_LABEL[node.type]}</text>`,
    );
    const title = nodeTitle(node);
    const lines = wrapText(title || '双击就地编辑文本', Math.max(20, node.width - 26), 14, Math.max(1, Math.floor((node.height - 53) / 22)));
    const spans = lines.map((line, index) => `<tspan x="13" y="${58 + index * 22}">${escapeXml(line)}</tspan>`).join('');
    parts.push(`<text fill="${textColor}" font-size="14" font-weight="${node.type === 'text' ? 400 : 600}">${spans}</text>`);
    if (node.type === 'file' && node.subpath) {
      parts.push(`<text x="13" y="${Math.max(80, node.height - 15)}" fill="${mutedColor}" font-size="11">块：${escapeXml(node.subpath)}</text>`);
    }
    if (node.type === 'link' && node.url !== title) {
      parts.push(`<text x="13" y="${Math.max(80, node.height - 15)}" fill="${mutedColor}" font-size="11">${escapeXml(node.url)}</text>`);
    }
  }

  parts.push('</g>');
  return parts.join('');
}

export function canvasToSvg(document: CanvasDocument, options: CanvasSvgOptions = {}): string {
  const bounds = canvasBounds(document.nodes);
  if (!bounds) throw new Error('空白画布无法导出图像');
  const dark = options.dark ?? false;
  const padding = Math.max(0, options.padding ?? 64);
  const width = Math.ceil(bounds.width + padding * 2);
  const height = Math.ceil(bounds.height + padding * 2);
  const originX = bounds.x - padding;
  const originY = bounds.y - padding;
  const nodes = new Map(document.nodes.map(node => [node.id, node]));
  const background = dark ? '#111827' : '#f8fafc';

  const defs = `<defs><marker id="canvas-export-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker><marker id="canvas-export-arrow-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 10 0 L 0 5 L 10 10 z" fill="context-stroke"/></marker></defs>`;
  const edges = document.edges.map(edge => {
    const path = edgePath(edge, nodes);
    if (!path) return '';
    const from = nodes.get(edge.fromNode)!;
    const to = nodes.get(edge.toNode)!;
    const color = edge.color ? COLOR_FILLS[edge.color] ?? (dark ? '#94a3b8' : '#64748b') : (dark ? '#94a3b8' : '#64748b');
    const label = edge.label
      ? `<text x="${(from.x + from.width / 2 + to.x + to.width / 2) / 2 - originX}" y="${(from.y + from.height / 2 + to.y + to.height / 2) / 2 - originY - 8}" text-anchor="middle" font-size="11" fill="${dark ? '#cbd5e1' : '#475569'}" stroke="${background}" stroke-width="4" paint-order="stroke">${escapeXml(edge.label)}</text>`
      : '';
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.8"${edge.toEnd === 'arrow' ? ' marker-end="url(#canvas-export-arrow)"' : ''}${edge.fromEnd === 'arrow' ? ' marker-start="url(#canvas-export-arrow-start)"' : ''}/>${label}`;
  }).join('');
  const groups = document.nodes.filter(node => node.type === 'group').map(node => renderNode(node, originX, originY, dark)).join('');
  const contentNodes = document.nodes.filter(node => node.type !== 'group').map(node => renderNode(node, originX, originY, dark)).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Canvas 导出图像"><rect width="100%" height="100%" fill="${background}"/>${defs}${edges}${groups}${contentNodes}</svg>`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = window.document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  window.document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadCanvasSvg(document: CanvasDocument, filename: string, options: CanvasSvgOptions = {}): void {
  downloadBlob(new Blob([canvasToSvg(document, options)], { type: 'image/svg+xml;charset=utf-8' }), filename);
}

export async function canvasToPngBlob(document: CanvasDocument, options: CanvasSvgOptions & { scale?: number } = {}): Promise<Blob> {
  const svg = canvasToSvg(document, options);
  const width = Number(svg.match(/\bwidth="(\d+)"/)?.[1]);
  const height = Number(svg.match(/\bheight="(\d+)"/)?.[1]);
  if (!width || !height) throw new Error('无法确定导出图像尺寸');
  const requestedScale = Math.max(1, options.scale ?? 2);
  const scale = Math.min(requestedScale, 12000 / Math.max(width, height));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器不支持图像导出');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 图像生成失败')), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadCanvasPng(document: CanvasDocument, filename: string, options: CanvasSvgOptions & { scale?: number } = {}): Promise<void> {
  downloadBlob(await canvasToPngBlob(document, options), filename);
}
