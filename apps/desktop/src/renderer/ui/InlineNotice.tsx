import type { ReactNode } from 'react';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { Button, type ButtonProps } from './Button.js';

export type InlineNoticeVariant = 'beacon' | 'strip' | 'inline';
export type InlineNoticeTone = 'error' | 'warning' | 'neutral';
export type InlineNoticeEdge = 'card' | 'docked';
export type NoticeActionRole = 'primary' | 'secondary' | 'details' | 'icon';

export interface InlineNoticeProps {
  /** 视觉形态：beacon 对话流墨轨信标（一律分行），strip 面板/区块柔雾横条，inline 工具页无框信标行。 */
  variant?: InlineNoticeVariant;
  /** 语义色调：error 明确失败，warning 待核对或中断警告，neutral 中性提示。 */
  tone?: InlineNoticeTone;
  /** 横条贴边方式：card 独立圆角，docked 贴合面板顶边通栏。 */
  edge?: InlineNoticeEdge;
  /** 重试或核对进行中时切回品牌紫脉动与轨道流光。 */
  busy?: boolean;
  /** 可选来源前缀（如系统消息或分组标题）。 */
  prefix?: ReactNode;
  /** 次级补充说明，位于正文下方。 */
  detail?: ReactNode;
  /** 操作按钮组，按「主恢复 → 次处置 → 详情」顺序传入。 */
  actions?: ReactNode;
  role?: 'alert' | 'status' | 'note';
  'aria-live'?: 'polite' | 'assertive' | 'off';
  'aria-label'?: string;
  className?: string;
  'data-state'?: string;
  children?: ReactNode;
}

/** 全应用共享的信标报错与提示原语，统一 7px 语义信标、渐隐墨轨和紧凑操作区。 */
export function InlineNotice({
  variant = 'beacon',
  tone = 'error',
  edge = 'card',
  busy = false,
  prefix,
  detail,
  actions,
  role = 'alert',
  'aria-live': ariaLive,
  'aria-label': ariaLabel,
  className,
  'data-state': dataState,
  children,
}: InlineNoticeProps) {
  const variantClass = variant === 'beacon' ? 'zeus-notice-beacon' : variant === 'strip' ? 'zeus-notice-strip' : 'zeus-notice-inline';
  const rootClassName = ['zeus-notice', variantClass, className].filter(Boolean).join(' ');

  if (variant === 'beacon') {
    return (
      <section className={rootClassName} data-zeus-notice="beacon" data-tone={tone} data-busy={busy ? 'true' : undefined} data-state={dataState} role={role} aria-live={ariaLive} aria-label={ariaLabel}>
        <span className="zeus-notice-dot" aria-hidden="true" />
        <div className="zeus-notice-head">
          {prefix ? <span className="zeus-notice-prefix">{prefix}</span> : null}
          <span className="zeus-notice-text" data-zeus-selectable="text">
            {children}
          </span>
        </div>
        {detail ? (
          <div className="zeus-notice-detail" data-zeus-selectable="text">
            {detail}
          </div>
        ) : null}
        {actions ? <div className="zeus-notice-actions">{actions}</div> : null}
      </section>
    );
  }

  return (
    <section
      className={rootClassName}
      data-zeus-notice={variant}
      data-tone={tone}
      data-edge={variant === 'strip' ? edge : undefined}
      data-busy={busy ? 'true' : undefined}
      data-state={dataState}
      role={role}
      aria-live={ariaLive}
      aria-label={ariaLabel}
    >
      <span className="zeus-notice-dot" aria-hidden="true" />
      <div className="zeus-notice-copy">
        {prefix ? <strong className="zeus-notice-prefix">{prefix}</strong> : null}
        {children !== undefined && children !== null && children !== '' ? (
          <span className="zeus-notice-text" data-zeus-selectable="text">
            {children}
          </span>
        ) : null}
        {detail ? (
          <small className="zeus-notice-detail" data-zeus-selectable="text">
            {detail}
          </small>
        ) : null}
      </div>
      {actions ? <div className="zeus-notice-actions">{actions}</div> : null}
    </section>
  );
}

export interface NoticeActionButtonProps extends Omit<ButtonProps, 'unstyled' | 'variant' | 'size'> {
  /** 动作层级：primary 柔瓷微边，secondary 无框次动作，details 静默详情链接，icon 紧凑图标钮。 */
  action?: NoticeActionRole;
  /** details 级别默认附带轻量右箭头，传入 false 可隐藏。 */
  showChevron?: boolean;
}

/** 报错与提示内部统一操作按钮，复用 Button 的异步互斥和键盘焦点行为。 */
export function NoticeActionButton({ action = 'secondary', showChevron, className, children, type = 'button', ...props }: NoticeActionButtonProps) {
  const withChevron = action === 'details' && showChevron !== false;
  return (
    <Button {...props} unstyled type={type} className={['zeus-notice-btn', action === 'details' ? 'application-error-details-link' : '', className].filter(Boolean).join(' ')} data-notice-action={action}>
      {children}
      {withChevron ? <CaretRightIcon className="zeus-notice-chevron" aria-hidden="true" /> : null}
    </Button>
  );
}
