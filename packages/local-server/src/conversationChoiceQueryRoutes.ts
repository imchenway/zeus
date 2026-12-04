import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ConversationChoiceQueryApplication } from './conversationChoiceQueryApplication.js';

/** HTTP 只校验资源存在性并映射 404；选择、排序与运行态投影均由 Application 拥有。 */
export function registerConversationChoiceQueryRoutes(options: { server: FastifyInstance; application: ConversationChoiceQueryApplication }): void {
  /** 页游标绑定项目、查询和视图；会话详情还校验当前项目归属。 */
  type SearchQuery = { query?: string; view?: string; conversationId?: string; cursor?: string };
  options.server.get('/api/projects/:projectId/conversation-content-search', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: SearchQuery }>, reply) => {
    const project = options.application.project(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    const { query, view, conversationId, cursor } = request.query;
    if (typeof query !== 'string' || !query.trim() || query.length > 256) return reply.code(400).send({ error: 'ZEUS_SEARCH_QUERY_INVALID', message: '搜索内容须为 1 至 256 个字符。' });
    if (
      (view !== undefined && view !== 'groups' && view !== 'messages') ||
      (view === 'messages' ? typeof conversationId !== 'string' || !conversationId : conversationId !== undefined) ||
      (cursor !== undefined && (!view || typeof cursor !== 'string'))
    ) {
      return reply.code(400).send({ error: 'ZEUS_SEARCH_QUERY_INVALID', message: '搜索范围或分页参数无效。' });
    }
    const controller = new AbortController();
    const disconnected = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once('close', disconnected);
    try {
      if (!view) return await options.application.search.ids(project.id, query, controller.signal);
      return await options.application.search.page({ projectId: project.id, query, view, conversationId }, cursor, controller.signal);
    } finally {
      reply.raw.off('close', disconnected);
    }
  });

  options.server.delete('/api/projects/:projectId/conversation-content-search', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: { cursor?: string } }>, reply) => {
    if (typeof request.query.cursor !== 'string') return reply.code(400).send({ error: 'ZEUS_SEARCH_QUERY_INVALID', message: '缺少搜索游标。' });
    await options.application.search.cancel(request.params.projectId, request.query.cursor);
    return reply.code(204).send();
  });

  options.server.get('/api/projects/:projectId/conversation-choices', async (request: FastifyRequest<{ Params: { projectId: string } }>, reply) => {
    const project = options.application.project(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    const choices = options.application.listProjectChoices(project.id);
    return { projectId: project.id, choices, items: choices };
  });

  options.server.get('/api/projects/:projectId/conversation-choice-groups', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: { includeArchived?: string } }>, reply) => {
    const project = options.application.project(request.params.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    const includeArchived = request.query.includeArchived !== 'false';
    const snapshot = options.application.buildProjectGroups(project.id, { includeArchived });
    return snapshot;
  });

  options.server.get('/api/tasks/:taskId/conversation-choices', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply) => {
    const task = options.application.task(request.params.taskId);
    if (!task) return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' });
    const project = options.application.project(task.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    const snapshot = options.application.listTaskChoices(task.id, project.id);
    return snapshot;
  });
}
