import { modelRef } from '@zeus/ai-runtime';
import {
  canonicalCommandInputJson,
  classifyAssistantMessage,
  commandEnvelopeSchemaGeneration,
  compareModelNames,
  compareModelOptions,
  mobileCommandIdPrefix,
  parseCanonicalRequestUserInputQuestions,
  redactConversationPreviewText,
  type CommandEnvelope,
  type CommandScopeKind,
} from '@zeus/shared';
import { createHash } from 'node:crypto';
import type { ConversationCapabilityModel } from './conversationCapabilityQueryApplication.js';
import { workManagementCommandTypes } from './workManagementCommandApplication.js';
import { conversationDispatchCommandTypes } from './conversationDispatchCommandApplication.js';
import { conversationCommandTypes } from './conversationCommandApplication.js';
import { conversationStartCommandTypes } from './conversationStartCommandApplication.js';

/** 手机写请求只表达业务意图，操作主体和命令类型由网关生成。 */
export interface MobileOperation {
  /** 手机保存的单次操作身份，重试不能更换。 */
  operationId: string;
  /** 原始发起时间，重试不能更换。 */
  issuedAt: string;
  /** 用户读取到的实体修订号。 */
  expectedRevision?: number | null;
  /** 既有业务输入。 */
  input: Record<string, unknown>;
}

/** 单个远程写入口的固定命令映射。 */
interface MobileMutationRoute {
  /** HTTP 方法与路径正则。 */
  method: string;
  path: RegExp;
  /** 既有公开命令类型和目标范围。 */
  commandType: string;
  scopeKind: CommandScopeKind;
  /** 正则捕获组；零表示使用新操作身份作为新任务身份。 */
  scopeGroup: number;
  /** 既有业务要求的操作身份前缀。 */
  prefix: string;
  /** 输入顶层字段白名单；审批响应由既有审批解析器继续校验。 */
  fields: readonly string[] | null;
}

