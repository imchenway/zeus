import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { mobileCommandIdPrefix } from '@zeus/shared';
import type { NativeConversationAttachmentInput } from './codexNativeConversationContracts.js';
import { ConversationDispatchCommandApplication, conversationDispatchCommandHttpError, conversationDispatchCommandTypes, type ConversationDispatchMutationRequest } from './conversationDispatchCommandApplication.js';

type EmptyInput = Record<string, never>;
/** 桌面端用点击时的轮次限定引导目标。 */
type QueueSendNowInput = { expectedTurnId?: unknown };
/** 恢复意图参与请求摘要与幂等身份，缺省和未知值均拒绝。 */
type RecoverInput = { intent?: unknown };
type ConversationParams = { projectId: string; conversationId: string };
type SubmissionParams = ConversationParams & { submissionId: string };
type TurnParams = ConversationParams & { turnId: string };
type RequestParams = ConversationParams & { requestId: string };

interface ChangeSetInput {
  changeSetId?: unknown;
  expectedState?: unknown;
}

interface QueueUpdateInput {
  content?: unknown;
  /** 明确传空数组表示删除全部附件，省略字段保留原附件。 */
  attachments?: unknown;
}

interface QueueRerouteInput {
  model?: unknown;
  effort?: unknown;
  serviceTier?: unknown;
  permissionMode?: unknown;
  collaborationMode?: unknown;
}

interface QueueReorderInput {
  orderedSubmissionIds?: unknown;
}

interface PlanImplementationInput {
  action?: unknown;
  feedback?: unknown;
  /** 在业务入口复验附件授权，不信任客户端文件路径。 */
  attachments?: unknown;
}

interface RouteResponse<T = unknown> {
  statusCode: number;
  body: T;
}

export interface ConversationDispatchCommandRouteOperations {
  /** 命令完成并发布事件后读取队列；回执不重复发送过期快照。 */
  readQueueState(params: ConversationParams): unknown;
  changeSet(input: { params: TurnParams; action: 'undo' | 'reapply'; changeSetId: string; expectedState: 'applied' | 'undone'; operationIdentity: string }): Promise<unknown>;
  message(input: {
    params: ConversationParams;
    body: Record<string, unknown>;
    inheritNextTurnSettings?: boolean;
    operationIdentity: string;
    providerWriteLifecycle: { markPrepared(resourceId: string): Promise<void>; markRpcStarted(resourceId: string): void };
  }): Promise<RouteResponse>;
  queueUpdate(input: { params: SubmissionParams; content: string; attachments?: unknown }): unknown;
  queueRetry(input: { params: SubmissionParams }): unknown;
  prepareQueueReroute(input: { params: SubmissionParams; settings: QueueRerouteInput }): Promise<unknown>;
  queueReroute(input: { params: SubmissionParams; prepared: unknown }): unknown;
  queueDelete(input: { params: SubmissionParams; returnToDraft?: boolean }): unknown;
  /** 队首校验不代表外部写入，实际引导调用通过生命周期标记写出。 */
  queueSendNow(input: {
    params: SubmissionParams;
    /** 指定 Provider 轮次时，服务端仅允许引导到该轮次。 */
    expectedTurnId?: string;
    operationIdentity: string;
    providerWriteLifecycle: { markPrepared(resourceId: string): Promise<void>; markRpcStarted(resourceId: string): void };
  }): Promise<unknown>;
  turnInterrupt(input: { params: TurnParams; operationIdentity: string }): Promise<unknown>;
  serverRequestRespond(input: { params: RequestParams; response: Record<string, unknown>; operationIdentity: string }): Promise<unknown>;
  /** 附件错误在占用外部操作身份前拒绝，允许用户修正附件后重新提交。 */
  preparePlanImplementationAttachments(input: { params: RequestParams; attachments: unknown }): NativeConversationAttachmentInput[];
  planImplementationRespond(input: { params: RequestParams; action: 'implement' | 'refine' | 'dismiss'; feedback?: string; attachments?: NativeConversationAttachmentInput[]; operationIdentity: string }): Promise<unknown>;
  requestSnooze(input: { params: RequestParams }): unknown;
  queueResume(input: { params: ConversationParams; operationIdentity: string }): Promise<unknown>;
  queueRecover(input: { params: ConversationParams; operationIdentity: string; intent: 'check' | 'continue' }): Promise<unknown>;
  queueReorder(input: { params: ConversationParams; orderedSubmissionIds: string[] }): unknown;
  afterMessageAccepted(input: { params: ConversationParams; message: Record<string, unknown>; result: RouteResponse; replayed: boolean }): void;
  afterCoreAccepted(input: { kind: 'queue_update' | 'queue_retry' | 'queue_reroute' | 'queue_delete' | 'request_snooze' | 'queue_reorder'; params: ConversationParams; result: unknown }): void;
}

