import { Collapsible } from '../ui/Collapsible.js';
import { AnimatedSize } from '../ui/AnimatedSize.js';
import { type CSSProperties, type FocusEvent, type KeyboardEvent, createContext, useContext, memo, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useReadingScroll, useReadingState } from '../ui/readingState.js';
import { useNativeViewportOverlay } from '../ui/nativeViewport.js';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CircleIcon as Circle } from '@phosphor-icons/react/dist/csr/Circle';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { ClockIcon as Clock } from '@phosphor-icons/react/dist/csr/Clock';
import { StackSimpleIcon as StackSimple } from '@phosphor-icons/react/dist/csr/StackSimple';
import { FileTextIcon as FileText } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { ImageIcon as Image } from '@phosphor-icons/react/dist/csr/Image';
import { ImagesIcon as Images } from '@phosphor-icons/react/dist/csr/Images';
import { ListChecksIcon as ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { NotePencilIcon as NotePencil } from '@phosphor-icons/react/dist/csr/NotePencil';
import { PlugsIcon as Plugs } from '@phosphor-icons/react/dist/csr/Plugs';
import { TerminalIcon as Terminal } from '@phosphor-icons/react/dist/csr/Terminal';
import { ToolboxIcon as Toolbox } from '@phosphor-icons/react/dist/csr/Toolbox';
import { GlobeSimpleIcon as GlobeSimple } from '@phosphor-icons/react/dist/csr/GlobeSimple';
import { DesktopIcon as Desktop } from '@phosphor-icons/react/dist/csr/Desktop';
import { CubeIcon as Cube } from '@phosphor-icons/react/dist/csr/Cube';
import { activityOutcome, activityOutcomeLabel, isAcpActivityPayload, nativeActivityTitle, nativeActivityTool, stripAcpCommandOutput } from './activityPresentation.js';
import type { ConversationFileLocation, ConversationOpenTarget, ConversationResource, ConversationResourcePreview, ConversationTurnUsage } from '@zeus/shared';
import { ConversationResourceCards, defaultOpenTarget, isImageResource } from './ConversationResources.js';
import { isAssistantDeliverableItem, type NativeConversationToolResultPage, type NativePendingRequest, type NativeSessionItemBuffer, type NativeTurnPlanSnapshot, type NativeTurnSnapshot } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { CodexApiClient } from '../features/codex/codexApiClient.js';
import { Button } from '../ui/Button.js';
import { SessionReasoningText, SessionStatusTitle } from './SessionReasoningText.js';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';
import { MessageCostIcon, MessageTokenIcon } from './SessionMessageIcons.js';
import { describeUsageMetrics } from './tokenUsageFormat.js';

/** 会话及其子线程共用当前连接的技能清单读取入口。 */
export const ActivitySkillCatalogContext = createContext<CodexApiClient['loadSkills'] | undefined>(undefined);

/** 冻结路径仅用于定位清单，目录哈希不作为用户可见名称。 */
const frozenSkillPath = /(?:^|[\\/])skill-resources[\\/]([a-f0-9]{64})[\\/][a-f0-9]{24}[\\/]SKILL\.md$/u;

/** 只补充展示字段，原始命令、路径和历史身份保持不变。 */
function useNamedSkillItems(items: NativeSessionItemBuffer[]): NativeSessionItemBuffer[] {
  /** 读取入口由工作区提供，避免组件自行建立服务连接。 */
  const loadSkills = useContext(ActivitySkillCatalogContext);
  /** 只在实际读取的快照集合改变时加载，流式输出不重复触发请求。 */
  const snapshotIds = [
    ...new Set(
      items.flatMap((item) =>
        commandActions(item).flatMap((action) => {
          /** 普通文件与插件目录无需请求冻结清单。 */
          const match = primitive(action.path ?? action.filePath)?.match(frozenSkillPath);
          return match ? [match[1]!] : [];
        }),
      ),
    ),
  ]
    .sort()
    .join(',');
  /** 路径和名称来自同一不可变清单，不能从当前技能目录猜测旧名称。 */
  const [resolved, setResolved] = useState<{ loader: typeof loadSkills; names: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!loadSkills || !snapshotIds) return;
    /** 旧请求返回后不能覆盖已经切换的会话或连接。 */
    let cancelled = false;
    void Promise.allSettled(snapshotIds.split(',').map((id) => loadSkills(undefined, false, id))).then((results) => {
      if (cancelled) return;
      /** 缺失清单降级为通用技能标题，其余清单仍正常显示。 */
      const names = new Map<string, string>();
      for (const result of results) if (result.status === 'fulfilled') for (const skill of result.value.skills) names.set(skill.path.replace(/\\/gu, '/'), skill.name);
      setResolved({ loader: loadSkills, names });
    });
    return () => {
      cancelled = true;
    };
  }, [loadSkills, snapshotIds]);
  return useMemo(
    () =>
      items.map((item) => {
        if (!resolved || resolved.loader !== loadSkills || !commandActions(item).some((action) => primitive(action.path ?? action.filePath)?.match(frozenSkillPath))) return item;
        return { ...item, payload: { ...item.payload, commandActions: commandActions(item).map((action) => ({ ...action, skillName: resolved.names.get((primitive(action.path ?? action.filePath) ?? '').replace(/\\/gu, '/')) })) } };
      }),
    [items, resolved, loadSkills],
  );
}

const operationalTypes = new Set(['commandexecution', 'command', 'mcptoolcall', 'dynamictoolcall', 'websearch', 'imageview', 'toolcall', 'tool', 'filechange', 'file', 'contextcompaction', 'providerevent']);
/** 单次展示按四万个字符推进，关闭命令时不挂载长输出。 */
const MAX_ACTIVITY_OUTPUT_CHARACTERS = 40_000;
/** 超过该行数或字符数的命令与输出共用顶栏切签，避免长脚本把输出挤出视野。 */
const DETAIL_TAB_COMMAND_LINE_LIMIT = 3;
const DETAIL_TAB_COMMAND_CHAR_LIMIT = 240;

export function isOperationalActivityItem(item: NativeSessionItemBuffer): boolean {
  if (isAssistantDeliverableItem(item)) return false;
  const type = normalizeType(item.type);
  if (type === 'contextcompaction' && item.status === 'failed') return false;
  return operationalTypes.has(type);
}

export type SessionActivityCategory = 'commands' | 'tools' | 'files' | 'context' | 'mixed';

export function activityCategory(item: NativeSessionItemBuffer): SessionActivityCategory {
  const type = normalizeType(item.type);
  if (type === 'commandexecution' || type === 'command') return 'commands';
  if (type === 'filechange' || type === 'file') return 'files';
  if (type === 'contextcompaction') return 'context';
  return 'tools';
}

interface SessionActivityGroupProps {
  items: NativeSessionItemBuffer[];
  language: SessionUiLanguage;
  category: SessionActivityCategory;
  /** 外层已按阶段折叠时复用外层入口，整轮摘要内才独立折叠该段操作。 */
  collapsible?: boolean;
  /** 只让本轮真实新增的稳定条目播放一次入场，历史回放保持静止。 */
  enteringItemKeys?: ReadonlySet<string>;
  motionActive?: boolean;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onLoadToolResult?: (handle: string, offset?: number) => Promise<NativeConversationToolResultPage>;
  /** 工具详情展开后沿用会话全文补载，恢复被分页截断的长命令。 */
  onLoadContent?: (handle: string) => Promise<void>;
}

/** 活动阶段保留最近八条记录，单条详情沿用全量时间线的阅读状态。 */
export const liveProcessItemLimit = 8;

export const SessionLiveProcessFeed = memo(function SessionLiveProcessFeed(
  props: Pick<SessionActivityGroupProps, 'items' | 'language' | 'enteringItemKeys' | 'onOpenResource' | 'onLoadToolResult' | 'onLoadContent' | 'onLoadResourcePreview'> & {
    totalCount?: number;
    earlierHeadings: string[];
    liveThought: { key: string; text: string; streaming: boolean; rollingTail: boolean } | null;
    paused: boolean;
    renderThoughtDetail?: (item: NativeSessionItemBuffer) => ReactNode;
  },
) {
  const recent = useMemo(() => props.items.slice(-liveProcessItemLimit), [props.items]);
  const visible = useNamedSkillItems(recent);
  if (!visible.length && !props.earlierHeadings.length && !props.liveThought) return null;
  // 目录只计工具操作。顶部仅保留淡出提示，展开全部统一走顶栏入口。
  const visibleOperations = visible.filter(isOperationalActivityItem).length;
  const clipped = props.items.length > visible.length || (props.totalCount ?? 0) > visibleOperations;
  return (
    <div className="session-live-stream-shell session-activity-body" data-paused={props.paused || undefined}>
      {visible.length ? (
        <ol className="session-live-ops-list" data-clipped={clipped || undefined}>
          {visible.map((item) =>
            normalizeType(item.type) === 'reasoning' ? (
              <CompletedThoughtRow key={item.key} item={item} language={props.language} renderDetail={props.renderThoughtDetail} />
            ) : isOperationalActivityItem(item) ? (
              <ActivityItemRow
                key={item.key}
                item={item}
                language={props.language}
                animateEntrance={!props.paused && props.enteringItemKeys?.has(item.key)}
                onOpenResource={props.onOpenResource}
                onLoadToolResult={props.onLoadToolResult}
                onLoadContent={props.onLoadContent}
                onLoadResourcePreview={props.onLoadResourcePreview}
                previewImages
              />
            ) : null,
          )}
        </ol>
      ) : null}
      {props.earlierHeadings.length ? (
        <ul className="session-live-heading-history">
          {props.earlierHeadings.map((heading, index) => (
            <li key={index}>{heading}</li>
          ))}
        </ul>
      ) : null}
      {props.liveThought ? (
        <div className="session-live-thought-box">
          <SessionReasoningText
            key={props.liveThought.key}
            mode="live"
            className="session-current-status-text"
            text={props.liveThought.text}
            streaming={props.liveThought.streaming}
            rollingTail={props.liveThought.rollingTail}
            paused={props.paused}
          />
        </div>
      ) : null}
    </div>
  );
});

