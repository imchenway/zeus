/** 会话状态共用笔画级文字流光；单层渲染不产生冗余副本或布局抖动。 */
export function SessionSweepText(props: { text: string; className: string; active: boolean }) {
  return (
    <span className={`session-sweep-text ${props.className}`} data-active={props.active || undefined}>
      <span className={props.active ? 'session-stroke-glint' : undefined}>{props.text}</span>
    </span>
  );
}