/** 只注册消息、change-set、交互请求与 Queue mutation，读取接口继续由组合根持有。 */
export function registerConversationDispatchCommandRoutes(options: {
  server: FastifyInstance;
  application: ConversationDispatchCommandApplication;
  operations: ConversationDispatchCommandRouteOperations;
  sendNativeError(reply: FastifyReply, error: unknown): unknown;
  sendChangeSetError(reply: FastifyReply, error: unknown): unknown;
}): void {
  const { server, application, operations } = options;

  for (const action of ['undo', 'reapply'] as const) {
    server.post(`/api/projects/:projectId/conversations/:conversationId/turns/:turnId/change-set/${action}`, async (request: FastifyRequest<{ Params: TurnParams; Body: ConversationDispatchMutationRequest<ChangeSetInput> }>, reply) => {
      try {
        const parsed = application.parse<ChangeSetInput>({
          value: request.body,
          commandType: action === 'undo' ? conversationDispatchCommandTypes.changeSetUndo : conversationDispatchCommandTypes.changeSetReapply,
          scopeKind: 'turn',
          scopeId: request.params.turnId,
        });
        assertExactInputKeys(parsed.input, ['changeSetId', 'expectedState'], parsed.command.commandType);
        const changeSetId = requiredString(parsed.input.changeSetId, 'changeSetId');
        if (parsed.input.expectedState !== 'applied' && parsed.input.expectedState !== 'undone') throw routeError('ZEUS_TURN_CHANGE_SET_REQUEST_INVALID', 'expectedState must be applied or undone.', 400);
        const executed = await application.executeExternal({
          parsed,
          destinationId: 'conversation-turn-change-set-files',
          resourceId: changeSetId,
          externalOperationId: `turn-change-set:${changeSetId}:${action}:${parsed.operationIdentity}`,
          invoke: () => operations.changeSet({ params: request.params, action, changeSetId, expectedState: parsed.input.expectedState as 'applied' | 'undone', operationIdentity: parsed.operationIdentity }),
          isExplicitRejection: isExplicitRouteRejection,
        });
        return executed.result;
      } catch (error) {
        const mapped = conversationDispatchCommandHttpError(error);
        if (mapped) return reply.code(mapped.statusCode).send(mapped.payload);
        return options.sendChangeSetError(reply, error);
      }
    });
  }

  server.post('/api/projects/:projectId/conversations/:conversationId/messages', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<Record<string, unknown>> }>, reply) => {
    try {
      const parsed = parseConversationCommand(request, conversationDispatchCommandTypes.messageSubmit);
      const idempotencyKey = requiredString(parsed.input.idempotencyKey, 'idempotencyKey');
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-message-dispatch',
        resourceId: request.params.conversationId,
        externalOperationId: `conversation-message:${request.params.conversationId}:${idempotencyKey}`,
        manualExternalWriteStart: true,
        invoke: (markExternalWriteStarted) =>
          operations.message({
            params: request.params,
            body: parsed.input,
            inheritNextTurnSettings: parsed.command.actor.kind === 'remote_control' && parsed.command.commandId.startsWith(mobileCommandIdPrefix),
            operationIdentity: parsed.operationIdentity,
            providerWriteLifecycle: {
              markPrepared: async () => undefined,
              markRpcStarted: () => markExternalWriteStarted(),
            },
          }),
        isExplicitRejection: isExplicitRouteRejection,
      });
      operations.afterMessageAccepted({ params: request.params, message: parsed.input, result: executed.result, replayed: executed.replayed });
      return reply.code(executed.result.statusCode).send({ ...(executed.result.body as object), queue: operations.readQueueState(request.params) });
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.patch('/api/projects/:projectId/conversations/:conversationId/queue/:submissionId', async (request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<QueueUpdateInput> }>, reply) => {
    try {
      const parsed = parseSubmissionCommand(request, conversationDispatchCommandTypes.queueUpdate);
      assertOnlyInputKeys(parsed.input, ['content', 'attachments'], parsed.command.commandType);
      if (typeof parsed.input.content !== 'string') throw routeError('ZEUS_INVALID_CONVERSATION_MESSAGE', 'Queued message content must be a string.', 400);
      /** 空正文是否有效由业务层结合原附件、替换附件和结构化内容判断。 */
      const content = parsed.input.content.trim();
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-queue-application',
        resourceId: request.params.submissionId,
        mutateBusinessState: () => operations.queueUpdate({ params: request.params, content, attachments: parsed.input.attachments }),
      });
      afterCore(executed.replayed, 'queue_update', request.params, executed.result);
      return operations.readQueueState(request.params);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/:submissionId/retry', async (request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = parseSubmissionCommand(request, conversationDispatchCommandTypes.queueRetry);
      assertExactInputKeys(parsed.input, [], parsed.command.commandType);
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-queue-application',
        resourceId: request.params.submissionId,
        mutateBusinessState: () => operations.queueRetry({ params: request.params }),
      });
      afterCore(executed.replayed, 'queue_retry', request.params, executed.result);
      return reply.code(202).send(operations.readQueueState(request.params));
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/:submissionId/reroute', async (request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<QueueRerouteInput> }>, reply) => {
    try {
      const parsed = parseSubmissionCommand(request, conversationDispatchCommandTypes.queueReroute);
      assertOnlyInputKeys(parsed.input, ['collaborationMode', 'effort', 'model', 'permissionMode', 'serviceTier'], parsed.command.commandType);
      const prepared = await operations.prepareQueueReroute({ params: request.params, settings: parsed.input });
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-queue-application',
        resourceId: request.params.submissionId,
        mutateBusinessState: () => operations.queueReroute({ params: request.params, prepared }),
      });
      afterCore(executed.replayed, 'queue_reroute', request.params, executed.result);
      return reply.code(202).send(operations.readQueueState(request.params));
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.delete('/api/projects/:projectId/conversations/:conversationId/queue/:submissionId', async (request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<{ returnToDraft?: true }> }>, reply) => {
    try {
      const parsed = parseSubmissionCommand(request, conversationDispatchCommandTypes.queueDelete);
      assertExactInputKeys(parsed.input, parsed.input.returnToDraft === true ? ['returnToDraft'] : [], parsed.command.commandType);
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-queue-application',
        resourceId: request.params.submissionId,
        mutateBusinessState: () => operations.queueDelete({ params: request.params, returnToDraft: parsed.input.returnToDraft }),
      });
      afterCore(executed.replayed, 'queue_delete', request.params, executed.result);
      return operations.readQueueState(request.params);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/:submissionId/send-now', async (request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<QueueSendNowInput> }>, reply) => {
    try {
      const parsed = parseSubmissionCommand(request, conversationDispatchCommandTypes.queueSendNow);
      assertOnlyInputKeys(parsed.input, ['expectedTurnId'], parsed.command.commandType);
      /** 引导绑定同一轮次，省略时沿用命令对当前活动轮次的语义。 */
      const expectedTurnId = parsed.input.expectedTurnId === undefined ? undefined : requiredString(parsed.input.expectedTurnId, 'expectedTurnId');
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-turn-steer',
        resourceId: request.params.submissionId,
        // 外层绑定本次用户动作；本地拒绝不能锁死未来操作，实际引导仍按提交编号去重。
        externalOperationId: `provider-turn-steer:${request.params.submissionId}:${parsed.operationIdentity}`,
        manualExternalWriteStart: true,
        invoke: (markExternalWriteStarted) =>
          operations.queueSendNow({
            params: request.params,
            expectedTurnId,
            operationIdentity: parsed.operationIdentity,
            providerWriteLifecycle: {
              markPrepared: async () => undefined,
              markRpcStarted: () => markExternalWriteStarted(),
            },
          }),
        isExplicitRejection: isExplicitRouteRejection,
      });
      return reply.code(202).send({ ...(executed.result as object), queue: operations.readQueueState(request.params) });
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/turns/:turnId/interrupt', async (request: FastifyRequest<{ Params: TurnParams; Body: ConversationDispatchMutationRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = parseTurnCommand(request, conversationDispatchCommandTypes.turnInterrupt);
      assertExactInputKeys(parsed.input, [], parsed.command.commandType);
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-turn-interrupt',
        resourceId: request.params.turnId,
        externalOperationId: `provider-turn-interrupt:${request.params.turnId}`,
        invoke: () => operations.turnInterrupt({ params: request.params, operationIdentity: parsed.operationIdentity }),
        isExplicitRejection: isExplicitRouteRejection,
      });
      return reply.code(202).send(executed.result);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/requests/:requestId/respond', async (request: FastifyRequest<{ Params: RequestParams; Body: ConversationDispatchMutationRequest<Record<string, unknown>> }>, reply) => {
    try {
      const parsed = parseRequestCommand(request, conversationDispatchCommandTypes.serverRequestRespond);
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-server-request',
        resourceId: request.params.requestId,
        externalOperationId: `provider-server-request:${request.params.requestId}`,
        invoke: () => operations.serverRequestRespond({ params: request.params, response: parsed.input, operationIdentity: parsed.operationIdentity }),
        isExplicitRejection: isExplicitRouteRejection,
      });
      return reply.code(202).send(executed.result);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post(
    '/api/projects/:projectId/conversations/:conversationId/plan-implementation-requests/:requestId/respond',
    async (request: FastifyRequest<{ Params: RequestParams; Body: ConversationDispatchMutationRequest<PlanImplementationInput> }>, reply) => {
      try {
        const parsed = parseRequestCommand(request, conversationDispatchCommandTypes.planImplementationRespond);
        assertOnlyInputKeys(parsed.input, ['action', 'feedback', 'attachments'], parsed.command.commandType);
        const action = parsed.input.action;
        if (action !== 'implement' && action !== 'refine' && action !== 'dismiss') throw routeError('ZEUS_INVALID_PLAN_IMPLEMENTATION_RESPONSE', 'action must be implement, refine, or dismiss.', 400);
        if (parsed.input.feedback !== undefined && typeof parsed.input.feedback !== 'string') throw routeError('ZEUS_INVALID_PLAN_IMPLEMENTATION_RESPONSE', 'feedback must be a string.', 400);
        // 附件仅归属修改意见，确认和跳过不能静默丢弃已提供的资源。
        if (parsed.input.attachments !== undefined && (action !== 'refine' || !Array.isArray(parsed.input.attachments) || parsed.input.attachments.length > 100))
          throw routeError('ZEUS_INVALID_PLAN_IMPLEMENTATION_RESPONSE', 'Only refinement accepts attachments, as an array with no more than 100 entries.', 400);
        if (action === 'refine' && !parsed.input.feedback?.trim() && !(Array.isArray(parsed.input.attachments) && parsed.input.attachments.length))
          throw routeError('ZEUS_PLAN_REFINEMENT_REQUIRED', 'Plan refinement feedback or attachments are required.', 400);
        /** 先完成资源授权校验，再创建可能交付给模型的操作。 */
        const attachments = parsed.input.attachments === undefined ? [] : operations.preparePlanImplementationAttachments({ params: request.params, attachments: parsed.input.attachments });
        const executed = await application.executeExternal({
          parsed,
          destinationId: 'conversation-plan-implementation',
          resourceId: request.params.requestId,
          externalOperationId: `plan-implementation-response:${request.params.requestId}`,
          invoke: () =>
            operations.planImplementationRespond({
              params: request.params,
              action,
              ...(typeof parsed.input.feedback === 'string' ? { feedback: parsed.input.feedback } : {}),
              ...(attachments.length ? { attachments } : {}),
              operationIdentity: parsed.operationIdentity,
            }),
          isExplicitRejection: isExplicitRouteRejection,
        });
        return reply.code(202).send({ ...(executed.result as object), queue: operations.readQueueState(request.params) });
      } catch (error) {
        return sendRouteError(reply, error);
      }
    },
  );

  server.post('/api/projects/:projectId/conversations/:conversationId/requests/:requestId/snooze', async (request: FastifyRequest<{ Params: RequestParams; Body: ConversationDispatchMutationRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = parseRequestCommand(request, conversationDispatchCommandTypes.requestSnooze);
      assertExactInputKeys(parsed.input, [], parsed.command.commandType);
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-request-application',
        resourceId: request.params.requestId,
        mutateBusinessState: () => operations.requestSnooze({ params: request.params }),
      });
      afterCore(executed.replayed, 'request_snooze', request.params, executed.result);
      return executed.result;
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/resume', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<EmptyInput> }>, reply) => {
    return executeConversationExternal(request, reply, conversationDispatchCommandTypes.queueResume, 'conversation-queue-resume', `queue-resume:${request.params.conversationId}`, (operationIdentity) =>
      operations.queueResume({ params: request.params, operationIdentity }),
    );
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/recover', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<RecoverInput> }>, reply) => {
    try {
      /** 校验后的意图与命令身份绑定，检查回执不能被复用为继续执行。 */
      const parsed = parseConversationCommand(request, conversationDispatchCommandTypes.queueRecover);
      assertExactInputKeys(parsed.input, ['intent'], parsed.command.commandType);
      if (parsed.input.intent !== 'check' && parsed.input.intent !== 'continue') throw routeError('ZEUS_CONVERSATION_DISPATCH_COMMAND_INVALID', 'intent must be check or continue.', 400);
      /** 只读检查不记录外部写入开始，失败可安全再次检查。 */
      const intent = parsed.input.intent;
      await application.executeExternal({
        parsed,
        destinationId: 'conversation-queue-recover',
        resourceId: request.params.conversationId,
        externalOperationId: `queue-recover:${request.params.conversationId}:${intent}:${parsed.operationIdentity}`,
        manualExternalWriteStart: intent === 'check',
        invoke: () => operations.queueRecover({ params: request.params, operationIdentity: parsed.operationIdentity, intent }),
        isExplicitRejection: isExplicitRouteRejection,
      });
      return reply.code(202).send(operations.readQueueState(request.params));
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/queue/reorder', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<QueueReorderInput> }>, reply) => {
    try {
      const parsed = parseConversationCommand(request, conversationDispatchCommandTypes.queueReorder);
      assertExactInputKeys(parsed.input, ['orderedSubmissionIds'], parsed.command.commandType);
      if (!Array.isArray(parsed.input.orderedSubmissionIds) || parsed.input.orderedSubmissionIds.some((id) => typeof id !== 'string')) {
        throw routeError('ZEUS_INVALID_NATIVE_QUEUE_REORDER', 'orderedSubmissionIds must be an array of submission ids.', 400);
      }
      const orderedSubmissionIds = [...parsed.input.orderedSubmissionIds] as string[];
      const executed = application.executeCore({
        parsed,
        destinationId: 'conversation-queue-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => operations.queueReorder({ params: request.params, orderedSubmissionIds }),
      });
      afterCore(executed.replayed, 'queue_reorder', request.params, executed.result);
      return operations.readQueueState(request.params);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  function parseConversationCommand<TInput extends object>(
    request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<TInput> }>,
    commandType: Parameters<ConversationDispatchCommandApplication['parse']>[0]['commandType'],
  ) {
    return application.parse<TInput>({ value: request.body, commandType, scopeKind: 'product_conversation', scopeId: request.params.conversationId });
  }

  function parseSubmissionCommand<TInput extends object>(
    request: FastifyRequest<{ Params: SubmissionParams; Body: ConversationDispatchMutationRequest<TInput> }>,
    commandType: Parameters<ConversationDispatchCommandApplication['parse']>[0]['commandType'],
  ) {
    return application.parse<TInput>({ value: request.body, commandType, scopeKind: 'submission', scopeId: request.params.submissionId });
  }

  function parseTurnCommand<TInput extends object>(
    request: FastifyRequest<{ Params: TurnParams; Body: ConversationDispatchMutationRequest<TInput> }>,
    commandType: Parameters<ConversationDispatchCommandApplication['parse']>[0]['commandType'],
  ) {
    return application.parse<TInput>({ value: request.body, commandType, scopeKind: 'turn', scopeId: request.params.turnId });
  }

  function parseRequestCommand<TInput extends object>(
    request: FastifyRequest<{ Params: RequestParams; Body: ConversationDispatchMutationRequest<TInput> }>,
    commandType: Parameters<ConversationDispatchCommandApplication['parse']>[0]['commandType'],
  ) {
    return application.parse<TInput>({ value: request.body, commandType, scopeKind: 'approval', scopeId: request.params.requestId });
  }

  async function executeConversationExternal(
    request: FastifyRequest<{ Params: ConversationParams; Body: ConversationDispatchMutationRequest<EmptyInput> }>,
    reply: FastifyReply,
    commandType: Parameters<ConversationDispatchCommandApplication['parse']>[0]['commandType'],
    destinationId: string,
    externalOperationId: string,
    invoke: (operationIdentity: string) => Promise<unknown>,
  ) {
    try {
      const parsed = parseConversationCommand(request, commandType);
      assertExactInputKeys(parsed.input, [], parsed.command.commandType);
      await application.executeExternal({
        parsed,
        destinationId,
        resourceId: request.params.conversationId,
        externalOperationId: `${externalOperationId}:${parsed.operationIdentity}`,
        invoke: () => invoke(parsed.operationIdentity),
        isExplicitRejection: isExplicitRouteRejection,
      });
      return reply.code(202).send(operations.readQueueState(request.params));
    } catch (error) {
      return sendRouteError(reply, error);
    }
  }

  function afterCore(replayed: boolean, kind: Parameters<ConversationDispatchCommandRouteOperations['afterCoreAccepted']>[0]['kind'], params: ConversationParams, result: unknown): void {
    if (!replayed) operations.afterCoreAccepted({ kind, params, result });
  }

  function sendRouteError(reply: FastifyReply, error: unknown): unknown {
    const commandError = conversationDispatchCommandHttpError(error);
    if (commandError) return reply.code(commandError.statusCode).send(commandError.payload);
    if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' && typeof (error as { statusCode?: unknown }).statusCode === 'number') {
      return reply.code((error as { statusCode: number }).statusCode).send({ error: (error as { code: string }).code, message: error instanceof Error ? error.message : String(error) });
    }
    return options.sendNativeError(reply, error);
  }
}

