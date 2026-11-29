import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { ConversationCodeCommentPosition } from '@zeus/shared';
import { MotionPresence } from '../ui/MotionPresence.js';
import { SelectionCommentEditor, selectionCommentEditorPoint, type SelectionOverlayBounds } from './SelectionCommentEditor.js';
import { SelectionToolbar } from './SelectionQuestionActions.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

/** 将编辑器选区转换为所属文件的真实位置。 */
export type ResolveCodeSelection = (view: EditorView, from: number, to: number) => ConversationCodeCommentPosition | null;

/** 浮层附着于生成选区时的编辑器文档，以免文件切换后引用过期内容。 */
interface CodeSelectionCandidate {
  position: ConversationCodeCommentPosition;
  document: Text;
  endOffset: number;
  /** 松手坐标使用 CSS 像素。 */
  pointer: { left: number; top: number };
}

/** 源码和 Diff 共用 CodeMirror 选区、浮层定位与关闭行为。 */
export function useCodeSelection(view: EditorView | null, enabled: boolean, resolve: ResolveCodeSelection) {
  /** 映射始终使用最新行数据，评论更新时无需重绑选区监听。 */
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;
  /** 当前尚待选择操作的片段。 */
  const [selected, setSelected] = useState<CodeSelectionCandidate | null>(null);
  /** 滚动和分栏变化只重算浮层坐标。 */
  const [layoutRevision, setLayoutRevision] = useState(0);
  /** 工具条进入浏览器顶层后，以真实尺寸夹紧至代码区域。 */
  const toolbarRef = useRef<HTMLDivElement>(null);
  /** 文档更新后，上一份选区立即失效。 */
  const candidate = view && selected?.document === view.state.doc ? selected : null;

  useEffect(() => {
    if (!view) return;
    /** 源码评论标记和两种浮层使用同一份布局通知。 */
    const updateLayout = () => setLayoutRevision((revision) => revision + 1);
    const window = view.dom.ownerDocument.defaultView;
    const observer = new ResizeObserver(updateLayout);
    observer.observe(view.dom);
    view.scrollDOM.addEventListener('scroll', updateLayout, { passive: true });
    window?.addEventListener('resize', updateLayout);
    return () => {
      observer.disconnect();
      view.scrollDOM.removeEventListener('scroll', updateLayout);
      window?.removeEventListener('resize', updateLayout);
    };
  }, [view]);

  useEffect(() => {
    if (!view || !enabled) return;
    /** 只响应从当前编辑器正文开始的拖选。 */
    let selecting = false;
    /** 松手后等待 CodeMirror 写入最终范围。 */
    let frame = 0;
    const document = view.dom.ownerDocument;
    const onPointerDown = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      selecting = false;
      if ((event.target as Element | null)?.closest?.('.session-selection-toolbar, .session-response-annotation-marker, .session-response-annotation-editor')) return;
      selecting = view.contentDOM.contains(event.target as Node);
      setSelected(null);
    };
    /** 校验选区大小，定位失败时隐藏工具条。 */
    const readSelection = (pointer?: CodeSelectionCandidate['pointer']) => {
      const selection = view.state.selection.main;
      const offset = pointer ?? view.coordsAtPos(selection.head, -1);
      const position = !selection.empty && selection.to - selection.from <= 20_000 ? resolveRef.current(view, selection.from, selection.to) : null;
      setSelected(position && offset ? { position, document: view.state.doc, endOffset: selection.to, pointer: { left: offset.left, top: offset.top } } : null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!selecting) return;
      selecting = false;
      frame = requestAnimationFrame(() => readSelection({ left: event.clientX, top: event.clientY }));
    };
    /** 键盘划选以光标位置显示同一工具条。 */
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || view.state.selection.main.empty) setSelected(null);
      else if (event.shiftKey) readSelection();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    view.contentDOM.addEventListener('keyup', onKeyUp);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      view.contentDOM.removeEventListener('keyup', onKeyUp);
    };
  }, [view, enabled]);

  /** 工具条挂载后重新测量实际宽高。 */
  const [toolbarDimensions, setToolbarDimensions] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!candidate || !toolbar) return;
    if (!toolbar.matches(':popover-open')) toolbar.showPopover();
    setToolbarDimensions({ width: toolbar.offsetWidth, height: toolbar.offsetHeight });
  }, [candidate, enabled]);

  return { candidate: enabled ? candidate : null, setSelected, toolbarRef, layoutRevision, point: candidate ? selectionToolbarPoint(candidate.pointer, codeSelectionBounds(view), toolbarDimensions) : null };
}

