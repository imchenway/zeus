import { type CSSProperties, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRightIcon as ArrowRight } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CheckIcon as Check } from '@phosphor-icons/react/dist/csr/Check';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PaperclipIcon as Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip';
import { QuestionIcon as Question } from '@phosphor-icons/react/dist/csr/Question';
import { TerminalWindowIcon as TerminalWindow } from '@phosphor-icons/react/dist/csr/TerminalWindow';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { isAcpAgentKind, parseCanonicalRequestUserInputQuestions } from '@zeus/shared';
import { openExternalHttpsUrlInMain } from '../appShellBridge.js';
import { MotionPresence } from '../ui/MotionPresence.js';
import { FullAccessConfirmation } from './PermissionModeControl.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { NativeConversationAttachment, NativePendingRequest, NativePermissionMode } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { conversationAttachmentIdentity, ConversationComposerAttachments } from './ConversationComposerAttachments.js';
import { useConversationInputResources } from './useConversationInputResources.js';

export interface RequestQuestionOption {
  label: string;
  description: string;
}

export interface RequestQuestion {
  id: string;
  header: string;
  question: string;
  kind: 'single' | 'multiple' | 'freeform';
  secret: boolean;
  allowOther: boolean;
  options: RequestQuestionOption[];
}

export type PendingRequestKind = 'command' | 'file' | 'permissions' | 'request_user_input' | 'mcp' | 'unknown';
export type SupportedRequestDecision = 'accept' | 'acceptWithExecpolicyAmendment' | 'acceptForSession' | 'decline' | 'cancel';

export interface PendingRequestSurfaceProps {
  request: NativePendingRequest;
  language: SessionUiLanguage;
  busy?: boolean;
  error?: string | null;
  autoFocus?: boolean;
  onRespond: (requestId: string, response: Record<string, unknown>) => void | Promise<void>;
  /** 先保存后续轮次的完全访问模式，再批准当前请求。 */
  onRespondWithFullAccess?: (requestId: string, response: Record<string, unknown>) => void | Promise<void>;
  permissionMode?: NativePermissionMode;
  filePaths?: readonly string[];
  onSnooze?: () => void | Promise<void>;
  onChooseAttachments?: () => Promise<NativeConversationAttachment[]>;
  answerAttachmentsSupported?: boolean;
}

const OTHER_ANSWER = '__other__';
const ANSWER_SHORTCUT_PROTECTION_MS = 1_000;
const DIRECT_ANSWER_SHORTCUTS = ['1', '2', '3'] as const;
const supportedDecisionOrder: SupportedRequestDecision[] = ['accept', 'acceptWithExecpolicyAmendment', 'acceptForSession', 'decline', 'cancel'];

const labels = {
  'zh-CN': {
    approval: '需要审批',
    input: '需要你的回答',
    accept: '允许一次',
    acceptWithExecpolicyAmendment: '允许类似命令',
    acceptForSession: '本会话允许',
    decline: '拒绝',
    cancel: '取消',
    submit: '提交回答',
    other: '其他',
    otherPlaceholder: '提出其他做法',
    impact: '影响',
    secret: '敏感回答用于本次请求，不显示在对话记录中。',
    responding: '正在提交',
    unsupported: '不支持的请求类型',
    unsupportedHelp: 'Zeus 无法安全识别此请求，因此不会提供允许操作。',
    invalidMcp: 'MCP 响应 JSON 无效',
    invalidMcpHelp: 'Zeus 无法验证这个请求的内容或链接是否有效，因此暂时不能允许，只能拒绝或取消。',
    mcpResponse: 'MCP 结构化回答 JSON',
    mcpUrl: '打开 MCP 请求页面',
    mcpUrlOpenFailed: '无法打开 MCP 请求页面，请重试。',
    incompleteApproval: '审批详情不完整',
    incompleteApprovalHelp: 'Zeus 无法确认命令或文件目标，因此只提供拒绝或取消操作。',
    approvalUnavailable: '当前请求无法允许',
    approvalUnavailableHelp: '运行时未提供可验证的允许选项，因此只提供拒绝或取消操作。',
    fileTargetUnavailable: '文件目标尚未同步',
    fileTargetUnavailableHelp: 'Zeus 暂时无法确认本次修改的文件目标，因此只提供拒绝或取消操作。',
    fileTargetOutsideProject: '文件不在当前项目内',
    fileTargetOutsideProjectHelp: 'Zeus 只允许审批当前项目内可审计的文件；以下项目外目标只能拒绝或取消。',
    fileTargetProviderScope: '无法确认申请访问的范围',
    fileTargetProviderScopeHelp: '这个请求申请访问整个 AI 工具的工作范围，超出了当前项目的文件权限，因此不能允许。',
    cwd: '工作目录',
    mode: '当前模式',
    required: '必填',
    terminal: '终端',
    fileChange: '文件变更',
    runCommand: '运行命令',
    editFiles: '编辑文件',
    toolQuestion: '允许调用这个工具吗？',
    readFiles: '读取文件',
    readQuestion: '允许读取这些文件吗？',
    commandQuestion: '是否允许 Zeus 运行以下命令？',
    fileQuestion: '是否允许 Zeus 编辑以下文件？',
    moreFiles: (count: number) => `另有 ${count} 个文件`,
    grantOptions: '授权选项',
    similarCommandRule: '适用规则',
    fullAccess: '完全访问权限',
    fullAccessScope: '立即开启完全访问，当前轮次与后续轮次均无需逐次批准',
    allEditScope: '本次对话中，后续只会自动允许已确认属于当前项目的文件访问；项目外文件仍会被拒绝。',
  },
  'en-US': {
    approval: 'Approval required',
    input: 'Input required',
    accept: 'Allow once',
    acceptWithExecpolicyAmendment: 'Allow similar commands',
    acceptForSession: 'Allow for session',
    decline: 'Decline',
    cancel: 'Cancel',
    submit: 'Submit answers',
    other: 'Other',
    otherPlaceholder: 'Suggest another approach',
    impact: 'Impact',
    secret: 'Sensitive answers are used for this request and are not shown in the conversation history.',
    responding: 'Submitting',
    unsupported: 'Unsupported request type',
    unsupportedHelp: 'Zeus cannot identify this request safely, so no allow action is available.',
    invalidMcp: 'Invalid MCP response payload',
    invalidMcpHelp: 'Zeus cannot validate this request’s content or link. Approval is unavailable; you can decline or cancel.',
    mcpResponse: 'MCP structured response JSON',
    mcpUrl: 'Open MCP request page',
    mcpUrlOpenFailed: 'Could not open the MCP request page. Please try again.',
    incompleteApproval: 'Incomplete approval details',
    incompleteApprovalHelp: 'Zeus cannot verify the command or file target, so only decline or cancel actions are available.',
    approvalUnavailable: 'Approval unavailable',
    approvalUnavailableHelp: 'The runtime did not provide a verifiable allow option for this request, so only decline or cancel actions are available.',
    fileTargetUnavailable: 'File target not yet available',
    fileTargetUnavailableHelp: 'Zeus cannot yet verify the file target for this change. Only decline or cancel actions are available.',
    fileTargetOutsideProject: 'File is outside the current project',
    fileTargetOutsideProjectHelp: 'Zeus only permits auditable files inside the current project. The targets below can only be declined or cancelled.',
    fileTargetProviderScope: 'Cannot verify the requested access',
    fileTargetProviderScopeHelp: 'This request asks for access across the AI tool’s working area, beyond this project’s file permissions. It cannot be approved.',
    cwd: 'Working directory',
    mode: 'Current mode',
    required: 'Required',
    terminal: 'Terminal',
    fileChange: 'File changes',
    runCommand: 'Run command',
    editFiles: 'Edit files',
    toolQuestion: 'Allow this tool call?',
    readFiles: 'Read files',
    readQuestion: 'Allow access to these files?',
    commandQuestion: 'Allow Zeus to run the following command?',
    fileQuestion: 'Allow Zeus to edit the following files?',
    moreFiles: (count: number) => `${count} more file${count === 1 ? '' : 's'}`,
    grantOptions: 'Grant options',
    similarCommandRule: 'Applies to',
    fullAccess: 'Full access',
    fullAccessScope: 'Enable full access immediately for this turn and future turns',
    allEditScope: 'During this conversation, only verified file access within the current project will be allowed automatically. Access outside the project will still be denied.',
  },
} as const;

export function PendingRequestSurface(props: PendingRequestSurfaceProps) {
  const copy = labels[props.language];
  const kind = requestKind(props.request);
  const questions = useMemo(() => normalizeRequestQuestions(props.request), [props.request]);
  const [mcpResponseJson, setMcpResponseJson] = useState('{}');
  const [mcpUrlError, setMcpUrlError] = useState<string | null>(null);
  const firstControlRef = useRef<HTMLInputElement | HTMLButtonElement | null>(null);
  const isRui = kind === 'request_user_input';
  const hasDetails = isRui ? questions.length > 0 : hasPendingRequestDetails(props.request);
  const decisions = supportedRequestDecisions(props.request);
  const autofocusDecision = defaultAutofocusDecision(decisions);

  useEffect(() => {
    if (props.autoFocus === false) return;
    firstControlRef.current?.focus();
  }, [autofocusDecision, hasDetails, props.autoFocus, props.request.id, questions.length]);

  async function openMcpUrl(url: string): Promise<void> {
    setMcpUrlError(null);
    try {
      const result = await openExternalHttpsUrlInMain({ zeus: typeof window === 'undefined' ? undefined : window.zeus, url });
      if (!result.opened) setMcpUrlError(copy.mcpUrlOpenFailed);
    } catch {
      setMcpUrlError(copy.mcpUrlOpenFailed);
    }
  }

  if (kind === 'unknown') {
    return (
      <section className="session-pending-request session-pending-request-unsupported" role="status">
        <strong>{copy.unsupported}</strong>
        <p>{copy.unsupportedHelp}</p>
        <pre className="session-request-preview">{props.request.type}</pre>
      </section>
    );
  }

  if (!hasDetails) return null;

  if (!isRui) {
    if (kind === 'command' || kind === 'file') {
      const filePaths = kind === 'file' ? approvalFilePaths(props.request, props.filePaths) : [];
      const approvalIssue = approvalIssueFor(props.request, props.language, filePaths, decisions);
      const compactDecisions = approvalIssue ? decisions.filter(isFailClosedDecision) : decisions;
      return (
        <CompactApprovalPanel
          request={props.request}
          kind={kind}
          language={props.language}
          decisions={compactDecisions}
          filePaths={filePaths}
          busy={props.busy === true}
          error={props.error}
          autoFocus={props.autoFocus !== false}
          approvalIssue={approvalIssue}
          permissionMode={props.permissionMode ?? 'read-only'}
          onDecision={(decision) => props.onRespond(props.request.id, buildPendingRequestResponse(props.request, { decision: [decision] }))}
          // 工作安排只确认当前指派，不提供顺带修改会话权限的入口。
          onAllowFullAccess={
            props.onRespondWithFullAccess && !props.request.payload.taskWorkAssignment ? () => void props.onRespondWithFullAccess?.(props.request.id, buildPendingRequestResponse(props.request, { decision: ['accept'] })) : undefined
          }
        />
      );
    }
    const canonicalMcpMode = kind === 'mcp' ? mcpRequestMode(props.request) : null;
    const acceptsMcpJson = canonicalMcpMode === 'form' || canonicalMcpMode === 'openai/form';
    const mcpUrl = canonicalMcpMode === 'url' ? safeMcpUrl(props.request) : null;
    const mcpResponseValid = !acceptsMcpJson || isMcpResponseContentValid(props.request, mcpResponseJson);
    const invalidMcp = kind === 'mcp' && (!hasValidMcpResponsePayload(props.request) || !mcpResponseValid);
    return (
      <section className="session-pending-request session-approval-request" aria-busy={props.busy || undefined}>
        <fieldset disabled={props.busy}>
          <legend>{copy.approval}</legend>
          <p className="session-request-impact">
            <strong>{copy.impact}</strong>
            <span className="zeus-fidelity-text">{requestImpact(props.request, props.language)}</span>
          </p>
          <p className="session-request-mode">
            <strong>{copy.mode}</strong>
            <span>{permissionModeLabel(props.permissionMode ?? 'read-only', props.language)}</span>
          </p>
          <pre className="session-request-preview">{requestPreview(props.request, copy.cwd)}</pre>
          {acceptsMcpJson ? (
            <label className="session-mcp-response">
              <span>{copy.mcpResponse}</span>
              {/* 结构化响应保留原文，不能由列表编辑改写 JSON。 */}
              <textarea data-markdown-lists="off" value={mcpResponseJson} onChange={(event) => setMcpResponseJson(event.currentTarget.value)} spellCheck={false} />
            </label>
          ) : null}
          {mcpUrl ? (
            <Button unstyled type="button" className="session-mcp-url" onClick={() => openMcpUrl(mcpUrl)}>
              {copy.mcpUrl}
            </Button>
          ) : null}
          {invalidMcp ? (
            <p className="session-request-invalid" role="alert">
              <strong>{copy.invalidMcp}</strong>
              <span>{copy.invalidMcpHelp}</span>
            </p>
          ) : null}
          {props.error || mcpUrlError ? (
            <p className="session-request-invalid" role="alert">
              <VisibleApplicationError error={props.error ?? mcpUrlError} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
            </p>
          ) : null}
          <div className="session-request-actions">
            {decisions.map((decision) => (
              <Button
                unstyled
                key={decision}
                ref={decision === autofocusDecision ? (firstControlRef as React.RefObject<HTMLButtonElement>) : undefined}
                type="button"
                disabled={decision === 'accept' && !mcpResponseValid}
                className={decision === 'accept' || decision === 'acceptForSession' ? 'session-request-accept' : 'session-request-decline'}
                onClick={() => props.onRespond(props.request.id, buildPendingRequestResponse(props.request, { decision: [decision], ...(acceptsMcpJson ? { mcpContent: [mcpResponseJson] } : {}) }))}
              >
                {props.busy ? copy.responding : copy[decision]}
              </Button>
            ))}
          </div>
        </fieldset>
      </section>
    );
  }

  return <RequestUserInputPanel {...props} questions={questions} />;
}

