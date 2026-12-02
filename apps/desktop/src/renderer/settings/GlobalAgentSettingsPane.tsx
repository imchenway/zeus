import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { CheckIcon as Check } from '@phosphor-icons/react/dist/csr/Check';
import { ColumnsIcon as Columns } from '@phosphor-icons/react/dist/csr/Columns';
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { EyeIcon as Eye } from '@phosphor-icons/react/dist/csr/Eye';
import { FileCodeIcon as FileCode } from '@phosphor-icons/react/dist/csr/FileCode';
import type { GlobalAgentSettingsSnapshot } from '@zeus/shared';
import type { SettingsApiClient } from '../features/settings/settingsApiClient.js';
import { CodeEditor } from '../code/CodeEditor.js';
import { FileTypeIcon } from '../code/FileTypeIcon.js';
import { FileFindButton, fileFindShortcut, openFileFindIn } from '../code/fileFind.js';
import { Button } from '../ui/Button.js';
import { VisibleApplicationError, reportApplicationError } from '../ui/ApplicationErrorDialog.js';
import { copyText } from '../ui/clipboard.js';

/** 仅在切换到预览或分栏时加载 Markdown 渲染，不增加首屏成本。 */
const Markdown = lazy(() => import('../session/ConversationMarkdown.js').then((module) => ({ default: module.ConversationMarkdown })));

/** 规则文档展示模式，默认直接进入可编辑源码。 */
type RulesViewMode = 'source' | 'preview' | 'split';

/** 与项目源码页共用图标语义，名称用于悬停提示和无障碍标签。 */
const rulesViewModes = [
  { id: 'source', zh: '源码', en: 'Source', icon: FileCode },
  { id: 'preview', zh: '预览', en: 'Preview', icon: Eye },
  { id: 'split', zh: '分栏', en: 'Split view', icon: Columns },
] as const;

/** 工作区离开确认调用当前编辑器的保存或放弃。 */
export interface GlobalAgentSettingsHandle {
  /** 只有保存成功才允许离开。 */
  save(): Promise<boolean>;
  /** 放弃草稿，不写入磁盘。 */
  discard(): void;
}

