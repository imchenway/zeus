import { MotionPresence } from './MotionPresence.js';
import { Collapsible } from './Collapsible.js';
import {
  describeUserFacingError,
  faultReportContext,
  faultReportDetails,
  normalizeFaultReportInput,
  offlineNetworkNotice,
  readCommandDeliveryDiagnostic,
  redactUserFacingErrorDetails,
  userFacingNetworkIssue,
  type FaultReportInput,
  type FaultReportReceipt,
} from '@zeus/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { Button } from './Button.js';
import { copyText } from './clipboard.js';
import { NoticeActionButton } from './InlineNotice.js';
import { ModalPortal } from './ModalPortal.js';

/** 全局错误出口请求原地打开模型接入，不切换工作面或销毁草稿。 */
export const modelSetupRequestedEvent = 'zeus:model-setup-requested';

export type ApplicationErrorLanguage = 'zh-CN' | 'en';

export interface ApplicationErrorOptions {
  language?: ApplicationErrorLanguage;
  /** 业务已确认的简短状态，完整原文仍保留在诊断详情中。 */
  summary?: string;
  /** 用户主动查看详情时直接展开，避免再次寻找入口。 */
  showDetails?: boolean;
  /** 显示本次失败的操作与对象，避免用户混淆会话。 */
  title?: string;
  /** 由业务场景提供真实处理入口，错误窗口不猜测恢复操作。 */
  action?: { label: string; onClick: () => void | Promise<void> };
  /** 后台任务的网络失败仅保留诊断。 */
  background?: boolean;
  /** React 错误边界捕获的组件栈；只写入本地运行日志与故障报告，不进入界面弹窗。 */
  componentStack?: string;
}

interface ApplicationErrorEntry {
  id: number;
  language: ApplicationErrorLanguage;
  title: string;
  summary: string;
  details: string;
  dedupeKey: string;
  /** 保留可操作错误身份，不依赖翻译后的文案识别登录门禁。 */
  code: string | null;
  /** 当前条目是否由查看详情按钮打开。 */
  showDetails: boolean;
  /** 保留当前错误对应的处理动作。 */
  action?: ApplicationErrorOptions['action'];
  /** 采集发生错误时的现场，重试不能改为后续选中的会话。 */
  report: FaultReportInput;
  /** 每个队列条目独立保留异步上报状态。 */
  reporting?: boolean;
  receipt?: FaultReportReceipt;
  reportError?: string;
}

/** 当前窗口的业务身份，只在错误入队时拍快照。 */
let applicationErrorContext: Record<string, string> = {};

/** 工作面切换更新身份，旧工作面卸载不能清空新工作面的身份。 */
export function setApplicationErrorContext(context: Record<string, unknown>): () => void {
  const value = faultReportContext(context);
  applicationErrorContext = value;
  window.zeus?.reportFaultContext?.(value);
  return () => {
    if (applicationErrorContext === value) {
      applicationErrorContext = {};
      window.zeus?.reportFaultContext?.({});
    }
  };
}

const listeners = new Set<() => void>();
let queue: ApplicationErrorEntry[] = [];
/** 当前操作最近一次需要显示的网络提示，可独立关闭。 */
let networkNotice: Pick<ApplicationErrorEntry, 'language' | 'summary' | 'action'> | undefined;
let nextErrorId = 1;

const copyByLanguage = {
  'zh-CN': {
    title: '无法完成操作',
    unknown: '未知错误。',
    details: '查看详情',
    hideDetails: '收起详情',
    close: '关闭',
    report: '上报故障',
    reporting: '上报中…',
    reported: '已上报',
    retryReport: '重试上报',
    reportTooltip: '发送脱敏错误、环境和运行事件，不含对话正文、源码或截图',
    detailTitle: '错误日志',
    copyLog: '复制',
    copiedLog: '已复制',
    occurredAt: '时间',
    severity: '级别',
    operation: '操作',
    errorCode: '错误码',
    errorType: '异常类型',
    visibleMessage: '错误提示',
    diagnosticContext: '诊断记录',
  },
  en: {
    title: 'Unable to complete this action',
    unknown: 'Unknown error.',
    details: 'View Details',
    hideDetails: 'Hide Details',
    close: 'Close',
    report: 'Report issue',
    reporting: 'Reporting…',
    reported: 'Reported',
    retryReport: 'Retry report',
    reportTooltip: 'Send redacted errors, environment and runtime events; excludes conversations, source and screenshots',
    detailTitle: 'Error log',
    copyLog: 'Copy',
    copiedLog: 'Copied',
    occurredAt: 'Time',
    severity: 'Level',
    operation: 'Operation',
    errorCode: 'Error code',
    errorType: 'Error type',
    visibleMessage: 'Message',
    diagnosticContext: 'Diagnostic record',
  },
} as const;

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