interface CompactApprovalPanelProps {
  request: NativePendingRequest;
  kind: 'command' | 'file';
  language: SessionUiLanguage;
  decisions: SupportedRequestDecision[];
  filePaths: readonly string[];
  busy: boolean;
  error?: string | null;
  autoFocus: boolean;
  approvalIssue: { title: string; help: string } | null;
  permissionMode: NativePermissionMode;
  onDecision: (decision: SupportedRequestDecision) => void;
  /** 完全访问属于会话设置，不伪造成引擎支持的审批决定。 */
  onAllowFullAccess?: () => void;
}

function CompactApprovalPanel(props: CompactApprovalPanelProps) {
  const copy = labels[props.language];
  const [menuOpen, setMenuOpen] = useState(false);
  /** 确认完全访问前保持请求待审批。 */
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);
  const menuId = useId();
  /** 顶层菜单锚点只供 CSS 定位，不依赖滚动容器裁切边界。 */
  const menuAnchor = `--approval-menu-${menuId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const failClosedRef = useRef<HTMLButtonElement | null>(null);
  const grantDecisions = props.decisions.filter((decision) => !isFailClosedDecision(decision));
  const hasAllowOnce = grantDecisions.includes('accept');
  const amendment = advertisedExecpolicyAmendmentDecision(props.request);
  const failClosedDecision = props.decisions.includes('decline') ? 'decline' : props.decisions.includes('cancel') ? 'cancel' : null;
  /** 只在本次确实可批准且提供持久化入口时展示完全访问。 */
  const menuDecisions: Array<SupportedRequestDecision | 'full-access'> = [
    ...grantDecisions,
    ...(hasAllowOnce && !props.approvalIssue && props.onAllowFullAccess ? (['full-access'] as const) : []),
    ...(props.kind === 'command' && props.decisions.includes('cancel') && failClosedDecision !== 'cancel' ? (['cancel'] as const) : []),
  ];
  const hasMenu = menuDecisions.length > (hasAllowOnce ? 1 : 0);
  const extraFailClosedDecision = grantDecisions.length === 0 && failClosedDecision === 'decline' && props.decisions.includes('cancel') ? 'cancel' : null;

  useEffect(() => {
    if (props.autoFocus) failClosedRef.current?.focus();
  }, [props.autoFocus, props.request.id]);

  useEffect(() => {
    if (props.busy) closeMenu();
  }, [props.busy]);

  function closeMenu(): void {
    const element = menuRef.current;
    if (element?.matches(':popover-open')) element.hidePopover();
    setMenuOpen(false);
  }

  function choose(decision: SupportedRequestDecision): void {
    closeMenu();
    props.onDecision(decision);
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      // 子说明浮层打开时交由原生 Escape 先关闭说明，再按一次才收起菜单。
      if (menuRef.current?.querySelector(':popover-open')) return;
      event.preventDefault();
      closeMenu();
      menuTriggerRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    /** 说明按钮与授权按钮共用键盘导航，避免焦点进入说明后跳错选项。 */
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      items[(current + delta + items.length) % items.length]?.focus();
    }
  }

  const commandPreview = commandApprovalPreview(props.request, copy.cwd);
  const nativeOperation = isAcpAgentKind(props.request.payload.agentKind) && props.request.payload.nativeTool === true;
  const readFiles = props.kind === 'file' && props.request.payload.fileAccess === 'read';
  const label = nativeOperation ? (stringValue(props.request.payload.toolName) ?? copy.approval) : readFiles ? copy.readFiles : props.kind === 'command' ? copy.runCommand : copy.editFiles;
  const question = nativeOperation ? copy.toolQuestion : readFiles ? copy.readQuestion : props.kind === 'command' ? copy.commandQuestion : copy.fileQuestion;
  const mode = permissionModeLabel(props.permissionMode, props.language);
  const Icon = props.kind === 'command' ? TerminalWindow : PencilSimple;
  return (
    <section className="session-pending-request session-approval-request is-compact-approval" aria-busy={props.busy || undefined}>
      <fieldset disabled={props.busy}>
        <legend className="sr-only">{copy.approval}</legend>
        <header className="session-compact-approval-heading">
          <span className="session-compact-approval-identity">
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </span>
          <span className="session-compact-approval-mode" data-icon-tooltip={`${copy.mode}: ${mode}`}>
            {mode}
          </span>
        </header>
        <h2 className="session-compact-approval-question zeus-fidelity-text">{question}</h2>
        {props.error ? (
          <p className="session-request-invalid" role="alert">
            <VisibleApplicationError error={props.error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
          </p>
        ) : null}
        {props.approvalIssue ? (
          <p className="session-request-invalid" role="alert">
            <strong>{props.approvalIssue.title}</strong>
            <span>{props.approvalIssue.help}</span>
          </p>
        ) : null}
        <div className="session-compact-approval-decision-row">
          <div className="session-compact-approval-target">
            {props.kind === 'file' ? (
              props.filePaths.length > 0 ? (
                <FileApprovalTargetList paths={props.filePaths} moreLabel={copy.moreFiles} />
              ) : null
            ) : (
              <div className="session-command-approval-target">
                <pre className="session-request-preview" role="region" aria-label={label} tabIndex={0}>
                  {commandPreview.command}
                </pre>
                {commandPreview.cwd ? (
                  <div className="session-compact-approval-cwd">
                    <span>{copy.cwd}</span>
                    <code data-icon-tooltip={commandPreview.cwd}>{commandPreview.cwd}</code>
                  </div>
                ) : null}
              </div>
            )}
          </div>
          <div className="session-compact-approval-actions" role="group" aria-label={copy.approval}>
            {failClosedDecision ? (
              <Button unstyled ref={failClosedRef} type="button" className="session-request-decline" onClick={() => choose(failClosedDecision)}>
                {copy[failClosedDecision]}
              </Button>
            ) : null}
            {hasAllowOnce || grantDecisions.length > 0 ? (
              <div className="session-approval-grant-control" style={hasMenu ? { anchorName: menuAnchor } : undefined}>
                {hasAllowOnce ? (
                  <Button unstyled type="button" className="session-request-accept" onClick={() => choose('accept')}>
                    {props.busy ? copy.responding : copy.accept}
                  </Button>
                ) : (
                  <Button unstyled ref={menuTriggerRef} type="button" className="session-request-grant-menu-trigger" aria-controls={menuId} aria-expanded={menuOpen} aria-haspopup="menu" popoverTarget={menuId}>
                    {copy.grantOptions}
                    <CaretDown aria-hidden="true" size={12} weight="bold" />
                  </Button>
                )}
                {hasAllowOnce && hasMenu ? (
                  <>
                    <span className="session-approval-grant-divider" aria-hidden="true" />
                    <Button
                      unstyled
                      data-icon-tooltip={copy.grantOptions}
                      ref={menuTriggerRef}
                      type="button"
                      className="session-request-grant-chevron"
                      aria-label={copy.grantOptions}
                      aria-controls={menuId}
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      popoverTarget={menuId}
                    >
                      <CaretDown aria-hidden="true" size={12} weight="bold" />
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
            {hasMenu ? (
              <div
                ref={menuRef}
                id={menuId}
                popover="auto"
                className="session-approval-grant-menu"
                role="menu"
                style={{ positionAnchor: menuAnchor }}
                onToggle={(event) => {
                  const opened = event.currentTarget.matches(':popover-open');
                  setMenuOpen(opened);
                  if (opened) window.requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
                }}
                onKeyDown={handleMenuKeyDown}
              >
                {menuDecisions.map((decision) => {
                  /** 选项说明只在行尾图标中展开，不占菜单正文。 */
                  const help =
                    decision === 'full-access'
                      ? copy.fullAccessScope
                      : decision === 'acceptWithExecpolicyAmendment' && amendment
                        ? `${copy.similarCommandRule}: ${amendment.acceptWithExecpolicyAmendment.execpolicy_amendment.join(' ')}`
                        : props.kind === 'file' && decision === 'acceptForSession'
                          ? copy.allEditScope
                          : null;
                  /** 说明按钮使用准确的选项名称，不参与审批提交。 */
                  const title = decision === 'full-access' ? copy.fullAccess : copy[decision];
                  return (
                    <div key={decision} className="session-approval-grant-menu-row" role="none">
                      <Button
                        unstyled
                        type="button"
                        role="menuitem"
                        className="session-approval-grant-menu-item"
                        data-danger={decision === 'full-access' || undefined}
                        onClick={() => {
                          if (decision === 'full-access') {
                            closeMenu();
                            setConfirmingFullAccess(true);
                          } else choose(decision);
                        }}
                      >
                        <span className="session-approval-grant-menu-label">{title}</span>
                      </Button>
                      {help && menuOpen ? <ApprovalDecisionHelp title={title} description={help} /> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            <MotionPresence>
              {confirmingFullAccess ? (
                <FullAccessConfirmation
                  language={props.language}
                  onDismiss={() => {
                    setConfirmingFullAccess(false);
                    menuTriggerRef.current?.focus();
                  }}
                  onConfirm={() => {
                    setConfirmingFullAccess(false);
                    return props.onAllowFullAccess?.();
                  }}
                />
              ) : null}
            </MotionPresence>
            {extraFailClosedDecision ? (
              <Button unstyled type="button" className="session-request-decline" onClick={() => choose(extraFailClosedDecision)}>
                {copy[extraFailClosedDecision]}
              </Button>
            ) : null}
          </div>
        </div>
      </fieldset>
    </section>
  );
}

/** 标题旁的说明使用原生浮层，鼠标、键盘和点击均可查看，不触发授权。 */
function ApprovalDecisionHelp(props: { title: string; description: string }) {
  /** 每个说明独立关联其原生浮层。 */
  const id = useId();
  /** 锚点身份只供 CSS 定位，不包含命令正文。 */
  const anchor = `--approval-help-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  /** 原生浮层从菜单裁剪区域进入顶层。 */
  const popoverRef = useRef<HTMLDivElement | null>(null);
  /** 焦点进入说明时保留内容，离开后自动收起。 */
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /** 授权说明复用全局悬停等待，原生点击打开行为不变。 */
  const hoverIntent = useHoverIntent(() => popoverRef.current?.showPopover());
  return (
    <span
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch' && event.buttons === 0) hoverIntent.schedule(event.currentTarget);
      }}
      onPointerLeave={() => {
        hoverIntent.cancel();
        if (document.activeElement !== buttonRef.current) popoverRef.current?.hidePopover();
      }}
    >
      <Button
        unstyled
        ref={buttonRef}
        type="button"
        role="menuitem"
        className="session-approval-grant-info"
        aria-label={`${props.title} · ${props.description}`}
        aria-describedby={id}
        popoverTarget={id}
        popoverTargetAction="show"
        style={{ anchorName: anchor }}
        onClick={hoverIntent.cancel}
        onFocus={(event) => {
          hoverIntent.cancel();
          if (event.currentTarget.matches(':focus-visible')) popoverRef.current?.showPopover();
        }}
        onBlur={() => {
          hoverIntent.cancel();
          popoverRef.current?.hidePopover();
        }}
      >
        <WarningCircle aria-hidden="true" />
      </Button>
      <div ref={popoverRef} id={id} popover="auto" role="tooltip" className="session-approval-grant-help" style={{ positionAnchor: anchor }}>
        {props.description}
      </div>
    </span>
  );
}