/** 代码选区的坐标同时受编辑器和窗口可见区域限制。 */
export function codeSelectionBounds(view: EditorView | null): SelectionOverlayBounds {
  if (!view) return { left: 0, right: 0, top: 0, bottom: 0 };
  const rect = view.dom.getBoundingClientRect();
  const window = view.dom.ownerDocument.defaultView;
  return { left: Math.max(0, rect.left), right: Math.min(window?.innerWidth ?? rect.right, rect.right), top: Math.max(0, rect.top), bottom: Math.min(window?.innerHeight ?? rect.bottom, rect.bottom) };
}

/** 代码浮层保留应用主题并脱离编辑器裁剪区域。 */
export function codeSelectionPortalRoot(view: EditorView | null): HTMLElement {
  return view?.dom.closest<HTMLElement>('[aria-modal="true"]') ?? view?.dom.closest<HTMLElement>('.macos-ai-app.zeus-shell') ?? view?.dom.ownerDocument.body ?? document.body;
}

/** 工具条贴近松手点，上方空间不足时显示在下方。 */
function selectionToolbarPoint(pointer: CodeSelectionCandidate['pointer'], bounds: SelectionOverlayBounds, size: { width: number; height: number }): { left: number; top: number; placement: 'above' | 'below' } {
  /** 浮层与选区间隔使用 CSS 像素。 */
  const gap = 6;
  const top = Math.max(bounds.top, Math.min(pointer.top, bounds.bottom));
  const placement = top - bounds.top >= size.height + gap ? 'above' : 'below';
  return {
    left: Math.max(bounds.left, Math.min(pointer.left + gap, bounds.right - size.width)),
    top: placement === 'above' ? top - gap : Math.min(top + gap, bounds.bottom - size.height),
    placement,
  };
}

/** 差异选区使用现有评论编辑器，并交给会话已有的代码草稿流程。 */
export function DiffSelectionActions(props: {
  /** 当前实际呈现差异的 CodeMirror 编辑器。 */
  view: EditorView;
  /** 选择结束后将可视差异行映射为原文件范围。 */
  resolve: ResolveCodeSelection;
  /** 操作语言跟随审查工作区。 */
  language: SessionUiLanguage;
  /** 保存评论和选中的文件原文。 */
  onSave?: (position: ConversationCodeCommentPosition, body: string) => void;
  /** 使用会话已有的侧栏提问与直接解释。 */
  onAsk?: (position: ConversationCodeCommentPosition, sendImmediately: boolean) => void;
}) {
  const { candidate, setSelected, toolbarRef, point, layoutRevision } = useCodeSelection(props.view, Boolean(props.onSave || props.onAsk), props.resolve);
  /** 打开评论框后保留原选区，直到确认或取消。 */
  const [editing, setEditing] = useState<CodeSelectionCandidate | null>(null);
  /** 编辑框宽高随真实内容调整。 */
  const [editorHeight, setEditorHeight] = useState(0);
  /** 编辑框进入顶层后才能聚焦输入框。 */
  const editorRef = useRef<HTMLDivElement>(null);
  /** 文档切换时不再显示先前文件的草稿浮层。 */
  const draft = editing?.document === props.view.state.doc ? editing : null;
  /** 评论编辑框跟随选区末端并避让代码区边界。 */
  const anchor = draft ? props.view.coordsAtPos(draft.endOffset, -1) : null;
  const bounds = codeSelectionBounds(props.view);
  const editorPoint = anchor && anchor.bottom <= bounds.bottom && anchor.top >= bounds.top ? selectionCommentEditorPoint(anchor, props.view.dom.ownerDocument.defaultView, bounds, editorHeight) : null;
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor || !draft) return;
    if (!editor.matches(':popover-open')) {
      editor.showPopover();
      editor.querySelector('textarea')?.focus({ preventScroll: true });
    }
    /** 多行输入时按实际高度重新判断浮层的放置方向。 */
    const updateHeight = () => setEditorHeight(editor.offsetHeight);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [draft, layoutRevision]);
  return createPortal(
    <>
      <MotionPresence>
        {candidate && point ? (
          <SelectionToolbar
            toolbarRef={toolbarRef}
            point={point}
            language={props.language}
            onComment={
              props.onSave
                ? () => {
                    setEditing(candidate);
                    setSelected(null);
                  }
                : undefined
            }
            onAsk={
              props.onAsk
                ? (sendImmediately) => {
                    setSelected(null);
                    props.onAsk?.(candidate.position, sendImmediately);
                  }
                : undefined
            }
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {draft && editorPoint ? (
          <SelectionCommentEditor
            editorRef={editorRef}
            id={`${draft.position.side}:${draft.endOffset}`}
            point={editorPoint}
            language={props.language}
            label={props.language === 'zh-CN' ? '文件评论' : 'File comment'}
            onClose={() => setEditing(null)}
            onUpdate={(_id, body) => props.onSave?.(draft.position, body.trim())}
          />
        ) : null}
      </MotionPresence>
    </>,
    codeSelectionPortalRoot(props.view),
  );
}