/** 所有路径标识只接受单段稳定身份，禁止编码分隔符和路径穿越。 */
const resourceSegment = '([A-Za-z0-9_.:-]+)';
/** 会话操作的固定资源路径。 */
const conversationPath = `/api/projects/${resourceSegment}/conversations/${resourceSegment}`;
/** 分享页要求的最小移动写能力清单，没有通用执行入口。 */
const mutationRoutes: readonly MobileMutationRoute[] = [
  {
    method: 'POST',
    path: /^\/api\/tasks$/u,
    commandType: workManagementCommandTypes.taskCreate,
    scopeKind: 'task',
    scopeGroup: 0,
    prefix: 'task_',
    fields: ['projectId', 'title', 'description', 'note', 'taskType', 'priority', 'tags', 'defectCurrentState', 'defectExpectedOutcome', 'defectReproductionSteps', 'optimizationCurrentState', 'optimizationExpectedOutcome'],
  },
  {
    method: 'PATCH',
    path: new RegExp(`^/api/tasks/${resourceSegment}$`, 'u'),
    commandType: workManagementCommandTypes.taskUpdate,
    scopeKind: 'task',
    scopeGroup: 1,
    prefix: 'task_update_',
    fields: ['title', 'description', 'note', 'taskType', 'priority', 'tags', 'expectedUpdatedAt', 'defectCurrentState', 'defectExpectedOutcome', 'defectReproductionSteps', 'optimizationCurrentState', 'optimizationExpectedOutcome'],
  },
  {
    method: 'POST',
    path: new RegExp(`^/api/tasks/${resourceSegment}/conversations$`, 'u'),
    commandType: conversationStartCommandTypes.taskConversationCreate,
    scopeKind: 'task',
    scopeGroup: 1,
    prefix: 'task_conversation_',
    fields: ['model', 'effort', 'serviceTier', 'permissionMode', 'workMode', 'collaborationMode', 'workspace', 'supplementalInfo'],
  },
  {
    method: 'POST',
    path: new RegExp(`^/api/projects/${resourceSegment}/conversations$`, 'u'),
    commandType: conversationStartCommandTypes.projectConversationCreate,
    scopeKind: 'project',
    scopeGroup: 1,
    prefix: 'conversation_create_',
    fields: ['content', 'model', 'effort', 'permissionMode', 'collaborationMode', 'serviceTier'],
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/messages$`, 'u'),
    commandType: conversationDispatchCommandTypes.messageSubmit,
    scopeKind: 'product_conversation',
    scopeGroup: 2,
    prefix: 'conversation_message_',
    fields: ['content', 'model', 'effort', 'permissionMode', 'collaborationMode', 'serviceTier', 'contextCapacityTokens', 'questionAnswer'],
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/turns/${resourceSegment}/interrupt$`, 'u'),
    commandType: conversationDispatchCommandTypes.turnInterrupt,
    scopeKind: 'turn',
    scopeGroup: 3,
    prefix: 'conversation_interrupt_',
    fields: [],
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/queue/resume$`, 'u'),
    commandType: conversationDispatchCommandTypes.queueResume,
    scopeKind: 'product_conversation',
    scopeGroup: 2,
    prefix: 'conversation_queue_resume_',
    fields: [],
  },
  {
    method: 'PATCH',
    path: new RegExp(`^${conversationPath}/queue/${resourceSegment}$`, 'u'),
    commandType: conversationDispatchCommandTypes.queueUpdate,
    scopeKind: 'submission',
    scopeGroup: 3,
    prefix: 'conversation_queue_edit_',
    fields: ['content'],
  },
  {
    method: 'DELETE',
    path: new RegExp(`^${conversationPath}/queue/${resourceSegment}$`, 'u'),
    commandType: conversationDispatchCommandTypes.queueDelete,
    scopeKind: 'submission',
    scopeGroup: 3,
    prefix: 'conversation_queue_delete_',
    fields: [],
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/queue/${resourceSegment}/send-now$`, 'u'),
    commandType: conversationDispatchCommandTypes.queueSendNow,
    scopeKind: 'submission',
    scopeGroup: 3,
    prefix: 'conversation_queue_steer_',
    fields: ['expectedTurnId'],
  },
  {
    method: 'PATCH',
    path: new RegExp(`^${conversationPath}/next-turn-settings$`, 'u'),
    commandType: conversationCommandTypes.nextTurnSettingsUpdate,
    scopeKind: 'product_conversation',
    scopeGroup: 2,
    prefix: 'conversation_settings_',
    fields: ['model', 'effort', 'serviceTier', 'permissionMode', 'collaborationMode', 'contextCapacityTokens'],
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/requests/${resourceSegment}/respond$`, 'u'),
    commandType: conversationDispatchCommandTypes.serverRequestRespond,
    scopeKind: 'approval',
    scopeGroup: 3,
    prefix: 'conversation_respond_',
    fields: null,
  },
  {
    method: 'POST',
    path: new RegExp(`^${conversationPath}/plan-implementation-requests/${resourceSegment}/respond$`, 'u'),
    commandType: conversationDispatchCommandTypes.planImplementationRespond,
    scopeKind: 'approval',
    scopeGroup: 3,
    prefix: 'conversation_plan_',
    fields: ['action', 'feedback'],
  },
  {
    method: 'PUT',
    path: new RegExp(`^${conversationPath}/attention-acknowledgement$`, 'u'),
    commandType: conversationCommandTypes.attentionAcknowledge,
    scopeKind: 'product_conversation',
    scopeGroup: 2,
    prefix: 'conversation_attention_',
    fields: ['expectedRevision'],
  },
];

/** 移动端可访问的查询；没有 Provider 配置、终端、文件路径或凭据入口。 */
const queryRoutes = [
  /^\/api\/(projects|tasks)$/u,
  new RegExp(`^/api/tasks/(?!archived$)${resourceSegment}(/(events|conversation-choices))?$`, 'u'),
  new RegExp(`^/api/projects/${resourceSegment}/(conversation-choices|conversation-choice-groups|codex-conversation-capabilities|codex-task-push-capabilities)$`, 'u'),
  new RegExp(`^${conversationPath}/(choice|readable-snapshot|model-history|pending-requests|queue-state|events|content|tool-results)$`, 'u'),
  new RegExp(`^${conversationPath}/turns/${resourceSegment}/(process|model-history|change-set/summary)$`, 'u'),
  new RegExp(`^${conversationPath}/turns/${resourceSegment}/change-set/${resourceSegment}/files$`, 'u'),
];

/** 严格识别受支持的查询；预览本身仍由既有业务服务验证。 */
export function isMobileQuery(method: string, path: string): boolean {
  if (method === 'GET') return queryRoutes.some((pattern) => pattern.test(path));
  return method === 'POST' && new RegExp(`^${conversationPath}/transcript/placements$`, 'u').test(path);
}

/** 查询回执和提交命令使用相同身份，不允许一个设备猜测另一设备的操作。 */
export function mobileCommandId(deviceId: string, operationId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(operationId)) throw mobileError('操作身份无效。');
  return mobileCommandIdPrefix + digest(`${deviceId}:${operationId.toLowerCase()}`);
}

/** 将受限业务请求封装为现有命令；绝不接受手机提供的 actor 或完整信封。 */
export function mobileCommandRequest(deviceId: string, method: string, path: string, value: unknown): { command: CommandEnvelope; input: Record<string, unknown> } {
  const route = mutationRoutes.find((candidate) => candidate.method === method && candidate.path.test(path));
  if (!route) throw mobileError('手机端未开放此操作。', 403);
  const body = mobileRecord(value);
  if (Object.keys(body).some((key) => !['operationId', 'issuedAt', 'expectedRevision', 'input'].includes(key))) throw mobileError('操作包含不支持的字段。');
  const input = { ...mobileRecord(body.input) };
  if (route.fields && Object.keys(input).some((key) => !route.fields?.includes(key))) throw mobileError('业务输入包含不支持的字段。');
  const operationId = typeof body.operationId === 'string' ? body.operationId.toLowerCase() : '';
  const commandId = mobileCommandId(deviceId, operationId);
  const operationIdentity = `${route.prefix}${digest(`${deviceId}:${operationId}`).slice(0, 32)}`;
  if (route.commandType === conversationStartCommandTypes.projectConversationCreate) {
    Object.assign(input, {
      mode: 'create',
      attachments: [],
      clientUserMessageId: `mobile_message_${digest(`${deviceId}:${operationId}`)}`,
      permissionMode: input.permissionMode ?? 'read-only',
      collaborationMode: input.collaborationMode ?? 'default',
    });
  }
  if (route.commandType === conversationDispatchCommandTypes.messageSubmit) {
    Object.assign(input, { attachments: [], delivery: 'queue', clientUserMessageId: operationIdentity, idempotencyKey: commandId });
    if (input.questionAnswer !== undefined) {
      const answer = mobileRecord(input.questionAnswer);
      if (Object.keys(answer).some((key) => !['providerItemId', 'providerTurnId', 'answers', 'asNewMessage'].includes(key))) throw mobileError('问题回答包含不支持的字段。');
      if (answer.asNewMessage !== true) Object.assign(input, { delivery: 'steer_now', expectedTurnId: answer.providerTurnId });
    }
  }
  if (route.commandType === conversationStartCommandTypes.taskConversationCreate) {
    validateMobileTaskWorkspace(input.workspace);
    const workMode = input.workMode ?? input.collaborationMode ?? 'default';
    delete input.collaborationMode;
    Object.assign(input, {
      mode: 'create',
      source: 'task_push',
      clientUserMessageId: `mobile_message_${digest(`${deviceId}:${operationId}`)}`,
      permissionMode: input.permissionMode ?? 'read-only',
      workMode,
    });
  }
  if (route.commandType === conversationDispatchCommandTypes.queueSendNow && (typeof input.expectedTurnId !== 'string' || !input.expectedTurnId.trim())) throw mobileError('请刷新并确认要引导的当前轮次。');
  if (route.commandType === conversationDispatchCommandTypes.serverRequestRespond && input.answerAttachments !== undefined) throw mobileError('手机暂不支持回答附件，请在 Mac 添加。');
  const issuedAt = typeof body.issuedAt === 'string' ? body.issuedAt : '';
  if (!issuedAt || !Number.isFinite(Date.parse(issuedAt))) throw mobileError('操作时间无效。');
  const expectedRevision = body.expectedRevision ?? null;
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 0)) throw mobileError('修订号无效。');
  const match = route.path.exec(path)!;
  return {
    command: {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId,
      commandType: route.commandType,
      actor: { kind: 'remote_control', id: deviceId },
      scope: { kind: route.scopeKind, id: route.scopeGroup ? match[route.scopeGroup] : operationIdentity },
      expectedRevision: expectedRevision as number | null,
      idempotencyKey: commandId,
      issuedAt,
      payload: { operationIdentity, inputSha256: digest(canonicalCommandInputJson(input)) },
    },
    input,
  };
}

/** 任务环境参数白名单，禁止移动端传入任意路径绕过本机工作区边界。 */
export function validateMobileTaskWorkspace(value: unknown): void {
  if (value === undefined) return;
  const workspace = mobileRecord(value);
  if (workspace.mode === 'direct') {
    if (Object.keys(workspace).some((key) => !['mode', 'confirmConcurrentWrites'].includes(key))) throw mobileError('任务环境参数无效。');
    return;
  }
  if (workspace.mode === 'existing') {
    if (Object.keys(workspace).some((key) => !['mode', 'environmentId'].includes(key))) throw mobileError('任务环境参数无效。');
    return;
  }
  if (workspace.mode === 'create' || workspace.mode === 'local') {
    if (Object.keys(workspace).some((key) => !['mode', 'repositoryRevision', 'repositories'].includes(key)) || !Array.isArray(workspace.repositories)) throw mobileError('任务环境参数无效。');
    const repoKeys = workspace.mode === 'create' ? ['repositoryId', 'sourceRef', 'branchName', 'includeLocalChanges'] : ['repositoryId', 'branchName'];
    for (const entry of workspace.repositories) {
      const repo = mobileRecord(entry);
      if (Object.keys(repo).some((key) => !repoKeys.includes(key))) throw mobileError('任务环境仓库参数无效。');
    }
    return;
  }
  throw mobileError('任务环境参数无效。');
}

/** 移动投影使用当前宿主已有的轮次身份和任务设置。 */
export interface MobileProjectionOptions {
  /** 只读取待实施请求绑定的正式计划。 */
  planText?(conversationId: string, turnId: string, itemId: string): string | null;
  /** 为历史问题读取原 Provider 轮次身份。 */
  providerTurnId?(conversationId: string, turnId: string): string | null;
  /** 使用 Mac 当前的任务状态文案和终态规则。 */
  taskStatus?(projectId: string, status: string): { label: string; terminal: boolean };
  /** 把实时事件的 Provider 轮次映射到移动快照使用的本地轮次。 */
  localTurnId?(conversationId: string, threadId: string, providerTurnId: string): string | null;
}

/** 只返回移动界面需要的业务字段。 */
export function projectMobileResponse(path: string, value: unknown, options: MobileProjectionOptions): unknown {
  const projectFields = ['id', 'name', 'description', 'updatedAt'];
  const taskFields = [
    'id',
    'projectId',
    'title',
    'description',
    'note',
    'taskCode',
    'taskType',
    'priority',
    'status',
    'managementStatus',
    'tags',
    'createdAt',
    'updatedAt',
    'defectCurrentState',
    'defectExpectedOutcome',
    'defectReproductionSteps',
    'optimizationCurrentState',
    'optimizationExpectedOutcome',
  ];
  const projectTask = (value: unknown) => {
    const task = select(value, taskFields);
    const status = typeof task.projectId === 'string' && typeof task.managementStatus === 'string' ? options.taskStatus?.(task.projectId, task.managementStatus) : undefined;
    return status ? { ...task, managementStatusLabel: status.label, terminal: status.terminal } : task;
  };
  if (path === '/api/projects' && Array.isArray(value)) return value.map((row) => select(row, projectFields));
  if (path === '/api/tasks') return Array.isArray(value) ? value.map(projectTask) : projectTask(value);
  if (/^\/api\/tasks\/[^/]+$/u.test(path)) return projectTask(value);
  if (path.endsWith('/conversation-choice-groups')) {
    const body = mobileRecord(value);
    const choices = [body.projectChoices, ...Object.values(mobileRecord(body.taskChoicesByTaskId))]
      .flatMap((group) => {
        const items = mobileRecord(group).choices;
        return Array.isArray(items) ? items : [];
      })
      .filter((row) => mobileRecord(row).archived !== true)
      .map(projectConversationChoice);
    return { projectId: body.projectId, choices };
  }
  if (path.endsWith('/conversation-choices')) {
    const body = mobileRecord(value);
    return { ...select(body, ['projectId', 'taskId']), choices: Array.isArray(body.choices) ? body.choices.map(projectConversationChoice) : [] };
  }
  if (path.endsWith('/choice')) return projectConversationChoice(value);
  if (path.endsWith('/codex-conversation-capabilities')) return projectModelCapabilities(value);
  if (path.endsWith('/codex-task-push-capabilities')) {
    const body = mobileRecord(value);
    return {
      ...projectModelCapabilities(body),
      ...select(body, ['repositoryRevision', 'existingEnvironments']),
      repositories: Array.isArray(body.repositories) ? body.repositories.map((repo) => select(repo, ['id', 'branch', 'sourceRefs', 'suggestedBranchName', 'localTaskBranches'])) : [],
    };
  }
  if (path.endsWith('/readable-snapshot')) {
    const body = mobileRecord(value);
    const snapshot = { ...mobileRecord(body.snapshot) };
    delete snapshot.executionContext;
    return { ...body, snapshot, history: projectMobileHistory(path, body.history, options.providerTurnId) };
  }
  if (path.startsWith('/api/projects/') && path.endsWith('/events')) {
    const body = mobileRecord(value);
    const events = Array.isArray(body.events)
      ? body.events.map((event) => {
          const row = mobileRecord(event);
          const update = projectMobileConversationEvent(typeof row.type === 'string' ? row.type : '', mobileRecord(row.payload), options);
          if (!update) throw mobileError('会话增量缺少同步身份，请刷新快照。', 409);
          return update;
        })
      : [];
    return { ...select(body, ['conversationId', 'syncStreamGeneration', 'throughEventSeq', 'nextCursor', 'hasMore', 'requestedBeforeBaseline']), events };
  }
  if (path.endsWith('/pending-requests')) {
    const body = mobileRecord(value);
    const requests = Array.isArray(body.requests) ? body.requests.map(mobileRecord) : [];
    const conversationId = path.split('/')[5];
    return {
      conversationId,
      requests: requests.filter((request) => request.status === 'pending'),
      answeredRequests: requests.filter((request) => request.status === 'resolved' && request.type === 'userInput').map(projectAnsweredQuestion),
      planImplementationRequests: (Array.isArray(body.planImplementationRequests) ? body.planImplementationRequests : []).map((value) => {
        const request = mobileRecord(value);
        const text = typeof request.turnId === 'string' && typeof request.planItemId === 'string' ? options.planText?.(conversationId, request.turnId, request.planItemId) : null;
        return { ...request, planText: text ? redactConversationPreviewText(text).text : null };
      }),
    };
  }
  if (path.endsWith('/queue-state') || /\/queue\/[A-Za-z0-9_.:-]+$/u.test(path)) return projectMobileQueue(value);
  if (path.endsWith('/messages') || path.endsWith('/send-now') || /\/plan-implementation-requests\/[^/]+\/respond$/u.test(path)) {
    const body = mobileRecord(value);
    return body.queue ? { ...body, queue: projectMobileQueue(body.queue) } : body;
  }
  if (path.endsWith('/model-history')) return projectMobileHistory(path, value, options.providerTurnId);
  return value;
}

/** 已答记录只回放原题允许显示的文字与附件名，不传送原始响应和附件地址。 */
function projectAnsweredQuestion(request: Record<string, unknown>) {
  const result = parseCanonicalRequestUserInputQuestions(request.payload);
  const response = optionalMobileRecord(request.response);
  const containsSecret = request.containsSecret === true;
  const answers = optionalMobileRecord(containsSecret ? response.publicAnswers : response.answers);
  const attachments = containsSecret ? {} : optionalMobileRecord(response.answerAttachments);
  return {
    ...select(request, ['id', 'turnId', 'transcript', 'resolvedAt']),
    externalResolution: response.type === 'external_resolution',
    questions: result.ok
      ? result.questions.map((question) => {
          const answer = containsSecret ? answers[question.id] : optionalMobileRecord(answers[question.id]).answers;
          const files = attachments[question.id];
          return {
            id: question.id,
            question: redactConversationPreviewText(question.question).text,
            isSecret: question.isSecret,
            answers: !question.isSecret && Array.isArray(answer) ? answer.filter((value): value is string => typeof value === 'string').map((value) => redactConversationPreviewText(value).text) : [],
            attachmentNames:
              !question.isSecret && Array.isArray(files)
                ? files.flatMap((file) => {
                    const name = optionalMobileRecord(file).name;
                    return typeof name === 'string' ? [redactConversationPreviewText(name).text] : [];
                  })
                : [],
          };
        })
      : [],
  };
}

/** 实时推送和 HTTP 补页共用同一投影，隐藏字段仍占用原有序号。 */
export function projectMobileConversationEvent(type: string, payload: Record<string, unknown>, options: MobileProjectionOptions) {
  const { projectId, conversationId, syncStreamGeneration, sequence } = payload;
  if (typeof projectId !== 'string' || typeof conversationId !== 'string' || typeof syncStreamGeneration !== 'string' || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) return null;
  const identity = { projectId, conversationId, syncStreamGeneration, sequence };
  if (['conversation.item.started', 'conversation.item.delta', 'conversation.item.completed'].includes(type)) {
    const { itemId, itemType, threadId, turnId } = payload;
    if (
      typeof itemId === 'string' &&
      typeof turnId === 'string' &&
      typeof itemType === 'string' &&
      ['userMessage', 'agentMessage', 'assistantMessage', 'assistant', 'message', 'commentary', 'reasoning', 'analysis', 'plan'].includes(itemType)
    ) {
      const placement = optionalMobileRecord(optionalMobileRecord(payload.transcript).placement);
      const localTurnId = typeof placement.turnId === 'string' ? placement.turnId : (options.localTurnId?.(conversationId, typeof threadId === 'string' ? threadId : '', turnId) ?? turnId);
      const itemPayload = optionalMobileRecord(payload.itemPayload);
      const source = optionalMobileRecord(itemPayload.reasoningTextSource);
      const rawPhase = typeof itemPayload.phase === 'string' ? itemPayload.phase : typeof payload.phase === 'string' ? payload.phase : 'prework';
      const phase = rawPhase === 'final' || rawPhase === 'finalAnswer' ? 'final_answer' : rawPhase;
      const messageKind = classifyAssistantMessage({ ...itemPayload, phase }, phase);
      const metadata = {
        ...select(itemPayload, ['delivery', 'reasoningPresentation', 'operationHandoff']),
        messageKind,
        ...(typeof itemPayload.liveTail === 'string' ? { liveTail: redactConversationPreviewText(itemPayload.liveTail).text } : {}),
        ...(typeof source.handle === 'string' ? { reasoningTextSource: select(source, ['handle', 'totalCharacters', 'readCharacters']) } : {}),
      };
      const text = typeof payload.textContent === 'string' ? redactConversationPreviewText(payload.textContent).text : '';
      return {
        ...identity,
        type,
        // 作答需要原始选项和已答状态，完成后从权威快照读取。
        ...(type === 'conversation.item.completed' && messageKind === 'question' ? { refreshSnapshot: true } : {}),
        item: {
          id: itemId,
          providerItemId: itemId,
          turnId: localTurnId,
          providerTurnId: turnId,
          itemType,
          text: { preview: text },
          metadata,
          phase,
          status: payload.status ?? (type === 'conversation.item.completed' ? 'completed' : 'in_progress'),
          transcript: { placement: select(placement, ['entryId', 'order', 'orderEpoch', 'placementRevision']) },
        },
      };
    }
  }
  if (type === 'conversation.turn.started' || type === 'conversation.turn.completed' || type === 'conversation.turn.retrying') {
    const { turnId, threadId } = payload;
    return {
      ...identity,
      type,
      ...(typeof turnId === 'string'
        ? {
            turn: {
              id: options.localTurnId?.(conversationId, typeof threadId === 'string' ? threadId : '', turnId) ?? turnId,
              providerTurnId: turnId,
              ...select(payload, ['status', 'startedAt', 'completedAt', 'submissionId', 'routeSwitch']),
            },
          }
        : {}),
    };
  }
  if (/^conversation\.(?:request\.|queue\.|plan_implementation_request\.|submission\.)/u.test(type)) return { ...identity, type: 'conversation.interactions.changed' };
  if (
    [
      'conversation.turn.plan.updated',
      'conversation.turn.change_set.changed',
      'conversation.transcript.placement.changed',
      'conversation.thread.changed',
      'conversation.thread.archived',
      'conversation.title.changed',
      'conversation.native.error',
      'conversation.settings.changed',
      'conversation.next_turn_settings.changed',
      'conversation.collaboration_mode.changed',
    ].includes(type)
  )
    return { ...identity, type: 'conversation.snapshot.changed' };
  return { ...identity, type: 'conversation.sequence' };
}

/** Provider 元数据只有对象形态可以参与移动投影。 */
function optionalMobileRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 手机和桌面共用供应商顺序和模型名称排序。 */
function projectModelCapabilities(value: unknown) {
  const body = mobileRecord(value);
  const models = Array.isArray(body.models) ? (body.models as ConversationCapabilityModel[]).slice().sort((left, right) => compareModelNames(left.sourceName, right.sourceName) || compareModelOptions(left, right)) : [];
  return { ...select(body, ['preferredModel', 'availabilityReason']), models };
}

/** 真实队首由原队列顺序决定，答题和系统操作留在原有卡片。 */
function projectMobileQueue(value: unknown): Record<string, unknown> {
  const queue = mobileRecord(value);
  const submissions = Array.isArray(queue.submissions)
    ? queue.submissions.flatMap((value, index) => {
        const row = mobileRecord(value);
        if (row.questionAnswer || row.internalOperation === true || row.controlAction) return [];
        return [
          {
            ...select(row, ['id', 'content', 'status', 'position', 'pausedReason']),
            head: index === 0,
            attachmentCount: Array.isArray(row.attachments) ? row.attachments.length : 0,
            error: row.error ? select(row.error, ['code', 'message', 'recoveryRequired']) : null,
          },
        ];
      })
    : [];
  return { ...select(queue, ['conversationId', 'state', 'waitReason', 'throughEventSeq', 'contextCompaction']), submissions };
}

/** 会话目录只返回原生列表和继续会话需要的字段。 */
function projectConversationChoice(value: unknown): Record<string, unknown> {
  const row = mobileRecord(value);
  const model = row.model ? mobileRecord(row.model) : {};
  const modelId = typeof model.id === 'string' ? model.id : null;
  const modelSelection = modelId && typeof model.sourceId === 'string' && model.sourceId !== 'codex' ? modelRef(model.sourceId, modelId) : modelId;
  return {
    ...select(row, [
      'id',
      'projectId',
      'taskId',
      'title',
      'status',
      'providerState',
      'permissionMode',
      'collaborationMode',
      'hasUnreadAttention',
      'hasPendingAsyncQuestion',
      'attentionRevision',
      'pendingRequestKind',
      'updatedAt',
      'activityAt',
      'archived',
      'readOnly',
      'resumable',
    ]),
    modelSelection,
  };
}

/** 为历史问题补充同会话的原始轮次身份，旧问题不受近期轮次数量限制。 */
function projectMobileHistory(path: string, value: unknown, providerTurnId?: (conversationId: string, turnId: string) => string | null): unknown {
  const page = mobileRecord(value);
  const conversationId = path.split('/')[5];
  return {
    ...page,
    items: Array.isArray(page.items)
      ? page.items.map((value) => {
          const row = mobileRecord(value);
          return providerTurnId && typeof row.turnId === 'string' ? { ...row, providerTurnId: providerTurnId(conversationId, row.turnId) } : row;
        })
      : [],
  };
}

/** 只选择明确允许的展示字段。 */
function select(value: unknown, fields: string[]): Record<string, unknown> {
  const record = mobileRecord(value);
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));
}

/** 校验外部输入是普通 JSON 对象。 */
export function mobileRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw mobileError('请求必须是 JSON 对象。');
  return value as Record<string, unknown>;
}

/** 统一有界的移动接口错误。 */
export function mobileError(message: string, statusCode = 400): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

/** 复用标准 SHA-256 计算输入和身份摘要。 */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
