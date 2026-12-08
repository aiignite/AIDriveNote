import type { Note, NoteCreate } from '../../services/note/note';

export interface AIReplyNoteSource {
  assistantName: string;
  conversationId?: string;
  sourceNote?: { id: string; name?: string };
}

interface AIReplyNoteHandlerOptions {
  createNote: (data: NoteCreate) => Promise<Note>;
  openNote: (note: Note) => void;
  onSavingChange: (index: number | null) => void;
  onSaved: (index: number) => void;
  onError: () => void;
}

/** 将普通回复整理为独立 Markdown 笔记，不修改来源笔记。 */
export function buildAIReplyNote(
  question: string,
  answer: string,
  source: AIReplyNoteSource,
): NoteCreate {
  const normalizedQuestion = question.trim() || '（本条回复无对应文字问题）';
  const normalizedAnswer = answer.trim();
  const titleQuestion = normalizedQuestion.replace(/\s+/g, ' ').slice(0, 40);
  const sourceLines = [
    `- AI 助手：${source.assistantName}`,
    source.sourceNote?.name || source.sourceNote?.id
      ? `- 来源笔记：[${source.sourceNote.name || '未命名笔记'}](/note/${source.sourceNote.id})`
      : '- 来源笔记：无（来自 AI 对话）',
    source.conversationId ? `- 对话 ID：${source.conversationId}` : '- 对话 ID：尚未生成',
  ];

  return {
    title: `AI 回复：${titleQuestion}`,
    noteType: 'markdown',
    content: {
      text: [
        '## 来源',
        '',
        ...sourceLines,
        '',
        '## 问题',
        '',
        normalizedQuestion,
        '',
        '## 回答',
        '',
        normalizedAnswer,
      ].join('\n'),
    },
  };
}

/**
 * 创建带同步防重锁的保存器：失败可重试，同一回复成功后不可重复创建。
 * 每次调用都接收当前的来源信息；切换会话时 reset，避免消息下标复用。
 */
export function createAIReplyNoteHandler(options: AIReplyNoteHandlerOptions) {
  let savingIndex: number | null = null;
  let generation = 0;
  const savedIndexes = new Set<number>();

  const save = async (
    index: number,
    question: string,
    answer: string,
    source: AIReplyNoteSource,
  ): Promise<void> => {
    if (!answer.trim() || savingIndex !== null || savedIndexes.has(index)) return;

    const requestGeneration = generation;
    savingIndex = index;
    options.onSavingChange(index);
    try {
      const note = await options.createNote(buildAIReplyNote(question, answer, source));
      if (requestGeneration !== generation) return;
      savedIndexes.add(index);
      options.onSaved(index);
      options.openNote(note);
    } catch {
      if (requestGeneration === generation) options.onError();
    } finally {
      if (requestGeneration === generation) {
        savingIndex = null;
        options.onSavingChange(null);
      }
    }
  };

  return {
    save,
    reset: () => {
      generation += 1;
      savingIndex = null;
      savedIndexes.clear();
      options.onSavingChange(null);
    },
  };
}