function FileApprovalTargetList(props: { paths: readonly string[]; moreLabel: (count: number) => string }) {
  const visiblePaths = props.paths.slice(0, 4);
  const remainingCount = props.paths.length - visiblePaths.length;
  return (
    <div className="session-file-approval-targets">
      <ul>
        {visiblePaths.map((path) => {
          const parts = approvalPathParts(path);
          return (
            <li key={path}>
              <code tabIndex={0} data-file-path={path} data-icon-tooltip={path}>
                <span className="session-file-approval-directory">{parts.directory}</span>
                <span className="session-file-approval-name">{parts.name}</span>
              </code>
            </li>
          );
        })}
      </ul>
      {remainingCount > 0 ? <small>{props.moreLabel(remainingCount)}</small> : null}
    </div>
  );
}

function approvalFilePaths(request: NativePendingRequest, linkedPaths: readonly string[] | undefined): string[] {
  const audit = fileApprovalAudit(request);
  if (audit) return audit.paths;
  const nativePaths = isAcpAgentKind(request.payload.agentKind) && Array.isArray(request.payload.paths) ? request.payload.paths : [];
  const candidates = [request.payload.path, request.payload.filePath, request.payload.targetPath, ...nativePaths, ...(linkedPaths ?? [])];
  return [...new Set(candidates.flatMap((value) => (typeof value === 'string' && value.trim() ? [value.trim()] : [])))];
}

function approvalIssueFor(request: NativePendingRequest, language: SessionUiLanguage, filePaths: readonly string[], decisions: readonly SupportedRequestDecision[]): { title: string; help: string } | null {
  const copy = labels[language];
  /** 运行时未提供任何允许决定时显式说明，避免界面只剩拒绝/取消却无原因。 */
  const noGrantIssue = decisions.every(isFailClosedDecision) ? { title: copy.approvalUnavailable, help: copy.approvalUnavailableHelp } : null;
  if (requestKind(request) === 'command') {
    return hasCompleteApprovalDetails(request) ? noGrantIssue : { title: copy.incompleteApproval, help: copy.incompleteApprovalHelp };
  }
  const audit = fileApprovalAudit(request);
  if (!audit) {
    return hasCompleteApprovalDetails(request) && filePaths.length > 0 ? noGrantIssue : { title: copy.incompleteApproval, help: copy.incompleteApprovalHelp };
  }
  if (audit.status === 'auditable' && filePaths.length > 0) return noGrantIssue;
  if (audit.status === 'outside_project') return { title: copy.fileTargetOutsideProject, help: copy.fileTargetOutsideProjectHelp };
  if (audit.status === 'provider_root_scope') return { title: copy.fileTargetProviderScope, help: copy.fileTargetProviderScopeHelp };
  return { title: copy.fileTargetUnavailable, help: copy.fileTargetUnavailableHelp };
}

function fileApprovalAudit(request: NativePendingRequest): NativePendingRequest['fileApproval'] | null {
  const audit = request.fileApproval;
  if (!audit || !['auditable', 'outside_project', 'provider_root_scope', 'unavailable'].includes(audit.status) || !Array.isArray(audit.paths)) return null;
  return audit;
}

function approvalPathParts(path: string): { directory: string; name: string } {
  const match = /^(.*[\\/])([^\\/]+)$/.exec(path);
  return match ? { directory: match[1]!, name: match[2]! } : { directory: '', name: path };
}

interface RequestUserInputActionsProps {
  /** 资源导入期间不切题或关闭表单，正文输入保持可用。 */
  resourcesProcessing?: boolean;
  language: SessionUiLanguage;
  questionIndex: number;
  questionCount: number;
  responding: boolean;
  currentComplete: boolean;
  allComplete: boolean;
  showSubmit: boolean;
  style?: CSSProperties;
  onPrevious: () => void;
  onSkip: () => void;
  /** 异步历史问题可明确改为新消息发送。 */
  submitLabel?: string;
  /** 异步提问只收起表单，不提交跳过回答。 */
  dismissLabel?: string;
}

function RequestUserInputActions(props: RequestUserInputActionsProps) {
  const zh = props.language === 'zh-CN';
  return (
    <div className="session-rui-inline-actions" role="group" aria-label={zh ? '询问操作' : 'Question actions'} style={props.style}>
      {props.questionIndex > 0 ? (
        <Button unstyled type="button" disabled={props.resourcesProcessing} onClick={props.onPrevious}>
          {zh ? '上一个' : 'Previous'}
        </Button>
      ) : null}
      <Button unstyled type="button" disabled={props.resourcesProcessing} onClick={props.onSkip}>
        {props.dismissLabel ?? (zh ? '跳过' : 'Skip')}
      </Button>
      {props.showSubmit ? (
        <Button unstyled type="submit" disabled={!props.currentComplete || (props.questionIndex === props.questionCount - 1 && !props.allComplete)}>
          {props.responding ? (zh ? '正在提交' : 'Submitting') : props.questionIndex === props.questionCount - 1 ? (props.submitLabel ?? (zh ? '提交' : 'Submit')) : zh ? '继续' : 'Continue'}
        </Button>
      ) : null}
    </div>
  );
}

/** 同步与异步询问共用的表单；不持有服务端请求或审批权限。 */
export interface RequestUserInputPanelProps extends Omit<PendingRequestSurfaceProps, 'request'> {
  request: Pick<NativePendingRequest, 'id' | 'expiresAt' | 'autoResolutionState'>;
  questions: RequestQuestion[];
  /** 异步回答在 Provider 确认前保留草稿。 */
  retainDraft?: boolean;
  /** 同一表单被明确重新打开时，使用本次请求重放焦点。 */
  focusRequest?: object;
  /** 历史轮次的答复通过明确的新消息动作发送。 */
  submitLabel?: string;
  /** 异步面板收起只改变展示，不产生跳过请求。 */
  onDismiss?: () => void;
}