function redactDetails(value: string): string {
  return redactUserFacingErrorDetails(value);
}

/** 压平缩进并复用共享脱敏规则，供本地运行日志和故障报告记录组件栈与异常栈。 */
function redactDiagnosticStack(value: string, maxLength: number): string {
  const compact = value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  return compact ? redactUserFacingErrorDetails(compact, { includeStack: true, maxLength }) : '';
}

/** 主进程运行日志单条上限为 2000 字符，预留转义余量避免 JSON 被截断。 */
const rendererRuntimeLogBudget = 1_850;

/** 仅在本机日志预算内附加脱敏堆栈，确保 context 与 JSON 结构始终完整。 */
function buildRendererRuntimeErrorPayload(input: { reportId: string; detail: string; context: Record<string, string>; componentStack?: string; errorStack?: string }): string {
  const payload: Record<string, unknown> = {
    kind: 'application_error',
    reportId: input.reportId,
    context: input.context,
    detail: input.detail,
  };
  const appendField = (key: 'componentStack' | 'stack', value: string | undefined, cap: number): void => {
    if (!value) return;
    const remaining = rendererRuntimeLogBudget - JSON.stringify(payload).length - key.length - 16;
    if (remaining < 48) return;
    let sliceLength = Math.min(cap, remaining);
    while (sliceLength >= 32) {
      payload[key] = value.slice(0, sliceLength);
      if (JSON.stringify(payload).length <= rendererRuntimeLogBudget) return;
      sliceLength = Math.floor(sliceLength * 0.75);
    }
    delete payload[key];
  };
  appendField('componentStack', input.componentStack, 700);
  appendField('stack', input.errorStack, 500);
  return JSON.stringify(payload);
}

function errorMessage(error: unknown, language: ApplicationErrorLanguage): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return copyByLanguage[language].unknown;
}

function errorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const value = error as { code?: unknown; error?: unknown };
  const apiErrorCode = typeof value.error === 'string' && /^[A-Z][A-Z0-9_]+$/u.test(value.error.trim()) ? value.error : null;
  const candidate = typeof value.code === 'string' ? value.code : apiErrorCode;
  return candidate?.trim() || null;
}

function errorType(error: unknown): string | null {
  if (error instanceof Error) return error.name.trim() || null;
  if (!error || typeof error !== 'object' || !('name' in error) || typeof error.name !== 'string') return null;
  return error.name.trim() || null;
}

function errorOperation(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const value = error as { operation?: unknown; action?: unknown; source?: unknown };
  const candidate = typeof value.operation === 'string' ? value.operation : typeof value.action === 'string' ? value.action : typeof value.source === 'string' ? value.source : null;
  return candidate?.trim() || null;
}

/** 只有错误自带的有效时间用于区分历史故障。 */
function errorOccurredAt(error: unknown): string | null {
  if (error && typeof error === 'object' && 'occurredAt' in error && typeof error.occurredAt === 'string' && Number.isFinite(Date.parse(error.occurredAt))) {
    return new Date(error.occurredAt).toISOString();
  }
  return null;
}

/** 只取错误字段和最多四层原因，保留服务端详情并排除业务正文。 */
function diagnosticErrorStack(error: unknown, depth = 0): string {
  if (depth >= 4 || !error || typeof error !== 'object') return typeof error === 'string' ? error : '';
  const value = error as Record<string, unknown>;
  const parts = [value.name, value.code].filter((item) => typeof item === 'string') as string[];
  if (typeof value.message === 'string') parts.push(value.message);
  const metadata = faultReportDetails(value);
  delete metadata.stack;
  delete metadata.message;
  if (Object.keys(metadata).length) parts.push(JSON.stringify(metadata));
  if (value.cause) parts.push(`Caused by:\n${diagnosticErrorStack(value.cause, depth + 1)}`);
  if (typeof value.stack === 'string') parts.push(value.stack);
  return parts.join('\n').slice(0, 32000);
}

