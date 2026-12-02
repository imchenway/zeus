/** 活动状态用单层文字的透明度变化提示进度。 */
export function SessionSweepText(props: { text: string; className: string; active: boolean }) {
  return (
    <span className={`session-sweep-text ${props.className}`} data-active={props.active || undefined}>
      {props.text}
    </span>
  );
}
