import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentApi, aliasApi, notePropertyApi, qaScopeApi, relatedApi, tagHealthApi } from './smartNotes';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../client', () => ({
  api: mocks,
  buildQuery: (params?: Record<string, unknown>) => {
    const query = new URLSearchParams();
    Object.entries(params ?? {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    });
    const value = query.toString();
    return value ? `?${value}` : '';
  },
}));

describe('smart notes service contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts live recommendations and accepted feedback with chunk metadata', async () => {
    mocks.post.mockResolvedValueOnce({ items: [] });
    await relatedApi.live({ noteId: 'note-1', text: '研究结论', limit: 6 });
    expect(mocks.post).toHaveBeenCalledWith('/related/live', { noteId: 'note-1', text: '研究结论', limit: 6 });

    await relatedApi.feedback({
      suggestionType: 'related',
      targetId: 'chunk-1',
      accepted: true,
      metadata: { noteId: 'note-1', score: 0.8 },
    });
    expect(mocks.post).toHaveBeenLastCalledWith('/related/feedback', {
      suggestionType: 'related',
      targetId: 'chunk-1',
      accepted: true,
      metadata: { noteId: 'note-1', score: 0.8 },
    });
  });

  it('flattens grouped related chunks and preserves ranking score semantics', async () => {
    mocks.post.mockResolvedValueOnce({
      items: [{
        noteId: 'note-1', title: '研究笔记', score: 0.032,
        chunks: [{ chunkId: 'chunk-1', chunkText: '研究结论', score: 0.82 }],
      }],
      scoreKind: 'rrf',
    });
    expect(await relatedApi.live({ text: '研究结论' })).toEqual({
      items: [{
        noteId: 'note-1', title: '研究笔记', snippet: '研究结论', score: 0.032,
        chunkId: 'chunk-1', chunkText: '研究结论', linked: false,
      }],
      scoreKind: 'rrf', degraded: undefined, degradedReason: undefined,
    });
  });

  it('loads both mention directions and links the selected mention', async () => {
    mocks.get.mockResolvedValue({ items: [] });
    await relatedApi.unlinkedMentions('note/1');
    await relatedApi.unlinkedOutgoing('note/1');
    expect(mocks.get).toHaveBeenNthCalledWith(1, '/notes/note%2F1/unlinked-mentions');
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/notes/note%2F1/unlinked-outgoing');

    mocks.post.mockResolvedValue({ success: true });
    await relatedApi.linkMention('target-1', { sourceNoteId: 'source-1', targetTitle: '研究计划' });
    expect(mocks.post).toHaveBeenCalledWith('/notes/target-1/link-mention', {
      sourceNoteId: 'source-1',
      targetTitle: '研究计划',
    });
  });

  it('manages note aliases and loads block backlinks for a specific block', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.put.mockResolvedValue([]);
    await aliasApi.list('note/1');
    await aliasApi.replace('note/1', [{ alias: '项目代号', enabled: true }]);
    await aliasApi.blockBacklinks('note/1', 'block 1');
    expect(mocks.get).toHaveBeenNthCalledWith(1, '/notes/note%2F1/aliases');
    expect(mocks.put).toHaveBeenCalledWith('/notes/note%2F1/aliases', {
      aliases: [{ alias: '项目代号', enabled: true }],
    });
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/notes/note%2F1/block-backlinks?block_id=block+1');
  });

  it('manages tag synonyms by synonym id and exposes deletable backend mappings', async () => {
    mocks.get.mockResolvedValue({
      items: [{ id: 'tag-1', name: '机器学习', count: 3, synonyms: ['ML'], lowFrequency: false }],
      synonyms: [{ id: 'synonym-1', canonicalName: '机器学习', synonymName: 'ML' }],
    });
    expect((await tagHealthApi.list()).items[0].synonyms).toEqual([
      { id: 'synonym-1', canonicalName: '机器学习', synonymName: 'ML', name: 'ML' },
    ]);
    mocks.post.mockResolvedValue({ id: 'synonym-2' });
    mocks.delete.mockResolvedValue({ ok: true });
    await tagHealthApi.addSynonym('机器学习', 'ML');
    await tagHealthApi.deleteSynonym('synonym/1');
    expect(mocks.get).toHaveBeenCalledWith('/tags/health');
    expect(mocks.post).toHaveBeenCalledWith('/tags/synonyms', { name: '机器学习', synonym: 'ML' });
    expect(mocks.delete).toHaveBeenCalledWith('/tags/synonyms/synonym%2F1');
  });

  it('normalizes both notebook list response shapes and sends strict questions', async () => {
    const scope = {
      id: 'scope-1',
      name: '研究',
      description: null,
      scopeJson: { noteIds: ['note-1'] },
    };
    mocks.get.mockResolvedValueOnce([scope]).mockResolvedValueOnce({ items: [scope] });
    expect(await qaScopeApi.list()).toEqual([{ ...scope, scopeJson: { noteIds: ['note-1'], folderIds: [], tagIds: [] } }]);
    expect(await qaScopeApi.list()).toHaveLength(1);

    mocks.post.mockResolvedValue({ answer: '', citations: [], answered: false, reason: '范围无资料' });
    const result = await qaScopeApi.ask('scope-1', '结论是什么？', true, 'model-1');
    expect(mocks.post).toHaveBeenCalledWith('/ai/qa-scopes/scope-1/ask', {
      question: '结论是什么？', strict: true, modelId: 'model-1',
    });
    expect(result).toMatchObject({ answered: false, reason: '范围无资料' });

    await qaScopeApi.diagram('scope-1', '核心主题', 'flowchart');
    expect(mocks.post).toHaveBeenLastCalledWith('/ai/qa-scopes/scope-1/diagram', {
      question: '核心主题', diagramType: 'flowchart', modelId: undefined,
    });
  });

  it('uses the landed Agent CRUD, run, action and trigger paths', async () => {
    mocks.get.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce([]);
    expect(await agentApi.list()).toEqual([]);
    expect(await agentApi.listRuns('agent-1')).toEqual([]);
    expect(mocks.get).toHaveBeenNthCalledWith(1, '/ai/agents');
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/ai/agents/runs?agent_id=agent-1');

    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ id: 'agent-1' });
    await agentApi.create({ name: '整理助手', instructions: '只读整理', writePolicy: 'none' });
    await agentApi.run('agent-1');
    await agentApi.undoAction('action-1');
    await agentApi.confirmAction('run-1', 'action-2', true);
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/ai/agents', { name: '整理助手', instructions: '只读整理', writePolicy: 'none' });
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/ai/agents/agent-1/runs', { input: {} });
    expect(mocks.post).toHaveBeenNthCalledWith(3, '/ai/agents/actions/action-1/revert', {});
    expect(mocks.post).toHaveBeenNthCalledWith(4, '/ai/agents/runs/run-1/actions/action-2/confirm', { confirmed: true });

    await agentApi.update('agent-1', { enabled: false });
    await agentApi.remove('agent-1');
    expect(mocks.patch).toHaveBeenCalledWith('/ai/agents/agent-1', { enabled: false });
    expect(mocks.delete).toHaveBeenCalledWith('/ai/agents/agent-1');

    await agentApi.listActions('run-1');
    await agentApi.createTrigger('agent-1', {
      kind: 'cron', cronExpr: '0 9 * * *', timezone: 'Asia/Shanghai', debounceSeconds: 0, enabled: true,
    });
    await agentApi.updateTrigger('trigger-1', { enabled: false });
    await agentApi.deleteTrigger('trigger-1');
    expect(mocks.get).toHaveBeenLastCalledWith('/ai/agents/runs/run-1/actions');
    expect(mocks.post).toHaveBeenLastCalledWith('/ai/agents/agent-1/triggers', {
      kind: 'cron', cron_expr: '0 9 * * *', tz: 'Asia/Shanghai', debounce_s: 0, enabled: true,
    });
    expect(mocks.patch).toHaveBeenLastCalledWith('/ai/agents/triggers/trigger-1', { enabled: false });
    expect(mocks.delete).toHaveBeenLastCalledWith('/ai/agents/triggers/trigger-1');
  });

  it('reads flat, wrapped and row-array properties and builds encoded query requests', async () => {
    mocks.get.mockResolvedValueOnce({ properties: { status: 'open' } }).mockResolvedValueOnce({ status: 'done' });
    mocks.get.mockResolvedValueOnce([{ key: 'status', value: 'open' }, { key: 'priority', value: 2 }]);
    expect(await notePropertyApi.get('note-1')).toEqual({ status: 'open' });
    expect(await notePropertyApi.get('note-1')).toEqual({ status: 'done' });
    expect(await notePropertyApi.get('note-1')).toEqual({ status: 'open', priority: 2 });

    mocks.get.mockResolvedValueOnce({ items: [{ id: 'note-1', title: '研究', properties: { status: 'open' } }], columns: ['status'], total: 1 });
    expect(await notePropertyApi.query('status:open title:contains:A&B', 'board')).toEqual({
      items: [{ id: 'note-1', noteId: 'note-1', title: '研究', properties: { status: 'open' } }],
      columns: ['status'], total: 1,
    });
    expect(mocks.get).toHaveBeenLastCalledWith('/properties/query?filter=status%3Aopen+title%3Acontains%3AA%26B&view=board');

    mocks.put.mockResolvedValue([]);
    await notePropertyApi.update('note-1', { status: 'done' });
    await notePropertyApi.updateTagSchemas([{ tagName: 'decision', properties: { status: 'text' } }]);
    expect(mocks.put).toHaveBeenNthCalledWith(1, '/notes/note-1/properties', { properties: { status: 'done' } });
    expect(mocks.put).toHaveBeenNthCalledWith(2, '/tag-schemas', { schemas: [{ tagName: 'decision', properties: { status: 'text' } }] });
  });
});
