import type { ConversationNativeCommand } from '@zeus/shared';
import { ListChecksIcon as ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import type { NativeCollaborationMode } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { ComposerDropdown } from './ComposerDropdown.js';
import { IconTooltip } from '../ui/IconTooltip.js';
import { Button } from '../ui/Button.js';

/** 归入左下角协作模式菜单的多 Agent 原生命令。 */
const nativeCollaborationCommandNames = ['swarm', 'boost', 'teamwork'] as const;

/** 展示计划模式与当前运行时可用的原生协作命令；无原生协作命令时保持原有一键开关。 */
export function CollaborationModeControl(props: {
  language: SessionUiLanguage;
  value: NativeCollaborationMode;
  /** 当前会话是否已有等待用户确认的正式计划。 */
  formalPlanReady?: boolean;
  /** 当前模型所属运行时公布的原生斜杠命令。 */
  nativeCommands?: readonly ConversationNativeCommand[];
  /** 当前草稿开头已选中的原生协作命令名。 */
  activeNativeCommand?: string | null;
  disabled?: boolean;
  onChange: (mode: NativeCollaborationMode) => void | Promise<void>;
  onSelectNativeCommand?: (command: ConversationNativeCommand | null) => void;
}) {
  const zh = props.language === 'zh-CN';
  const plan = props.value === 'plan';
  const collaborationCommands = nativeCollaborationCommandNames.map((name) => props.nativeCommands?.find((command) => command.name.toLowerCase() === name)).filter((command): command is ConversationNativeCommand => Boolean(command));

  if (collaborationCommands.length > 0 && props.onSelectNativeCommand) {
    const activeCmd = collaborationCommands.find((command) => command.name.toLowerCase() === props.activeNativeCommand?.toLowerCase());
    const currentValue = activeCmd ? `cmd:${activeCmd.name}` : props.value;
    const isActive = plan || Boolean(activeCmd);
    const label = zh ? '协作模式' : 'Collaboration mode';
    const currentLabel = activeCmd ? `/${activeCmd.name}` : plan ? (zh ? '计划模式' : 'Plan mode') : zh ? '普通对话' : 'Standard';
    const tooltip = `${label}：${currentLabel}`;
    const options = [
      {
        value: 'default',
        label: zh ? '普通对话' : 'Standard',
        description: zh ? '直接执行，不附加计划或多 Agent 协作命令' : 'Run directly without plan or multi-agent mode',
      },
      {
        value: 'plan',
        label: zh ? '计划模式' : 'Plan mode',
        description: zh ? '先制定并确认方案，再动手修改' : 'Draft and confirm a plan before editing',
      },
      ...collaborationCommands.map((command) => ({
        value: `cmd:${command.name}`,
        label: `/${command.name}`,
        description: command.description || `/${command.name}`,
      })),
    ];
    return (
      <span className="session-collaboration-dropdown-host" data-active={isActive || undefined}>
        <IconTooltip label={tooltip}>
          <ComposerDropdown
            label={label}
            title=""
            triggerLabel={tooltip}
            triggerIcon={<ListChecks weight={isActive ? 'bold' : 'regular'} />}
            hideSelectedLabel
            className="session-collaboration-dropdown"
            popoverClassName="session-permission-popover"
            value={currentValue}
            options={options}
            disabled={props.disabled}
            onChange={(next) => {
              if (next.startsWith('cmd:')) {
                const picked = collaborationCommands.find((command) => `cmd:${command.name}` === next);
                if (picked) props.onSelectNativeCommand?.(picked);
                return;
              }
              if (activeCmd) props.onSelectNativeCommand?.(null);
              return props.onChange(next === 'plan' ? 'plan' : 'default');
            }}
          />
        </IconTooltip>
      </span>
    );
  }

  /** 无原生协作命令的模型（Codex / Copilot / Pi / Grok 等）保持原有计划模式一键开关。 */
  const action = plan ? (zh ? '退出计划模式' : 'Exit plan mode') : zh ? '创建计划' : 'Create a plan';
  const title = zh ? `计划模式：${plan ? '开启' : '关闭'}` : `Plan mode: ${plan ? 'on' : 'off'}`;
  const accessibleLabel = zh
    ? plan
      ? props.formalPlanReady
        ? `计划模式：正式计划待确认；${action}`
        : `计划模式：正在规划，尚未形成正式计划，下一条消息继续规划；${action}`
      : `计划模式：关闭；${action}`
    : plan
      ? props.formalPlanReady
        ? `Plan mode: formal plan awaiting confirmation; ${action}`
        : `Plan mode: planning without implementation; no formal plan yet, the next message continues planning; ${action}`
      : `Plan mode: off; ${action}`;
  return (
    <IconTooltip label={title}>
      <Button
        unstyled
        type="button"
        className="session-collaboration-mode"
        data-active={plan || undefined}
        aria-pressed={plan}
        aria-label={accessibleLabel}
        disabled={props.disabled}
        onClick={() => props.onChange(plan ? 'default' : 'plan')}
      >
        <span className="session-collaboration-mode-icon" aria-hidden="true">
          <ListChecks weight={plan ? 'bold' : 'regular'} />
        </span>
      </Button>
    </IconTooltip>
  );
}