/** 流过的思考占一行，打开后按原有内容句柄读取全文。 */
function CompletedThoughtRow(props: { item: NativeSessionItemBuffer; language: SessionUiLanguage; renderDetail?: (item: NativeSessionItemBuffer) => ReactNode }) {
  const [open, setOpen] = useReadingState(`activity:${props.item.key}`, false);
  const preview = singleLine(props.item.text.slice(0, 92));
  const charCount = props.item.text.trim().length;
  return (
    <li data-kind="thought">
      <span className="session-activity-item-icon" aria-hidden="true">
        <ListChecks />
      </span>
      <details className="session-activity-item-detail" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="session-activity-item-summary">
          <span className="session-activity-item-title session-activity-path">
            <span className="session-activity-verb">{props.language === 'zh-CN' ? '已思考' : 'Thought'}</span>
            {preview ? <span className="session-activity-thought-preview">{preview}</span> : null}
          </span>
          {charCount > 0 ? <span className="session-activity-badge">{props.language === 'zh-CN' ? `${charCount} 字` : `${charCount} chars`}</span> : null}
          <CaretDown className="session-activity-item-caret" aria-hidden="true" weight="regular" />
        </summary>
        {open ? <div className="session-activity-item-detail-body is-prose">{props.renderDetail?.(props.item)}</div> : null}
      </details>
    </li>
  );
}

/** 每段操作复用对应范围的数量入口，避免同一段嵌套两个相同入口。 */
export const SessionActivityGroup = memo(function SessionActivityGroup(props: SessionActivityGroupProps) {
  /** 关闭列表只读取真实状态与数量，不计算操作明细或请求技能清单。 */
  const active = props.items.some((item) => activityOutcome(item) === 'running');
  /** 明细组件只由对应范围的折叠容器按需挂载。 */
  const body = <SessionActivityGroupContent {...props} />;
  return (
    <section className="session-activity-group" data-active={active || undefined} data-activity-category={props.category} data-item-count={props.items.length} data-motion-active={props.motionActive || undefined}>
      {props.collapsible ? (
        <SessionTurnProcessDisclosure language={props.language} itemCount={props.items.length}>
          {body}
        </SessionTurnProcessDisclosure>
      ) : (
        body
      )}
    </section>
  );
}, sameActivityGroupProps);

/** 用户打开操作列表后才解析标题、图片和技能名称，继续复用客户端冻结清单缓存。 */
function SessionActivityGroupContent(props: SessionActivityGroupProps) {
  /** 活动行与展开详情使用同一份名称投影。 */
  const items = useNamedSkillItems(props.items);
  const liveItem = [...items].reverse().find((item) => activityOutcome(item) === 'running') ?? null;
  const active = Boolean(liveItem);
  const imageResources = activityImageResources(items);
  const detailItems = imageResources.length > 0 ? items.filter((item) => normalizeType(item.type) !== 'imageview' || item.resources.length === 0) : items;

  // 单条整理只有在没有正文详情、资源或可加载结果时才省去明细行。
  const singleCompaction = items.length === 1 && normalizeType(items[0]!.type) === 'contextcompaction' && items[0]!.status !== 'failed' ? items[0]! : null;
  if (singleCompaction && !activityItemDetail(singleCompaction) && !activityToolResult(singleCompaction) && singleCompaction.resources.length === 0) {
    return <ActivityLiveRow item={singleCompaction} language={props.language} />;
  }

  /** 操作列表与图片共用按需展示入口，数量变化不自动展开本段操作。 */
  return (
    <AnimatedSize changeKey={items}>
      <div className="session-activity-body">
        {detailItems.length > 0 ? (
          <ol>
            {detailItems.map((item) => (
              <ActivityItemRow
                key={item.key}
                item={item}
                language={props.language}
                animateEntrance={props.enteringItemKeys?.has(item.key)}
                motionActive={Boolean(active && props.motionActive && item.key === liveItem?.key)}
                onOpenResource={props.onOpenResource}
                onLoadToolResult={props.onLoadToolResult}
                onLoadContent={props.onLoadContent}
              />
            ))}
          </ol>
        ) : null}
        {imageResources.length > 0 ? (
          <details className="session-activity-images" open>
            <summary>
              {/* 图片数量沿用普通操作行的图标列、标题和箭头，保持混合记录对齐。 */}
              <span className="session-activity-item-icon" aria-hidden="true">
                <Images />
              </span>
              <span className="session-activity-item-copy session-activity-item-summary">
                <span className="session-activity-item-title">{props.language === 'zh-CN' ? `已查看 ${imageResources.length} 张图像` : `Viewed ${imageResources.length} ${imageResources.length === 1 ? 'image' : 'images'}`}</span>
                <CaretDown aria-hidden="true" className="session-activity-item-caret session-activity-images-caret" weight="bold" />
              </span>
            </summary>
            <ConversationResourceCards resources={imageResources} language={props.language} onOpenResource={props.onOpenResource} onLoadResourcePreview={props.onLoadResourcePreview} />
          </details>
        ) : null}
      </div>
    </AnimatedSize>
  );
}

function sameActivityGroupProps(previous: Readonly<SessionActivityGroupProps>, next: Readonly<SessionActivityGroupProps>): boolean {
  if (
    previous.language !== next.language ||
    previous.category !== next.category ||
    previous.collapsible !== next.collapsible ||
    previous.motionActive !== next.motionActive ||
    previous.onOpenResource !== next.onOpenResource ||
    previous.onLoadResourcePreview !== next.onLoadResourcePreview ||
    previous.onLoadToolResult !== next.onLoadToolResult ||
    previous.onLoadContent !== next.onLoadContent ||
    previous.items.length !== next.items.length
  )
    return false;
  return previous.items.every((item, index) => item === next.items[index] && previous.enteringItemKeys?.has(item.key) === next.enteringItemKeys?.has(item.key));
}

export function isLiveActivityItem(item: Pick<NativeSessionItemBuffer, 'status'>): boolean {
  return item.status !== 'completed' && item.status !== 'failed' && item.status !== 'interrupted' && item.status !== 'unknown';
}

/** 简洁活动行显示当前或最近动作；只有进行中的变化需要主动播报。 */
function ActivityLiveRow(props: { item: NativeSessionItemBuffer; language: SessionUiLanguage }) {
  // 状态播报跟随真实条目，回看已完成记录时不重复宣告进度。
  const active = isLiveActivityItem(props.item);
  // 沿用活动类型对应的现有图标。
  const Icon = activityItemIcon(props.item);
  return (
    <p className="session-activity-live" role={active ? 'status' : undefined} aria-live={active ? 'polite' : undefined} aria-atomic={active ? true : undefined}>
      <span className="session-activity-item-icon" aria-hidden="true">
        <Icon weight="regular" />
      </span>
      <span>{activityItemTitle(props.item, props.language)}</span>
    </p>
  );
}

