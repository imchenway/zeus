import { type ApplicationErrorLanguage, formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { NativeConversationAttachment } from './sessionTypes.js';
import { PENDING_RESOURCE_LONG_TEXT_THRESHOLD } from '../ui/pendingResourcePolicy.js';
import type { ComposerInputHandle } from './MarkdownComposerEditor.js';
import { retainInputFocus } from '../ui/retainInputFocus.js';
import type { PendingResourceCardItem } from '../ui/PendingResourceCards.js';
import { clipboardNeedsResourceRead, dataTransferFiles, usePendingResourcePreviews } from '../ui/usePendingResourcePreviews.js';

/** 输入交互共用，资源由实际拥有草稿的业务保存和授权。 */
interface ComposerResourceBackend<Attachment> {
  describe(attachment: Attachment): PendingResourceCardItem;
  choose(): Promise<Attachment[]>;
  authorizeFiles(files: File[], source: 'paste' | 'drop'): Promise<{ resources: Attachment[]; failedCount: number; failureMessage?: string; text?: string }>;
  readClipboard(): Promise<{ resources: Attachment[]; text: string }>;
  /** 会话把超长粘贴存成附件，备注保留正文以渲染 Markdown。 */
  materializeLongText?(text: string): Promise<Attachment[]>;
  /** 剪贴板只给出文件格式时仍可导入资源，例如从 Finder 菜单粘贴。 */
  readNativeClipboardOnPaste?: boolean;
}

/** 当前输入和待保存附件由调用方持有。 */
interface ComposerInputResourcesOptions<Attachment> {
  /** 附件处理失败跟随当前页面语言。 */
  language: ApplicationErrorLanguage;
  /** 当前草稿用于在附件移除后及时释放本地图片预览。 */
  attachments: Attachment[];
  textareaRef: RefObject<ComposerInputHandle | null>;
  text: string;
  disabled: boolean;
  onTextChange: (text: string) => void;
  onAddAttachments: (attachments: Attachment[]) => void;
  onError: (message: string) => void;
  backend: ComposerResourceBackend<Attachment>;
}

export interface ConversationInputResourceHandlers {
  /** 即时卡片与成功后的本地缩略图只供界面使用，不参与附件授权或发送。 */
  pendingResources: PendingResourceCardItem[];
  processing: boolean;
  dragging: boolean;
  /** 文件选择与粘贴、拖放共用异步生命周期，关闭编辑器后忽略迟到回执。 */
  chooseAttachments(): void;
  handlePaste(event: ClipboardEvent<HTMLTextAreaElement | HTMLDivElement>): void;
  handlePasteShortcut(event: KeyboardEvent<HTMLTextAreaElement | HTMLDivElement>): void;
  handleDragEnter(event: DragEvent<HTMLElement>): void;
  handleDragOver(event: DragEvent<HTMLElement>): void;
  handleDragLeave(event: DragEvent<HTMLElement>): void;
  handleDrop(event: DragEvent<HTMLElement>): void;
}

/** 会话附件继续由原生会话资源代理授权。 */
const conversationResourceBackend: ComposerResourceBackend<NativeConversationAttachment> = {
  readNativeClipboardOnPaste: true,
  describe: (attachment) => ({ id: attachment.localPath ?? attachment.uploadRef, name: attachment.name, kind: attachment.kind ?? 'file' }),
  choose: async () => {
    const bridge = window.zeus?.chooseConversationResources;
    if (!bridge) throw new Error('当前应用版本未提供会话附件选择能力。');
    return bridge();
  },
  authorizeFiles: async (files, source) => {
    const bridge = window.zeus?.authorizeConversationFiles;
    if (!bridge) throw new Error('当前应用版本未提供会话附件导入能力。');
    return bridge(files, source);
  },
  readClipboard: async () => {
    const bridge = window.zeus?.readConversationClipboardResources;
    if (!bridge) throw new Error('当前应用版本未提供原生剪贴板附件读取能力。');
    return bridge();
  },
  materializeLongText: async (text) => {
    const bridge = window.zeus?.materializeConversationResources;
    if (!bridge) throw new Error('当前应用版本未提供长文本转附件能力。');
    return bridge([{ name: 'Pasted text.txt', type: 'text/plain', text, source: 'paste', kind: 'pasted_text' }]);
  },
};

/** 会话入口使用默认的附件权限及长文本处理。 */
export function useConversationInputResources(options: Omit<ComposerInputResourcesOptions<NativeConversationAttachment>, 'backend'>): ConversationInputResourceHandlers {
  return useComposerInputResources({ ...options, backend: conversationResourceBackend });
}

/** 文件选择、粘贴、拖放及即时预览和资源授权实现解耦。 */
export function useComposerInputResources<Attachment>(options: ComposerInputResourcesOptions<Attachment>): ConversationInputResourceHandlers {
  const previews = usePendingResourcePreviews(options.attachments.map(options.backend.describe));
  const [dragDepth, setDragDepth] = useState(0);
  const pasteGeneration = useRef(0);
  const mounted = useRef(true);
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pasteGeneration.current += 1;
    };
  }, []);

  /** 先显示附件，再等待宿主保存；各批次独立清理。 */
  const runResourceOperation = useCallback(
    async (operation: (pending: ReturnType<typeof previews.begin>) => Promise<void>, files: File[] = [], text = '') => {
      if (latest.current.disabled) return;
      /** 保留原输入位置，用户主动转移焦点时不抢回。 */
      const restoreFocus = retainInputFocus(latest.current.textareaRef.current);
      /** 普通文件、图片和长文本立即显示对应卡片。 */
      const pending = previews.begin(files, text);
      try {
        await operation(pending);
      } catch (error) {
        if (pending.current()) latest.current.onError(formatVisibleApplicationError(error, latest.current.language));
      } finally {
        pending.finish();
        restoreFocus();
      }
    },
    [previews.begin],
  );

  const addFiles = useCallback(
    (files: File[], source: 'paste' | 'drop', paste?: { text: string; selection: TextSelection }) => {
      if (files.length === 0 || latest.current.disabled) return;
      void runResourceOperation(async (pending) => {
        const result = await latest.current.backend.authorizeFiles(files, source);
        if (!pending.current()) return;
        if (result.resources.length === 0) throw new Error(result.failureMessage || '附件导入未返回可用资源。');
        pending.complete(result.resources.map(latest.current.backend.describe), result.failedCount);
        latest.current.onAddAttachments(result.resources);
        const text = result.text ?? paste?.text;
        if (paste && text) insertText(latest.current, text, paste.selection);
        if (result.failedCount > 0) {
          latest.current.onError(
            [latest.current.language === 'zh-CN' ? `已添加可读取的附件，另有 ${result.failedCount} 项无法读取。` : `Readable attachments were added; ${result.failedCount} other item(s) could not be read.`, result.failureMessage]
              .filter(Boolean)
              .join('\n'),
          );
        }
      }, files);
    },
    [runResourceOperation],
  );

  /** 选择文件只写入当前草稿，不触碰主输入框或已排队消息。 */
  const chooseAttachments = useCallback(() => {
    void runResourceOperation(async (pending) => {
      /** 选择结果仍归打开菜单时的草稿，不能落入后来切换的提问字段。 */
      const addAttachments = latest.current.onAddAttachments;
      /** 取消选择返回空列表，不视为导入失败。 */
      const attachments = await latest.current.backend.choose();
      if (!pending.current() || attachments.length === 0) return;
      addAttachments(attachments);
    });
  }, [runResourceOperation]);

  const materializeLongText = useCallback(
    (text: string, selection: TextSelection, materialize: (text: string) => Promise<Attachment[]>) => {
      void runResourceOperation(
        async (pending) => {
          try {
            const attachments = await materialize(text);
            if (!pending.current()) return;
            if (attachments.length === 0) throw new Error('长文本附件未能保存。');
            // 保存结果使用受信引用，卡片只显示已有元信息。
            pending.complete(attachments.map(latest.current.backend.describe));
            latest.current.onAddAttachments(attachments);
          } catch (error) {
            if (mounted.current) insertText(latest.current, text, selection);
            throw error;
          }
        },
        [],
        text,
      );
    },
    [runResourceOperation],
  );

  /** 回收系统附件及未被附件消费的文字，旧粘贴回执不能改写当前输入。 */
  const pasteNativeClipboard = useCallback(
    (generation: number, selection: TextSelection, fallbackText = '') => {
      void runResourceOperation(async (pending) => {
        try {
          const result = await latest.current.backend.readClipboard();
          if (!pending.current() || generation !== pasteGeneration.current) return;
          if (result.resources.length > 0) latest.current.onAddAttachments(result.resources);
          const text = result.text || (result.resources.length === 0 ? fallbackText : '');
          if (text) insertText(latest.current, text, selection);
        } catch (error) {
          if (!pending.current() || generation !== pasteGeneration.current) return;
          if (fallbackText) insertText(latest.current, fallbackText, selection);
          throw error;
        }
      });
    },
    [runResourceOperation],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement | HTMLDivElement>) => {
      const generation = ++pasteGeneration.current;
      if (latest.current.disabled) return;
      const files = dataTransferFiles(event.clipboardData);
      const text = safelyReadData(event.clipboardData, 'text/plain');
      if (files.length > 0) {
        event.preventDefault();
        addFiles(files, 'paste', { text, selection: currentSelection(latest.current.textareaRef.current, latest.current.text.length) });
        return;
      }
      const { materializeLongText: materialize, readNativeClipboardOnPaste } = latest.current.backend;
      if (readNativeClipboardOnPaste && clipboardNeedsResourceRead(event.clipboardData, text)) {
        event.preventDefault();
        pasteNativeClipboard(generation, currentSelection(latest.current.textareaRef.current, latest.current.text.length), text);
        return;
      }
      // 粘贴时读取共享门槛，避免打包分块循环加载时把尚未初始化的值复制为常量。
      if (!materialize || text.length < PENDING_RESOURCE_LONG_TEXT_THRESHOLD) return;
      event.preventDefault();
      materializeLongText(text, currentSelection(latest.current.textareaRef.current, latest.current.text.length), materialize);
    },
    [addFiles, materializeLongText, pasteNativeClipboard],
  );

  const handlePasteShortcut = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement | HTMLDivElement>) => {
      if (latest.current.disabled || event.key.toLocaleLowerCase() !== 'v' || (!event.metaKey && !event.ctrlKey) || event.altKey) return;
      const generation = ++pasteGeneration.current;
      const selection = currentSelection(latest.current.textareaRef.current, latest.current.text.length);
      globalThis.setTimeout(() => {
        if (!mounted.current || generation !== pasteGeneration.current || latest.current.disabled) return;
        pasteNativeClipboard(generation, selection);
        // 同一事件轮结束后即可判断浏览器是否处理了 paste，无需固定等待。
      }, 0);
    },
    [pasteNativeClipboard],
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    if (latest.current.disabled || !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDragDepth((current) => current + 1);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (latest.current.disabled || !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDragDepth((current) => Math.max(0, current - 1));
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (latest.current.disabled || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      setDragDepth(0);
      addFiles(dataTransferFiles(event.dataTransfer), 'drop');
    },
    [addFiles],
  );

  return {
    pendingResources: previews.pendingResources,
    processing: previews.processing,
    dragging: dragDepth > 0,
    chooseAttachments,
    handlePaste,
    handlePasteShortcut,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}

interface TextSelection {
  start: number;
  end: number;
}

/** 从普通输入或 Markdown 编辑器读取原文选区，未挂载时追加到末尾。 */
function currentSelection(textarea: ComposerInputHandle | null, fallback = 0): TextSelection {
  return {
    start: textarea?.selectionStart ?? fallback,
    end: textarea?.selectionEnd ?? fallback,
  };
}

/** 按原文选区补回文字，光标更新只作用于原来的编辑器。 */
function insertText<Attachment>(options: ComposerInputResourcesOptions<Attachment>, inserted: string, selection: TextSelection): void {
  const start = Math.min(selection.start, options.text.length);
  const end = Math.min(Math.max(start, selection.end), options.text.length);
  const next = `${options.text.slice(0, start)}${inserted}${options.text.slice(end)}`;
  const textarea = options.textareaRef.current;
  options.onTextChange(next);
  globalThis.requestAnimationFrame(() => {
    if (!textarea?.isConnected || options.textareaRef.current !== textarea || !textarea.contains(document.activeElement)) return;
    const caret = start + inserted.length;
    textarea.setSelectionRange(caret, caret);
  });
}

function hasFiles(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes('Files') || dataTransfer.files.length > 0;
}

function safelyReadData(dataTransfer: DataTransfer, type: string): string {
  try {
    return dataTransfer.getData(type);
  } catch {
    return '';
  }
}