/** 复用原问题表单、草稿、选项和自由输入，不伪造同步请求。 */
export function RequestUserInputPanel(props: RequestUserInputPanelProps) {
  const zh = props.language === 'zh-CN';
  const copy = labels[props.language];
  const restored = useMemo(() => restoreRuiDraft(props.request.id, props.questions), [props.questions, props.request.id]);
  const [answers, setAnswers] = useState<Record<string, string[]>>(restored.answers);
  const [otherAnswers, setOtherAnswers] = useState<Record<string, string>>(restored.otherAnswers);
  const [answerAttachments, setAnswerAttachments] = useState<Record<string, NativeConversationAttachment[]>>(restored.answerAttachments);
  const [resourceError, setResourceError] = useState<unknown>(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [remainingMs, setRemainingMs] = useState(() => requestRemainingMs(props.request));
  const [locallyResponding, setLocallyResponding] = useState(false);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const freeformRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const otherAnswerRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const attachmentTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const answerShortcutsEnabledRef = useRef(false);
  const snoozedRef = useRef(props.request.autoResolutionState === 'snoozed');
  const snoozePromiseRef = useRef<Promise<void> | null>(null);
  const [, setLocallySnoozed] = useState(snoozedRef.current);
  const currentQuestion = props.questions[Math.min(questionIndex, props.questions.length - 1)]!;
  const selectedValues = answers[currentQuestion.id] ?? [];
  const currentOtherAnswer = otherAnswers[currentQuestion.id] ?? '';
  const currentAttachments = answerAttachments[currentQuestion.id] ?? [];
  const currentComplete = questionAnswerComplete(currentQuestion, selectedValues, otherAnswers[currentQuestion.id], currentAttachments);
  const allComplete = areRequiredRequestAnswersComplete(props.questions, answers, otherAnswers, answerAttachments);
  const responding = props.busy === true || locallyResponding;
  const hasSensitiveDraft = props.questions.some((question) => question.secret && ((answers[question.id] ?? []).some((value) => Boolean(value.trim())) || Boolean(otherAnswers[question.id]?.trim())));
  const otherSelected = selectedValues.includes(otherAnswerControlValue(currentQuestion));
  const answerAttachmentsEnabled = props.answerAttachmentsSupported !== false && !currentQuestion.secret && (currentQuestion.kind === 'freeform' || currentQuestion.allowOther);
  const actionsPlacement = currentQuestion.kind === 'freeform' ? 'freeform' : currentQuestion.allowOther ? 'other' : 'options';
  /** 单选预设答案点击即提交；自由输入和多选仍保留提交按钮。 */
  const showSubmitAction = currentQuestion.kind !== 'single' || otherSelected;

  const inputResources = useConversationInputResources({
    attachments: currentAttachments,
    language: props.language === 'zh-CN' ? 'zh-CN' : 'en',
    textareaRef: attachmentTextareaRef,
    text: currentQuestion.kind === 'freeform' ? (selectedValues[0] ?? '') : currentOtherAnswer,
    disabled: responding || !answerAttachmentsEnabled,
    onTextChange: (value) => {
      if (currentQuestion.kind === 'freeform') {
        setAnswers((current) => ({ ...current, [currentQuestion.id]: [value] }));
      } else {
        setOtherAnswers((current) => ({ ...current, [currentQuestion.id]: value }));
      }
    },
    onAddAttachments: (attachments) => {
      setResourceError(null);
      void snooze();
      if (currentQuestion.kind !== 'freeform' && !otherSelected) {
        const controlValue = otherAnswerControlValue(currentQuestion);
        setAnswers((current) => updateQuestionAnswers(current, currentQuestion, controlValue, true));
      }
      setAnswerAttachments((current) => ({ ...current, [currentQuestion.id]: mergeAnswerAttachments(current[currentQuestion.id] ?? [], attachments) }));
    },
    onError: setResourceError,
  });

  useEffect(() => {
    if (props.autoFocus === false) return;
    if (currentQuestion.kind === 'freeform') freeformRef.current?.focus();
    else optionRefs.current[0]?.focus();
  }, [currentQuestion.id, currentQuestion.kind, props.autoFocus, props.focusRequest, props.request.id]);

  useEffect(() => {
    // 询问可能在用户连续输入时异步替换会话输入框；固定保护期内不接受任何答题快捷键。
    answerShortcutsEnabledRef.current = false;
    const timer = window.setTimeout(() => {
      answerShortcutsEnabledRef.current = true;
    }, ANSWER_SHORTCUT_PROTECTION_MS);
    return () => {
      window.clearTimeout(timer);
      answerShortcutsEnabledRef.current = false;
    };
  }, [props.request.id]);

  useEffect(() => {
    persistRuiDraft(props.request.id, props.questions, answers, otherAnswers, answerAttachments);
  }, [answerAttachments, answers, otherAnswers, props.questions, props.request.id]);

  useEffect(() => {
    window.zeus?.notifySensitiveRequestDraft?.({ requestId: props.request.id, present: hasSensitiveDraft });
    return () => window.zeus?.notifySensitiveRequestDraft?.({ requestId: props.request.id, present: false });
  }, [hasSensitiveDraft, props.request.id]);

  useEffect(() => {
    if (!props.request.expiresAt || props.request.autoResolutionState !== 'scheduled') return;
    const update = () => setRemainingMs(requestRemainingMs(props.request));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [props.request]);

  function snooze(): Promise<void> {
    if (snoozePromiseRef.current) return snoozePromiseRef.current;
    if (snoozedRef.current || props.request.autoResolutionState !== 'scheduled' || !props.onSnooze) return Promise.resolve();
    snoozedRef.current = true;
    setLocallySnoozed(true);
    const pending = Promise.resolve(props.onSnooze()).catch(() => undefined);
    snoozePromiseRef.current = pending;
    return pending;
  }

  async function finish(nextAnswers = answers, nextOtherAnswers = otherAnswers, nextAttachments = answerAttachments): Promise<void> {
    if (responding || inputResources.processing) return;
    setLocallyResponding(true);
    try {
      await (snoozePromiseRef.current ?? Promise.resolve());
      const activeAttachments = activeRequestAnswerAttachments(props.questions, nextAnswers, nextAttachments);
      if (props.retainDraft) persistRuiDraft(props.request.id, props.questions, nextAnswers, nextOtherAnswers, activeAttachments);
      await props.onRespond(props.request.id, buildQuestionResponse(props.questions, nextAnswers, nextOtherAnswers, activeAttachments, props.language));
      if (!props.retainDraft) clearRuiDraft(props.request.id);
    } catch (failure) {
      setResourceError(failure);
    } finally {
      setLocallyResponding(false);
    }
  }

  function advance(nextAnswers = answers, nextOtherAnswers = otherAnswers, nextAttachments = answerAttachments): void | Promise<void> {
    // 导入期间不能切题，否则完成的附件可能被放到另一题。
    if (inputResources.processing) return;
    if (questionIndex < props.questions.length - 1) setQuestionIndex((value) => value + 1);
    else if (areRequiredRequestAnswersComplete(props.questions, nextAnswers, nextOtherAnswers, nextAttachments)) return finish(nextAnswers, nextOtherAnswers, nextAttachments);
  }

  /** 单选点击确认当前答案并推进，多选点击只切换勾选状态。 */
  function selectOption(optionLabel: string): void | Promise<void> {
    if (responding) return;
    snooze();
    /** 草稿恢复或提交失败后，再次点击同一单选答案也应直接发送。 */
    const checked = currentQuestion.kind !== 'multiple' || !selectedValues.includes(optionLabel);
    const nextAnswers = updateQuestionAnswers(answers, currentQuestion, optionLabel, checked);
    const switchingFromOther = currentQuestion.kind === 'single' && optionLabel !== otherAnswerControlValue(currentQuestion) && currentAttachments.length > 0;
    const nextAttachments = switchingFromOther ? { ...answerAttachments, [currentQuestion.id]: [] } : answerAttachments;
    setAnswers(nextAnswers);
    if (switchingFromOther) {
      setAnswerAttachments(nextAttachments);
    }
    if (currentQuestion.kind === 'single' && optionLabel !== otherAnswerControlValue(currentQuestion)) return advance(nextAnswers, otherAnswers, nextAttachments);
  }

  /** 仅移除当前草稿的引用，不删除可能仍被已发送消息使用的副本。 */
  function removeAnswerAttachment(questionId: string, attachment: NativeConversationAttachment): void {
    setAnswerAttachments((current) => ({
      ...current,
      [questionId]: (current[questionId] ?? []).filter((candidate) => conversationAttachmentIdentity(candidate) !== conversationAttachmentIdentity(attachment)),
    }));
  }

  function handleAnswerInputKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
    // 自由输入拥有完整键盘事件，不能让数字键、方向键或 Enter 冒泡成答案面板快捷操作。
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      const otherControl = currentQuestion.allowOther ? optionRefs.current[currentQuestion.options.length] : null;
      if (otherControl) otherControl.focus();
      else event.currentTarget.blur();
      return;
    }
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    if (event.shiftKey && event.currentTarget instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    if (currentComplete && !responding) advance();
  }

  function handleKeyboard(event: KeyboardEvent<HTMLElement>): void {
    // 即使后续新增输入控件时遗漏局部处理，外层也不能把编辑按键解释成答案快捷键。
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
    const targetIsAnswerButton = event.target instanceof HTMLButtonElement && optionRefs.current.includes(event.target);
    const hasModifier = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
    const directOptionIndex = hasModifier ? -1 : DIRECT_ANSWER_SHORTCUTS.indexOf(event.key as (typeof DIRECT_ANSWER_SHORTCUTS)[number]);
    const isArrowShortcut = !hasModifier && (event.key === 'ArrowDown' || event.key === 'ArrowUp');
    const isEnterShortcut = event.key === 'Enter' && targetIsAnswerButton;

    // 原生按钮会用空格生成点击；答案行统一只允许 Enter 激活键盘当前项。
    if ((event.key === ' ' || event.key === 'Spacebar') && targetIsAnswerButton) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if ((directOptionIndex >= 0 || isArrowShortcut || isEnterShortcut) && !answerShortcutsEnabledRef.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (isEnterShortcut && hasModifier) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (directOptionIndex >= 0) {
      const index = directOptionIndex;
      const option = optionRefs.current[index];
      if (option) {
        event.preventDefault();
        option.click();
      }
      return;
    }
    if (!isArrowShortcut) return;
    const available = optionRefs.current.filter((entry): entry is HTMLButtonElement => Boolean(entry));
    if (available.length === 0) return;
    event.preventDefault();
    const activeIndex = available.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    available[(activeIndex + delta + available.length) % available.length]?.focus();
  }

  function handleKeyboardKeyUp(event: KeyboardEvent<HTMLElement>): void {
    if ((event.key !== ' ' && event.key !== 'Spacebar') || !(event.target instanceof HTMLButtonElement) || !optionRefs.current.includes(event.target)) return;
    // Chromium 在 keyup 阶段完成按钮的空格激活；再次阻止默认行为，避免生成延迟点击。
    event.preventDefault();
    event.stopPropagation();
  }

  async function skip(): Promise<void> {
    if (responding || inputResources.processing) return;
    if (props.onDismiss) {
      props.onDismiss();
      return;
    }
    setLocallyResponding(true);
    try {
      await (snoozePromiseRef.current ?? Promise.resolve());
      await props.onRespond(props.request.id, { type: 'userInput', answers: {} });
      if (!props.retainDraft) clearRuiDraft(props.request.id);
    } finally {
      setLocallyResponding(false);
    }
  }

  function activateOtherAnswer(): void {
    const controlValue = otherAnswerControlValue(currentQuestion);
    if (!selectedValues.includes(controlValue)) selectOption(controlValue);
    window.requestAnimationFrame(() => otherAnswerRef.current?.focus());
  }

  function renderActions(style?: CSSProperties) {
    return (
      <RequestUserInputActions
        resourcesProcessing={inputResources.processing}
        language={props.language}
        questionIndex={questionIndex}
        questionCount={props.questions.length}
        responding={responding}
        currentComplete={currentComplete && !inputResources.processing}
        allComplete={allComplete}
        showSubmit={showSubmitAction}
        submitLabel={props.submitLabel}
        dismissLabel={props.onDismiss ? (zh ? '稍后回答' : 'Answer later') : undefined}
        style={style}
        onPrevious={() => {
          if (inputResources.processing) return;
          void snooze();
          setQuestionIndex((value) => Math.max(0, value - 1));
        }}
        onSkip={() => skip()}
      />
    );
  }

  return (
    <section className="session-request-user-input-surface" onKeyDown={handleKeyboard} onKeyUp={handleKeyboardKeyUp}>
      <p className="session-question-status" role="status">
        <Question aria-hidden="true" />
        {responding ? (zh ? '正在处理回答' : 'Processing response') : zh ? `正在询问 ${props.questions.length} 个问题` : `Asking ${props.questions.length} question${props.questions.length === 1 ? '' : 's'}`}
        {props.questions.length > 1 ? (
          <small>
            {questionIndex + 1}/{props.questions.length}
          </small>
        ) : null}
        {remainingMs !== null && !snoozedRef.current ? <small>{zh ? `${Math.max(0, Math.ceil(remainingMs / 1_000))} 秒后自动跳过` : `Auto-skip in ${Math.max(0, Math.ceil(remainingMs / 1_000))}s`}</small> : null}
      </p>
      {props.error || resourceError ? (
        <p className="session-request-invalid" role="alert">
          <VisibleApplicationError error={props.error ?? resourceError} language={zh ? 'zh-CN' : 'en'} />
        </p>
      ) : null}
      <Form
        className="session-question-panel session-rui-request"
        aria-busy={responding || undefined}
        data-error={Boolean(props.error) || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (currentComplete && !responding) return advance();
        }}
      >
        <fieldset disabled={responding}>
          <header>
            <strong className="zeus-fidelity-text">{currentQuestion.question}</strong>
            <Button unstyled type="button" aria-label={zh ? '关闭' : 'Close'} onClick={() => skip()}>
              <X aria-hidden="true" />
            </Button>
          </header>
          <div className="session-question-options" data-actions-placement={actionsPlacement}>
            {currentQuestion.options.map((option, optionIndex) => {
              const checked = selectedValues.includes(option.label);
              const presentation = recommendedOption(option.label);
              return (
                <Button
                  unstyled
                  ref={(element) => {
                    optionRefs.current[optionIndex] = element;
                  }}
                  key={option.label}
                  type="button"
                  value={option.label}
                  className={`session-question-option${presentation.recommended ? ' is-recommended' : ''}`}
                  aria-pressed={checked}
                  onClick={() => selectOption(option.label)}
                >
                  <span className="session-question-index">{optionIndex + 1}</span>
                  <span className="session-question-option-copy">
                    <strong>{presentation.label}</strong>
                    {presentation.recommended ? <em>{zh ? '推荐' : 'Recommended'}</em> : null}
                  </span>
                  {option.description ? <small className="session-question-option-description zeus-fidelity-text">{option.description}</small> : <small className="session-question-option-description" aria-hidden="true" />}
                  {currentQuestion.kind === 'multiple' ? (
                    <span className="session-question-check" aria-hidden="true">
                      {checked ? <Check /> : null}
                    </span>
                  ) : (
                    <ArrowRight aria-hidden="true" />
                  )}
                </Button>
              );
            })}
            {currentQuestion.allowOther ? (
              <div className="session-question-other" data-selected={selectedValues.includes(otherAnswerControlValue(currentQuestion)) || undefined}>
                <Button
                  unstyled
                  data-icon-tooltip={zh ? '其他回答' : 'Other answer'}
                  ref={(element) => {
                    optionRefs.current[currentQuestion.options.length] = element;
                  }}
                  type="button"
                  value={otherAnswerControlValue(currentQuestion)}
                  className="session-question-index"
                  aria-label={zh ? '其他回答' : 'Other answer'}
                  onClick={(event) => {
                    event.stopPropagation();
                    activateOtherAnswer();
                  }}
                >
                  <PencilSimple aria-hidden="true" />
                </Button>
                {currentQuestion.secret ? (
                  <input
                    ref={otherAnswerRef as React.RefObject<HTMLInputElement>}
                    aria-label={`${zh ? '其他' : 'Other'}: ${currentQuestion.header}`}
                    aria-keyshortcuts="Enter"
                    {...answerInputSecurityAttributes(true)}
                    value={otherAnswers[currentQuestion.id] ?? ''}
                    placeholder={copy.otherPlaceholder}
                    readOnly={!selectedValues.includes(otherAnswerControlValue(currentQuestion))}
                    onFocus={() => {
                      if (!selectedValues.includes(otherAnswerControlValue(currentQuestion))) activateOtherAnswer();
                    }}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      void snooze();
                      setOtherAnswers((current) => ({
                        ...current,
                        [currentQuestion.id]: value,
                      }));
                    }}
                    onKeyDown={handleAnswerInputKeyDown}
                  />
                ) : (
                  <div
                    className="session-question-answer-editor"
                    data-resource-dragging={inputResources.dragging || undefined}
                    onDragEnter={inputResources.handleDragEnter}
                    onDragOver={inputResources.handleDragOver}
                    onDragLeave={inputResources.handleDragLeave}
                    onDrop={inputResources.handleDrop}
                  >
                    {/* 附件先于正文，视觉顺序与键盘阅读顺序保持一致。 */}
                    <ConversationComposerAttachments
                      attachments={currentAttachments}
                      pendingResources={inputResources.pendingResources}
                      language={props.language}
                      disabled={responding || inputResources.processing}
                      className="session-question-answer-attachments"
                      onRemove={(attachment) => removeAnswerAttachment(currentQuestion.id, attachment)}
                    />
                    <textarea
                      ref={(element) => {
                        otherAnswerRef.current = element;
                        attachmentTextareaRef.current = element;
                      }}
                      rows={1}
                      aria-label={`${zh ? '其他' : 'Other'}: ${currentQuestion.header}`}
                      aria-keyshortcuts="Enter Shift+Enter"
                      value={currentOtherAnswer}
                      placeholder={copy.otherPlaceholder}
                      readOnly={!otherSelected}
                      onFocus={() => {
                        if (!otherSelected) activateOtherAnswer();
                      }}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        void snooze();
                        setOtherAnswers((current) => ({
                          ...current,
                          [currentQuestion.id]: value,
                        }));
                      }}
                      onPaste={inputResources.handlePaste}
                      onKeyDown={(event) => {
                        inputResources.handlePasteShortcut(event);
                        handleAnswerInputKeyDown(event);
                      }}
                    />
                  </div>
                )}
                {answerAttachmentsEnabled && props.onChooseAttachments ? (
                  <Button
                    unstyled
                    data-icon-tooltip={zh ? '添加附件' : 'Add attachment'}
                    type="button"
                    className="session-question-attachment-button"
                    aria-label={zh ? '添加附件' : 'Add attachment'}
                    disabled={inputResources.processing}
                    aria-haspopup="menu"
                    onClick={inputResources.chooseAttachments}
                  >
                    <Paperclip aria-hidden="true" />
                  </Button>
                ) : null}
                {actionsPlacement === 'other' ? renderActions() : null}
              </div>
            ) : null}
            {currentQuestion.kind === 'freeform' ? (
              currentQuestion.secret ? (
                <div className="session-question-freeform-editor session-question-secret-freeform-editor session-question-answer-editor">
                  <input
                    ref={freeformRef as React.RefObject<HTMLInputElement>}
                    className="session-question-freeform"
                    aria-keyshortcuts="Enter"
                    {...answerInputSecurityAttributes(true)}
                    value={selectedValues[0] ?? ''}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      void snooze();
                      setAnswers((current) => ({
                        ...current,
                        [currentQuestion.id]: [value],
                      }));
                    }}
                    onKeyDown={handleAnswerInputKeyDown}
                  />
                  {actionsPlacement === 'freeform' ? renderActions() : null}
                </div>
              ) : (
                <div
                  className="session-question-freeform-editor session-question-answer-editor"
                  data-resource-dragging={inputResources.dragging || undefined}
                  onDragEnter={inputResources.handleDragEnter}
                  onDragOver={inputResources.handleDragOver}
                  onDragLeave={inputResources.handleDragLeave}
                  onDrop={inputResources.handleDrop}
                >
                  {/* 自由回答也将附件置于输入行上方。 */}
                  <ConversationComposerAttachments
                    attachments={currentAttachments}
                    pendingResources={inputResources.pendingResources}
                    language={props.language}
                    disabled={responding || inputResources.processing}
                    className="session-question-answer-attachments"
                    onRemove={(attachment) => removeAnswerAttachment(currentQuestion.id, attachment)}
                  />
                  <textarea
                    ref={(element) => {
                      freeformRef.current = element;
                      attachmentTextareaRef.current = element;
                    }}
                    className="session-question-freeform"
                    aria-keyshortcuts="Enter Shift+Enter"
                    value={selectedValues[0] ?? ''}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      void snooze();
                      setAnswers((current) => ({
                        ...current,
                        [currentQuestion.id]: [value],
                      }));
                    }}
                    onPaste={inputResources.handlePaste}
                    onKeyDown={(event) => {
                      inputResources.handlePasteShortcut(event);
                      handleAnswerInputKeyDown(event);
                    }}
                  />
                  {answerAttachmentsEnabled && props.onChooseAttachments ? (
                    <Button
                      unstyled
                      data-icon-tooltip={zh ? '添加附件' : 'Add attachment'}
                      type="button"
                      className="session-question-attachment-button"
                      aria-label={zh ? '添加附件' : 'Add attachment'}
                      disabled={inputResources.processing}
                      aria-haspopup="menu"
                      onClick={inputResources.chooseAttachments}
                    >
                      <Paperclip aria-hidden="true" />
                    </Button>
                  ) : null}
                  {actionsPlacement === 'freeform' ? renderActions() : null}
                </div>
              )
            ) : null}
            {actionsPlacement === 'options' ? renderActions({ gridRow: currentQuestion.options.length }) : null}
          </div>
          {currentQuestion.secret ? (
            <small className="session-secret-hint">{zh ? '敏感回答只用于本次请求，不保存到对话记录或草稿中。' : 'Sensitive answers are used only for this request and are not saved in the conversation history or drafts.'}</small>
          ) : null}
        </fieldset>
      </Form>
    </section>
  );
}