function assertExactInputKeys(value: object, expected: readonly string[], commandType: string): void {
  const actual = Object.keys(value).sort();
  const normalized = [...expected].sort();
  if (actual.length === normalized.length && actual.every((key, index) => key === normalized[index])) return;
  throw routeError('ZEUS_CONVERSATION_DISPATCH_COMMAND_INVALID', `${commandType} input must contain exactly: ${normalized.join(', ')}.`, 400);
}

function assertOnlyInputKeys(value: object, allowed: readonly string[], commandType: string): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length === 0) return;
  throw routeError('ZEUS_CONVERSATION_DISPATCH_COMMAND_INVALID', `${commandType} input contains unsupported fields: ${unexpected.join(', ')}.`, 400);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw routeError('ZEUS_CONVERSATION_DISPATCH_COMMAND_INVALID', `${field} must be a non-empty string.`, 400);
  return value;
}

function routeError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

/** 原题回答只在写入前结束或 Provider 明确拒绝后取消，外层回执不能把已知未送达改为结果未知。 */
function isExplicitRouteRejection(error: unknown): boolean {
  return (
    Boolean(error) &&
    typeof error === 'object' &&
    ((error as { code?: unknown }).code === 'ZEUS_ASYNC_QUESTION_TURN_ENDED' ||
      (typeof (error as { statusCode?: unknown }).statusCode === 'number' && (error as { statusCode: number }).statusCode >= 400 && (error as { statusCode: number }).statusCode < 500))
  );
}
