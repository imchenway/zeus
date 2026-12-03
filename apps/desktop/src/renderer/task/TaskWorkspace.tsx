import { defaultTaskManagementStatusConfig, findAwaitingReleaseTaskStatus, matchesTaskDeadline, isTaskDeadlineFilter, type TaskDeadlineFilter } from '@zeus/shared';
import './task-deadline.css';
import { lazy, memo, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { GearSixIcon as GearSix } from '@phosphor-icons/react/dist/csr/GearSix';
import { type TaskBoardFilterGroup, type TaskManagementStatusDefinition } from '@zeus/shared';
import type {
  AiRuntimeSession,
  RuntimeStatusSnapshot,
  TaskManagementStatus,
  TaskBoardMoveRequest,
  TaskBoardOpenMode,
  TaskBoardViewSettings,
  TaskBoardViewSnapshot,
  TaskPageViewMode,
  TaskPriority,
  TaskRecord,
  TaskStatusFilter,
  TaskTableColumnKey,
  TaskTableEnumSortOrders,
  TaskTableColumnPreferences,
  UpdateTaskRequest,
} from '../apiClient.js';
import type { NativeConversationChoice } from '../session/sessionTypes.js';
import { ZeusSelect } from '../ZeusSelect.js';
import {
  createTaskWorkspaceViewModel,
  defaultTaskTableColumnWidths,
  defaultTaskTableColumnOrder,
  defaultVisibleTaskTableColumns,
  formatTaskManagementStatus,
  normalizeTaskTableColumnPreferences,
  resolveTaskAgentRunStatus,
  resolveTaskBranchStatus,
  type TaskAgentRunStatus,
  toggleTaskTableColumn,
} from './taskWorkspaceModel.js';
import { TaskDataTable } from './TaskDataTable.js';
import type { TaskBoardSettingsSection } from './TaskBoardView.js';
import { Button } from '../ui/Button.js';

const LazyTaskBoardView = lazy(() => import('./TaskBoardView.js').then((module) => ({ default: module.TaskBoardView })));

function countTaskBoardFilterRules(group: TaskBoardFilterGroup | null | undefined): number {
  return group?.conditions.reduce((count, condition) => count + (condition.kind === 'group' ? countTaskBoardFilterRules(condition) : 1), 0) ?? 0;
}

type TaskPriorityEditResult = { kind: 'updated'; task: TaskRecord } | { kind: 'conflict'; latest: TaskRecord };
export interface TaskWorkspaceCopy {
  filterAria: string;
  searchAria: string;
  searchTitle: string;
  statusAria: string;
  statusSelectAria: string;
  statusTitle: string;
  unfinishedStatusFilter: string;
  sortAria: string;
  sortSelectAria: string;
  sortTitle: string;
  selectSearchPlaceholder: string;
  selectNoResults: string;
  rowMetaTitle: string;
  defaultTaskLabel: string;
  templateTaskLabel: string;
  tagsAria: string;
  tagFilterAria: string;
  tagsTitle: string;
  newTask: string;
  today: string;
  emptyTitle: string;
  emptyHelp: string;
  emptySecondaryAction: string;
  emptyOutcomeStatus: string;
  emptyOutcomeAi: string;
  emptyOutcomeEvidence: string;
  noResultsPrimaryAction: string;
  taskListLoadingToolbarStatus: string;
  taskListLoadingTitle: string;
  taskListLoadingHelp: string;
  taskListLoadingMeta: string;
  taskListErrorToolbarStatus: string;
  taskListErrorTitle: string;
  taskListErrorHelp: string;
  taskListErrorRetry: string;
  noResultsTitle: string;
  noResultsHelp: string;
  noProjectSelected: string;
  workbenchAria: string;
  noTags: string;
  aiCliLabel: string;
  aiDetected: string;
  aiNotConfigured: string;
  openTaskDetail: string;
  openRunStatusConversationAria: (taskTitle: string, runStatus: string) => string;
  taskCountPrefix: string;
  filteredState: string;
  allState: string;
  codeColumnTitle: string;
  intentColumnTitle: string;
  taskTypeColumnTitle: string;
  managementStatusColumnTitle: string;
  branchStatusColumnTitle: string;
  runStatusColumnTitle: string;
  sourceColumnTitle: string;
  createdAtColumnTitle: string;
  updatedAtColumnTitle: string;
  priorityColumnTitle: string;
  projectColumnTitle: string;
  templateColumnTitle: string;
  descriptionColumnTitle: string;
  runtimeSessionColumnTitle: string;
  rawIdColumnTitle: string;
  createdFromColumnTitle: string;
  actionsColumnTitle: string;
  pushNewConversation: string;
  taskActionChecking: string;
  taskActionRetry: string;
  taskActionCodeDelivery: string;
  taskActionDelete: string;
  taskActionTerminalHelp: string;
  fieldSettings: string;
  fieldSettingsAria: string;
  fieldSettingsHelp: string;
  restoreDefaultColumns: string;
  requiredColumnReason: string;
  moveColumnUpAria: (columnTitle: string) => string;
  moveColumnDownAria: (columnTitle: string) => string;
  compactColumnAria: (columnTitle: string) => string;
  standardColumnAria: (columnTitle: string) => string;
  wideColumnAria: (columnTitle: string) => string;
  selectTaskAria: (taskTitle: string) => string;
  selectAllVisibleTasks: string;
  clearTaskSelection: string;
  bulkSelectedCount: (count: number) => string;
  bulkStatusTargetAria: string;
  bulkStatusTargetTitle: string;
  bulkApplyStatus: string;
  bulkDelete: string;
  bulkDeleteConfirm: (count: number, skippedCount: number) => string;
  bulkStatusSkippedHint: (eligibleCount: number, skippedCount: number) => string;
  taskStatusSelectAria: (taskTitle: string) => string;
  taskPrioritySelectAria: (taskTitle: string) => string;
}

export type TaskWorkspaceBulkActionStatus = { kind: 'idle' | 'running' | 'done' | 'failed'; message?: string };
export type TaskWorkspaceListState = 'ready' | 'loading' | 'error';

export interface TaskWorkspaceProps {
  /** 时间筛选、共享时钟及条件修改入口。 */
  deadlineFilter?: TaskDeadlineFilter;
  deadlineNow?: number;
  onDeadlineFilterChange?: (value: TaskDeadlineFilter) => void;
  projectName?: string;
  tasks: TaskRecord[];
  boardTasks?: TaskRecord[];
  selectedTaskId?: string;
  selectedTaskIds?: readonly string[];
  searchQuery: string;
  statusFilter: TaskStatusFilter;
  tagFilter: string;
  statusOptions: readonly TaskStatusFilter[];
  statusLabels: Record<TaskManagementStatus | '', string>;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  completedStatusId: TaskManagementStatus;
  cancelledStatusId: TaskManagementStatus;
  runStatusLabels: Record<TaskAgentRunStatus, string>;
  priorityOptions: ReadonlyArray<{ value: TaskPriority; label: string }>;
  copy: TaskWorkspaceCopy;
  appLanguage: 'zh-CN' | 'en-US';
  runtime: RuntimeStatusSnapshot;
  runtimeSessions: AiRuntimeSession[];
  taskConversations?: Record<string, NativeConversationChoice[]>;
  conversationRunStatuses?: Record<string, TaskAgentRunStatus>;
  taskTableColumns?: Partial<TaskTableColumnPreferences>;
  taskTableEnumSortOrders?: TaskTableEnumSortOrders;
  taskTableLayoutDirty?: boolean;
  /** 保存期间锁定布局提交，避免重复写入。 */
  taskTableLayoutSaveBusy?: boolean;
  creatingTaskBusy: boolean;
  bulkActionBusy?: boolean;
  /** 状态保存按任务显示最后一次选择，不把其他行置灰或阻止连续选择。 */
  pendingTaskStatuses?: Readonly<Record<string, { status: TaskManagementStatus }>>;
  bulkActionStatus?: TaskWorkspaceBulkActionStatus;
  modelPushEntry?: { taskId: string; status: 'checking' | 'error'; error?: string | null };
  taskActionBusy?: boolean;
  listState?: TaskWorkspaceListState;
  /** 两种主布局共用列表分页，滚动到接近底部时读取下一页。 */
  hasMoreTasks?: boolean;
  loadingMoreTasks?: boolean;
  taskPageError?: string | null;
  onLoadMoreTasks?: () => void;
  activeProjectId?: string;
  pageViewMode: TaskPageViewMode;
  taskBoardSnapshot?: TaskBoardViewSnapshot | null;
  taskBoardLoading?: boolean;
  taskBoardError?: string | null;
  onSearchChange: (value: string) => void;
  onStatusFilterChange: (value: TaskStatusFilter) => void;
  onTagFilterChange: (value: string) => void;
  onTaskTableColumnsChange: (value: TaskTableColumnPreferences) => void;
  onSaveTaskTableLayout?: () => void;
  onCreateTask: () => void;
  onOpenZentaoImport?: () => void;
  onOpenTaskDetail: (taskId: string, mode?: TaskBoardOpenMode) => void;
  onPushTaskToNewConversation?: (taskId: string) => void;
  onOpenTaskCodeDelivery?: (taskId: string) => void;
  onDeleteTask?: (taskId: string) => void;
  onOpenTaskConversation?: (taskId: string, conversationId?: string) => void;
  onPageViewModeChange: (viewMode: TaskPageViewMode) => void;
  onReloadTaskBoard?: () => void;
  onUpdateTaskBoard?: (settings: Partial<TaskBoardViewSettings>) => Promise<TaskBoardViewSnapshot>;
  onMoveTaskBoardTask?: (input: TaskBoardMoveRequest) => Promise<{ task: TaskRecord; board: TaskBoardViewSnapshot }>;
  onLoadTaskAttachmentPreview?: (path: string) => Promise<{ previewUrl: string; mimeType: string } | null>;
  onToggleTaskSelection?: (taskId: string, selected: boolean) => void;
  onToggleAllVisibleTaskSelection?: (taskIds: string[], selected: boolean) => void;
  onClearTaskSelection?: () => void;
  onTaskStatusChange?: (taskId: string, targetStatus: TaskManagementStatus) => void;
  onTaskPriorityChange?: (taskId: string, input: UpdateTaskRequest) => Promise<TaskPriorityEditResult>;
  onBulkTaskStatusChange?: (targetStatus: TaskManagementStatus, taskIds: string[]) => void;
  onBulkTaskDelete?: (taskIds: string[]) => void;
  onRetryTaskList?: () => void;
  onOpenProjectCode?: () => void;
  controlBusyProps: (busy: boolean) => { 'aria-busy'?: true; 'data-loading'?: 'true' };
}

function arrayShallowEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

export const TaskWorkspace = memo(function TaskWorkspace(props: TaskWorkspaceProps) {
  const [boardSettingsSection, setBoardSettingsSection] = useState<TaskBoardSettingsSection | null>(null);
  const [bulkTargetStatus, setBulkTargetStatus] = useState<TaskManagementStatus>(() => props.statusDefinitions[0]?.id ?? 'todo');
  /** 原生弹出层使用独立身份，浏览器负责顶层显示、外部点击和 Escape 关闭。 */
  const fieldSettingsId = useId();
  /** 更多动作与列设置分别关联各自的触发按钮。 */
  const moreSettingsId = useId();
  /** 执行动作后关闭原生弹出层。 */
  const moreSettingsPopoverRef = useRef<HTMLElement | null>(null);
  /** 工具条自身变化不重复计算全部任务的筛选、排序和展示字段。 */
  const model = useMemo(
    () =>
      createTaskWorkspaceViewModel({
        tasks: props.tasks.filter((task) => matchesTaskDeadline(task, props.deadlineFilter ?? 'all', props.deadlineNow, [props.completedStatusId, props.cancelledStatusId])),
        query: props.searchQuery,
        status: props.statusFilter,
        tag: props.tagFilter,
        selectedTaskId: props.selectedTaskId,
        selectedTaskIds: props.selectedTaskIds,
        runtimeAiAvailable: props.runtime.aiCli.available,
        runtimeSessions: props.runtimeSessions,
        taskConversations: props.taskConversations,
        conversationRunStatuses: props.conversationRunStatuses,
        managementStatusLabels: props.statusLabels,
        managementStatuses: props.statusDefinitions.map((status) => status.id),
        completedManagementStatusId: props.completedStatusId,
        cancelledManagementStatusId: props.cancelledStatusId,
        runStatusLabels: props.runStatusLabels,
        projectName: props.projectName,
        taskTableColumns: props.taskTableColumns,
        taskTableEnumSortOrders: props.taskTableEnumSortOrders,
        appLanguage: props.appLanguage,
      }),
    [
      props.tasks,
      props.deadlineFilter,
      props.deadlineNow,
      props.searchQuery,
      props.statusFilter,
      props.tagFilter,
      props.selectedTaskId,
      props.selectedTaskIds,
      props.runtime.aiCli.available,
      props.runtimeSessions,
      props.taskConversations,
      props.conversationRunStatuses,
      props.statusLabels,
      props.statusDefinitions,
      props.completedStatusId,
      props.cancelledStatusId,
      props.runStatusLabels,
      props.projectName,
      props.taskTableColumns,
      props.taskTableEnumSortOrders,
      props.appLanguage,
    ],
  );
  const boardSettings = props.taskBoardSnapshot?.settings;
  const boardFilterCount = countTaskBoardFilterRules(boardSettings?.filters);
  const boardSortCount = boardSettings?.sorts.length ?? 0;
  const boardHiddenCount = (boardSettings?.hiddenGroupIds.length ?? 0) + Object.values(boardSettings?.hiddenSubgroupIdsByGroup ?? {}).reduce((count, ids) => count + ids.length, 0);
  /** 列标题保持稳定，避免表格随普通任务状态更新重建列定义。 */
  const columnLabels = useMemo<Record<TaskTableColumnKey, string>>(
    () => ({
      code: props.copy.codeColumnTitle,
      intent: props.copy.intentColumnTitle,
      taskType: props.copy.taskTypeColumnTitle,
      managementStatus: props.copy.managementStatusColumnTitle,
      branchStatus: props.copy.branchStatusColumnTitle,
      runStatus: props.copy.runStatusColumnTitle,
      source: props.copy.sourceColumnTitle,
      createdAt: props.copy.createdAtColumnTitle,
      updatedAt: props.copy.updatedAtColumnTitle,
      priority: props.copy.priorityColumnTitle,
      deadline: props.copy.taskCountPrefix === 'Tasks' ? 'Deadline' : '截止时间',
      project: props.copy.projectColumnTitle,
      template: props.copy.templateColumnTitle,
      description: props.copy.descriptionColumnTitle,
      runtimeSession: props.copy.runtimeSessionColumnTitle,
      rawId: props.copy.rawIdColumnTitle,
      createdFrom: props.copy.createdFromColumnTitle,
    }),
    [props.copy],
  );
  /** 状态配置尚未加载时，筛选与批量操作沿用内置状态。 */
  const statusDefinitions = props.statusDefinitions.length ? props.statusDefinitions : defaultTaskManagementStatusConfig.statuses;
  const bulkStatusOptions = statusDefinitions.map((status) => status.id);
  const statusColorById = new Map(statusDefinitions.map((status) => [status.id, status.color]));
  const statusLabel = (status: TaskStatusFilter) =>
    status === 'unfinished' ? props.copy.unfinishedStatusFilter : status === '' ? props.statusLabels[''] || (props.copy.taskCountPrefix === 'Tasks' ? 'All' : '全部') : props.statusLabels[status] || formatTaskManagementStatus(status);
  const bulkTargetEligibility = model.bulkStatusEligibility[bulkTargetStatus] ?? { targetStatus: bulkTargetStatus, eligibleTaskIds: [], skippedTaskIds: [] };
  const selectedVisibleCount = model.selectedVisibleTaskIds.length;
  const bulkActionBusy = Boolean(props.bulkActionBusy);
  const bulkActionStatus = props.bulkActionStatus ?? { kind: 'idle' as const };
  const taskListState = props.listState ?? 'ready';
  const taskListLoading = taskListState === 'loading';
  const taskListError = taskListState === 'error';
  const boardRunStatuses = useMemo(
    () => Object.fromEntries(props.tasks.map((task) => [task.id, resolveTaskAgentRunStatus(props.taskConversations?.[task.id] ?? [], props.conversationRunStatuses ?? {})])),
    [props.conversationRunStatuses, props.taskConversations, props.tasks],
  );
  const boardBranchStatuses = useMemo(() => Object.fromEntries(props.tasks.map((task) => [task.id, resolveTaskBranchStatus(props.taskConversations?.[task.id] ?? [])])), [props.taskConversations, props.tasks]);
  /** 保留前五个快捷筛选，并补上排在后面的待发布状态。 */
  const statusSegmentOptions: TaskStatusFilter[] = [...props.statusOptions.filter((status) => status === '' || status === 'unfinished'), ...bulkStatusOptions].slice(0, 5);
  /** 使用配置中的实际标识筛选同名自定义状态下的任务。 */
  const releaseStatus = findAwaitingReleaseTaskStatus(statusDefinitions);
  if (releaseStatus && !statusSegmentOptions.includes(releaseStatus.id)) statusSegmentOptions.push(releaseStatus.id);
  const isEnglishCopy = props.copy.taskCountPrefix === 'Tasks';
  const showTaskStatusLine = taskListLoading || taskListError;
  const statusLineTitle = taskListLoading ? props.copy.taskListLoadingTitle : props.copy.taskListErrorTitle;
  const statusLineHelp = taskListLoading ? props.copy.taskListLoadingHelp : props.copy.taskListErrorHelp;
  const visibleTaskCountLabel = taskListLoading ? props.copy.taskListLoadingMeta : props.copy.taskListErrorRetry;
  const columnViewActionLabel = isEnglishCopy ? 'Columns' : '列';
  const moreViewActionLabel = isEnglishCopy ? 'More' : '更多';
  const saveViewActionLabel = isEnglishCopy ? 'Save' : '保存';
  const resetColumnsActionLabel = isEnglishCopy ? 'Reset columns' : '恢复默认列';
  /** 一次清空搜索、标签和状态，恢复完整任务列表。 */
  const handleResetTaskFilters = () => {
    props.onSearchChange('');
    props.onTagFilterChange('');
    props.onStatusFilterChange('');
  };
  const filtersHaveValue = Boolean(props.searchQuery.trim() || props.tagFilter.trim() || props.statusFilter);
  const columnsHaveCustomPreferences =
    !arrayShallowEqual(model.columnPreferences.visibleColumnKeys, defaultVisibleTaskTableColumns) ||
    !arrayShallowEqual(model.columnPreferences.columnOrder, defaultTaskTableColumnOrder) ||
    Object.entries(model.columnPreferences.columnWidths ?? {}).some(([columnKey, width]) => width !== defaultTaskTableColumnWidths[columnKey as TaskTableColumnKey]) ||
    Boolean(model.columnPreferences.sort.columnKey);
  const moreActionsAvailable = filtersHaveValue || columnsHaveCustomPreferences;
  /** 清除筛选后收起更多动作。 */
  const handleMoreResetTaskFilters = () => {
    if (!filtersHaveValue) return;
    handleResetTaskFilters();
    moreSettingsPopoverRef.current?.hidePopover();
  };
  /** 恢复列偏好后收起更多动作。 */
  const handleMoreRestoreDefaultColumns = () => {
    if (!columnsHaveCustomPreferences) return;
    props.onTaskTableColumnsChange(normalizeTaskTableColumnPreferences());
    moreSettingsPopoverRef.current?.hidePopover();
  };
  useEffect(() => {
    if (bulkStatusOptions.length === 0 || bulkStatusOptions.includes(bulkTargetStatus)) return;
    setBulkTargetStatus(bulkStatusOptions[0]);
  }, [bulkStatusOptions, bulkTargetStatus]);

  return (
    <section
      onScrollCapture={(event) => {
        const target = event.target as HTMLElement;
        if (props.hasMoreTasks && !props.loadingMoreTasks && !props.taskPageError && target.scrollHeight - target.scrollTop - target.clientHeight < 160) return props.onLoadMoreTasks?.();
      }}
      className="task-management-codex-layout task-table-only-layout task-table-layout"
      aria-label={props.copy.workbenchAria}
    >
      <section className="task-management-navigation task-table-workbench" aria-label={props.copy.filterAria}>
        <section className="task-filter-workbench task-filter-toolbar task-table-toolbar task-table-primary-toolbar" aria-label={props.copy.filterAria}>
          <label className="task-filter-control-row task-filter-search task-toolbar-search" aria-label={props.copy.searchAria}>
            <span className="sr-only">{props.copy.searchTitle}</span>
            <input type="search" aria-label={props.copy.searchAria} placeholder={props.copy.searchTitle} value={props.searchQuery} onChange={(event) => props.onSearchChange(event.currentTarget.value)} />
          </label>
          <div className="task-filter-control-row task-filter-field task-table-status-segments" role="group" aria-label={props.copy.statusAria}>
            <span className="sr-only">{props.copy.statusTitle}</span>
            {statusSegmentOptions.map((status) => (
              <Button unstyled className="task-table-status-segment" type="button" aria-pressed={props.statusFilter === status} key={status || 'all'} onClick={() => props.onStatusFilterChange(status)}>
                {status !== '' && status !== 'unfinished' ? <span className="task-status-filter-dot" style={{ backgroundColor: statusColorById.get(status) ?? '#6b7280' }} aria-hidden="true" /> : null}
                {statusLabel(status)}
              </Button>
            ))}
          </div>
          {/* 截止筛选复用统一选择器的菜单、选中标记和键盘交互。 */}
          <ZeusSelect
            size="compact"
            searchable={false}
            className="task-deadline-quick-filter"
            ariaLabel={isEnglishCopy ? 'Filter by deadline' : '按截止时间筛选'}
            value={props.deadlineFilter ?? 'all'}
            onChange={(value) => {
              if (isTaskDeadlineFilter(value)) return props.onDeadlineFilterChange?.(value);
            }}
            options={[
              { value: 'all', label: isEnglishCopy ? 'All deadlines' : '全部截止时间' },
              { value: 'overdue', label: isEnglishCopy ? 'Overdue' : '已逾期' },
              { value: 'today', label: isEnglishCopy ? 'Due today' : '今天截止' },
              { value: 'next_seven_days', label: isEnglishCopy ? 'Next 7 days' : '未来 7 天' },
              { value: 'unset', label: isEnglishCopy ? 'No deadline' : '未设截止' },
            ]}
          />
          <div className="task-table-view-actions" aria-label={isEnglishCopy ? 'Task view actions' : '任务视图动作'}>
            <div className="task-table-page-view-segments" role="group" aria-label={isEnglishCopy ? 'Task view' : '任务视图'}>
              <Button unstyled className="task-table-view-pill" type="button" aria-pressed={props.pageViewMode === 'list'} onClick={() => props.onPageViewModeChange('list')}>
                {isEnglishCopy ? 'List' : '列表'}
              </Button>
              <Button unstyled className="task-table-view-pill" type="button" aria-pressed={props.pageViewMode === 'board'} onClick={() => props.onPageViewModeChange('board')}>
                {isEnglishCopy ? 'Board' : '看板'}
              </Button>
            </div>
            {props.pageViewMode === 'board' ? (
              <>
                {boardFilterCount > 0 ? (
                  <Button unstyled className="task-table-view-pill task-table-board-state-trigger" type="button" onClick={() => setBoardSettingsSection('rules')}>
                    {isEnglishCopy ? `Filters ${boardFilterCount}` : `筛选 ${boardFilterCount}`}
                  </Button>
                ) : null}
                {boardSortCount > 0 ? (
                  <Button unstyled className="task-table-view-pill task-table-board-state-trigger" type="button" onClick={() => setBoardSettingsSection('rules')}>
                    {isEnglishCopy ? `Sorts ${boardSortCount}` : `排序 ${boardSortCount}`}
                  </Button>
                ) : null}
                {boardHiddenCount > 0 ? (
                  <Button unstyled className="task-table-view-pill task-table-board-state-trigger" type="button" onClick={() => setBoardSettingsSection('layout')}>
                    {isEnglishCopy ? `Hidden ${boardHiddenCount}` : `隐藏 ${boardHiddenCount}`}
                  </Button>
                ) : null}
                <Button
                  unstyled
                  className="task-table-view-pill task-table-board-settings-trigger"
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={boardSettingsSection !== null}
                  aria-label={isEnglishCopy ? 'Board settings' : '看板设置'}
                  data-icon-tooltip={isEnglishCopy ? 'Board settings' : '看板设置'}
                  onClick={() => setBoardSettingsSection('layout')}
                >
                  <GearSix aria-hidden="true" />
                  <span>{isEnglishCopy ? 'Settings' : '设置'}</span>
                </Button>
              </>
            ) : null}
            {props.pageViewMode === 'list' ? (
              <>
                <div className="task-table-field-settings">
                  {/* 列设置保留紧凑入口，通过原生顶层弹出面板展开。 */}
                  <Button
                    unstyled
                    className="task-table-view-pill task-table-view-pill-strong task-table-field-settings-trigger"
                    type="button"
                    aria-haspopup="dialog"
                    popoverTarget={fieldSettingsId}
                    aria-label={props.copy.fieldSettingsAria}
                    data-icon-tooltip={props.copy.fieldSettingsAria}
                  >
                    <span className="task-table-field-settings-label">{columnViewActionLabel}</span>
                  </Button>
                  <section id={fieldSettingsId} popover="auto" className="task-table-field-settings-popover" role="dialog" aria-label={props.copy.fieldSettingsAria}>
                    {/* 字段弹层是有边界的 popover：标题说明固定、字段列表独立滚动、底部恢复动作固定，避免在小分辨率下被裁切。 */}
                    <header className="task-table-field-settings-heading">
                      <strong>{props.copy.fieldSettingsAria}</strong>
                      <small>{props.copy.fieldSettingsHelp}</small>
                    </header>
                    <div className="task-table-field-settings-list">
                      {model.columnPreferences.columnOrder.map((columnKey) => {
                        const columnTitle = columnLabels[columnKey];
                        const isRequiredColumn = columnKey === 'code' || columnKey === 'intent';
                        const requiredReasonId = `task-table-field-${columnKey}-reason`;
                        return (
                          <div className="task-table-field-option" key={columnKey}>
                            <label className="task-table-field-option-label">
                              <input
                                type="checkbox"
                                checked={model.columnPreferences.visibleColumnKeys.includes(columnKey)}
                                disabled={isRequiredColumn}
                                aria-describedby={isRequiredColumn ? requiredReasonId : undefined}
                                onChange={(event) => props.onTaskTableColumnsChange(toggleTaskTableColumn(model.columnPreferences, columnKey, event.currentTarget.checked))}
                              />
                              <span className="task-table-field-option-copy">
                                <span>{columnTitle}</span>
                                {isRequiredColumn ? (
                                  <small id={requiredReasonId} className="task-table-required-reason">
                                    {props.copy.requiredColumnReason}
                                  </small>
                                ) : null}
                              </span>
                            </label>
                          </div>
                        );
                      })}
                    </div>
                    <footer className="task-table-field-settings-footer">
                      <Button unstyled type="button" className="task-table-field-reset" onClick={() => props.onTaskTableColumnsChange(normalizeTaskTableColumnPreferences())}>
                        {props.copy.restoreDefaultColumns}
                      </Button>
                    </footer>
                  </section>
                </div>
                {props.taskTableLayoutDirty ? (
                  <Button
                    unstyled
                    className="task-table-view-pill task-table-view-save-pill"
                    type="button"
                    onClick={props.onSaveTaskTableLayout}
                    aria-busy={props.taskTableLayoutSaveBusy}
                    disabled={!props.onSaveTaskTableLayout || props.taskTableLayoutSaveBusy}
                  >
                    {props.taskTableLayoutSaveBusy ? (isEnglishCopy ? 'Saving…' : '正在保存…') : saveViewActionLabel}
                  </Button>
                ) : (
                  <div className="task-table-more-settings">
                    <Button unstyled className="task-table-view-pill task-table-more-settings-trigger" type="button" aria-haspopup="menu" popoverTarget={moreSettingsId} disabled={!moreActionsAvailable} aria-disabled={!moreActionsAvailable}>
                      {moreViewActionLabel}
                    </Button>
                    {moreActionsAvailable ? (
                      <section ref={moreSettingsPopoverRef} id={moreSettingsId} popover="auto" className="task-table-view-more-panel" role="menu" aria-label={isEnglishCopy ? 'More task view actions' : '更多任务视图动作'}>
                        {filtersHaveValue ? (
                          <Button unstyled className="task-table-more-menu-action" type="button" role="menuitem" onClick={handleMoreResetTaskFilters}>
                            <span>{props.copy.noResultsPrimaryAction}</span>
                            <small>{isEnglishCopy ? 'Reset search, status and tag filters.' : '重置搜索、状态和标签筛选'}</small>
                          </Button>
                        ) : null}
                        {columnsHaveCustomPreferences ? (
                          <Button unstyled className="task-table-more-menu-action" type="button" role="menuitem" onClick={handleMoreRestoreDefaultColumns}>
                            <span>{resetColumnsActionLabel}</span>
                            <small>{isEnglishCopy ? 'Return task columns to the default view.' : '恢复默认任务列视图'}</small>
                          </Button>
                        ) : null}
                      </section>
                    ) : null}
                  </div>
                )}
              </>
            ) : null}
          </div>
          <span className="task-table-create-actions">
            {props.onOpenZentaoImport ? (
              <Button unstyled className="task-table-new-task-button task-table-zentao-button" type="button" onClick={props.onOpenZentaoImport} disabled={!props.activeProjectId || props.creatingTaskBusy}>
                {isEnglishCopy ? 'Import ZenTao' : '从禅道导入'}
              </Button>
            ) : null}
            <Button unstyled className="task-table-new-task-button" type="button" onClick={props.onCreateTask} disabled={!props.activeProjectId || props.creatingTaskBusy} {...props.controlBusyProps(props.creatingTaskBusy)}>
              {props.copy.newTask}
            </Button>
          </span>
        </section>
        {props.pageViewMode === 'board' ? (
          <Suspense fallback={null}>
            <LazyTaskBoardView
              projectId={props.activeProjectId ?? ''}
              language={props.appLanguage}
              tasks={props.boardTasks ?? model.visibleTasks}
              snapshot={props.taskBoardSnapshot ?? null}
              loading={Boolean(props.taskBoardLoading)}
              error={props.taskBoardError ?? null}
              statusDefinitions={props.statusDefinitions}
              terminalStatuses={[props.completedStatusId, props.cancelledStatusId]}
              now={props.deadlineNow}
              runStatuses={boardRunStatuses}
              branchStatuses={boardBranchStatuses}
              settingsOpen={boardSettingsSection !== null}
              settingsSection={boardSettingsSection ?? 'layout'}
              onSettingsOpenChange={(open) => setBoardSettingsSection((current) => (open ? (current ?? 'layout') : null))}
              onSettingsSectionChange={setBoardSettingsSection}
              projectTaskCount={props.tasks.length}
              externalFiltersActive={Boolean(props.searchQuery.trim() || props.statusFilter || props.tagFilter || (props.deadlineFilter && props.deadlineFilter !== 'all'))}
              onCreateTask={props.onCreateTask}
              onClearExternalFilters={() => {
                props.onSearchChange('');
                props.onStatusFilterChange('');
                props.onTagFilterChange('');
                return props.onDeadlineFilterChange?.('all');
              }}
              onReload={() => props.onReloadTaskBoard?.()}
              onUpdateSettings={(settings) => {
                if (!props.onUpdateTaskBoard) return Promise.reject(new Error(isEnglishCopy ? 'Board settings are unavailable.' : '看板设置能力不可用。'));
                return props.onUpdateTaskBoard(settings);
              }}
              onMoveTask={(input) => {
                if (!props.onMoveTaskBoardTask) return Promise.reject(new Error(isEnglishCopy ? 'Board move is unavailable.' : '看板移动能力不可用。'));
                return props.onMoveTaskBoardTask(input);
              }}
              onOpenTask={props.onOpenTaskDetail}
              onLoadAttachmentPreview={props.onLoadTaskAttachmentPreview}
            />
          </Suspense>
        ) : (
          <>
            {selectedVisibleCount > 0 ? (
              <section className="task-table-bulk-action-bar" aria-label={props.copy.bulkStatusTargetTitle}>
                <strong className="task-table-bulk-count">{props.copy.bulkSelectedCount(selectedVisibleCount)}</strong>
                <Button
                  unstyled
                  type="button"
                  className="task-table-bulk-secondary-button"
                  disabled={bulkActionBusy || model.visibleTaskIds.length === 0}
                  onClick={() => props.onToggleAllVisibleTaskSelection?.(model.visibleTaskIds, !model.allVisibleSelected)}
                >
                  {props.copy.selectAllVisibleTasks}
                </Button>
                <Button unstyled type="button" className="task-table-bulk-secondary-button" disabled={bulkActionBusy} onClick={() => props.onClearTaskSelection?.()}>
                  {props.copy.clearTaskSelection}
                </Button>
                <label className="task-table-bulk-status-control" aria-label={props.copy.bulkStatusTargetTitle}>
                  <span className="sr-only">{props.copy.bulkStatusTargetTitle}</span>
                  <ZeusSelect
                    size="compact"
                    ariaLabel={props.copy.bulkStatusTargetAria}
                    value={bulkTargetStatus}
                    onChange={setBulkTargetStatus}
                    searchPlaceholder={props.copy.selectSearchPlaceholder}
                    emptyLabel={props.copy.selectNoResults}
                    searchable={false}
                    options={bulkStatusOptions.map((status) => ({
                      value: status,
                      label: statusLabel(status),
                      color: statusColorById.get(status),
                    }))}
                  />
                </label>
                <span className="task-table-bulk-hint">{props.copy.bulkStatusSkippedHint(bulkTargetEligibility.eligibleTaskIds.length, bulkTargetEligibility.skippedTaskIds.length)}</span>
                <Button
                  unstyled
                  type="button"
                  className="task-table-bulk-apply-button"
                  disabled={bulkActionBusy || bulkTargetEligibility.eligibleTaskIds.length === 0}
                  onClick={() => props.onBulkTaskStatusChange?.(bulkTargetStatus, model.selectedVisibleTaskIds)}
                  {...props.controlBusyProps(bulkActionBusy)}
                >
                  {props.copy.bulkApplyStatus}
                </Button>
                <Button
                  unstyled
                  type="button"
                  className="task-table-bulk-delete-button"
                  disabled={bulkActionBusy || model.bulkDeleteEligibility.eligibleTaskIds.length === 0}
                  onClick={() => props.onBulkTaskDelete?.(model.selectedVisibleTaskIds)}
                  {...props.controlBusyProps(bulkActionBusy)}
                >
                  {props.copy.bulkDelete}
                </Button>
                {bulkActionStatus.message ? (
                  <span className={`task-table-bulk-status task-table-bulk-status-${bulkActionStatus.kind}`} role="status" aria-live="polite">
                    {bulkActionStatus.message}
                  </span>
                ) : null}
              </section>
            ) : null}
            {showTaskStatusLine ? (
              <div className="task-table-status-line">
                <span>
                  <strong>{statusLineTitle}</strong>
                  <span> · {statusLineHelp}</span>
                </span>
                <span>{visibleTaskCountLabel}</span>
              </div>
            ) : null}
            <TaskDataTable key={props.activeProjectId} workspace={props} model={model} labels={columnLabels}>
              {taskListLoading ? (
                // 加载态只替换表格内容，不替换工具条和列头，用户能确认即将出现的数据结构。
                <section className="task-list-state-row task-list-loading-state" role="status" aria-live="polite">
                  <span className="task-list-state-copy">
                    <strong>{props.copy.taskListLoadingTitle}</strong>
                    <small>{props.copy.taskListLoadingHelp}</small>
                  </span>
                  <span className="task-loading-skeleton-stack" aria-hidden="true">
                    <span className="task-loading-skeleton-line" />
                    <span className="task-loading-skeleton-line" />
                    <span className="task-loading-skeleton-line short" />
                  </span>
                </section>
              ) : taskListError ? (
                // 任务列表失败属于当前列表，直接显示原因和恢复入口，不阻断其他工作面。
                <section className="project-inline-recovery-row task-list-state-row" aria-label={props.copy.taskListErrorTitle} role="alert">
                  <span className="task-list-state-mark" aria-hidden="true">
                    !
                  </span>
                  <span className="project-inline-recovery-copy task-list-state-copy">
                    <strong>{props.copy.taskListErrorTitle}</strong>
                    <small>{props.copy.taskListErrorHelp}</small>
                  </span>
                  <span className="task-list-state-action-rail">
                    <Button unstyled type="button" className="task-list-state-primary-action" onClick={props.onRetryTaskList} disabled={!props.onRetryTaskList}>
                      {props.copy.taskListErrorRetry}
                    </Button>
                  </span>
                </section>
              ) : model.visibleTasks.length === 0 ? (
                // visual thesis: 空任务态只说明任务页价值与下一步，不重复顶部主操作；筛选无结果才显示恢复动作。
                // 空态必须以当前可见列表区为居中基准，不能被横向溢出的表头宽度拉偏。
                <section
                  className={['project-inline-recovery-row task-list-empty-row task-empty-state', model.emptyState === 'no-results' ? 'task-empty-state-with-actions' : 'task-empty-state-copy-only'].join(' ')}
                  aria-label={model.emptyState === 'no-results' ? props.copy.noResultsTitle : props.copy.emptyTitle}
                  role="region"
                >
                  <span className="task-empty-state-mark" aria-hidden="true">
                    0
                  </span>
                  <span className="project-inline-recovery-copy task-empty-state-copy">
                    <strong>{model.emptyState === 'no-results' ? props.copy.noResultsTitle : props.copy.emptyTitle}</strong>
                    <small>{model.emptyState === 'no-results' ? props.copy.noResultsHelp : props.copy.emptyHelp}</small>
                  </span>
                  {model.emptyState === 'no-results' ? (
                    <span className="task-empty-state-action-rail">
                      <Button unstyled className="task-empty-state-primary-action" type="button" onClick={handleResetTaskFilters}>
                        {props.copy.noResultsPrimaryAction}
                      </Button>
                    </span>
                  ) : null}
                </section>
              ) : null}
            </TaskDataTable>
            {props.hasMoreTasks ? (
              <div role="status" className="task-table-pagination">
                {props.loadingMoreTasks ? (
                  '正在读取更多任务…'
                ) : props.taskPageError ? (
                  <Button unstyled type="button" onClick={props.onLoadMoreTasks}>
                    读取失败，重试
                  </Button>
                ) : (
                  <Button unstyled type="button" onClick={props.onLoadMoreTasks}>
                    继续加载任务
                  </Button>
                )}
              </div>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
});