function recommendedOption(label: string): { label: string; recommended: boolean } {
  const suffix = /\s*(?:\(Recommended\)|（推荐）|\(推荐\))\s*$/iu;
  const recommended = suffix.test(label);
  return { label: recommended ? label.replace(suffix, '') : label, recommended };
}

function questionAnswerComplete(question: RequestQuestion, values: string[], other: string | undefined, attachments: NativeConversationAttachment[] = []): boolean {
  if (values.length === 0) return question.kind === 'freeform' && attachments.length > 0;
  if (values.some((value) => !value.trim()) && !(question.kind === 'freeform' && attachments.length > 0)) return false;
  return !values.includes(otherAnswerControlValue(question)) || Boolean(other?.trim()) || attachments.length > 0;
}

function requestRemainingMs(request: Pick<NativePendingRequest, 'expiresAt'>): number | null {
  if (!request.expiresAt) return null;
  const deadline = Date.parse(request.expiresAt);
  return Number.isFinite(deadline) ? deadline - Date.now() : null;
}

function ruiDraftStorageKey(requestId: string): string {
  return `zeus.request-user-input-draft:v1:${requestId}`;
}

function restoreRuiDraft(
  requestId: string,
  questions: RequestQuestion[],
): {
  answers: Record<string, string[]>;
  otherAnswers: Record<string, string>;
  answerAttachments: Record<string, NativeConversationAttachment[]>;
} {
  if (typeof window === 'undefined') return { answers: {}, otherAnswers: {}, answerAttachments: {} };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(ruiDraftStorageKey(requestId)) ?? '{}') as {
      answers?: Record<string, string[]>;
      otherAnswers?: Record<string, string>;
      answerAttachments?: Record<string, NativeConversationAttachment[]>;
    };
    const allowed = new Set(questions.filter((question) => !question.secret).map((question) => question.id));
    return {
      answers: Object.fromEntries(Object.entries(parsed.answers ?? {}).filter(([id, values]) => allowed.has(id) && Array.isArray(values) && values.every((value) => typeof value === 'string'))),
      otherAnswers: Object.fromEntries(Object.entries(parsed.otherAnswers ?? {}).filter(([id, value]) => allowed.has(id) && typeof value === 'string')),
      answerAttachments: Object.fromEntries(
        Object.entries(parsed.answerAttachments ?? {}).flatMap(([id, values]) => {
          if (!allowed.has(id) || !Array.isArray(values)) return [];
          const attachments = values.flatMap((value) => normalizeDraftAnswerAttachment(value));
          return attachments.length > 0 ? [[id, attachments]] : [];
        }),
      ),
    };
  } catch {
    return { answers: {}, otherAnswers: {}, answerAttachments: {} };
  }
}

