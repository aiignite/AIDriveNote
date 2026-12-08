import { api, buildQuery } from '../client';

/** 编辑时的片段级语义推荐。 */
export interface RelatedSuggestion {
  noteId: string;
  title: string;
  snippet: string;
  score: number;
  chunkId: string | null;
  chunkText: string | null;
  linked: boolean;
}

export interface LiveRelatedRequest {
  noteId?: string;
  text: string;
  limit?: number;
}

/** 入链：其他笔记提到当前笔记；出链：当前笔记提到其他笔记。 */
export interface UnlinkedMention {
  sourceNoteId: string;
  sourceTitle: string;
  context: string;
  targetTitle: string;
  targetId?: string;
  matchedText?: string;
  score: number;
}

export type SuggestionType = 'related' | 'unlinked_mention' | 'folder' | 'tag' | 'capture';

export interface SuggestionFeedback {
  suggestionType: SuggestionType;
  targetId: string;
  accepted: boolean;
  metadata?: Record<string, unknown>;
}

export interface TagSynonym {
  id: string;
  name?: string;
  synonym?: string;
  canonicalName?: string;
  synonymName?: string;
}

export interface NoteAlias {
  id?: string;
  alias: string;
  enabled: boolean;
}

export interface BlockBacklink {
  id: string;
  sourceId: string;
  sourceTitle: string;
  sourceNoteNo?: string | null;
  sourceBlockId?: string | null;
  sourceBlockText?: string | null;
  targetBlockId?: string | null;
  refType: string;
  linkText?: string | null;
  dangling: boolean;
}

export interface TagHealthItem {
  id: string;
  name: string;
  count: number;
  /** 兼容只返回名称的早期实现与带主键的删除契约。 */
  synonyms: Array<string | TagSynonym>;
  lowFrequency: boolean;
}

export interface QAScopeJson {
  noteIds?: string[];
  folderIds?: string[];
  tagIds?: string[];
}

export interface QAScope {
  id: string;
  name: string;
  description: string | null;
  scopeJson: QAScopeJson;
  createdAt?: string;
  updatedAt?: string;
}

export interface QAScopeWrite {
  name: string;
  description?: string | null;
  scopeJson: QAScopeJson;
}

export interface QACitation {
  noteId: string;
  noteNo?: string | null;
  title: string;
  quote: string;
  chunkId?: string | null;
  headingPath?: string | null;
  source?: string;
  score?: number;
}

export interface QAScopeAnswer {
  answer: string;
  citations: QACitation[];
  answered: boolean;
  reason: string | null;
}

export interface MindMapNode {
  data: { text: string; [key: string]: unknown };
  children?: MindMapNode[];
}

export interface QAScopeDiagramResult {
  diagramType: 'mindmap' | 'flowchart';
  diagram: MindMapNode | { xml: string } | null;
  citations: QACitation[];
  answered: boolean;
  reason: string | null;
}

export type AgentWritePolicy = 'none' | 'reversible_auto' | 'confirm_all';

export interface AgentTriggerInput {
  kind: 'cron' | 'note_created' | 'clip_saved' | string;
  cronExpr?: string | null;
  timezone?: string;
  debounceSeconds?: number;
  enabled?: boolean;
}

