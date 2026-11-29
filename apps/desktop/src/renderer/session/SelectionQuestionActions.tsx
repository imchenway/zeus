import { SidebarSimpleIcon } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { LightbulbIcon } from '@phosphor-icons/react/dist/csr/Lightbulb';
import { ChatTeardropDotsIcon } from '@phosphor-icons/react/dist/csr/ChatTeardropDots';
import type { RefObject } from 'react';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { Button } from '../ui/Button.js';
import { PopoverSurface } from '../ui/MotionPresence.js';

/** 回答、源码和差异使用同一个选区工具条。 */
export function SelectionToolbar(props: {
  /** 提供给定位逻辑测量宽高和控制顶层显示。 */
  toolbarRef: RefObject<HTMLDivElement | null>;
  /** 坐标使用 CSS 像素，以上层视口为原点。 */
  point: { left: number; top: number; placement: 'above' | 'below' };
  /** 操作文案跟随当前会话语言。 */
  language: SessionUiLanguage;
  /** 当前选区可加入主会话草稿时提供评论动作。 */
  onComment?: () => void;
  /** 回答只读时仍保留禁用的评论按钮。 */
  showDisabledComment?: boolean;
  /** 侧栏可用时提供提问和解释。 */
  onAsk?: (sendImmediately: boolean) => void;
}) {
  /** 共享按钮沿用当前界面语言。 */
  const zh = props.language === 'zh-CN';
  return (
    <PopoverSurface
      ref={props.toolbarRef}
      popover="manual"
      className="session-selection-toolbar"
      data-placement={props.point.placement}
      style={{ left: props.point.left, top: props.point.top }}
      role="toolbar"
      aria-label={zh ? '选中文字操作' : 'Selected text actions'}
    >
      {props.onComment || props.showDisabledComment ? (
        <Button
          unstyled
          type="button"
          disabled={!props.onComment}
          aria-label={zh ? '评论选中文字' : 'Comment on selected text'}
          data-icon-tooltip={zh ? '评论' : 'Comment'}
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onComment}
        >
          <ChatTeardropDotsIcon aria-hidden="true" weight="regular" />
        </Button>
      ) : null}
      {props.onAsk ? <SelectionQuestionActions language={props.language} onAsk={props.onAsk} /> : null}
    </PopoverSurface>
  );
}

/** 回答和文件选区共用提问、解释按钮，并在点击时保留原选区。 */
export function SelectionQuestionActions(props: {
  /** 提示和无障碍名称沿用当前界面语言。 */
  language: SessionUiLanguage;
  /** 普通提问暂存引用，解释直接发送引用。 */
  onAsk: (sendImmediately: boolean) => void;
}) {
  /** 两种操作使用与会话一致的简短文案。 */
  const zh = props.language === 'zh-CN';
  return (
    <>
      <Button unstyled type="button" aria-label={zh ? '在侧边栏提问' : 'Ask in sidebar'} data-icon-tooltip={zh ? '在侧边栏提问' : 'Ask in sidebar'} onPointerDown={(event) => event.preventDefault()} onClick={() => props.onAsk(false)}>
        <SidebarSimpleIcon aria-hidden="true" />
      </Button>
      <Button unstyled type="button" aria-label={zh ? '解释选中文字' : 'Explain selected text'} data-icon-tooltip={zh ? '解释' : 'Explain'} onPointerDown={(event) => event.preventDefault()} onClick={() => props.onAsk(true)}>
        <LightbulbIcon aria-hidden="true" />
      </Button>
    </>
  );
}
