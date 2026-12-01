/** 会话选择交由 React 正常批处理提交，避免同步 flushSync 堵死侧栏高亮与动画首帧。 */
export async function transitionConversation(update: () => boolean): Promise<void> {
  update();
}