export interface AgentTrigger extends AgentTriggerInput {
  id: string;
  agentId: string;
  nextRunAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentDefinition {
  id: string;
  name: string;
  description: string | null;
  instructions: string;
  skillIds: string[];
  toolAllowlist: string[];
  scope: { type: 'all' | 'note' | 'folder' | 'tag'; id?: string | null };
  writePolicy: AgentWritePolicy;
  budget: Record<string, unknown>;
  model: string | null;
  enabled: boolean;
  status: string;
  consecutiveFailures: number;
  triggers?: AgentTrigger[];
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentWrite {
  name: string;
  description?: string | null;
  instructions: string;
  skillIds?: string[];
  toolAllowlist?: string[];
  scope?: AgentDefinition['scope'];
  writePolicy?: AgentWritePolicy;
  budget?: Record<string, unknown>;
  model?: string | null;
  enabled?: boolean;
  triggers?: AgentTriggerInput[];
}

export interface AgentAction {
  id: string;
  runId: string;
  agentId: string;
  seq: number;
  toolName: string;
  arguments: Record<string, unknown>;
  annotations: Record<string, unknown>;
  status: string;
  noteId: string | null;
  noteRevisionId: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  revertedAt: string | null;
  createdAt?: string;
}

export interface AgentRun {
  id: string;
  agentId: string;
  triggerId?: string | null;
  kind: string;
  status: string;
  noteId: string | null;
  source: Record<string, unknown>;
  attempts: number;
  scheduledAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  tokens: number;
  toolCalls: number;
  error: string | null;
  actions?: AgentAction[];
  createdAt?: string;
}

export interface PropertyRow {
  noteId: string;
  title: string;
  noteNo?: string | null;
  properties: Record<string, unknown>;
  folderId?: string | null;
  status?: string;
  tags?: string[];
  updatedAt?: string | null;
}

export interface PropertyQueryResult {
  items: PropertyRow[];
  columns?: string[];
  total?: number;
  groups?: Array<{ key: string; items: PropertyRow[] }>;
}

export interface TagSchema {
  name?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

type ItemsResponse<T> = T[] | { items: T[] };

function itemsOf<T>(response: ItemsResponse<T> | null | undefined): T[] {
  if (Array.isArray(response)) return response;
  return response?.items ?? [];
}

interface RelatedChunk {
  chunkId: string;
  chunkText: string;
  headingPath?: string | null;
  score: number;
}

interface RelatedGroup {
  noteId: string;
  title: string;
  score: number;
  snippet?: string;
  chunkId?: string | null;
  chunkText?: string | null;
  linked?: boolean;
  chunks?: RelatedChunk[];
}

interface LiveRelatedResponse {
  items: RelatedGroup[];
  scoreKind?: 'rrf' | 'similarity' | null;
  degraded?: boolean;
  degradedReason?: string | null;
}

function normalizeRelated(response: LiveRelatedResponse): { items: RelatedSuggestion[]; scoreKind?: LiveRelatedResponse['scoreKind']; degraded?: boolean; degradedReason?: string | null } {
  return {
    items: (response.items ?? []).map(item => {
      const chunk = item.chunks?.[0];
      return {
        noteId: item.noteId,
        title: item.title,
        snippet: item.snippet ?? chunk?.chunkText ?? '',
        score: item.score,
        chunkId: item.chunkId ?? chunk?.chunkId ?? null,
        chunkText: item.chunkText ?? chunk?.chunkText ?? null,
        linked: item.linked ?? false,
      };
    }),
    scoreKind: response.scoreKind,
    degraded: response.degraded,
    degradedReason: response.degradedReason,
  };
}

function normalizeMention(item: Partial<UnlinkedMention> & { sourceId?: string; matchedText?: string }): UnlinkedMention {
  return {
    sourceNoteId: item.sourceNoteId ?? item.sourceId ?? '',
    sourceTitle: item.sourceTitle ?? '',
    context: item.context ?? '',
    targetTitle: item.targetTitle ?? item.matchedText ?? '未命名目标',
    targetId: item.targetId,
    matchedText: item.matchedText,
    score: item.score ?? 0,
  };
}

function propertiesFromResponse(response: unknown): Record<string, unknown> {
  if (Array.isArray(response)) {
    return Object.fromEntries(response.flatMap(row => {
      if (!row || typeof row !== 'object') return [];
      const entry = row as { key?: unknown; value?: unknown };
      return typeof entry.key === 'string' ? [[entry.key, entry.value]] : [];
    }));
  }
  if (response && typeof response === 'object') {
    const nested = (response as { properties?: unknown }).properties;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return nested as Record<string, unknown>;
    }
    return response as Record<string, unknown>;
  }
  return {};
}

/** 后端笔记本列表目前直接返回数组；保留 items 包装兼容并行契约。 */
function scopesOf(response: ItemsResponse<QAScope> | null | undefined): QAScope[] {
  return itemsOf(response).map(scope => ({
    ...scope,
    scopeJson: {
      noteIds: scope.scopeJson?.noteIds ?? [],
      folderIds: scope.scopeJson?.folderIds ?? [],
      tagIds: scope.scopeJson?.tagIds ?? [],
    },
  }));
}

export const relatedApi = {
  live: async (data: LiveRelatedRequest) => normalizeRelated(
    await api.post<LiveRelatedResponse>('/related/live', data),
  ),

  unlinkedMentions: async (noteId: string) => {
    const result = await api.get<{ items: Array<Partial<UnlinkedMention> & { sourceId?: string; matchedText?: string }> }>(
      `/notes/${encodeURIComponent(noteId)}/unlinked-mentions`,
    );
    return { items: (result.items ?? []).map(normalizeMention) };
  },

  unlinkedOutgoing: async (noteId: string) => {
    const result = await api.get<{ items: Array<Partial<UnlinkedMention> & { sourceId?: string; matchedText?: string }> }>(
      `/notes/${encodeURIComponent(noteId)}/unlinked-outgoing`,
    );
    return { items: (result.items ?? []).map(normalizeMention) };
  },

  linkMention: (noteId: string, data: { sourceNoteId: string; targetTitle: string; matchedText?: string }) =>
    api.post<{ success?: boolean; linked?: boolean }>(
      `/notes/${encodeURIComponent(noteId)}/link-mention`,
      data,
    ),

  feedback: (data: SuggestionFeedback) =>
    api.post<{ ok?: boolean }>('/related/feedback', data),
};

interface TagHealthResponse {
  items: TagHealthItem[];
  /** 后端额外返回可删除映射；附加到标准标签后即可显示删除按钮。 */
  synonyms?: TagSynonym[];
}

function normalizeTagHealth(response: TagHealthResponse): TagHealthResponse {
  const mappings = response.synonyms ?? [];
  return {
    ...response,
    items: (response.items ?? []).map(tag => ({
      ...tag,
      synonyms: tag.synonyms.map(synonym => {
        if (typeof synonym !== 'string') return synonym;
        const mapping = mappings.find(item => (
          item.canonicalName?.toLowerCase() === tag.name.toLowerCase()
          && (item.synonymName ?? item.name ?? item.synonym)?.toLowerCase() === synonym.toLowerCase()
        ));
        return mapping ? { ...mapping, name: synonym } : synonym;
      }),
    })),
  };
}

export const tagHealthApi = {
  list: async () => normalizeTagHealth(await api.get<TagHealthResponse>('/tags/health')),
  addSynonym: (name: string, synonym: string) =>
    api.post<TagHealthItem>('/tags/synonyms', { name, synonym }),
  deleteSynonym: (id: string) =>
    api.delete<{ ok?: boolean }>(`/tags/synonyms/${encodeURIComponent(id)}`),
};

export const aliasApi = {
  list: (noteId: string) =>
    api.get<NoteAlias[]>(`/notes/${encodeURIComponent(noteId)}/aliases`),
  replace: (noteId: string, aliases: NoteAlias[]) =>
    api.put<NoteAlias[]>(`/notes/${encodeURIComponent(noteId)}/aliases`, { aliases }),
  blockBacklinks: (noteId: string, blockId?: string) =>
    api.get<BlockBacklink[]>(
      `/notes/${encodeURIComponent(noteId)}/block-backlinks${buildQuery({ block_id: blockId })}`,
    ),
};

export const qaScopeApi = {
  list: async () => scopesOf(await api.get<ItemsResponse<QAScope>>('/ai/qa-scopes')),
  get: async (id: string) => {
    const scope = await api.get<QAScope>(`/ai/qa-scopes/${encodeURIComponent(id)}`);
    return scopesOf([scope])[0];
  },
  create: async (data: QAScopeWrite) => {
    const scope = await api.post<QAScope>('/ai/qa-scopes', data);
    return scopesOf([scope])[0];
  },
  update: async (id: string, data: Partial<QAScopeWrite>) => {
    const scope = await api.patch<QAScope>(`/ai/qa-scopes/${encodeURIComponent(id)}`, data);
    return scopesOf([scope])[0];
  },
  remove: (id: string) => api.delete<void>(`/ai/qa-scopes/${encodeURIComponent(id)}`),
  ask: (id: string, question: string, strict: boolean, modelId?: string) =>
    api.post<QAScopeAnswer>(`/ai/qa-scopes/${encodeURIComponent(id)}/ask`, {
      question,
      strict,
      modelId: modelId || undefined,
    }),
  diagram: (id: string, question: string, diagramType: 'mindmap' | 'flowchart', modelId?: string) =>
    api.post<QAScopeDiagramResult>(`/ai/qa-scopes/${encodeURIComponent(id)}/diagram`, {
      question,
      diagramType,
      modelId: modelId || undefined,
    }),
};

/** Agent 路由已落地：运行、动作撤销和触发器使用后端实际 REST 路径。 */
function triggerPayload(input: AgentTriggerInput) {
  return {
    kind: input.kind,
    cron_expr: input.cronExpr ?? null,
    tz: input.timezone ?? 'Asia/Shanghai',
    debounce_s: input.debounceSeconds ?? 0,
    enabled: input.enabled ?? true,
  };
}

export const agentApi = {
  list: async () => itemsOf(await api.get<ItemsResponse<AgentDefinition>>('/ai/agents')),
  get: async (id: string) => {
    const agent = await api.get<AgentDefinition>(`/ai/agents/${encodeURIComponent(id)}`);
    return { ...agent, triggers: await agentApi.listTriggers(id) };
  },
  create: async (data: AgentWrite) => {
    const { triggers, ...payload } = data;
    const agent = await api.post<AgentDefinition>('/ai/agents', payload);
    if (triggers !== undefined) await agentApi.replaceTriggers(agent.id, triggers);
    return { ...agent, triggers: await agentApi.listTriggers(agent.id) };
  },
  update: async (id: string, data: Partial<AgentWrite>) => {
    const { triggers, ...payload } = data;
    const agent = await api.patch<AgentDefinition>(`/ai/agents/${encodeURIComponent(id)}`, payload);
    if (triggers !== undefined) await agentApi.replaceTriggers(id, triggers);
    return { ...agent, triggers: await agentApi.listTriggers(id) };
  },
  remove: (id: string) => api.delete<void>(`/ai/agents/${encodeURIComponent(id)}`),
  run: (id: string) => api.post<AgentRun>(`/ai/agents/${encodeURIComponent(id)}/runs`, { input: {} }),
  listRuns: async (agentId?: string) => itemsOf(await api.get<ItemsResponse<AgentRun>>(
    `/ai/agents/runs${buildQuery({ agent_id: agentId })}`,
  )),
  listActions: (runId: string) => api.get<AgentAction[]>(`/ai/agents/runs/${encodeURIComponent(runId)}/actions`),
  undoAction: (id: string) =>
    api.post<AgentAction>(`/ai/agents/actions/${encodeURIComponent(id)}/revert`, {}),
  confirmAction: (runId: string, actionId: string, confirmed: boolean) =>
    api.post<AgentAction>(
      `/ai/agents/runs/${encodeURIComponent(runId)}/actions/${encodeURIComponent(actionId)}/confirm`,
      { confirmed },
    ),
  revertRun: (runId: string) =>
    api.post<AgentAction[]>(`/ai/agents/runs/${encodeURIComponent(runId)}/revert`, {}),
  listTriggers: (agentId: string) => api.get<AgentTrigger[]>(`/ai/agents/${encodeURIComponent(agentId)}/triggers`),
  createTrigger: (agentId: string, input: AgentTriggerInput) =>
    api.post<AgentTrigger>(`/ai/agents/${encodeURIComponent(agentId)}/triggers`, triggerPayload(input)),
  updateTrigger: (triggerId: string, input: Partial<AgentTriggerInput>) =>
    api.patch<AgentTrigger>(`/ai/agents/triggers/${encodeURIComponent(triggerId)}`, {
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.cronExpr !== undefined ? { cron_expr: input.cronExpr } : {}),
      ...(input.timezone !== undefined ? { tz: input.timezone } : {}),
      ...(input.debounceSeconds !== undefined ? { debounce_s: input.debounceSeconds } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    }),
  deleteTrigger: (triggerId: string) => api.delete<void>(`/ai/agents/triggers/${encodeURIComponent(triggerId)}`),
  replaceTriggers: async (agentId: string, triggers: AgentTriggerInput[]) => {
    const existing = await agentApi.listTriggers(agentId);
    for (let index = 0; index < Math.max(existing.length, triggers.length); index += 1) {
      const current = existing[index];
      const next = triggers[index];
      if (current && next) await agentApi.updateTrigger(current.id, next);
      else if (current) await agentApi.deleteTrigger(current.id);
      else if (next) await agentApi.createTrigger(agentId, next);
    }
  },
};

type RawPropertyRow = Omit<PropertyRow, 'noteId'> & { id?: string; noteId?: string };

function normalizePropertyRow(row: RawPropertyRow): PropertyRow {
  return { ...row, noteId: row.noteId ?? row.id ?? '' };
}

export const notePropertyApi = {
  get: async (noteId: string): Promise<Record<string, unknown>> => propertiesFromResponse(
    await api.get<unknown>(`/notes/${encodeURIComponent(noteId)}/properties`),
  ),
  update: async (noteId: string, properties: Record<string, unknown>) => {
    const response = await api.put<unknown>(`/notes/${encodeURIComponent(noteId)}/properties`, { properties });
    return propertiesFromResponse(response);
  },
  query: async (filter: string, view: 'table' | 'board') => {
    const response = await api.get<ItemsResponse<RawPropertyRow> & {
      columns?: string[]; total?: number;
      groups?: Array<{ key: string; items: RawPropertyRow[] }>;
    }>(
      `/properties/query${buildQuery({ filter, view })}`,
    );
    const items = itemsOf(response).map(normalizePropertyRow);
    return {
      items,
      columns: Array.isArray(response) ? undefined : response.columns,
      total: Array.isArray(response) ? response.length : response.total ?? items.length,
      groups: Array.isArray(response) ? undefined : response.groups?.map(group => ({
        key: group.key,
        items: group.items.map(normalizePropertyRow),
      })),
    };
  },
  getTagSchemas: async () => itemsOf(await api.get<ItemsResponse<TagSchema>>('/tag-schemas')),
  updateTagSchemas: (schemas: TagSchema[]) => api.put<TagSchema[]>('/tag-schemas', { schemas }),
};

export const smartNotesApi = {
  related: relatedApi,
  alias: aliasApi,
  tagHealth: tagHealthApi,
  qaScopes: qaScopeApi,
  agents: agentApi,
  properties: notePropertyApi,
};