/** 全局规则复用代码编辑器与文档预览，正文仅在点击保存时提交。 */
export function GlobalAgentSettingsPane(props: {
  /** 工作区离开确认持有的编辑器句柄。 */
  ref?: Ref<GlobalAgentSettingsHandle>;
  /** 当前界面语言。 */
  language: 'zh-CN' | 'en-US';
  /** 当前窗口连接的本地设置服务。 */
  client: SettingsApiClient | null;
  /** 将未保存状态汇总到窗口关闭保护。 */
  onDirtyChange(dirty: boolean): void;
  /** 重新读取也使用工作区保存、放弃、取消流程。 */
  onRequestLeave(leave: () => void): void;
}) {
  /** 当前界面文案语言。 */
  const zh = props.language === 'zh-CN';
  /** 最近一次成功读取或保存的磁盘基线。 */
  const [snapshot, setSnapshot] = useState<GlobalAgentSettingsSnapshot | null>(null);
  /** 未确认写入的正文。 */
  const [draft, setDraft] = useState('');
  /** 读写期间禁用重复动作。 */
  const [busy, setBusy] = useState<'loading' | 'saving' | null>('loading');
  /** 失败保留草稿，并在页面显示可操作的原因。 */
  const [error, setError] = useState<string | null>(null);
  /** 区分首次加载与手动保存成功。 */
  const [saved, setSaved] = useState(false);
  /** 源码、预览和分栏切换不销毁编辑器状态。 */
  const [viewMode, setViewMode] = useState<RulesViewMode>('source');
  /** 从纯预览态触发查找时通知编辑器打开查找条。 */
  const [searchRequest, setSearchRequest] = useState(0);
  /** 复制路径后的短暂勾选反馈。 */
  const [copiedPath, setCopiedPath] = useState(false);
  /** 失效读取不能覆盖新窗口连接或卸载后的状态。 */
  const generation = useRef(0);
  /** 同一保存意图可由快捷键和离开确认共同等待。 */
  const saving = useRef<Promise<boolean> | null>(null);
  /** 路径复制提示定时复位。 */
  const copyTimer = useRef<number | null>(null);
  /** 查找范围是当前打开的规则文件。 */
  const rules = useRef<HTMLElement>(null);
  /** 预览页内锚点跳转的容器边界。 */
  const previewRoot = useRef<HTMLDivElement>(null);
  /** 空白缺失文件只有手动保存才创建，不因查看就算修改。 */
  const dirty = snapshot !== null && draft !== snapshot.content;
  /** 分栏实时输入时延迟刷新预览，避免阻塞敲字。 */
  const deferredDraft = useDeferredValue(draft);

  /** 读取成功才替换草稿，失败保留现场供重试。 */
  const load = useCallback(async () => {
    if (saving.current) return;
    /** 本次读取的归属序号。 */
    const current = ++generation.current;
    setBusy('loading');
    setError(null);
    try {
      if (!props.client) throw new Error('本地设置服务暂不可用。');
      /** 读取接口不创建文件。 */
      const next = await props.client.loadGlobalAgentSettings();
      if (current !== generation.current) return;
      setSnapshot(next);
      setDraft(next.content);
      setSaved(false);
    } catch (cause) {
      if (current === generation.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (current === generation.current) setBusy(null);
    }
  }, [props.client]);

  useEffect(() => {
    void load();
    return () => {
      generation.current += 1;
    };
  }, [load]);
  useEffect(() => {
    props.onDirtyChange(dirty || busy === 'saving');
  }, [dirty, busy, props.onDirtyChange]);
  useEffect(() => () => props.onDirtyChange(false), [props.onDirtyChange]);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  /** 保存期间正文冻结，成功后仅将该次提交设为基线。 */
  function save(): Promise<boolean> {
    if (saving.current) return saving.current;
    if (!props.client || !snapshot || busy === 'loading') return Promise.resolve(false);
    if (!dirty && snapshot.exists) return Promise.resolve(true);
    /** 当前保存对应的页面代次。 */
    const current = generation.current;
    setBusy('saving');
    setError(null);
    saving.current = props.client
      .saveGlobalAgentSettings({ content: draft, baseRevision: snapshot.revision })
      .then((metadata) => {
        if (current !== generation.current) return false;
        setSnapshot({ ...metadata, content: draft });
        setSaved(true);
        return true;
      })
      .catch((cause: unknown) => {
        if (current === generation.current) setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      })
      .finally(() => {
        saving.current = null;
        if (current === generation.current) setBusy(null);
      });
    return saving.current;
  }

  useImperativeHandle(props.ref, () => ({
    save,
    discard: () => {
      setDraft(snapshot?.content ?? '');
      setError(null);
      setSaved(false);
    },
  }));

  /** 预览态触发查找时切回源码并聚焦编辑器查找栏。 */
  function openSourceFind(): void {
    if (!snapshot) return;
    setViewMode('source');
    setSearchRequest((value) => value + 1);
  }

  /** 复制磁盘完整路径，失败复用全局错误提示。 */
  async function handleCopyPath(): Promise<void> {
    if (!snapshot) return;
    if (await copyText(snapshot.path)) {
      setCopiedPath(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        setCopiedPath(false);
        copyTimer.current = null;
      }, 1600);
      return;
    }
    reportApplicationError(new Error(zh ? '复制失败，请重试。' : 'Could not copy. Please try again.'), { language: zh ? 'zh-CN' : 'en' });
  }

  /** 预览链接仅放行页内锚点与 HTTPS 外链，不访问任意本地文件。 */
  const markdownPreview = useMemo(
    () => ({
      imageUrl: (path: string) => (/^https:\/\//iu.test(path) ? path : undefined),
      async openLink(path: string): Promise<void> {
        if (path.startsWith('#')) {
          let id = path.slice(1);
          try {
            id = decodeURIComponent(id);
          } catch {
            // 非法编码时保留原始片段，避免点击链接抛出异常。
          }
          previewRoot.current?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
          return;
        }
        if (/^https:\/\//iu.test(path)) {
          const result = await window.zeus?.openExternalHttpsUrl(path);
          if (result && !result.opened) reportApplicationError(new Error(result.error ?? (zh ? '链接无法打开。' : 'Could not open link.')), { language: zh ? 'zh-CN' : 'en' });
        }
      },
    }),
    [zh],
  );

  /** 常态静默，仅在读写、未保存、刚保存、失败或未创建时显示轻量状态。 */
  const status =
    busy === 'loading'
      ? { state: 'busy', label: zh ? '正在读取…' : 'Loading…' }
      : busy === 'saving'
        ? { state: 'busy', label: zh ? '正在保存…' : 'Saving…' }
        : error
          ? { state: 'error', label: zh ? '操作失败，内容已保留' : 'Failed. Content retained.' }
          : dirty
            ? { state: 'dirty', label: zh ? '未保存' : 'Unsaved' }
            : saved
              ? { state: 'saved', label: zh ? '已保存' : 'Saved' }
              : snapshot && !snapshot.exists
                ? { state: 'new', label: zh ? '尚未创建' : 'Not created' }
                : null;

  /** 展示文件名沿用真实路径末段。 */
  const fileName = snapshot?.path.split(/[\\/]/u).filter(Boolean).at(-1) ?? 'AGENTS.md';
  const copyPathLabel = copiedPath ? (zh ? '已复制路径' : 'Path copied') : zh ? '复制路径' : 'Copy path';

  return (
    <section
      ref={rules}
      className="settings-product-pane global-agent-settings"
      aria-label={zh ? '全局规则' : 'Global rules'}
      aria-busy={busy !== null}
      onKeyDown={(event) => fileFindShortcut(event, openSourceFind)}
    >
      <header className="settings-page-heading">
        <span>
          <h2 className="settings-page-title">{zh ? '全局规则' : 'Global rules'}</h2>
          <p>{zh ? '保存后，新会话将读取更新后的规则。已有会话可能仍使用原规则。' : 'New conversations will read the saved rules. Existing conversations may still use the previous rules.'}</p>
        </span>
        <div className="settings-heading-actions">
          <Button
            size="compact"
            variant="secondary"
            busy={busy === 'loading'}
            disabled={busy !== null}
            onClick={() =>
              props.onRequestLeave(() => {
                void load();
              })
            }
          >
            {zh ? '重新读取' : 'Reload'}
          </Button>
          <Button
            size="compact"
            variant="primary"
            busy={busy === 'saving'}
            disabled={busy !== null || !snapshot || (!dirty && snapshot.exists)}
            onClick={() => {
              return save();
            }}
          >
            {zh ? '保存' : 'Save'}
          </Button>
        </div>
      </header>

      <section className="global-agent-settings-surface" aria-label={zh ? '全局规则文件' : 'Global rules file'}>
        <header className="global-agent-settings-filebar">
          <div className="global-agent-settings-identity">
            <FileTypeIcon path={fileName} size={16} />
            <strong className="global-agent-settings-filename">{fileName}</strong>
            {snapshot ? (
              <>
                <code className="global-agent-settings-path" data-file-path={snapshot.path} data-file-name={fileName} data-icon-tooltip={snapshot.path}>
                  {snapshot.path}
                </code>
                <Button unstyled type="button" data-copied={copiedPath || undefined} aria-label={copyPathLabel} data-icon-tooltip={copyPathLabel} onClick={handleCopyPath}>
                  {copiedPath ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                </Button>
              </>
            ) : null}
          </div>
          <div className="global-agent-settings-filebar-actions">
            <span className="global-agent-settings-status" role="status" aria-live="polite" data-state={status?.state}>
              {status?.label ?? null}
            </span>
            {status ? <span className="global-agent-settings-divider" aria-hidden="true" /> : null}
            <div className="global-agent-settings-view-modes" role="group" aria-label={zh ? '视图模式' : 'View mode'}>
              {rulesViewModes.map(({ id, zh: chinese, en, icon: Icon }) => (
                <Button
                  unstyled
                  key={id}
                  type="button"
                  aria-label={zh ? chinese : en}
                  data-icon-tooltip={zh ? chinese : en}
                  aria-pressed={viewMode === id}
                  disabled={!snapshot}
                  onClick={() => setViewMode(id)}
                >
                  <Icon size={15} aria-hidden="true" />
                </Button>
              ))}
            </div>
            <span className="global-agent-settings-divider" aria-hidden="true" />
            <FileFindButton
              zh={zh}
              disabled={!snapshot}
              onFind={() => {
                if (!openFileFindIn(rules.current)) openSourceFind();
              }}
            />
          </div>
        </header>

        {error ? (
          <div className="global-agent-settings-banner" data-tone="error" role="alert">
            <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
          </div>
        ) : snapshot && !snapshot.exists ? (
          <div className="global-agent-settings-banner" data-tone="info">
            {zh ? '文件尚未创建，点击保存后创建。内容可以为空。' : 'The file will be created when you save. Empty content is allowed.'}
          </div>
        ) : null}

        {snapshot ? (
          <div className="global-agent-settings-views" data-view-mode={viewMode}>
            <div className="global-agent-settings-editor" hidden={viewMode === 'preview'} inert={viewMode === 'preview'}>
              <CodeEditor
                locale={zh ? 'zh-CN' : 'en-US'}
                path={snapshot.path}
                language="markdown"
                label={zh ? 'AGENTS.md 全局规则内容' : 'AGENTS.md global rules content'}
                content={draft}
                readOnly={busy !== null}
                searchRequest={searchRequest}
                onChange={(next) => {
                  setDraft(next);
                  setSaved(false);
                }}
                onSave={() => {
                  return save();
                }}
              />
            </div>
            {viewMode !== 'source' ? (
              <div ref={previewRoot} className="global-agent-settings-preview session-codex-parity-v1" aria-label={zh ? '全局规则预览' : 'Global rules preview'}>
                {deferredDraft.trim() ? (
                  <Suspense fallback={null}>
                    <Markdown text={deferredDraft} streamId="global-agent-rules" phase="final" language={props.language} documentMode showDocumentOutline={false} renderImmediately filePreview={markdownPreview} />
                  </Suspense>
                ) : (
                  <p className="global-agent-settings-empty">{zh ? '暂无规则内容，切换到源码或分栏后即可编辑。' : 'No rules yet. Switch to source or split view to edit.'}</p>
                )}
              </div>
            ) : null}
          </div>
        ) : busy === 'loading' ? (
          <p className="global-agent-settings-empty">{zh ? '正在读取全局规则…' : 'Loading global rules…'}</p>
        ) : null}
      </section>
    </section>
  );
}