/** 操作标题随外层过程展示，命令详情默认收起且只在用户展开后挂载。 */
const ActivityItemRow = memo(function ActivityItemRow(props: {
  item: NativeSessionItemBuffer;
  language: SessionUiLanguage;
  /** 入场只由外层稳定身份判定，组件重渲染不会重复播放。 */
  animateEntrance?: boolean;
  motionActive?: boolean;
  previewImages?: boolean;
  onLoadResourcePreview?: SessionActivityGroupProps['onLoadResourcePreview'];
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadToolResult?: (handle: string, offset?: number) => Promise<NativeConversationToolResultPage>;
  /** 与思考正文共用现有内容句柄读取入口。 */
  onLoadContent?: (handle: string) => Promise<void>;
}) {
  const title = activityItemTitle(props.item, props.language);
  const detail = activityItemDetail(props.item);
  const target = activityItemTarget(props.item, props.language);
  const outcome = activityOutcome(props.item);
  const running = outcome === 'running';
  /** 技能链接显示完整名称标题，保留原有文件打开入口。 */
  const skillActivity = activitySkillNames([props.item]).length > 0;
  /** 打开处理过程不自动打开命令，也不提前读取截断正文。 */
  const [open, setOpen] = useReadingState(`activity:${props.item.key}`, false);
  const Icon = activityItemIcon(props.item);
  const toolResult = activityToolResult(props.item);
  const images = props.previewImages ? activityImageResources([props.item]) : [];
  const structured = !skillActivity ? activityStructuredTitle(props.item, title, target, outcome, props.language) : null;
  const badge = activityItemBadge(props.item, detail, outcome, images.length, Boolean(structured), props.language);
  const liveTail = running && !open && detail?.output ? lastNonEmptyLine(detail.output) : null;
  const link = target && (
    <Button unstyled type="button" className="session-activity-resource-link" data-icon-tooltip={target.title} onClick={() => props.onOpenResource?.(target.resource, defaultOpenTarget(target.resource))}>
      {skillActivity ? title : target.label}
    </Button>
  );
  const titleNode = structured ? (
    <span className="session-activity-item-title session-activity-path" title={structured.tooltip}>
      <span className="session-activity-verb">{structured.verb}</span>
      {link ?? <span className="session-activity-target-primary">{structured.primary}</span>}
      {structured.context ? <span className="session-activity-target-context">{structured.context}</span> : null}
    </span>
  ) : (
    <span className="session-activity-item-title" title={title}>
      {target && !skillActivity ? <>{target.prefix} </> : null}
      {link ?? title}
    </span>
  );
  const itemKind = activitySemanticKind(props.item);
  return (
    <li className={props.animateEntrance ? 'is-entering' : undefined} data-status={outcome} data-kind={itemKind} data-motion-active={props.motionActive || undefined}>
      <span className="session-activity-item-icon" aria-hidden="true">
        {running ? <CircleNotch weight="bold" className="session-activity-item-spinner" /> : <Icon weight="regular" />}
      </span>
      <div className="session-activity-item-copy">
        {detail || images.length ? (
          <details
            className="session-activity-item-detail"
            open={open}
            onToggle={(event) => {
              setOpen(event.currentTarget.open);
              if (event.currentTarget.open && props.item.payload.v2ContentTruncated === true && typeof props.item.payload.v2ContentHandle === 'string') {
                return props.onLoadContent?.(props.item.payload.v2ContentHandle).catch(() => undefined);
              }
            }}
          >
            <summary className="session-activity-item-summary">
              {titleNode}
              {badge ? (
                <span className="session-activity-badge" data-tone={badge.tone}>
                  {badge.label}
                </span>
              ) : null}
              <CaretDown className="session-activity-item-caret" aria-hidden="true" weight="regular" />
            </summary>
            {liveTail ? <div className="session-activity-live-tail">{liveTail}</div> : null}
            {open ? (
              <ActivityItemDetailBody
                itemKey={props.item.key}
                detail={detail}
                toolResult={toolResult}
                outcome={outcome}
                acpCommand={isAcpCommandItem(props.item)}
                images={images}
                loadingTruncated={props.item.payload.v2ContentTruncated === true}
                language={props.language}
                onOpenResource={props.onOpenResource}
                onLoadResourcePreview={props.onLoadResourcePreview}
                onLoadToolResult={props.onLoadToolResult}
              />
            ) : null}
          </details>
        ) : (
          <div className="session-activity-item-static">
            {titleNode}
            {badge ? (
              <span className="session-activity-badge" data-tone={badge.tone}>
                {badge.label}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </li>
  );
});

/** 命令详情仅在展开后挂载：固定顶栏承载切签、目录与复制，下方保持单一有界滚动区。 */
function ActivityItemDetailBody(props: {
  itemKey: string;
  detail: ReturnType<typeof activityItemDetail>;
  toolResult: ActivityToolResult | null;
  outcome: ReturnType<typeof activityOutcome>;
  acpCommand: boolean;
  images: ConversationResource[];
  loadingTruncated: boolean;
  language: SessionUiLanguage;
  onOpenResource?: SessionActivityGroupProps['onOpenResource'];
  onLoadResourcePreview?: SessionActivityGroupProps['onLoadResourcePreview'];
  onLoadToolResult?: SessionActivityGroupProps['onLoadToolResult'];
}) {
  const zh = props.language === 'zh-CN';
  const failed = props.outcome === 'failed';
  const command = props.detail?.command ?? null;
  const cwd = props.detail?.cwd ?? null;
  /** 仅存在真实输出正文或未读完的截断分页时展示输出视图，空输出直接回退展示命令。 */
  const hasOutput = Boolean(props.detail?.output || props.toolResult?.projectionTruncated);
  const commandLines = command ? command.split(/\r?\n/u).length : 0;
  /** 长命令且有输出时使用顶栏切签，默认先展示输出或报错，避免脚本占满整屏。 */
  const useTabs = Boolean(command && hasOutput && (commandLines > DETAIL_TAB_COMMAND_LINE_LIMIT || command.length > DETAIL_TAB_COMMAND_CHAR_LIMIT));
  const [tab, setTab] = useState<'output' | 'command'>('output');
  const [copiedTarget, setCopiedTarget] = useState<'command' | 'output' | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  /** 同步记录分页后的最新输出正文，供顶栏复制按钮直接读取。 */
  const resolvedOutputRef = useRef<string | null>(props.detail?.output ?? null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const activeView = useTabs ? tab : command && hasOutput ? 'both' : hasOutput ? 'output' : command ? 'command' : 'none';
  const showBar = Boolean(command || hasOutput || cwd);
  const showCommand = Boolean(command && (activeView === 'command' || activeView === 'both'));
  const outputVisible = activeView !== 'command';

  function copyContent(target: 'command' | 'output') {
    const text = target === 'command' ? (command ?? '') : resolvedOutputRef.current || props.detail?.output || '';
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedTarget(target);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedTarget(null);
    }, 1200);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const nextTab = tab === 'output' ? 'command' : 'output';
    setTab(nextTab);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[nextTab === 'output' ? 0 : 1]?.focus();
  }

  return (
    <div className="session-activity-item-detail-body">
      {/* 旧缓存可能只有详情句柄，读取完成前保留明确的进度反馈。 */}
      {props.detail && !command && !cwd && !props.detail.output && props.detail.exitCode === null && !props.toolResult && props.loadingTruncated ? <small role="status">{zh ? '正在读取命令…' : 'Loading command…'}</small> : null}
      {showBar ? (
        <div className="session-activity-detail-bar">
          <div className="session-activity-detail-bar-meta">
            {useTabs ? (
              <>
                <div className="session-activity-detail-tabs" role="tablist" aria-label={zh ? '命令与输出视图' : 'Command and output view'} onKeyDown={handleTabKeyDown}>
                  <Button
                    unstyled
                    type="button"
                    role="tab"
                    tabIndex={tab === 'output' ? 0 : -1}
                    aria-selected={tab === 'output'}
                    className="session-activity-detail-tab"
                    data-tone={failed ? 'fail' : undefined}
                    onClick={() => setTab('output')}
                  >
                    {failed ? (zh ? '报错输出' : 'Error output') : zh ? '输出' : 'Output'}
                  </Button>
                  <Button unstyled type="button" role="tab" tabIndex={tab === 'command' ? 0 : -1} aria-selected={tab === 'command'} className="session-activity-detail-tab" onClick={() => setTab('command')}>
                    {commandLines > 1 ? (zh ? `命令（${commandLines} 行）` : `Command (${commandLines} lines)`) : zh ? '命令' : 'Command'}
                  </Button>
                </div>
                {cwd ? (
                  <span className="session-activity-detail-cwd-inline" title={cwd}>
                    {cwd}
                  </span>
                ) : null}
              </>
            ) : cwd ? (
              <span className="session-activity-detail-cwd" title={cwd}>
                {cwd}
              </span>
            ) : null}
          </div>
          {activeView !== 'none' ? (
            <span className="session-activity-detail-actions">
              {activeView === 'both' ? (
                <>
                  <Button unstyled type="button" className="session-activity-detail-copy" onClick={() => copyContent('command')}>
                    {copiedTarget === 'command' ? (zh ? '已复制' : 'Copied') : zh ? '复制命令' : 'Copy command'}
                  </Button>
                  <Button unstyled type="button" className="session-activity-detail-copy" onClick={() => copyContent('output')}>
                    {copiedTarget === 'output' ? (zh ? '已复制' : 'Copied') : failed ? (zh ? '复制报错' : 'Copy error') : zh ? '复制输出' : 'Copy output'}
                  </Button>
                </>
              ) : (
                <Button unstyled type="button" className="session-activity-detail-copy" onClick={() => copyContent(activeView)}>
                  {copiedTarget === activeView ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
                </Button>
              )}
            </span>
          ) : null}
        </div>
      ) : null}
      {showCommand ? (
        <pre className={activeView === 'both' ? 'session-activity-detail-command is-compact' : 'session-activity-detail-command'} tabIndex={0}>
          <span className="session-activity-detail-prompt" aria-hidden="true">
            $
          </span>
          {command}
        </pre>
      ) : null}
      {hasOutput ? (
        <ActivityItemOutput
          key={props.toolResult?.handle ?? props.itemKey}
          identity={props.toolResult?.handle ?? props.itemKey}
          output={props.detail?.output ?? null}
          toolResult={props.toolResult}
          language={props.language}
          failed={failed}
          stacked={activeView === 'both'}
          visible={outputVisible}
          stripAcpHeader={props.acpCommand}
          resolvedOutputRef={resolvedOutputRef}
          onLoadToolResult={props.onLoadToolResult}
        />
      ) : null}
      {props.images.length ? <ConversationResourceCards resources={props.images} language={props.language} onOpenResource={props.onOpenResource} onLoadResourcePreview={props.onLoadResourcePreview} /> : null}
    </div>
  );
}

/** 打开命令后按输出滚动位置补齐正文，不增加“展开剩余内容”等操作入口。 */
function ActivityItemOutput(props: {
  identity: string;
  output: string | null;
  toolResult: ActivityToolResult | null;
  language: SessionUiLanguage;
  failed?: boolean;
  stacked?: boolean;
  visible?: boolean;
  stripAcpHeader?: boolean;
  resolvedOutputRef?: { current: string | null };
  onLoadToolResult?: (handle: string, offset?: number) => Promise<NativeConversationToolResultPage>;
}) {
  const visible = props.visible ?? true;
  /** 当前已读的不可变页，按真实偏移保留连续顺序。 */
  const [pages, setPages] = useState<NativeConversationToolResultPage[]>([]);
  /** 长的本地输出与远端输出使用相同的分段展示上限。 */
  const [visibleCharacters, setVisibleCharacters] = useReadingState(`output-length:${props.identity}`, MAX_ACTIVITY_OUTPUT_CHARACTERS);
  /** 加载状态只播报，不要求用户再点一次展开。 */
  const [loading, setLoading] = useState(false);
  /** 失败时保留已读输出并停止自动请求。 */
  const [loadError, setLoadError] = useState<unknown>(null);
  /** 同一命令一次只读取一页。 */
  const loadingRef = useRef(false);
  /** 命令收起后不把迟到的结果写回已卸载的内容。 */
  const mountedRef = useRef(true);
  /** 复用现有输出滚动区，只有读到末尾才继续展示或读取。 */
  const outputRef = useRef<HTMLPreElement>(null);
  /** 只保存输出位置，正文继续通过原有只读分页入口读取。 */
  const readingScroll = useReadingScroll(`output:${props.identity}`);
  /** 分页和位置恢复共用同一输出容器。 */
  const bindOutput = useCallback(
    (element: HTMLPreElement | null) => {
      outputRef.current = element;
      return readingScroll(element);
    },
    [readingScroll],
  );
  /** 输出正文只在投影或已读页变化时合并，滚动不重复解析协议。 */
  const outputText = useMemo(() => {
    const cleanOutput = (value: string | null) => (value && props.stripAcpHeader ? stripAcpCommandOutput(value) : (value ?? ''));
    /** props.output 已在详情投影阶段剥离过 ACP 包装头，此处不再重复剥离。 */
    const projected = props.output !== null ? (normalizeActivityToolText(props.output).text ?? '') : cleanOutput(normalizeActivityToolText(props.toolResult?.projection ?? '').text);
    /** 远端页按偏移连接后再提取并剥离工具正文。 */
    const loaded = cleanOutput(normalizeActivityToolText(pages.map((page) => page.text).join('')).text);
    return { text: pages.at(-1)?.nextOffset === null || loaded.length >= projected.length ? loaded : projected, loadedCharacters: loaded.length, projectedCharacters: projected.length };
  }, [pages, props.output, props.stripAcpHeader, props.toolResult?.projection]);
  /** 已读完整页优先，首段正文尚未追上投影时保留原有可见内容。 */
  const sourceOutput = outputText.text;
  if (props.resolvedOutputRef) props.resolvedOutputRef.current = sourceOutput;
  /** 同一滚动区逐段增加已读文本，避免首次挂载巨量输出。 */
  const outputPreview = activityOutputPreview(sourceOutput, visibleCharacters);
  /** 后续读取沿真实游标推进，结束页不再发起请求。 */
  const lastPage = pages.at(-1) ?? null;
  /** 只有确实截断且有读取入口时才读取远端页。 */
  const canLoadMore = Boolean(props.toolResult?.handle && props.onLoadToolResult && (pages.length > 0 ? lastPage?.nextOffset !== null : props.toolResult.projectionTruncated));
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  /** 每次打开只准备首个有界页，之后读取由输出末尾的位置决定。 */
  const loadNextPage = useCallback(async (): Promise<void> => {
    if (!props.toolResult?.handle || !props.onLoadToolResult || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);
    try {
      /** 已读页必须来自同一份结果，不能拼接变化后的正文。 */
      const page = await props.onLoadToolResult(props.toolResult.handle, lastPage?.nextOffset ?? 0);
      if (!mountedRef.current) return;
      if (lastPage && (page.sha256 !== lastPage.sha256 || page.totalCharacters !== lastPage.totalCharacters)) throw new Error('工具输出在分页期间发生变化。');
      setPages((current) => [...current.filter((candidate) => candidate.offset !== page.offset), page].sort((left, right) => left.offset - right.offset));
    } catch (error) {
      if (mountedRef.current) setLoadError(error);
    } finally {
      loadingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [lastPage, props.onLoadToolResult, props.toolResult?.handle]);
  useEffect(() => {
    /** 短的投影先读取正文；隐藏切签时不触发自动翻页，长输出等待用户继续滚动。 */
    const output = outputRef.current;
    if (!visible || !output || loading || loadError || !canLoadMore) return;
    if (!lastPage || outputText.loadedCharacters < Math.min(visibleCharacters, outputText.projectedCharacters) || (!outputPreview.truncated && output.clientHeight > 0 && output.scrollHeight - output.clientHeight - output.scrollTop <= 24))
      void loadNextPage();
  }, [canLoadMore, lastPage, loadError, loadNextPage, loading, outputPreview.truncated, outputText.loadedCharacters, outputText.projectedCharacters, visible, visibleCharacters]);

  const renderDiff = outputPreview.text.length <= 24_000 && looksLikeUnifiedDiff(outputPreview.text);

  return (
    <div className="session-activity-item-output" hidden={!visible} data-failed={props.failed || undefined} data-stacked={props.stacked || undefined} aria-busy={loading || undefined}>
      <pre
        ref={bindOutput}
        tabIndex={0}
        onScroll={(event) => {
          /** 键盘和鼠标共用原生滚动，末尾每次只推进一个展示段或远端页。 */
          if (!visible) return;
          const output = event.currentTarget;
          if (output.scrollHeight - output.clientHeight - output.scrollTop > 24) return;
          if (outputPreview.truncated) setVisibleCharacters((current) => current + MAX_ACTIVITY_OUTPUT_CHARACTERS);
          else if (canLoadMore && !loadError) return loadNextPage();
        }}
      >
        {renderDiff
          ? outputPreview.text.split('\n').map((line, index) => {
              const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : undefined;
              return (
                <span key={index} className="session-activity-diff-line" data-diff={kind}>
                  {line}
                </span>
              );
            })
          : outputPreview.text}
      </pre>
      {loading ? <small role="status">{props.language === 'zh-CN' ? '正在读取输出…' : 'Loading output…'}</small> : null}
      {loadError ? (
        <small className="session-v2-page-error" role="alert">
          <VisibleApplicationError error={loadError} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
        </small>
      ) : null}
    </div>
  );
}

interface ActivityToolResult {
  handle: string;
  projection: string | null;
  projectionTruncated: boolean;
}

function activityToolResult(item: NativeSessionItemBuffer): ActivityToolResult | null {
  const result = isRecord(item.payload.toolResult) ? item.payload.toolResult : null;
  const handle = primitive(result?.handle);
  if (!handle) return null;
  const rawProjection = typeof result?.projection === 'string' ? result.projection : '';
  const parsedProjection = parseToolResultProjection(rawProjection);
  return {
    handle,
    projection: parsedProjection.text,
    projectionTruncated: result?.projectionTruncated === true || parsedProjection.truncated,
  };
}

function parseToolResultProjection(value: string): { text: string | null; truncated: boolean } {
  if (!value.trim()) return { text: null, truncated: false };
  try {
    const parsed = JSON.parse(value) as unknown;
    if (isRecord(parsed) && typeof parsed.text === 'string') {
      const normalized = normalizeActivityToolText(parsed.text);
      return { text: normalized.text, truncated: parsed.truncated === true || normalized.truncated };
    }
  } catch {
    // Snapshot V2 会对描述符本身做有界截断；下方只提取开头的 text 字段，不展示协议 JSON。
  }
  const text = extractJsonStringField(value, 'text');
  if (text === null) return normalizeActivityToolText(value, true);
  const normalized = normalizeActivityToolText(text, true);
  return { text: normalized.text, truncated: true };
}

function normalizeActivityToolText(value: string, truncated = false): { text: string | null; truncated: boolean } {
  const trimmed = value.trim();
  if (!trimmed) return { text: null, truncated };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed)) {
      if (typeof parsed.text === 'string') return normalizeActivityToolText(parsed.text, truncated || parsed.truncated === true);
      if (isCommandExecutionRecord(parsed)) {
        return {
          text: primitive(parsed.aggregatedOutput ?? parsed.output ?? parsed.stdout ?? parsed.stderr),
          truncated,
        };
      }
    }
  } catch {
    // 历史资源可能只返回协议 JSON 的一个有界片段，继续按字段提取，不能回退展示协议正文。
  }
  if (looksLikeCommandExecutionProtocol(trimmed)) {
    const output = ['aggregatedOutput', 'output', 'stdout', 'stderr'].map((field) => extractJsonStringField(trimmed, field)).find((candidate) => candidate !== null) ?? null;
    return { text: output, truncated: true };
  }
  return { text: value, truncated };
}

function isCommandExecutionRecord(value: Record<string, unknown>): boolean {
  const type = normalizeType(primitive(value.type) ?? '');
  return type === 'commandexecution' || type === 'command';
}

function looksLikeCommandExecutionProtocol(value: string): boolean {
  return /^\s*\{/u.test(value) && /"type"\s*:\s*"(?:commandExecution|command)"/iu.test(value);
}

function extractJsonStringField(value: string, field: string): string | null {
  const escapedField = field.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`"${escapedField}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`, 'u').exec(value);
  if (match?.[1] === undefined) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1].replaceAll('\\n', '\n').replaceAll('\\r', '\r').replaceAll('\\t', '\t').replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  }
}

/** 已打开的长输出按用户阅读位置逐段显示。 */
function activityOutputPreview(output: string, visibleCharacters: number): { text: string; truncated: boolean } {
  if (output.length <= visibleCharacters) return { text: output, truncated: false };
  return { text: output.slice(0, visibleCharacters), truncated: true };
}

/** 计划进度条移入即展开，悬停边界与可见条目宽度一致。 */
export function SessionPlanProgress(props: { plan: NativeTurnPlanSnapshot; language: SessionUiLanguage }) {
  /** 鼠标与键盘共用详情展开状态。 */
  const [open, setOpen] = useState(false);
  /** 鼠标离开后仍在面板内输入时保留展开。 */
  const dockRef = useRef<HTMLElement>(null);
  const popoverId = useId();
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  useNativeViewportOverlay(popoverRef, open);
  const steps = props.plan.steps;
  const inProgressIndex = steps.findIndex((step) => step.status === 'inProgress');
  const pendingIndex = steps.findIndex((step) => step.status === 'pending');
  const currentIndex = inProgressIndex >= 0 ? inProgressIndex : pendingIndex >= 0 ? pendingIndex : steps.length - 1;
  const current = steps[currentIndex];
  const summary = props.language === 'zh-CN' ? `第 ${currentIndex + 1} / ${steps.length} 步` : `Step ${currentIndex + 1} of ${steps.length}`;

  /** 回到进度条或进入详情时撤销待关闭动作。 */
  function cancelClose(): void {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }

  /** 恢复移入或聚焦后即时展开，不经过悬停等待。 */
  function show(): void {
    cancelClose();
    setOpen(true);
  }

  /** 离开后短暂保留，允许跨越进度条与详情之间的间隙。 */
  function scheduleClose(): void {
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      if (!dockRef.current?.contains(document.activeElement)) setOpen(false);
      closeTimerRef.current = null;
    }, 120);
  }

  /** 只有焦点离开整个计划区域才安排关闭。 */
  function handleBlur(event: FocusEvent<HTMLElement>): void {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    scheduleClose();
  }

  /** Escape 关闭详情并把焦点交回进度条。 */
  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    cancelClose();
    setOpen(false);
    triggerRef.current?.focus();
  }

  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    [],
  );

  if (steps.length === 0) return null;

  return (
    <section
      ref={dockRef}
      className="session-plan-dock"
      onFocusCapture={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) show();
      }}
      onBlurCapture={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {/* 外层保留居中布局和键盘处理；悬停仅覆盖可见进度条及其详情，左右留白不触发。 */}
      <div className="session-plan-progress" data-open={open || undefined} onPointerEnter={show} onPointerLeave={scheduleClose}>
        <Button unstyled ref={triggerRef} type="button" className="session-plan-trigger" aria-expanded={open} aria-controls={popoverId} onClick={show}>
          <ListChecks aria-hidden="true" weight="regular" />
          <span role="status" aria-live="polite" aria-atomic="true">
            <strong>{summary}</strong>
            <small>{current?.step}</small>
          </span>
          <CaretDown className="session-plan-caret" aria-hidden="true" weight="bold" />
        </Button>
        <div ref={popoverRef} id={popoverId} className="session-plan-popover" data-motion-surface="popover" hidden={!open} inert={!open} aria-hidden={!open}>
          <div className="session-plan-body">
            {props.plan.explanation ? <p className="zeus-fidelity-text">{props.plan.explanation}</p> : null}
            <ol>
              {steps.map((step, index) => {
                const StepIcon = step.status === 'completed' ? CheckCircle : step.status === 'inProgress' ? CircleNotch : Circle;
                return (
                  <li key={`${index}-${step.step}`} data-status={step.status}>
                    <span className="session-plan-step-icon" aria-hidden="true">
                      <StepIcon weight={step.status === 'completed' ? 'fill' : 'regular'} />
                    </span>
                    <span>{step.step}</span>
                    <small>{planStatusLabel(step.status, props.language)}</small>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}

export function isActiveSessionTurn(turn: NativeTurnSnapshot): boolean {
  return !turn.completedAt && (turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching');
}

/** 耗时沿用轮次计时与等待扣除规则，可直接嵌入处理过程按钮。 */
export function SessionTurnDuration(props: {
  turn: NativeTurnSnapshot;
  requests: NativePendingRequest[];
  language: SessionUiLanguage;
  fallback?: string;
  /** 正文可见后显示用时，真实轮次结束前继续沿用现有计时。 */
  replyVisible?: boolean;
  /** 活动顶栏只显示时长，状态由标题表达。 */
  compact?: boolean;
  /** 等待与短暂重连期间冻结顶栏时间。 */
  paused?: boolean;
  /** 时长实际可展示时附带的前置图标或分隔符，避免 duration 缺失时残留孤立节点。 */
  prefix?: ReactNode;
  /** 时长实际可展示时附带的后置分隔符，避免 duration 缺失时残留孤立分隔点。 */
  suffix?: ReactNode;
  /** 以统一指标原语包裹图标与时长，避免缺失时间时渲染空壳。 */
  wrapMetric?: boolean;
}) {
  /** 隐藏保留页暂停每秒计时器，切回可见时再立即校准。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  /** 只有活动轮次需要刷新当前时间。 */
  const [now, setNow] = useState(() => Date.now());
  /** 终态停止计时，回看历史时不继续增长。 */
  const active = isActiveSessionTurn(props.turn);
  /** 过程展示随正文切换，后台轮次的终态和结束时间继续由真实事件决定。 */
  const processing = active && !props.replyVisible;
  useEffect(() => {
    if (!active || !retainedVisible || props.paused) return;
    setNow(Date.now());
    /** 沿用每秒刷新频率。 */
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active, retainedVisible, props.paused]);
  /** 无有效起止时间时保留原有过程入口文案，不虚构耗时。 */
  const rawDuration = useMemo(() => turnDurationMs(props.turn, props.requests, now), [now, props.requests, props.turn]);
  /** 同一轮次跨快照与终态统一用稳定轮次身份，防止落盘完成时间略早于本地时钟时显示秒数倒退。 */
  const turnKey = props.turn.providerTurnId ?? props.turn.id;
  const [liveMaxDuration, setLiveMaxDuration] = useState<{ turnId: string; durationMs: number } | null>(() => (active && rawDuration !== null ? { turnId: turnKey, durationMs: rawDuration } : null));
  if (liveMaxDuration && liveMaxDuration.turnId !== turnKey) {
    setLiveMaxDuration(active && rawDuration !== null ? { turnId: turnKey, durationMs: rawDuration } : null);
  } else if (active && rawDuration !== null && (!liveMaxDuration || rawDuration > liveMaxDuration.durationMs)) {
    setLiveMaxDuration({ turnId: turnKey, durationMs: rawDuration });
  }
  const observedDuration = liveMaxDuration?.turnId === turnKey ? liveMaxDuration.durationMs : null;
  const duration = rawDuration === null ? null : observedDuration !== null ? Math.max(rawDuration, observedDuration) : rawDuration;
  if (duration === null) return props.fallback ?? null;
  /** 整秒向下取整，避免运行中提前半秒进位并与完成态时间错位。 */
  const totalSeconds = Math.max(0, Math.floor(duration / 1_000));
  /** 紧凑时长与参考布局一致。 */
  const value = formatDuration(totalSeconds);
  /** 失败原因由外置错误卡片承载，耗时入口只标出终态。 */
  const terminalStatus = props.turn.status === 'interrupted' || props.turn.status === 'failed' ? props.turn.status : 'completed';
  /** 状态文案随界面语言变化。 */
  const label = props.compact
    ? value
    : props.language === 'zh-CN'
      ? processing
        ? `处理中 ${value}`
        : terminalStatus === 'interrupted'
          ? `处理已中断（${value}）`
          : terminalStatus === 'failed'
            ? `处理失败（${value}）`
            : `用时 ${value}`
      : processing
        ? `Processing for ${value}`
        : terminalStatus === 'interrupted'
          ? `Interrupted after ${value}`
          : terminalStatus === 'failed'
            ? `Failed after ${value}`
            : `Took ${value}`;
  const content = (
    <>
      {props.prefix}
      <time className="session-turn-duration" dateTime={`PT${totalSeconds}S`} data-active={active || undefined} data-status={active ? 'active' : terminalStatus}>
        {label}
      </time>
      {props.suffix}
    </>
  );
  return props.wrapMetric ? <span className="session-process-metric">{content}</span> : content;
}

function operationCountLabel(count: number | undefined, language: SessionUiLanguage) {
  if (!count) return null;
  return language === 'zh-CN' ? `${count} 项操作` : `${count} ${count === 1 ? 'operation' : 'operations'}`;
}

/** 阶段和整轮共用用量指标；静态摘要里的指标可分别聚焦查看明细。 */
function ProcessUsageAtoms(props: { usage: ConversationTurnUsage; language: SessionUiLanguage; scope: 'turn' | 'stage'; focusable?: boolean }) {
  const summary = describeUsageMetrics(props.usage, props.language, props.scope);
  return (
    <>
      <span className="session-process-metric" data-icon-tooltip={summary.tokenLabel} aria-label={summary.tokenLabel} tabIndex={props.focusable ? 0 : undefined}>
        <MessageTokenIcon />
        <span>{summary.tokenText}</span>
      </span>
      {summary.costText ? (
        <span className="session-process-metric session-process-metric-cost" data-icon-tooltip={summary.costLabel} aria-label={summary.costLabel} tabIndex={props.focusable ? 0 : undefined}>
          <MessageCostIcon />
          <span>{summary.costText}</span>
        </span>
      ) : null}
    </>
  );
}

/** 正文和阶段按同一顺序展示已知的操作数、耗时、Token 和费用。 */
export function SessionProcessSummary(props: { id?: string; countLabel?: string | null; children?: ReactNode; language: SessionUiLanguage; usage?: ConversationTurnUsage | null; scope: 'turn' | 'stage'; focusableUsage?: boolean }) {
  return (
    <span className="session-turn-summary-parts" id={props.id}>
      {props.countLabel ? (
        <span className="session-process-metric is-primary">
          <StackSimple aria-hidden="true" weight="regular" />
          <span>{props.countLabel}</span>
        </span>
      ) : null}
      {props.children}
      {props.usage ? <ProcessUsageAtoms language={props.language} usage={props.usage} scope={props.scope} focusable={props.focusableUsage} /> : null}
    </span>
  );
}

/** 阶段轻槽展开后在顶部展示一行紧凑的输入/输出/费用明细。 */
function StageUsageBreakdownStrip(props: { usage: ConversationTurnUsage; language: SessionUiLanguage }) {
  const zh = props.language === 'zh-CN';
  const summary = describeUsageMetrics(props.usage, props.language, 'stage');
  if (!summary.inputCompact && !summary.outputCompact && !summary.costText) return null;
  return (
    <div className="session-process-usage-strip">
      {summary.inputCompact ? (
        <span>
          {zh ? '输入' : 'Input'} <strong>{summary.inputCompact}</strong>
        </span>
      ) : null}
      {summary.outputCompact ? (
        <span>
          {zh ? '输出' : 'Output'} <strong>{summary.outputCompact}</strong>
        </span>
      ) : null}
      {summary.costText ? (
        <span>
          {zh ? '费用' : 'Cost'} <strong>{summary.costText}</strong>
        </span>
      ) : null}
    </div>
  );
}

/** 独立运行提示和活动过程共用一行，首条工具到达时保持标题、时长、用量与圆点对齐。 */
export function SessionProcessStatusHeader(props: {
  titleText: string;
  language: SessionUiLanguage;
  waiting: boolean;
  paused: boolean;
  compacting: boolean;
  compactingRatio: number | null;
  leadingIcon?: ReactNode;
  turn?: NativeTurnSnapshot;
  requests?: NativePendingRequest[];
  itemCount?: number;
  usage?: ConversationTurnUsage | null;
}) {
  const countLabel = operationCountLabel(props.itemCount, props.language);
  return (
    <span className="session-process-header" data-waiting={props.waiting || undefined}>
      {props.leadingIcon ?? <span aria-hidden="true" className="session-live-beacon" data-state={props.waiting ? 'waiting' : 'running'} data-paused={props.paused || undefined} />}
      <SessionStatusTitle text={props.titleText} paused={props.paused} />
      {props.leadingIcon ? null : props.compacting ? (
        props.compactingRatio !== null ? (
          <progress className="session-inline-progress" value={props.compactingRatio} max={1} aria-label={props.titleText} />
        ) : (
          <span className="session-inline-progress is-indeterminate" aria-hidden="true" />
        )
      ) : props.turn || countLabel || props.usage ? (
        <span className="session-process-meta">
          {props.turn ? <SessionTurnDuration turn={props.turn} requests={props.requests ?? []} language={props.language} compact paused={props.paused} wrapMetric prefix={<Clock aria-hidden="true" weight="regular" />} /> : null}
          {countLabel ? (
            <span className="session-process-metric">
              <StackSimple aria-hidden="true" weight="regular" />
              <span>{countLabel}</span>
            </span>
          ) : null}
          {props.usage ? <ProcessUsageAtoms usage={props.usage} language={props.language} scope="turn" /> : null}
        </span>
      ) : null}
    </span>
  );
}

/** 阶段和整轮摘要共用一个入口，展开后在对应正文前阅读过程明细。 */
export function SessionTurnProcessDisclosure(props: {
  language: SessionUiLanguage;
  children: ReactNode;
  /** 与过程摘要并排的轮次入口在收起后仍保留。 */
  afterSummary?: ReactNode;
  /** 操作任务仍在执行时，用当前状态覆盖轮次用时。 */
  summaryLabel?: string;
  onOpen?: () => void | Promise<void>;
  /** 目录晚于用户展开抵达时，按同一持久分组补读一次。 */
  loadKey?: string;
  loading?: boolean;
  error?: string | null;
  /** 完成轮次的预览尚未齐全时只显示读取状态，不逐页展示递增数量。 */
  contentPending?: boolean;
  /** 入口可表达整轮处理过程或补载的轮次详情。 */
  labelKind?: 'process' | 'details';
  /** 整轮入口使用真实轮次用时，缺失时间时显示原文案。 */
  turn?: NativeTurnSnapshot;
  /** 计时扣除本轮等待用户回应的时间。 */
  requests?: NativePendingRequest[];
  /** 阶段与整轮入口共用的真实操作数量。 */
  itemCount?: number;
  /** 已结束阶段的操作摘要紧贴随后同轮的阶段说明。 */
  stageAttached?: boolean;
  /** 已闭合阶段真实耗时（毫秒）。 */
  stageDurationMs?: number | null;
  /** 本摘要对应的阶段或整轮账本。 */
  usage?: ConversationTurnUsage | null;
  /** 最终正文已经显示，用于切换用时文案，真实计时仍随轮次终态停止。 */
  replyVisible?: boolean;
  open?: boolean;
  /** 触发元素用于上层在内容增高时保持精确的阅读锚点。 */
  onOpenChange?: (open: boolean, trigger: HTMLButtonElement) => void;
  /** 活动尾段的状态按钮；其它阶段直接显示操作数或耗时。 */
  statusHeader?: ReactNode;
  /** 整理历史或长时间重连时，顶栏保留焦点，暂时收起全部明细。 */
  headerOnly?: boolean;
  /** 实时过程跨 key 切换为完成态时，延续信标收缩与 240ms 收口过渡。 */
  completedFromLive?: boolean;
  closingLiveStream?: { node: ReactNode; height: number };
  onClosingLiveStreamDone?: () => void;
  /** 全量关闭时才挂载最近操作；展开后焦点留在持续存在的顶栏按钮。 */
  renderLiveStream?: () => ReactNode;
}) {
  /** 未受外层控制的阶段列表保留独立开合选择。 */
  const [internalOpen, setInternalOpen] = useState(false);
  /** 受控整轮入口沿用时间线保存的开合状态。 */
  const open = !props.headerOnly && (props.open ?? internalOpen);
  /** 展开时读取最新回调，不因回调引用变化重复补载。 */
  const onOpenRef = useRef(props.onOpen);
  onOpenRef.current = props.onOpen;
  /** 固定内容区身份供原生按钮与辅助技术关联。 */
  const bodyId = useId();
  useEffect(() => {
    if (!open || !onOpenRef.current) return;
    void Promise.resolve(onOpenRef.current()).catch(() => undefined);
  }, [open, props.loadKey]);
  /** 数量由当前真实条目生成，作为阶段入口的固定摘要。 */
  const countLabel = operationCountLabel(props.itemCount, props.language);
  /** 轮次过程和补载详情共用同一个入口组件。 */
  const label =
    props.labelKind === 'details'
      ? props.language === 'zh-CN'
        ? open
          ? '收起轮次详情'
          : '查看轮次详情'
        : open
          ? 'Hide turn details'
          : 'View turn details'
      : props.language === 'zh-CN'
        ? open
          ? '收起处理过程'
          : '查看处理过程'
        : open
          ? 'Hide process'
          : 'View process';
  /** 阶段入口保持固定数量，整轮入口同时展示真实用时与操作数。 */
  const visibleCountLabel = props.labelKind !== 'details' ? countLabel : null;
  const stageDurationText = props.stageDurationMs != null && Number.isFinite(props.stageDurationMs) && props.stageDurationMs >= 0 ? formatDuration(Math.max(0, Math.floor(props.stageDurationMs / 1_000))) : null;
  const terminalAlert = props.turn?.status === 'interrupted' || props.turn?.status === 'failed';
  /** 悬停提示和无障碍名称仍说明查看或收起动作，并保留真实操作数量。 */
  const detailLabel = props.summaryLabel ?? countLabel;
  const accessibleLabel = detailLabel ? `${label}${props.language === 'zh-CN' ? '，' : ', '}${detailLabel}` : label;
  const useSlotSurface = !props.statusHeader && !props.headerOnly && !props.summaryLabel && props.labelKind !== 'details' && Boolean(props.stageAttached || props.replyVisible || visibleCountLabel || props.turn || props.usage);
  const durationNode =
    props.stageAttached && !terminalAlert ? (
      stageDurationText ? (
        <span className="session-process-metric">
          <Clock aria-hidden="true" weight="regular" />
          <span>{stageDurationText}</span>
        </span>
      ) : null
    ) : props.turn ? (
      <SessionTurnDuration
        turn={props.turn}
        requests={props.requests ?? []}
        language={props.language}
        compact={Boolean(visibleCountLabel && !terminalAlert && props.replyVisible)}
        fallback={visibleCountLabel || props.usage ? undefined : label}
        replyVisible={props.replyVisible}
        wrapMetric
        prefix={<Clock aria-hidden="true" weight="regular" />}
      />
    ) : null;
  const summaryContent = props.summaryLabel ?? (
    <SessionProcessSummary id={`${bodyId}-metrics`} countLabel={visibleCountLabel} language={props.language} usage={props.usage} scope={props.stageAttached ? 'stage' : 'turn'}>
      {!visibleCountLabel && ((props.stageAttached && !terminalAlert) || (!props.usage && !durationNode)) ? label : null}
      {durationNode}
    </SessionProcessSummary>
  );
  /** 展开/收起与活体流收口共用单一容器高度过渡，避免双容器互斥造成的 0ms 瞬塌与空白壳。 */
  const liveCollapseTiming = useMemo(() => ({ enterMs: 220, exitMs: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }), []);
  const liveOpen = !open && !props.headerOnly && Boolean(props.renderLiveStream);
  const panelOpen = !props.headerOnly && (open || liveOpen);
  const liveNode = liveOpen ? props.renderLiveStream?.() : null;
  const lastPanelModeRef = useRef<'expanded' | 'live'>(liveOpen ? 'live' : 'expanded');
  const lastLiveNodeRef = useRef<ReactNode>(null);
  if (open) {
    lastPanelModeRef.current = 'expanded';
    lastLiveNodeRef.current = null;
  } else if (liveOpen) {
    lastPanelModeRef.current = 'live';
    lastLiveNodeRef.current = liveNode;
  } else if (props.headerOnly) {
    lastLiveNodeRef.current = null;
  }
  useEffect(() => {
    if (panelOpen || !lastLiveNodeRef.current) return;
    const timer = window.setTimeout(() => {
      lastLiveNodeRef.current = null;
    }, 340);
    return () => window.clearTimeout(timer);
  }, [panelOpen]);
  const showExpandedBody = open || (!liveOpen && lastPanelModeRef.current === 'expanded');
  const liveContent = liveOpen ? liveNode : lastLiveNodeRef.current;
  const [handoffClosing, setHandoffClosing] = useState(() => Boolean(!liveOpen && !open && !props.headerOnly && props.closingLiveStream));
  const onClosingDoneRef = useRef(props.onClosingLiveStreamDone);
  onClosingDoneRef.current = props.onClosingLiveStreamDone;
  useEffect(() => {
    if (!handoffClosing) return;
    if (open || props.headerOnly || liveOpen) {
      setHandoffClosing(false);
      onClosingDoneRef.current?.();
      return;
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(
      () => {
        setHandoffClosing(false);
        onClosingDoneRef.current?.();
      },
      reduced ? 0 : 250,
    );
    return () => window.clearTimeout(timer);
  }, [handoffClosing, liveOpen, open, props.headerOnly]);
  /** 仅从实时运行态平滑转入完成态时播放信标收缩与耗时标题交接，冷开历史保持静止。 */
  const hadActiveHeaderRef = useRef(Boolean(props.completedFromLive));
  if (props.statusHeader || props.completedFromLive) hadActiveHeaderRef.current = true;
  const completingFromLive = !props.statusHeader && !terminalAlert && hadActiveHeaderRef.current;
  function setExpanded(next: boolean, trigger: HTMLButtonElement) {
    if (props.open === undefined) setInternalOpen(next);
    props.onOpenChange?.(next, trigger);
  }
  const panelContent = showExpandedBody ? (
    <div className="session-turn-process-body">
      {props.loading || (props.contentPending && !props.error) ? (
        <p className="session-v2-page-status" role="status" aria-live="polite">
          {props.language === 'zh-CN' ? '正在读取处理过程…' : 'Loading process…'}
        </p>
      ) : null}
      {!props.contentPending && props.stageAttached && props.usage ? <StageUsageBreakdownStrip usage={props.usage} language={props.language} /> : null}
      {props.contentPending ? null : props.children}
      {props.error ? (
        <p className="session-v2-page-error" role="alert">
          <VisibleApplicationError error={props.error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
        </p>
      ) : null}
    </div>
  ) : liveContent ? (
    <div className="session-live-collapse-content" data-closing={!liveOpen || undefined}>
      {liveContent}
    </div>
  ) : null;
  return (
    <section
      className="session-turn-process"
      data-label-kind={props.labelKind ?? 'process'}
      data-open={open || undefined}
      data-active={Boolean(props.statusHeader) || undefined}
      data-slot={useSlotSurface || undefined}
      data-before-message={(useSlotSurface && (props.stageAttached || props.replyVisible)) || undefined}
      aria-busy={props.loading || undefined}
    >
      <div className="session-turn-process-control">
        <Button
          unstyled
          type="button"
          aria-label={props.headerOnly ? undefined : accessibleLabel}
          aria-describedby={props.usage && useSlotSurface ? `${bodyId}-metrics` : undefined}
          data-icon-tooltip={props.headerOnly ? undefined : accessibleLabel}
          aria-expanded={props.headerOnly ? undefined : open}
          aria-controls={props.headerOnly ? undefined : bodyId}
          aria-disabled={props.headerOnly || undefined}
          tabIndex={props.headerOnly ? -1 : undefined}
          onClick={props.headerOnly ? undefined : (event) => setExpanded(!open, event.currentTarget)}
        >
          {terminalAlert ? (
            <span aria-hidden="true" className="session-live-beacon" data-state={props.turn?.status} />
          ) : completingFromLive ? (
            <span aria-hidden="true" className="session-live-beacon is-completing" data-state="completed" />
          ) : null}
          {props.statusHeader ?? <span className={completingFromLive ? 'session-turn-duration-handoff' : undefined}>{summaryContent}</span>}
          {props.headerOnly ? null : <CaretDown className="session-turn-process-caret" aria-hidden="true" weight="bold" />}
        </Button>
        {props.afterSummary}
      </div>
      {!open && !props.headerOnly && handoffClosing && props.closingLiveStream ? (
        <div className="session-live-collapse-content is-handoff-closing" data-closing="true" style={{ '--session-collapse-from': `${props.closingLiveStream.height}px` } as CSSProperties} aria-hidden="true">
          {props.closingLiveStream.node}
        </div>
      ) : null}
      {!props.headerOnly && (
        <Collapsible id={bodyId} open={panelOpen} animateHeight heightMotionTiming={liveCollapseTiming}>
          {showExpandedBody && useSlotSurface ? (
            <div className="session-turn-process-scroll" role="region" aria-label={countLabel ?? (props.language === 'zh-CN' ? '处理过程' : 'Process details')} tabIndex={0}>
              {panelContent}
            </div>
          ) : (
            panelContent
          )}
        </Collapsible>
      )}
    </section>
  );
}

function activityImageResources(items: NativeSessionItemBuffer[]): ConversationResource[] {
  const resources = items.flatMap((item) => item.resources).filter(isImageResource);
  const unique = new Map<string, ConversationResource>();
  for (const resource of resources)
    unique.set(
      resource.id,
      resource.presentation === 'card'
        ? resource
        : {
            ...resource,
            presentation: 'card',
          },
    );
  return [...unique.values()];
}

/** 按读取路径去重；无法确认名称时保留技能计数，绝不显示目录哈希。 */
function activitySkillNames(items: NativeSessionItemBuffer[]): Array<string | null> {
  /** 不同技能可以同名，读取同一个文件则只计一次。 */
  const names = new Map<string, string | null>();
  for (const item of items)
    for (const action of commandActions(item)) {
      /** 只把读取技能入口识别为技能活动，搜索或写入仍按原动作显示。 */
      const path = primitive(action.path ?? action.filePath)?.replace(/\\/gu, '/');
      if (normalizeType(primitive(action.type) ?? '') !== 'read' || !path || !/(^|\/)SKILL\.md$/u.test(path)) continue;
      /** 未冻结的技能继续使用具名目录；不透明目录统一等待真实名称。 */
      const directory = path.split('/').at(-2);
      names.set(path, primitive(action.skillName) ?? (directory && !/^[a-f0-9]{24,64}$/iu.test(directory) ? directory : null));
    }
  return [...names.values()];
}

/** 实时行和展开详情共享技能标题，未知名称不回退到内部目录标识。 */
export function activityItemTitle(item: NativeSessionItemBuffer, language: SessionUiLanguage): string {
  /** 原生工具按来源、动作和真实结果展示，内部名称留在详情。 */
  const nativeTitle = nativeActivityTitle(item, language === 'zh-CN');
  if (nativeTitle) return nativeTitle;
  /** 非成功结果不再沿用“已读取”“已编辑”等成功式措辞。 */
  const outcome = activityOutcome(item);
  if (outcome !== 'completed' && outcome !== 'running') {
    /** 失败状态仍保留原命令或文件目标，便于直接定位问题。 */
    const target = commandText(item.payload.command) ?? primitive(item.payload.path ?? item.payload.filePath ?? commandActions(item)[0]?.path ?? item.payload.toolName ?? item.payload.tool);
    return `${activityOutcomeLabel(outcome, language === 'zh-CN')} · ${target ? truncate(singleLine(target), 120) : language === 'zh-CN' ? '操作' : 'Operation'}`;
  }
  const skills = activitySkillNames([item]);
  if (skills.length > 0) {
    const active = item.status !== 'completed' && item.status !== 'failed';
    /** 未解析名称不泄漏哈希，多技能仍保留实际数量。 */
    const label = skills.every(Boolean) ? skills.join(language === 'zh-CN' ? '、' : ', ') : skills.length > 1 ? String(skills.length) : '';
    return language === 'zh-CN' ? `${active ? '正在读取' : '已读取'}${label ? ` ${label} ` : ''}技能` : `${active ? 'Reading' : 'Read'} ${label ? `${label} ` : ''}${skills.length === 1 ? 'skill' : 'skills'}`;
  }
  const payload = item.payload;
  const type = normalizeType(item.type);
  if (type === 'contextcompaction') {
    const active = item.status !== 'completed' && item.status !== 'failed';
    return language === 'zh-CN' ? (active ? '正在整理较早对话以继续工作' : '已整理较早对话') : active ? 'Organizing earlier conversation to continue' : 'Organized earlier conversation';
  }
  if (type === 'commandexecution' || type === 'command') {
    const actionTitle = commandActionTitle(item, language);
    if (actionTitle) return actionTitle;
    const command = singleLine(commandText(payload.command) ?? item.text.trim());
    const prefix = commandStatusPrefix(item.status, language);
    return command ? `${prefix} ${truncate(command, 120)}` : language === 'zh-CN' ? `${prefix}命令` : `${prefix} command`;
  }
  if (type === 'websearch') {
    const query = primitive(payload.query);
    return query ? (language === 'zh-CN' ? `搜索 ${query}` : `Searched ${query}`) : language === 'zh-CN' ? '搜索网页' : 'Searched the web';
  }
  if (type === 'imageview') return language === 'zh-CN' ? '查看图片' : 'Viewed image';
  if (type === 'filechange' || type === 'file') {
    const path = primitive(payload.path ?? payload.filePath);
    const active = item.status !== 'completed' && item.status !== 'failed';
    return path
      ? language === 'zh-CN'
        ? `${active ? '正在编辑' : '已编辑'} ${path}`
        : `${active ? 'Changing' : 'Changed'} ${path}`
      : language === 'zh-CN'
        ? active
          ? '正在编辑文件'
          : '已编辑文件'
        : active
          ? 'Changing file'
          : 'Changed file';
  }
  const tool = primitive(payload.toolName ?? payload.name ?? payload.server);
  const progress = presentationLiveText(item);
  if (progress) return progress;
  const active = item.status !== 'completed' && item.status !== 'failed';
  return tool ? (language === 'zh-CN' ? `${active ? '正在使用' : '已使用'} ${tool}` : `${active ? 'Using' : 'Used'} ${tool}`) : language === 'zh-CN' ? (active ? '正在使用工具' : '已使用工具') : active ? 'Using tool' : 'Used tool';
}

/** 统一拆分全类型操作为「动词 + 等宽主目标 + 相对目录上下文」，不再退化成单色平文本。 */
function activityStructuredTitle(
  item: NativeSessionItemBuffer,
  title: string,
  target: ReturnType<typeof activityItemTarget>,
  outcome: ReturnType<typeof activityOutcome>,
  language: SessionUiLanguage,
): { verb: string; primary: string; context?: string; tooltip: string } | null {
  if (target && target.resource.kind !== 'file') return null;
  const action = commandActions(item)[0];
  const type = normalizeType(item.type);
  const cwd = primitive(item.payload.cwd)?.replace(/\\/gu, '/').replace(/\/$/u, '');
  const relativePath = (raw: string) => {
    const normalized = raw.replace(/\\/gu, '/').replace(/\/$/u, '');
    return cwd && normalized.startsWith(`${cwd}/`) ? normalized.slice(cwd.length + 1) : normalized.replace(/^.*\/\.zeus-worktrees\/[^/]+\/[^/]+\/[^/]+\//u, '');
  };
  if (outcome !== 'completed' && outcome !== 'running') {
    const rawTarget = commandText(item.payload.command) ?? primitive(item.payload.path ?? item.payload.filePath ?? action?.path ?? item.payload.toolName ?? item.payload.tool);
    if (!rawTarget) return null;
    return { verb: activityOutcomeLabel(outcome, language === 'zh-CN'), primary: truncate(singleLine(rawTarget), 120), tooltip: title };
  }
  const filePath =
    target?.title ?? (type === 'filechange' || type === 'file' ? primitive(item.payload.path ?? item.payload.filePath) : ['read', 'listFiles', 'search'].includes(String(action?.type)) ? primitive(action?.path ?? action?.filePath) : null);
  if (filePath) {
    const rel = relativePath(filePath);
    const parts = rel.split('/').filter(Boolean);
    const name = parts.pop() ?? rel;
    const directory = parts.join('/');
    const suffix = title.endsWith(filePath) ? filePath : truncate(filePath, 120);
    const verb = target?.prefix ?? (title.endsWith(suffix) ? title.slice(0, -suffix.length).trimEnd() : commandStatusPrefix(item.status, language));
    if (verb && name) return { verb, primary: name, context: directory || undefined, tooltip: filePath };
  }
  if (type === 'commandexecution' || type === 'command') {
    const cmd = singleLine(commandText(item.payload.command) ?? item.text.trim());
    if (cmd) {
      const verb = commandStatusPrefix(item.status, language);
      const relCwd = cwd ? relativePath(cwd) : undefined;
      return { verb, primary: truncate(cmd, 120), context: relCwd && !relCwd.startsWith('/') ? relCwd : undefined, tooltip: cmd };
    }
  }
  if (type === 'websearch') {
    const query = primitive(item.payload.query);
    if (query) return { verb: language === 'zh-CN' ? '搜索' : 'Searched', primary: truncate(query, 120), tooltip: title };
  }
  const tool = primitive(item.payload.toolName ?? item.payload.name ?? item.payload.server);
  if (tool && !nativeActivityTool(item.payload)) {
    const active = item.status !== 'completed' && item.status !== 'failed';
    const verb = language === 'zh-CN' ? (active ? '正在使用' : '已使用') : active ? 'Using' : 'Used';
    return { verb, primary: tool, tooltip: title };
  }
  return null;
}

/** 仅按真实载荷字段生成结果微徽标，绝不虚构统计数字，也不与前缀失败动词重复。 */
function activityItemBadge(
  item: NativeSessionItemBuffer,
  detail: ReturnType<typeof activityItemDetail>,
  outcome: ReturnType<typeof activityOutcome>,
  imageCount: number,
  hasStructuredVerb: boolean,
  language: SessionUiLanguage,
): { label: string; tone: 'neutral' | 'info' | 'fail' } | null {
  if (outcome === 'running') return null;
  const zh = language === 'zh-CN';
  /** 仅真正失败标红退出码；无匹配隐藏行尾退出码，已终止与已取消改为中性徽章。 */
  if (detail && detail.exitCode !== null && outcome !== 'no_matches') {
    return { label: zh ? `退出码 ${detail.exitCode}` : `Exit ${detail.exitCode}`, tone: outcome === 'failed' ? 'fail' : 'neutral' };
  }
  if (outcome !== 'completed') return hasStructuredVerb ? null : { label: activityOutcomeLabel(outcome, zh), tone: outcome === 'failed' ? 'fail' : 'neutral' };
  if (imageCount > 0) return { label: zh ? `${imageCount} 张图像` : `${imageCount} ${imageCount === 1 ? 'image' : 'images'}`, tone: 'info' };
  const durationMs = typeof item.payload.durationMs === 'number' && Number.isFinite(item.payload.durationMs) && item.payload.durationMs > 0 ? item.payload.durationMs : null;
  if (durationMs !== null) {
    return { label: durationMs < 1_000 ? `${Math.round(durationMs)}ms` : `${(durationMs / 1_000).toFixed(1)}s`, tone: 'neutral' };
  }
  return null;
}

/** 细粒度操作语义，用于完成态轻色阶图标区分（编辑/搜索/读取/命令）。 */
function activitySemanticKind(item: NativeSessionItemBuffer): 'edit' | 'search' | 'read' | 'command' | 'context' | 'tool' {
  const type = normalizeType(item.type);
  if (type === 'filechange' || type === 'file') return 'edit';
  if (type === 'websearch') return 'search';
  if (type === 'contextcompaction') return 'context';
  if (type === 'commandexecution' || type === 'command') {
    const actionType = primitive(commandActions(item)[0]?.type);
    if (actionType === 'search') return 'search';
    if (actionType === 'read' || actionType === 'listFiles') return 'read';
    return 'command';
  }
  return 'tool';
}

function lastNonEmptyLine(text: string): string | null {
  const lines = text.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = lines[index]!.trim();
    if (trimmed) return truncate(trimmed, 140);
  }
  return null;
}

function looksLikeUnifiedDiff(text: string): boolean {
  return /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/mu.test(text) || (/^--- /mu.test(text) && /^\+\+\+ /mu.test(text));
}

function activityItemTarget(
  item: NativeSessionItemBuffer,
  language: SessionUiLanguage,
): {
  prefix: string;
  label: string;
  title: string;
  resource: ConversationResource;
} | null {
  // 原生标题已经包含来源、目标和动作，资源链接不能将其覆盖为“已使用”。
  if (nativeActivityTool(item.payload)) return null;
  const resource = item.resources.find((candidate) => candidate.kind === 'file' || candidate.kind === 'website');
  if (!resource) return null;
  const type = normalizeType(item.type);
  const actionType = normalizeType(primitive(commandActions(item)[0]?.type) ?? '');
  const active = isLiveActivityItem(item);
  const prefix =
    language === 'zh-CN'
      ? type === 'filechange' || type === 'file'
        ? active
          ? '正在编辑'
          : '已编辑'
        : type === 'imageview'
          ? active
            ? '正在查看'
            : '已查看'
          : actionType === 'read' || actionType === 'listfiles'
            ? active
              ? '正在读取'
              : '已读取'
            : type === 'websearch' || actionType === 'search'
              ? active
                ? '正在搜索'
                : '已搜索'
              : active
                ? '正在使用'
                : '已使用'
      : type === 'filechange' || type === 'file'
        ? active
          ? 'Editing'
          : 'Edited'
        : type === 'imageview'
          ? active
            ? 'Viewing'
            : 'Viewed'
          : actionType === 'read' || actionType === 'listfiles'
            ? active
              ? 'Reading'
              : 'Read'
            : type === 'websearch' || actionType === 'search'
              ? active
                ? 'Searching'
                : 'Searched'
              : active
                ? 'Using'
                : 'Used';
  return {
    prefix: ['completed', 'running'].includes(activityOutcome(item)) ? prefix : activityOutcomeLabel(activityOutcome(item), language === 'zh-CN'),
    label: resource.displayName,
    title: resource.kind === 'file' ? resource.projectRelativePath : resource.url,
    resource,
  };
}

/** 实时行与历史行共用图标，按文件、目录、命令、上下文整理及编辑操作显示对应轮廓。 */
function activityItemIcon(item: NativeSessionItemBuffer) {
  /** 名称必须命中原生注册命名空间才显示操作环境图标。 */
  const tool = nativeActivityTool(item.payload);
  if (tool) return tool.kind === 'browser' ? GlobeSimple : Desktop;
  if (activitySkillNames([item]).length > 0) return Cube;
  const type = normalizeType(item.type);
  if (type === 'commandexecution' || type === 'command') {
    const actionType = primitive(commandActions(item)[0]?.type);
    if (actionType === 'read') return FileText;
    if (actionType === 'listFiles') return FolderOpen;
    if (actionType === 'search') return MagnifyingGlass;
    return Terminal;
  }
  if (type === 'websearch') return MagnifyingGlass;
  if (type === 'imageview') return Image;
  if (type === 'contextcompaction') return StackSimple;
  if (type === 'filechange' || type === 'file') return NotePencil;
  if (type === 'mcptoolcall') return Plugs;
  if (type === 'dynamictoolcall' || type === 'toolcall' || type === 'tool') return Toolbox;
  return Toolbox;
}

/** 仅对 ACP 命令条目剥离固定输出包装头，不影响普通工具与非 ACP 运行时。 */
function isAcpCommandItem(item: Pick<NativeSessionItemBuffer, 'type' | 'payload' | 'protocolFamily'>): boolean {
  const type = normalizeType(item.type);
  return (type === 'commandexecution' || type === 'command') && isAcpActivityPayload(item.payload, item.protocolFamily);
}

/** 预览字段为空时仍保留不可变详情句柄的展开入口，点击后才读取全文。 */
function activityItemDetail(item: NativeSessionItemBuffer): {
  command: string | null;
  cwd: string | null;
  output: string | null;
  /** 非零退出码保留在详情，避免把终止误解为运行成功。 */
  exitCode: number | null;
} | null {
  /** 原始工具身份保留在展开详情，摘要不暴露内部命名。 */
  const nativeTool = nativeActivityTool(item.payload);
  const command = commandText(item.payload.command) ?? (nativeTool ? `zeus_${nativeTool.kind}.${nativeTool.method}` : null);
  const cwd = primitive(item.payload.cwd);
  /** 原生工具的文本返回同样可以展开，图片仍走已有资源预览。 */
  const nativeOutput = Array.isArray(item.payload.contentItems)
    ? item.payload.contentItems
        .filter(isRecord)
        .filter((part) => part.type === 'inputText')
        .map((part) => primitive(part.text) ?? '')
        .join('\n')
    : null;
  const toolResult = activityToolResult(item);
  const rawOutput = primitive(item.payload.aggregatedOutput ?? item.payload.output ?? item.payload.stdout ?? item.payload.stderr) ?? toolResult?.projection ?? nativeOutput ?? presentationLiveText(item);
  const cleanedOutput = rawOutput && isAcpCommandItem(item) ? stripAcpCommandOutput(rawOutput) : rawOutput;
  const output = cleanedOutput && cleanedOutput.trim() ? cleanedOutput : null;
  /** 正常完成不增加冗余字段，异常退出保留准确整数。 */
  const exitCode = Number.isInteger(item.payload.exitCode) && item.payload.exitCode !== 0 ? (item.payload.exitCode as number) : null;
  /** 历史长记录可能在命令字段前截断，缺少预览不代表没有可读取的详情。 */
  const deferredDetail = item.payload.v2ContentTruncated === true && typeof item.payload.v2ContentHandle === 'string' && Boolean(item.payload.v2ContentHandle);
  return command || cwd || output || exitCode !== null || deferredDetail || toolResult?.projectionTruncated ? { command, cwd, output, exitCode } : null;
}

function commandActionTitle(item: NativeSessionItemBuffer, language: SessionUiLanguage): string | null {
  const action = commandActions(item)[0];
  const actionType = primitive(action?.type);
  if (!actionType) return null;
  const target = primitive(action?.path ?? action?.filePath ?? action?.query ?? action?.pattern);
  const active = item.status !== 'completed' && item.status !== 'failed';
  if (actionType === 'read' || actionType === 'listFiles') {
    const verb = language === 'zh-CN' ? (active ? '正在读取' : '已读取') : active ? 'Reading' : 'Read';
    return target ? `${verb} ${truncate(target, 120)}` : language === 'zh-CN' ? `${verb}文件` : `${verb} files`;
  }
  if (actionType === 'search') {
    const verb = language === 'zh-CN' ? (active ? '正在搜索' : '已搜索') : active ? 'Searching' : 'Searched';
    return target ? `${verb} ${truncate(target, 120)}` : language === 'zh-CN' ? `${verb}文件` : `${verb} files`;
  }
  return null;
}

function presentationLiveText(item: NativeSessionItemBuffer): string | null {
  const presentation = isRecord(item.payload.presentation) ? item.payload.presentation : {};
  return primitive(presentation.liveText);
}

function commandActions(item: NativeSessionItemBuffer): Record<string, unknown>[] {
  return Array.isArray(item.payload.commandActions) ? item.payload.commandActions.filter(isRecord) : [];
}

function commandText(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()));
    return parts.length > 0 ? parts.join(' ') : null;
  }
  return primitive(value);
}

function commandStatusPrefix(status: string, language: SessionUiLanguage): string {
  if (language === 'zh-CN') return status === 'completed' ? '已运行' : status === 'failed' ? '运行失败' : '正在运行';
  return status === 'completed' ? 'Ran' : status === 'failed' ? 'Failed' : 'Running';
}

function planStatusLabel(status: 'pending' | 'inProgress' | 'completed', language: SessionUiLanguage): string {
  if (language === 'zh-CN') return status === 'completed' ? '已完成' : status === 'inProgress' ? '进行中' : '待处理';
  return status === 'completed' ? 'Completed' : status === 'inProgress' ? 'In progress' : 'Pending';
}

function turnDurationMs(turn: NativeTurnSnapshot, requests: NativePendingRequest[], now: number): number | null {
  if (!turn.startedAt) return null;
  // 已结束但缺少结束时间时不以当前时间代替，避免历史耗时持续增长。
  if (!isActiveSessionTurn(turn) && !turn.completedAt) return null;
  const startedAt = Date.parse(turn.startedAt);
  const endedAt = turn.completedAt ? Date.parse(turn.completedAt) : now;
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) return null;
  const waitIntervals = requests
    .filter((request) => request.turnId === turn.id || (turn.providerTurnId !== null && request.turnId === turn.providerTurnId))
    .flatMap((request) => {
      const waitStartedAt = Date.parse(request.createdAt);
      const waitEndedAt = request.resolvedAt ? Date.parse(request.resolvedAt) : endedAt;
      if (!Number.isFinite(waitStartedAt) || !Number.isFinite(waitEndedAt)) return [];
      const intervalStart = Math.max(startedAt, waitStartedAt);
      const intervalEnd = Math.min(endedAt, waitEndedAt);
      return intervalEnd > intervalStart ? [{ start: intervalStart, end: intervalEnd }] : [];
    })
    .sort((left, right) => left.start - right.start || left.end - right.end);
  let waitingMs = 0;
  let mergedStart = -1;
  let mergedEnd = -1;
  for (const interval of waitIntervals) {
    if (mergedStart < 0) {
      mergedStart = interval.start;
      mergedEnd = interval.end;
      continue;
    }
    if (interval.start <= mergedEnd) {
      mergedEnd = Math.max(mergedEnd, interval.end);
      continue;
    }
    waitingMs += mergedEnd - mergedStart;
    mergedStart = interval.start;
    mergedEnd = interval.end;
  }
  if (mergedStart >= 0) waitingMs += mergedEnd - mergedStart;
  return Math.max(0, endedAt - startedAt - waitingMs);
}

/** 所有语言共用紧凑时长单位，状态词仍由界面语言决定。 */
export function formatDuration(totalSeconds: number): string {
  /** 超过一小时仍保留小时部分。 */
  const hours = Math.floor(totalSeconds / 3_600);
  /** 分钟只显示当前小时内的余量。 */
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  /** 秒始终显示，便于短轮次识别。 */
  const seconds = totalSeconds % 60;
  return [hours > 0 ? `${hours}h` : null, minutes > 0 || hours > 0 ? `${minutes}m` : null, `${seconds}s`].filter(Boolean).join(' ');
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

function singleLine(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function normalizeType(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s_\-/]+/g, '');
}

function primitive(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