function persistRuiDraft(requestId: string, questions: RequestQuestion[], answers: Record<string, string[]>, otherAnswers: Record<string, string>, answerAttachments: Record<string, NativeConversationAttachment[]>): void {
  if (typeof window === 'undefined') return;
  const allowed = new Set(questions.filter((question) => !question.secret).map((question) => question.id));
  try {
    window.localStorage.setItem(
      ruiDraftStorageKey(requestId),
      JSON.stringify({
        answers: Object.fromEntries(Object.entries(answers).filter(([id]) => allowed.has(id))),
        otherAnswers: Object.fromEntries(Object.entries(otherAnswers).filter(([id]) => allowed.has(id))),
        answerAttachments: Object.fromEntries(Object.entries(answerAttachments).filter(([id]) => allowed.has(id))),
      }),
    );
  } catch {
    // 草稿恢复是增强能力；存储不可用时不阻断当前回答。
  }
}

/** 只在请求已解决或 Provider 已确认回答时清理原表单草稿。 */
export function clearRuiDraft(requestId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(ruiDraftStorageKey(requestId));
  } catch {
    // 请求已经解决；无法清理旧草稿不影响权威状态。
  }
}

function normalizeDraftAnswerAttachment(value: unknown): NativeConversationAttachment[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const entry = value as Partial<NativeConversationAttachment>;
  if (typeof entry.name !== 'string' || !entry.name || typeof entry.mime !== 'string' || !entry.mime || typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) return [];
  const identity = typeof entry.localPath === 'string' && entry.localPath ? { localPath: entry.localPath } : typeof entry.uploadRef === 'string' && entry.uploadRef ? { uploadRef: entry.uploadRef } : null;
  if (!identity) return [];
  const kind = entry.kind === 'image' || entry.kind === 'file' || entry.kind === 'directory' || entry.kind === 'pasted_text' ? entry.kind : undefined;
  const source = entry.source === 'picker' || entry.source === 'paste' || entry.source === 'drop' ? entry.source : undefined;
  const characterCount = typeof entry.characterCount === 'number' && Number.isSafeInteger(entry.characterCount) && entry.characterCount >= 0 ? entry.characterCount : undefined;
  const restorableText = typeof entry.restorableText === 'string' && entry.restorableText.length <= 25_000 ? entry.restorableText : undefined;
  return [
    {
      name: entry.name,
      mime: entry.mime,
      size: entry.size,
      ...identity,
      ...(kind ? { kind } : {}),
      ...(source ? { source } : {}),
      ...(characterCount !== undefined ? { characterCount } : {}),
      ...(restorableText ? { restorableText } : {}),
    },
  ];
}

function mergeAnswerAttachments(current: NativeConversationAttachment[], added: NativeConversationAttachment[]): NativeConversationAttachment[] {
  const byIdentity = new Map(current.map((attachment) => [conversationAttachmentIdentity(attachment), attachment]));
  added.forEach((attachment) => byIdentity.set(conversationAttachmentIdentity(attachment), attachment));
  return [...byIdentity.values()];
}

function activeRequestAnswerAttachments(questions: readonly RequestQuestion[], answers: Record<string, string[]>, answerAttachments: Record<string, NativeConversationAttachment[]>): Record<string, NativeConversationAttachment[]> {
  return Object.fromEntries(
    questions.flatMap((question) => {
      if (question.secret) return [];
      const attachments = answerAttachments[question.id] ?? [];
      if (attachments.length === 0) return [];
      const active = question.kind === 'freeform' || (answers[question.id] ?? []).includes(otherAnswerControlValue(question));
      return active ? [[question.id, attachments]] : [];
    }),
  );
}

function permissionModeLabel(permissionMode: NativePermissionMode, language: SessionUiLanguage): string {
  const labels: Record<NativePermissionMode, readonly [string, string]> = {
    'read-only': ['只读', 'Read only'],
    auto: ['请求批准', 'Request approval'],
    'auto-review': ['替我批准', 'Approve for me'],
    'full-access': ['完全访问', 'Full access'],
  };
  return labels[permissionMode][language === 'zh-CN' ? 0 : 1];
}

function updateQuestionAnswers(current: Record<string, string[]>, question: RequestQuestion, value: string, checked: boolean): Record<string, string[]> {
  if (question.kind !== 'multiple') return { ...current, [question.id]: checked ? [value] : [] };
  const currentValues = current[question.id] ?? [];
  return { ...current, [question.id]: checked ? [...new Set([...currentValues, value])] : currentValues.filter((entry) => entry !== value) };
}

export function normalizeRequestQuestions(request: Pick<NativePendingRequest, 'payload'>): RequestQuestion[] {
  const parsed = parseCanonicalRequestUserInputQuestions(request.payload);
  if (!parsed.ok) return [];
  return parsed.questions.map((question) => ({
    id: question.id,
    header: question.header,
    question: question.question,
    kind: question.options === null ? 'freeform' : question.multiple ? 'multiple' : 'single',
    secret: question.isSecret,
    allowOther: question.isOther,
    options: question.options ?? [],
  }));
}

export function areRequiredRequestAnswersComplete(
  questions: readonly RequestQuestion[],
  answers: Record<string, string[]>,
  otherAnswers: Record<string, string> = {},
  answerAttachments: Record<string, NativeConversationAttachment[]> = {},
): boolean {
  return validateRendererRequestAnswers(questions, answers, otherAnswers, answerAttachments) === null;
}

export function buildPendingRequestResponse(
  request: NativePendingRequest,
  answers: Record<string, string[]>,
  otherAnswers: Record<string, string> = {},
  answerAttachments: Record<string, NativeConversationAttachment[]> = {},
  language: SessionUiLanguage = 'zh-CN',
): Record<string, unknown> {
  const kind = requestKind(request);
  if (kind === 'request_user_input') {
    return buildQuestionResponse(normalizeRequestQuestions(request), answers, otherAnswers, answerAttachments, language);
  }
  if (kind === 'unknown') throw new Error('Unsupported pending request type.');
  const requestedDecision = answers.decision?.[0];
  if (kind === 'permissions') {
    if (requestedDecision !== 'decline') throw new Error('Only a fail-closed permissions decision is available.');
    return { type: 'permissions', permissions: {}, scope: 'turn' };
  }
  if (kind === 'mcp' && requestedDecision === 'acceptForSession') throw new Error('acceptForSession is not available for MCP requests.');
  if (!isSupportedRequestDecision(requestedDecision) || !supportedRequestDecisions(request).includes(requestedDecision)) throw new Error('The requested decision is not safely available.');
  if (requestedDecision === 'acceptWithExecpolicyAmendment') {
    if (kind !== 'command') throw new Error('Execpolicy amendments are only available for command approvals.');
    const decision = advertisedExecpolicyAmendmentDecision(request);
    if (!decision) throw new Error('The requested execpolicy amendment is not safely available.');
    return { type: 'command', decision };
  }
  const decision = requestedDecision;
  if (kind === 'mcp') {
    if (decision !== 'accept') return { type: 'MCP', action: decision, content: null, _meta: null };
    const mode = mcpRequestMode(request);
    if (mode === 'form' || mode === 'openai/form') {
      const raw = answers.mcpContent?.[0];
      if (!raw || !isMcpResponseContentValid(request, raw)) throw new Error('MCP response content is invalid.');
      return { type: 'MCP', action: decision, content: JSON.parse(raw) as unknown, _meta: null };
    }
    if (mode === 'url') return { type: 'MCP', action: decision, content: null, _meta: null };
    return { type: 'MCP', action: decision, content: jsonValueOrNull(request.payload.content), _meta: jsonValueOrNull(request.payload._meta) };
  }
  return { type: kind, decision };
}

function validateRendererRequestAnswers(questions: readonly RequestQuestion[], answers: Record<string, string[]>, otherAnswers: Record<string, string>, answerAttachments: Record<string, NativeConversationAttachment[]> = {}): string | null {
  if (questions.length === 0) return 'Answers must cover the complete canonical question set.';
  const answerIds = Object.keys(answers);
  const questionIds = questions.map((question) => question.id);
  if (answerIds.some((id) => !questionIds.includes(id))) return 'Answer ids must exactly match the canonical question ids.';
  if (Object.keys(answerAttachments).some((id) => !questionIds.includes(id))) return 'Answer attachment ids must match canonical question ids.';

  for (const question of questions) {
    const values = answers[question.id] ?? [];
    const attachments = answerAttachments[question.id] ?? [];
    const attachmentOnlyFreeform = question.kind === 'freeform' && attachments.length > 0;
    if (!Array.isArray(values) || (values.length === 0 && !attachmentOnlyFreeform) || values.some((value) => typeof value !== 'string' || (!value.trim() && !attachmentOnlyFreeform))) {
      return `Question ${question.id} requires a non-empty answer.`;
    }
    if (new Set(values).size !== values.length) return `Question ${question.id} answers must be unique.`;
    if (question.kind !== 'multiple' && values.length !== 1 && !attachmentOnlyFreeform) return `Question ${question.id} requires a single answer.`;
    if (question.kind === 'freeform') continue;
    const optionLabels = new Set(question.options.map((option) => option.label));
    for (const value of values) {
      if (optionLabels.has(value)) continue;
      if (value !== otherAnswerControlValue(question) || !question.allowOther) {
        return question.allowOther ? `Question ${question.id} Other answer must use the Other control.` : `Question ${question.id} answer must be an advertised option.`;
      }
      if (!otherAnswers[question.id]?.trim() && attachments.length === 0) return `Question ${question.id} requires a non-empty Other answer.`;
    }
  }
  return null;
}

function otherAnswerControlValue(question: RequestQuestion): string {
  const optionLabels = new Set(question.options.map((option) => option.label));
  let value = OTHER_ANSWER;
  while (optionLabels.has(value)) value += '_';
  return value;
}

export function requestKind(request: NativePendingRequest): PendingRequestKind {
  switch (request.type) {
    case 'command':
      return 'command';
    case 'file':
      return 'file';
    case 'permissions':
      return 'permissions';
    case 'request_user_input':
    case 'userInput':
      return 'request_user_input';
    case 'mcp':
    case 'MCP':
      return 'mcp';
    default:
      return 'unknown';
  }
}

export function hasPendingRequestDetails(request: NativePendingRequest): boolean {
  if (requestKind(request) === 'request_user_input') return normalizeRequestQuestions(request).length > 0;
  return Object.keys(request.payload).length > 0;
}

export function supportedRequestDecisions(request: NativePendingRequest): SupportedRequestDecision[] {
  const kind = requestKind(request);
  if (kind === 'unknown' || kind === 'request_user_input') return [];
  if (kind === 'permissions') return ['decline'];
  const raw = Array.isArray(request.payload.availableDecisions) ? request.payload.availableDecisions : [];
  const advertised = raw.flatMap((entry) => {
    if (typeof entry === 'string') return [entry];
    if (!isRecord(entry)) return [];
    return [stringValue(entry.decision) ?? stringValue(entry.id) ?? stringValue(entry.value) ?? stringValue(entry.name)].filter((value): value is string => Boolean(value));
  });
  let decisions = supportedDecisionOrder.filter((decision) => advertised.includes(decision));
  if (kind === 'command' && advertisedExecpolicyAmendmentDecision(request)) decisions.push('acceptWithExecpolicyAmendment');
  decisions = supportedDecisionOrder.filter((decision) => decisions.includes(decision));
  if (kind === 'mcp') {
    const requestValid = hasValidMcpResponsePayload(request);
    decisions = decisions.length > 0 ? decisions.filter((decision) => decision !== 'acceptForSession' && (requestValid || decision !== 'accept')) : requestValid ? ['accept', 'decline', 'cancel'] : ['decline', 'cancel'];
    return ensureFailClosedDecisions(decisions);
  }
  if (kind === 'file') {
    if (request.payload.grantRoot !== undefined && request.payload.grantRoot !== null) decisions = decisions.filter((decision) => decision !== 'accept' && decision !== 'acceptForSession');
  }
  if (kind === 'file' && decisions.length === 0 && advertised.length === 0 && hasCanonicalLinkedFileApprovalDetails(request)) decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];
  if (isAcpAgentKind(request.payload.agentKind)) return hasCompleteApprovalDetails(request) ? decisions : decisions.filter(isFailClosedDecision);
  if (decisions.length === 0) decisions = ['decline', 'cancel'];
  if (!hasCompleteApprovalDetails(request)) return ensureFailClosedDecisions(decisions.filter(isFailClosedDecision));
  return ensureFailClosedDecisions(decisions);
}