/** 只负责解释原因，不改变错误对应操作的可重试性。 */
export function formatVisibleApplicationError(error: unknown, language: ApplicationErrorLanguage = 'zh-CN'): string {
  return describeUserFacingError(error, language).message;
}

/** 供内联提示与信标组件共用：解析首屏摘要、离线提示与按需详情入口。 */
export function resolveInlineApplicationError(error: unknown, options: { language?: ApplicationErrorLanguage; summary?: string; title?: string; action?: ApplicationErrorOptions['action'] } = {}) {
  const language = options.language ?? 'zh-CN';
  const explanation = describeUserFacingError(error, language);
  const networkIssue = userFacingNetworkIssue(error, globalThis.navigator?.onLine === false);
  const summary = networkIssue === 'offline' && !explanation.outcomeUnconfirmed ? offlineNetworkNotice(language) : (options.summary ?? explanation.message);
  const openDetails = networkIssue ? undefined : () => reportApplicationError(error, { language, summary: options.summary, title: options.title, action: options.action, showDetails: true });
  return { language, networkIssue, summary, openDetails };
}

/** 各页面共用紧凑摘要；完整说明按需打开，处理动作只使用业务提供的入口。 */
export function VisibleApplicationError(props: {
  /** 原始错误或受阻说明，不因折叠而丢失诊断。 */
  error: unknown;
  /** 展示文字沿用界面语言。 */
  language?: ApplicationErrorLanguage;
  /** 保留调用方布局钩子。 */
  className?: string;
  /** 已确认的业务摘要，避免把内部节点与长日志铺到页面上。 */
  summary?: string;
  /** 详情窗口标明发生问题的对象。 */
  title?: string;
  /** 将可用的详情入口交给调用方，与其他操作同组显示。 */
  renderActions?: (openDetails: (() => void) | undefined) => ReactNode;
  /** 显式处理入口，不自动重试或重发。 */
  action?: ApplicationErrorOptions['action'];
}) {
  const { language, networkIssue, summary, openDetails } = resolveInlineApplicationError(props.error, {
    language: props.language,
    summary: props.summary,
    title: props.title,
    action: props.action,
  });
  /** 说明按钮使用可读名称，图标不代替键盘与读屏入口。 */
  const detailsLabel = language === 'zh-CN' ? '查看完整说明' : 'View full explanation';
  const inlineError = (
    <span className={`application-error-inline${props.className ? ` ${props.className}` : ''}`} data-network-issue={networkIssue ?? undefined}>
      <span className="application-error-inline-summary" data-zeus-selectable="text">
        {summary}
      </span>
      {openDetails && !props.renderActions ? (
        <Button unstyled type="button" className="application-error-details-link" aria-label={detailsLabel} data-icon-tooltip={detailsLabel} onClick={openDetails}>
          <WarningCircle aria-hidden="true" />
        </Button>
      ) : null}
      {props.action ? (
        <NoticeActionButton
          action="primary"
          className="application-error-inline-action"
          onClick={() => {
            return Promise.resolve()
              .then(() => props.action?.onClick())
              .catch((error: unknown) => reportApplicationError(error, { language, title: props.title }));
          }}
        >
          {props.action.label}
        </NoticeActionButton>
      ) : null}
    </span>
  );
  return props.renderActions ? (
    <>
      {inlineError}
      {props.renderActions(openDetails)}
    </>
  ) : (
    inlineError
  );
}

