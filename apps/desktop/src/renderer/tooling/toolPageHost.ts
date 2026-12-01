/** 工具页面唯一的宿主适配面：只导出控件、契约和现有客户端能力。 */
export { MotionPresence } from '../ui/MotionPresence.js';
/** 工具页通过宿主识别内部临时工作区，沿用共享标识而不直接依赖系统包。 */
export { temporaryWorkspaceId } from '@zeus/shared';
/** 自动化工具页通过宿主复用执行日校验、ACP 运行时判定和按规则时区转换时间的共享函数。 */
export { automationEventTaskMissing, formatAutomationOnceInput, formatZeusDateTime, hasValidAutomationWeekdays, isAcpAgentKind, parseAutomationOnceInput } from '@zeus/shared';
/** 自动化工具页的动作和员工目录类型统一由宿主暴露。 */
export { type AutomationActionKind } from '@zeus/shared';
export { type DigitalEmployeeTemplateRecord } from '../features/digital-employees/digitalEmployeeContracts.js';
export { formatVisibleApplicationError, VisibleApplicationError, reportApplicationError } from '../ui/ApplicationErrorDialog.js';
export { type CodexTaskPushModelCapability } from '../session/sessionTypes.js';
export { type DashboardClient, type ProjectRecord } from '../apiClient.js';
export { Button } from '../ui/Button.js';
export { FormDialog } from '../ui/FormDialog.js';
export { ClockTimeInput } from '../ui/ClockTimeInput.js';
export { ZeusSelect } from '../ZeusSelect.js';
export {
  type PluginApprovalMode,
  type PluginDescriptor,
  type PluginDirectSource,
  type PluginInstallSource,
  type PluginMarketplaceCatalog,
  type PluginScope,
  type SkillCatalog,
  type SkillDescriptor,
  type SkillInstallSource,
} from '../features/codex/codexContracts.js';
export { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
export { SkillSelector, skillCatalogChangedEvent } from '../features/skills/SkillSelector.js';
export {
  type AutomationBlockStrategy,
  type AutomationConversationMode,
  type AutomationPermissionMode,
  type AutomationRunRecord,
  type AutomationTaskInput,
  type AutomationTaskRecord,
  type AutomationTriggerKind,
} from '../features/automations/automationContracts.js';
export { Collapsible } from '../ui/Collapsible.js';
export { type NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
export { ZeusApiError } from '../transport/localApiTransport.js';
export { readSkillWorkflowPreferences, skillWorkflowDefinitions, type SkillWorkflowId, writeSkillWorkflowDefault } from '../features/skills/skillWorkflowPreferences.js';