export function advertisedExecpolicyAmendmentDecision(request: NativePendingRequest): {
  acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] };
} | null {
  if (requestKind(request) !== 'command' || !Array.isArray(request.payload.availableDecisions)) return null;
  const candidates = request.payload.availableDecisions.flatMap((entry) => {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['acceptWithExecpolicyAmendment'])) return [];
    const value = entry.acceptWithExecpolicyAmendment;
    if (!isRecord(value) || !hasOnlyKeys(value, ['execpolicy_amendment'])) return [];
    const rule = value.execpolicy_amendment;
    if (!Array.isArray(rule) || rule.length === 0 || !rule.every((part) => typeof part === 'string' && Boolean(part.trim()))) return [];
    return [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: [...rule] } }];
  });
  return candidates.length === 1 ? candidates[0]! : null;
}

export function defaultAutofocusDecision(decisions: readonly SupportedRequestDecision[]): SupportedRequestDecision | null {
  return decisions.find(isFailClosedDecision) ?? null;
}

export function answerInputSecurityAttributes(secret: boolean): { type: 'password'; autoComplete: 'off' } | { type: 'text' } {
  return secret ? { type: 'password', autoComplete: 'off' } : { type: 'text' };
}

export function hasValidMcpResponsePayload(request: NativePendingRequest): boolean {
  if (requestKind(request) !== 'mcp') return false;
  const mode = mcpRequestMode(request);
  if (mode === 'form') return hasCanonicalMcpEnvelope(request.payload, ['requestedSchema']) && isSupportedCanonicalMcpFormSchema(request.payload.requestedSchema);
  if (mode === 'openai/form') return hasCanonicalMcpEnvelope(request.payload, ['requestedSchema']) && isSupportedJsonSchema(request.payload.requestedSchema);
  if (mode === 'url') return hasCanonicalMcpEnvelope(request.payload, ['url', 'elicitationId']) && Boolean(safeMcpUrl(request)) && Boolean(stringValue(request.payload.elicitationId));
  return false;
}

export function isMcpResponseContentValid(request: NativePendingRequest, raw: string): boolean {
  const mode = mcpRequestMode(request);
  if (mode !== 'form' && mode !== 'openai/form') return false;
  try {
    const content = JSON.parse(raw) as unknown;
    if (!isJsonValue(content)) return false;
    if (mode === 'form') return isSupportedCanonicalMcpFormSchema(request.payload.requestedSchema) && matchesCanonicalMcpForm(content, request.payload.requestedSchema);
    return isSupportedJsonSchema(request.payload.requestedSchema) && matchesJsonSchema(content, request.payload.requestedSchema);
  } catch {
    return false;
  }
}

function isSupportedRequestDecision(value: unknown): value is SupportedRequestDecision {
  return typeof value === 'string' && supportedDecisionOrder.includes(value as SupportedRequestDecision);
}

function isFailClosedDecision(decision: SupportedRequestDecision): boolean {
  return decision === 'decline' || decision === 'cancel';
}

function ensureFailClosedDecisions(decisions: readonly SupportedRequestDecision[]): SupportedRequestDecision[] {
  const allowed = new Set(decisions);
  allowed.add('decline');
  allowed.add('cancel');
  return supportedDecisionOrder.filter((decision) => allowed.has(decision));
}

function hasCompleteApprovalDetails(request: NativePendingRequest): boolean {
  const kind = requestKind(request);
  if (kind === 'command') {
    if (isAcpAgentKind(request.payload.agentKind) && request.payload.nativeTool === true) return Boolean(stringValue(request.payload.toolName)) && isRecord(request.payload.args) && Object.keys(request.payload.args).length > 0;
    const command = request.payload.command;
    return typeof command === 'string' ? Boolean(command.trim()) : Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === 'string' && Boolean(part.trim()));
  }
  if (kind === 'file') {
    const audit = fileApprovalAudit(request);
    if (audit) return audit.status === 'auditable' && audit.paths.length > 0;
    return Boolean(stringValue(request.payload.path) ?? stringValue(request.payload.filePath) ?? stringValue(request.payload.grantRoot)) || hasCanonicalLinkedFileApprovalDetails(request);
  }
  return true;
}

function hasCanonicalLinkedFileApprovalDetails(request: NativePendingRequest): boolean {
  if (requestKind(request) !== 'file' || !hasOnlyKeys(request.payload, ['threadId', 'turnId', 'itemId', 'startedAtMs', 'reason', 'grantRoot', 'availableDecisions'])) return false;
  return (
    Boolean(stringValue(request.payload.threadId)) &&
    Boolean(stringValue(request.payload.turnId)) &&
    Boolean(stringValue(request.payload.itemId)) &&
    typeof request.payload.startedAtMs === 'number' &&
    Number.isFinite(request.payload.startedAtMs) &&
    request.payload.startedAtMs >= 0 &&
    (request.payload.reason === undefined || request.payload.reason === null || typeof request.payload.reason === 'string') &&
    (request.payload.grantRoot === undefined || request.payload.grantRoot === null)
  );
}

function requestImpact(request: NativePendingRequest, language: SessionUiLanguage): string {
  const explicit = stringValue(request.payload.reason) ?? stringValue(request.payload.description);
  if (explicit) return explicit;
  const kind = requestKind(request);
  if (language === 'zh-CN') {
    if (kind === 'file') return '允许本轮修改工作区文件。';
    if (kind === 'permissions') return 'Zeus 暂不支持这种权限请求，因此不能允许。';
    if (kind === 'mcp') return '向插件服务发送下方所示的 JSON 格式回答。';
    return '允许本轮执行所列命令。';
  }
  if (kind === 'file') return 'Allows this turn to modify workspace files.';
  if (kind === 'permissions') return 'Zeus does not support this type of permission request, so it cannot be approved.';
  if (kind === 'mcp') return 'Send the JSON response shown below to the plugin service.';
  return 'Allows this turn to execute the listed command.';
}

/** 命令审批将正文与工作目录拆开展示，长路径不再撑出命令区横向滚动条。 */
function commandApprovalPreview(request: NativePendingRequest, cwdLabel: string): { command: string; cwd: string | null } {
  const cwd = stringValue(request.payload.cwd) ?? stringValue(request.payload.workingDirectory) ?? null;
  if (isAcpAgentKind(request.payload.agentKind) && request.payload.nativeTool === true) {
    return { command: JSON.stringify(request.payload.args, null, 2), cwd };
  }
  const command = request.payload.command;
  const commandText = Array.isArray(command) ? command.filter((value): value is string => typeof value === 'string').join(' ') : typeof command === 'string' ? command : '';
  if (commandText) return { command: commandText, cwd };
  return { command: requestPreview(request, cwdLabel), cwd: null };
}

function requestPreview(request: NativePendingRequest, cwdLabel: string): string {
  const command = request.payload.command;
  const commandText = Array.isArray(command) ? command.filter((value): value is string => typeof value === 'string').join(' ') : typeof command === 'string' ? command : '';
  const cwd = stringValue(request.payload.cwd) ?? stringValue(request.payload.workingDirectory);
  if (isAcpAgentKind(request.payload.agentKind) && request.payload.nativeTool === true) return JSON.stringify(request.payload.args, null, 2);
  if (commandText) return cwd ? `${commandText}\n${cwdLabel}: ${cwd}` : commandText;
  const filePath = stringValue(request.payload.path) ?? stringValue(request.payload.filePath);
  if (filePath) return filePath;
  if (requestKind(request) === 'mcp') {
    const mode = mcpRequestMode(request);
    if (mode) return JSON.stringify({ mode, message: request.payload.message, requestedSchema: request.payload.requestedSchema, url: mode === 'url' ? mcpUrlPreview(request) : undefined }, null, 2);
    return JSON.stringify({ content: request.payload.content, _meta: request.payload._meta }, null, 2);
  }
  return request.type;
}

function mcpUrlPreview(request: NativePendingRequest): string | undefined {
  if (typeof request.payload.url !== 'string') return undefined;
  try {
    const url = new URL(request.payload.url);
    if (url.username || url.password) return `[credentials hidden] (${url.protocol}//${url.host})`;
    if (request.containsSecret) return '[sensitive URL hidden]';
    if (url.protocol !== 'https:') return '[invalid URL hidden]';
    return url.search || url.hash ? `${url.origin}${url.pathname} [query hidden]` : url.href;
  } catch {
    return '[invalid URL hidden]';
  }
}

function mcpRequestMode(request: NativePendingRequest): 'form' | 'openai/form' | 'url' | null {
  const mode = request.payload.mode;
  return mode === 'form' || mode === 'openai/form' || mode === 'url' ? mode : null;
}