/** 全应用统一错误出口：主区域直接显示具体原因，展开区只承载可复制的诊断日志。 */
export function reportApplicationError(error: unknown, options: ApplicationErrorOptions = {}): string {
  const language = options.language ?? 'zh-CN';
  const copy = copyByLanguage[language];
  const code = errorCode(error);
  const type = errorType(error);
  const operation = errorOperation(error);
  const explanation = describeUserFacingError(error, language);
  /** 网络异常直接使用非模态提示；原有结果未知状态优先于离线文案。 */
  const networkIssue = userFacingNetworkIssue(error, globalThis.navigator?.onLine === false);
  /** 同一说明用于原处反馈和调用方返回值。 */
  const summary = networkIssue === 'offline' && !explanation.outcomeUnconfirmed ? offlineNetworkNotice(language) : (options.summary ?? explanation.message);
  const message = errorMessage(error, language).replace(/\s+/gu, ' ').trim() || copy.unknown;
  const original = code && message !== code && !message.startsWith(`${code}:`) ? `${code}: ${message}` : message;
  const diagnosticContext = explanation.details || original;
  const detailsBody = [
    `${copy.severity}: ERROR`,
    diagnosticContext.trim() !== summary.trim() ? `${copy.visibleMessage}: ${summary}` : '',
    code ? `${copy.errorCode}: ${code}` : '',
    type ? `${copy.errorType}: ${type}` : '',
    operation ? `${copy.operation}: ${operation}` : '',
    `${copy.diagnosticContext}:\n${diagnosticContext}`,
  ]
    .filter(Boolean)
    .join('\n');
  /** 展开详情和故障报告共用同一次记录时间。 */
  const recordedAt = errorOccurredAt(error);
  const occurredAt = recordedAt ?? new Date().toISOString();
  const details = redactDetails(`${copy.occurredAt}: ${occurredAt}\n${detailsBody}`);
  if (networkIssue) {
    if (!options.background) {
      networkNotice = { language, summary, action: options.action };
      notifyListeners();
    }
    console.warn('[Zeus network]', details);
    window.zeus?.reportRendererRuntimeError?.(JSON.stringify({ kind: 'network_error', detail: details, context: applicationErrorContext }));
    return summary;
  }
  const componentStack = options.componentStack ? redactDiagnosticStack(options.componentStack, 1_200) : '';
  const errorStack = error instanceof Error && error.stack ? redactDiagnosticStack(error.stack, 1_000) : '';
  const baseReportStack = diagnosticErrorStack(error) || original;
  const reportStack = componentStack ? `${baseReportStack}\n\nComponent stack:\n${componentStack}`.slice(0, 32000) : baseReportStack;
  const entry: ApplicationErrorEntry = {
    id: nextErrorId++,
    language,
    title: options.title ?? copy.title,
    summary,
    showDetails: options.showDetails === true,
    details,
    dedupeKey: `${options.title ?? copy.title}\n${summary}\n${detailsBody}\n${recordedAt ?? ''}`,
    code,
    action: options.action,
    report: normalizeFaultReportInput({
      reportId: crypto.randomUUID(),
      occurredAt,
      title: options.title ?? copy.title,
      summary,
      code: code ?? '',
      operation: operation ?? '',
      stack: reportStack,
      context: { ...applicationErrorContext, ...faultReportContext(error) },
      commandDelivery: readCommandDeliveryDiagnostic(error),
    }),
  };
  /** 重新查看同一故障时保留报告身份和回执，不再次创建 Issue。 */
  entry.dedupeKey += `\n${JSON.stringify(entry.report.context)}\n${entry.report.commandDelivery?.outboxId ?? ''}`;
  const duplicate = queue.find((candidate) => candidate.language === entry.language && candidate.dedupeKey === entry.dedupeKey);
  if (options.showDetails) {
    const visible = duplicate ?? entry;
    visible.showDetails = true;
    queue = [visible, ...queue.filter((candidate) => candidate !== visible && candidate.dedupeKey !== entry.dedupeKey)];
    notifyListeners();
  } else if (!duplicate) {
    queue = [...queue, entry];
    notifyListeners();
  }
  console.error('[Zeus runtime]', details);
  window.zeus?.reportRendererRuntimeError?.(
    buildRendererRuntimeErrorPayload({
      reportId: entry.report.reportId,
      detail: details,
      context: entry.report.context,
      componentStack,
      errorStack,
    }),
  );
  return entry.summary;
}

/** 同一个失败值只上报一次；清空后再次出现同样的错误仍会重新弹窗。 */
export function useApplicationErrorDialog(error: unknown, options: ApplicationErrorOptions = {}): void {
  const previousErrorRef = useRef<unknown>(undefined);
  const language = options.language;
  useEffect(() => {
    if (error === null || error === undefined || error === '') {
      previousErrorRef.current = error;
      return;
    }
    if (Object.is(previousErrorRef.current, error)) return;
    previousErrorRef.current = error;
    // 已格式化的摘要没有原始详情，不重复弹出同一提示。
    if (typeof error === 'string' && !describeUserFacingError(error, language).details) return;
    reportApplicationError(error, language ? { language } : {});
  }, [error, language]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function dismissCurrentError(): void {
  if (queue.length === 0) return;
  queue = queue.slice(1);
  notifyListeners();
}

/** 关闭网络通知时保留当前页面和正在处理的内容。 */
function dismissNetworkNotice(): void {
  networkNotice = undefined;
  notifyListeners();
}

/** 上报失败留在当前窗口，避免错误出口再次弹出自身的故障。 */
async function submitCurrentFault(entry: ApplicationErrorEntry): Promise<void> {
  if (entry.reporting || entry.receipt) return;
  entry.reporting = true;
  entry.reportError = undefined;
  notifyListeners();
  try {
    if (!window.zeus?.submitFaultReport) throw new Error('当前窗口无法上报，请使用桌面应用。');
    entry.receipt = await window.zeus.submitFaultReport(entry.report);
  } catch (error) {
    entry.reportError = describeUserFacingError(error, entry.language).message;
  } finally {
    entry.reporting = false;
    notifyListeners();
  }
}

export function ApplicationErrorDialogHost(props: { language: ApplicationErrorLanguage }) {
  const [, forceRender] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** 日志复制反馈只持续短时间，切换故障条目时立即复位。 */
  const [copiedLog, setCopiedLog] = useState(false);
  /** 上报动作禁用前，将该按钮上的焦点移至关闭按钮。 */
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const current = queue[0];
  useEffect(() => subscribe(() => forceRender((value) => value + 1)), []);
  useEffect(() => {
    setDetailsOpen(current?.showDetails ?? false);
    setCopiedLog(false);
  }, [current?.id, current?.showDetails]);
  useEffect(() => {
    if (!copiedLog) return;
    const timer = window.setTimeout(() => setCopiedLog(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedLog]);
  const copy = copyByLanguage[current?.language ?? props.language];
  /** 同一按钮依次表达上报、发送、回执和重试。 */
  const reportLabel = current?.receipt ? copy.reported : current?.reporting ? copy.reporting : current?.reportError ? copy.retryReport : copy.report;
  const hasConnectAction = current?.code === 'ZEUS_CODEX_LOGIN_REQUIRED' || current?.code === 'ZEUS_NEW_PROJECT_MODEL_UNAVAILABLE';
  const hasPrimaryAction = Boolean(hasConnectAction || current?.action);
  /** 复制已脱敏的诊断日志；剪贴板受限时静默保留手动选中复制能力。 */
  async function copyDetailsLog(): Promise<void> {
    if (!current?.details) return;
    try {
      await copyText(current.details);
      setCopiedLog(true);
    } catch {
      setCopiedLog(false);
    }
  }
  /** 保留真实故障原有的模态布局与退出动画。 */
  const dialog = (
    <MotionPresence>
      {current ? (
        <ModalPortal
          rootClassName="application-error-dialog-portal-root"
          backdropClassName="application-error-dialog-backdrop"
          onDismiss={dismissCurrentError}
          role="alertdialog"
          aria-labelledby="application-error-dialog-title"
          aria-describedby="application-error-dialog-summary"
        >
          <section className="application-error-dialog zeus-solid-form-surface" data-modal-surface="alertdialog">
            <div className="application-error-dialog-content">
              <header className="application-error-dialog-header" data-tone="error">
                <span className="zeus-notice-dot" aria-hidden="true" />
                <strong id="application-error-dialog-title" data-zeus-selectable="text">
                  {current.title}
                </strong>
                <p id="application-error-dialog-summary" data-zeus-selectable="text">
                  {current.summary}
                </p>
              </header>
              <Collapsible open={detailsOpen}>
                <section className="application-error-dialog-details" aria-labelledby="application-error-dialog-details-title">
                  <div className="application-error-dialog-details-bar">
                    <strong id="application-error-dialog-details-title">{copy.detailTitle}</strong>
                    <NoticeActionButton action="details" showChevron={false} className="application-error-copy-log" onClick={copyDetailsLog}>
                      {copiedLog ? <CheckIcon weight="bold" aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                      {copiedLog ? copy.copiedLog : copy.copyLog}
                    </NoticeActionButton>
                  </div>
                  <pre data-zeus-selectable="text">{current.details}</pre>
                </section>
              </Collapsible>
              {current.reportError ? (
                <p className="application-error-report-status" role="status" aria-live="polite">
                  {current.reportError}
                </p>
              ) : null}
            </div>
            <footer className="application-error-dialog-footer">
              <div className="application-error-dialog-footer-meta">
                <NoticeActionButton
                  action="details"
                  showChevron={false}
                  className="application-error-details-toggle"
                  onClick={() => setDetailsOpen((open) => !open)}
                  aria-expanded={detailsOpen}
                  aria-controls="application-error-dialog-details-title"
                >
                  <CaretRightIcon className="application-error-details-caret" aria-hidden="true" />
                  <span>{detailsOpen ? copy.hideDetails : copy.details}</span>
                </NoticeActionButton>
                <NoticeActionButton
                  action="secondary"
                  className="application-error-report-button"
                  busy={current.reporting}
                  disabled={Boolean(current.receipt)}
                  data-reported={current.receipt ? 'true' : undefined}
                  data-icon-tooltip={current.receipt ? undefined : copy.reportTooltip}
                  onClick={(event) => {
                    if (event.currentTarget === document.activeElement) closeButtonRef.current?.focus();
                    void submitCurrentFault(current);
                  }}
                >
                  {current.receipt ? <CheckIcon weight="bold" aria-hidden="true" /> : null}
                  {reportLabel}
                </NoticeActionButton>
                <span className="visually-hidden" role="status">
                  {current.receipt ? copy.reported : ''}
                </span>
              </div>
              <div className="application-error-dialog-footer-actions">
                <Button ref={closeButtonRef} variant={hasPrimaryAction ? 'secondary' : 'primary'} size="regular" onClick={dismissCurrentError} autoFocus>
                  {copy.close}
                </Button>
                {hasConnectAction ? (
                  <Button
                    variant="primary"
                    size="regular"
                    onClick={() => {
                      const step = current.code === 'ZEUS_CODEX_LOGIN_REQUIRED' ? 'codex' : 'choose';
                      dismissCurrentError();
                      window.dispatchEvent(new CustomEvent(modelSetupRequestedEvent, { detail: step }));
                    }}
                  >
                    {current.language === 'zh-CN' ? '连接模型' : 'Connect a model'}
                  </Button>
                ) : null}
                {current.action ? (
                  <Button
                    variant="primary"
                    size="regular"
                    onClick={() => {
                      /** 先关闭当前反馈，避免重复点击；失败继续使用统一错误出口。 */
                      const action = current.action;
                      dismissCurrentError();
                      return Promise.resolve()
                        .then(() => action?.onClick())
                        .catch((error: unknown) => reportApplicationError(error, { language: current.language, title: current.title }));
                    }}
                  >
                    {current.action.label}
                  </Button>
                ) : null}
              </div>
            </footer>
          </section>
        </ModalPortal>
      ) : null}
    </MotionPresence>
  );
  /** 网络提示不抢占焦点；需要重试时调用原操作提供的处理动作。 */
  const notice = networkNotice;
  return (
    <>
      {dialog}
      <span className="visually-hidden" role="status">
        {notice?.summary}
      </span>
      {notice ? (
        <section className="macos-ai-app application-network-notice" data-tone="warning">
          <span className="zeus-notice-dot" aria-hidden="true" />
          <span className="application-network-notice-text" data-zeus-selectable="text">
            {notice.summary}
          </span>
          {notice.action ? (
            <>
              <span className="application-network-notice-sep" aria-hidden="true" />
              <NoticeActionButton
                action="primary"
                onClick={() => {
                  dismissNetworkNotice();
                  return Promise.resolve()
                    .then(() => notice.action?.onClick())
                    .catch((error: unknown) => reportApplicationError(error, { language: notice.language, action: notice.action }));
                }}
              >
                <ArrowClockwiseIcon aria-hidden="true" />
                {notice.action.label}
              </NoticeActionButton>
            </>
          ) : null}
          <NoticeActionButton action="icon" aria-label={copyByLanguage[notice.language].close} data-icon-tooltip={copyByLanguage[notice.language].close} onClick={dismissNetworkNotice}>
            <XIcon aria-hidden="true" />
          </NoticeActionButton>
        </section>
      ) : null}
    </>
  );
}