function safeMcpUrl(request: NativePendingRequest): string | null {
  if (mcpRequestMode(request) !== 'url' || typeof request.payload.url !== 'string') return null;
  try {
    const url = new URL(request.payload.url);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function hasCanonicalMcpEnvelope(payload: Record<string, unknown>, modeKeys: readonly string[]): boolean {
  const commonKeys = ['threadId', 'turnId', 'serverName', 'mode', '_meta', 'message'];
  if (!hasOnlyKeys(payload, [...commonKeys, ...modeKeys])) return false;
  if (!stringValue(payload.threadId) || !(payload.turnId === null || Boolean(stringValue(payload.turnId))) || !stringValue(payload.serverName) || !stringValue(payload.message)) return false;
  return Object.prototype.hasOwnProperty.call(payload, '_meta') && isJsonValue(payload._meta);
}

function isSupportedCanonicalMcpFormSchema(schema: unknown): schema is Record<string, unknown> {
  if (!isRecord(schema) || !hasOnlyKeys(schema, ['$schema', 'type', 'properties', 'required'])) return false;
  if (schema.$schema !== undefined && typeof schema.$schema !== 'string') return false;
  if (schema.type !== 'object' || !isRecord(schema.properties)) return false;
  if (!Object.values(schema.properties).every(isSupportedCanonicalMcpPrimitiveSchema)) return false;
  if (schema.required === undefined) return true;
  if (!Array.isArray(schema.required) || !schema.required.every((entry) => typeof entry === 'string')) return false;
  const required = schema.required as string[];
  return new Set(required).size === required.length && required.every((key) => Object.prototype.hasOwnProperty.call(schema.properties, key));
}

function isSupportedCanonicalMcpPrimitiveSchema(schema: unknown): schema is Record<string, unknown> {
  if (!isRecord(schema) || !hasOptionalText(schema, 'title') || !hasOptionalText(schema, 'description')) return false;
  if (schema.type === 'string') return isSupportedCanonicalStringSchema(schema);
  if (schema.type === 'number' || schema.type === 'integer') return isSupportedCanonicalNumberSchema(schema);
  if (schema.type === 'boolean') return isSupportedCanonicalBooleanSchema(schema);
  if (schema.type === 'array') return isSupportedCanonicalMultiSelectSchema(schema);
  return false;
}

function isSupportedCanonicalStringSchema(schema: Record<string, unknown>): boolean {
  const hasEnum = Object.prototype.hasOwnProperty.call(schema, 'enum');
  const hasOneOf = Object.prototype.hasOwnProperty.call(schema, 'oneOf');
  if (hasEnum && hasOneOf) return false;
  if (hasOneOf) {
    if (!hasOnlyKeys(schema, ['type', 'title', 'description', 'oneOf', 'default']) || !isConstOptionArray(schema.oneOf)) return false;
    const values = (schema.oneOf as Record<string, unknown>[]).map((option) => option.const as string);
    return schema.default === undefined || (typeof schema.default === 'string' && values.includes(schema.default));
  }
  if (hasEnum) {
    if (!hasOnlyKeys(schema, ['type', 'title', 'description', 'enum', 'enumNames', 'default']) || !isUniqueStringArray(schema.enum)) return false;
    const values = schema.enum as string[];
    if (schema.enumNames !== undefined && (!Array.isArray(schema.enumNames) || !schema.enumNames.every((entry) => typeof entry === 'string') || schema.enumNames.length !== values.length)) return false;
    return schema.default === undefined || (typeof schema.default === 'string' && values.includes(schema.default));
  }
  if (!hasOnlyKeys(schema, ['type', 'title', 'description', 'minLength', 'maxLength', 'format', 'default'])) return false;
  if (!isOptionalNonNegativeInteger(schema.minLength) || !isOptionalNonNegativeInteger(schema.maxLength)) return false;
  if (typeof schema.minLength === 'number' && typeof schema.maxLength === 'number' && schema.minLength > schema.maxLength) return false;
  if (schema.format !== undefined && (typeof schema.format !== 'string' || !['email', 'uri', 'date', 'date-time'].includes(schema.format))) return false;
  return schema.default === undefined || (typeof schema.default === 'string' && matchesCanonicalString(schema.default, schema));
}

function isSupportedCanonicalNumberSchema(schema: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(schema, ['type', 'title', 'description', 'minimum', 'maximum', 'default'])) return false;
  if (!isOptionalFiniteNumber(schema.minimum) || !isOptionalFiniteNumber(schema.maximum)) return false;
  if (typeof schema.minimum === 'number' && typeof schema.maximum === 'number' && schema.minimum > schema.maximum) return false;
  return schema.default === undefined || matchesCanonicalNumber(schema.default, schema);
}

function isSupportedCanonicalBooleanSchema(schema: Record<string, unknown>): boolean {
  return hasOnlyKeys(schema, ['type', 'title', 'description', 'default']) && (schema.default === undefined || typeof schema.default === 'boolean');
}

function isSupportedCanonicalMultiSelectSchema(schema: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(schema, ['type', 'title', 'description', 'minItems', 'maxItems', 'items', 'default'])) return false;
  if (!isOptionalNonNegativeInteger(schema.minItems) || !isOptionalNonNegativeInteger(schema.maxItems)) return false;
  if (typeof schema.minItems === 'number' && typeof schema.maxItems === 'number' && schema.minItems > schema.maxItems) return false;
  const choices = canonicalMultiSelectChoices(schema.items);
  if (!choices) return false;
  if (typeof schema.minItems === 'number' && schema.minItems > choices.length) return false;
  return schema.default === undefined || matchesCanonicalMultiSelect(schema.default, schema, choices);
}

function canonicalMultiSelectChoices(items: unknown): string[] | null {
  if (!isRecord(items)) return null;
  if (hasOnlyKeys(items, ['type', 'enum']) && items.type === 'string' && isUniqueStringArray(items.enum)) return items.enum as string[];
  if (hasOnlyKeys(items, ['anyOf']) && isConstOptionArray(items.anyOf)) return (items.anyOf as Record<string, unknown>[]).map((option) => option.const as string);
  return null;
}

function matchesCanonicalMcpForm(value: unknown, schema: Record<string, unknown>): boolean {
  if (!isRecord(value) || !isRecord(schema.properties)) return false;
  const properties = schema.properties;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  if (required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) return false;
  if (Object.keys(value).some((key) => !Object.prototype.hasOwnProperty.call(properties, key))) return false;
  return Object.entries(value).every(([key, child]) => isSupportedCanonicalMcpPrimitiveSchema(properties[key]) && matchesCanonicalMcpPrimitive(child, properties[key]));
}

function matchesCanonicalMcpPrimitive(value: unknown, schema: Record<string, unknown>): boolean {
  if (schema.type === 'string') {
    if (typeof value !== 'string') return false;
    if (Array.isArray(schema.enum)) return (schema.enum as unknown[]).includes(value);
    if (Array.isArray(schema.oneOf)) return (schema.oneOf as Record<string, unknown>[]).some((option) => option.const === value);
    return matchesCanonicalString(value, schema);
  }
  if (schema.type === 'number' || schema.type === 'integer') return matchesCanonicalNumber(value, schema);
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'array') return matchesCanonicalMultiSelect(value, schema, canonicalMultiSelectChoices(schema.items) ?? []);
  return false;
}

function matchesCanonicalString(value: string, schema: Record<string, unknown>): boolean {
  const length = Array.from(value).length;
  if (typeof schema.minLength === 'number' && length < schema.minLength) return false;
  if (typeof schema.maxLength === 'number' && length > schema.maxLength) return false;
  if (schema.format === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
  if (schema.format === 'uri') {
    try {
      return Boolean(new URL(value).protocol);
    } catch {
      return false;
    }
  }
  if (schema.format === 'date') return isValidCanonicalDate(value);
  if (schema.format === 'date-time') return isValidCanonicalDateTime(value);
  return true;
}

function matchesCanonicalNumber(value: unknown, schema: Record<string, unknown>): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (schema.type === 'integer' && !Number.isInteger(value)) return false;
  if (typeof schema.minimum === 'number' && value < schema.minimum) return false;
  return typeof schema.maximum !== 'number' || value <= schema.maximum;
}

function matchesCanonicalMultiSelect(value: unknown, schema: Record<string, unknown>, choices: readonly string[]): boolean {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string') || new Set(value).size !== value.length) return false;
  if (!value.every((entry) => choices.includes(entry))) return false;
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) return false;
  return typeof schema.maxItems !== 'number' || value.length <= schema.maxItems;
}

function isConstOptionArray(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  if (!value.every((entry) => isRecord(entry) && hasOnlyKeys(entry, ['const', 'title']) && typeof entry.const === 'string' && typeof entry.title === 'string')) return false;
  return new Set(value.map((entry) => (entry as Record<string, unknown>).const)).size === value.length;
}

function isUniqueStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string') && new Set(value).size === value.length;
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function hasOptionalText(value: Record<string, unknown>, key: string): boolean {
  return value[key] === undefined || typeof value[key] === 'string';
}

function isOptionalNonNegativeInteger(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function isValidCanonicalDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidCanonicalDateTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/u.exec(value);
  if (!match || !isValidCanonicalDate(`${match[1]}-${match[2]}-${match[3]}`)) return false;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[7] === undefined ? 0 : Number(match[7]);
  const offsetMinute = match[8] === undefined ? 0 : Number(match[8]);
  return hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59 && Number.isFinite(Date.parse(value));
}

function matchesJsonSchema(value: unknown, schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => jsonValuesEqual(candidate, value))) return false;
  const type = typeof schema.type === 'string' ? schema.type : null;
  if (type === 'object') {
    if (!isRecord(value)) return false;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) && schema.required.every((entry) => typeof entry === 'string') ? (schema.required as string[]) : [];
    if (required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.prototype.hasOwnProperty.call(properties, key))) return false;
    return Object.entries(properties).every(([key, child]) => !Object.prototype.hasOwnProperty.call(value, key) || matchesJsonSchema(value[key], child));
  }
  if (type === 'array') return Array.isArray(value) && (schema.items === undefined || value.every((entry) => matchesJsonSchema(entry, schema.items)));
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return type === null && isJsonValue(value);
}

function jsonValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry, index) => jsonValuesEqual(entry, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && jsonValuesEqual(left[key], right[key]));
}

function isSupportedJsonSchema(schema: unknown): schema is Record<string, unknown> {
  if (!isRecord(schema)) return false;
  const allowedKeys = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'title', 'description', 'default']);
  if (Object.keys(schema).some((key) => !allowedKeys.has(key))) return false;
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.every(isJsonValue))) return false;
  if (schema.title !== undefined && typeof schema.title !== 'string') return false;
  if (schema.description !== undefined && typeof schema.description !== 'string') return false;
  if (schema.default !== undefined && !isJsonValue(schema.default)) return false;
  const type = schema.type;
  if (type !== undefined && !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(String(type))) return false;
  if (type === 'object') {
    if (schema.properties !== undefined && (!isRecord(schema.properties) || !Object.values(schema.properties).every(isSupportedJsonSchema))) return false;
    if (schema.required !== undefined && (!Array.isArray(schema.required) || !schema.required.every((entry) => typeof entry === 'string'))) return false;
    if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') return false;
  } else if (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined) {
    return false;
  }
  if (type === 'array') {
    if (schema.items !== undefined && !isSupportedJsonSchema(schema.items)) return false;
  } else if (schema.items !== undefined) {
    return false;
  }
  return true;
}

function jsonValueOrNull(value: unknown): null | boolean | number | string | unknown[] | Record<string, unknown> {
  return isJsonValue(value) ? (value as null | boolean | number | string | unknown[] | Record<string, unknown>) : null;
}

function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** 将已校验的通用表单值编码为现有 userInput 响应结构。 */
function buildQuestionResponse(
  questions: RequestQuestion[],
  answers: Record<string, string[]>,
  otherAnswers: Record<string, string>,
  answerAttachments: Record<string, NativeConversationAttachment[]>,
  language: SessionUiLanguage,
): Record<string, unknown> {
  if (questions.length === 0) throw new Error('The pending request does not contain a complete canonical question set.');
  const validationError = validateRendererRequestAnswers(questions, answers, otherAnswers, answerAttachments);
  if (validationError) throw new Error(validationError);
  const attachmentOnlyLabel = language === 'zh-CN' ? '见附件' : 'See attachments';
  const normalizedAnswers = Object.fromEntries(
    questions.map((question) => {
      const attachments = answerAttachments[question.id] ?? [];
      const values = answers[question.id] ?? [];
      const normalized = (values.length > 0 ? values : ['']).map((value) => {
        if (value === otherAnswerControlValue(question)) return otherAnswers[question.id]?.trim() || (attachments.length > 0 ? attachmentOnlyLabel : '');
        return value.trim() || (attachments.length > 0 ? attachmentOnlyLabel : '');
      });
      return [question.id, { answers: normalized }];
    }),
  );
  return {
    type: 'userInput',
    answers: normalizedAnswers,
    ...(Object.keys(answerAttachments).length > 0 ? { answerAttachments } : {}),
  };
}
import { useHoverIntent } from '../ui/useHoverIntent.js';
import { Form } from '../ui/Form.js';
import { Button } from '../ui/Button.js';
