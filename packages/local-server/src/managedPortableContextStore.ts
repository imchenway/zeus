import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PortableConversationContext, PortableHistoryFileReference } from '@zeus/shared';
import type { ArtifactRef, ArtifactStore, ConversationExecutionRepository } from '@zeus/storage';

export const portableContextArtifactGeneration = '2026-08-21-portable-context-artifact-v1';

export interface ManagedPortableContextRecordInput {
  conversationId: string;
  throughModelHistorySequence: number;
  targetExecutionSnapshotId: string;
  status: 'ready' | 'compacting' | 'compacted' | 'failed';
  content: unknown;
  capabilityLosses: unknown;
  estimatedInputTokens: number | null;
  occurredAt: string;
}

export class ManagedPortableContextStore {
  private readonly portableHistoryDirectory: string | null;

  constructor(
    private readonly execution: ConversationExecutionRepository,
    private readonly artifacts: ArtifactStore,
    private readonly inlineByteLimit = 64 * 1024,
    portableHistoryDirectory?: string,
  ) {
    if (!Number.isSafeInteger(inlineByteLimit) || inlineByteLimit < 1_024 || inlineByteLimit > 1024 * 1024) throw new Error('Portable context inlineByteLimit 无效。');
    this.portableHistoryDirectory = portableHistoryDirectory ? resolve(portableHistoryDirectory) : null;
  }

  /** 将未裁剪的完整确认历史幂等导出为只读 JSONL（0o400），供超限切换时按行回溯。 */
  materializeHistoryJsonl(context: PortableConversationContext): Omit<PortableHistoryFileReference, 'omittedEntries'> | null {
    if (!this.portableHistoryDirectory || context.entries.length === 0) return null;
    const body = `${context.entries
      .map((entry, index) =>
        JSON.stringify({
          line: index + 1,
          seq: entry.sequence,
          role: entry.role,
          runtime: entry.sourceRuntime,
          ...(entry.toolPairId ? { toolPairId: entry.toolPairId } : {}),
          ...(entry.convertedReasoning ? { convertedReasoning: true } : {}),
          content: entry.content,
        }),
      )
      .join('\n')}\n`;
    const totalBytes = Buffer.byteLength(body, 'utf8');
    const contentDigest = createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12);
    const conversationDigest = createHash('sha256').update(context.conversationId, 'utf8').digest('hex').slice(0, 8);
    const safeConversationId = context.conversationId.replace(/[^a-zA-Z0-9._-]/gu, '_').slice(0, 64);
    const filePath = join(this.portableHistoryDirectory, `${safeConversationId}-${conversationDigest}-seq-${context.throughModelHistorySequence}-${contentDigest}.jsonl`);
    if (existsSync(filePath)) {
      const existing = statSync(filePath);
      if (existing.isFile() && existing.size === totalBytes) {
        return { path: filePath, totalEntries: context.entries.length, totalBytes, throughModelHistorySequence: context.throughModelHistorySequence };
      }
    }
    mkdirSync(this.portableHistoryDirectory, { recursive: true, mode: 0o700 });
    const tempPath = join(this.portableHistoryDirectory, `.${safeConversationId}-${randomUUID()}.tmp`);
    try {
      writeFileSync(tempPath, body, { encoding: 'utf8', mode: 0o600 });
      chmodSync(tempPath, 0o400);
      renameSync(tempPath, filePath);
    } catch (error) {
      try {
        unlinkSync(tempPath);
      } catch {
        // 清理临时文件失败不影响后续判断。
      }
      if (!existsSync(filePath)) throw error;
    }
    return { path: filePath, totalEntries: context.entries.length, totalBytes, throughModelHistorySequence: context.throughModelHistorySequence };
  }

  record(input: ManagedPortableContextRecordInput): string {
    const id = `conversation_portable_context_${randomUUID()}`;
    const stored = this.preparePayload({ id, conversationId: input.conversationId, content: input.content, occurredAt: input.occurredAt });
    try {
      return this.execution.recordPortableContext({ ...input, id, content: stored.projection, artifactRef: stored.artifactRef });
    } catch (error) {
      this.compensateNewArtifact(id, stored.artifactRef, input.occurredAt);
      throw error;
    }
  }

  update(input: { id: string; status: ManagedPortableContextRecordInput['status']; content: unknown; updatedAt: string }): void {
    const existing = this.execution.portableContextArtifact(input.id);
    if (!existing) throw new Error(`Portable context 不存在：${input.id}`);
    const stored = this.preparePayload({ id: input.id, conversationId: existing.conversationId, content: input.content, occurredAt: input.updatedAt });
    try {
      this.execution.updatePortableContext({ ...input, content: stored.projection, artifactRef: stored.artifactRef });
    } catch (error) {
      if (stored.artifactRef?.sha256 !== existing.artifactRef?.sha256) this.compensateNewArtifact(input.id, stored.artifactRef, input.updatedAt);
      throw error;
    }
    if (existing.artifactRef && existing.artifactRef.sha256 !== stored.artifactRef?.sha256) {
      const owner = { kind: 'conversation_portable_context', id: input.id };
      this.artifacts.releaseOwnerHolds({ owner, sha256: existing.artifactRef.sha256, releasedAt: input.updatedAt });
      this.artifacts.detachOwner({ sha256: existing.artifactRef.sha256, owner });
    }
  }

  /** 旧记录仍可从原制品读取，缺失或损坏时交回确认历史重新规划。 */
  latestCheckpoint(context: PortableConversationContext, routeFingerprint: string, allowLegacy: boolean): PortableConversationContext | null {
    const checkpoint = this.execution.latestCompletedContextCheckpoint(context.conversationId, routeFingerprint, context.throughModelHistorySequence, allowLegacy);
    if (!checkpoint) return null;
    try {
      const ref = checkpoint.artifactRefJson ? (JSON.parse(checkpoint.artifactRefJson) as ArtifactRef) : null;
      const content = ref
        ? Buffer.from(this.artifacts.readAuthorizedSync({ sha256: ref.sha256, owner: { kind: 'conversation_portable_context', id: checkpoint.id }, maximumContentBytes: 16 * 1024 * 1024 }).bytes).toString('utf8')
        : checkpoint.contentJson;
      const restored = JSON.parse(content) as PortableConversationContext;
      return restored?.conversationId === context.conversationId && restored.throughModelHistorySequence === checkpoint.throughSequence && Array.isArray(restored.entries) ? restored : null;
    } catch {
      return null;
    }
  }

  private preparePayload(input: { id: string; conversationId: string; content: unknown; occurredAt: string }): { projection: unknown; artifactRef: ArtifactRef | null } {
    const serialized = JSON.stringify(input.content);
    if (serialized === undefined) throw new Error('Portable context 不能序列化。');
    const contentBytes = Buffer.byteLength(serialized);
    if (contentBytes <= this.inlineByteLimit) return { projection: input.content, artifactRef: null };

    const owner = {
      kind: 'conversation_portable_context',
      id: input.id,
      generationId: portableContextArtifactGeneration,
      conversationId: input.conversationId,
    };
    const artifactRef = this.artifacts.putJsonSync({ value: input.content, owner, compression: 'gzip-v1', createdAt: input.occurredAt });
    this.artifacts.hold({
      sha256: artifactRef.sha256,
      owner,
      ownerClass: 'active_conversation',
      reason: `便携上下文 ${input.id} 仍属于活动会话`,
      createdAt: input.occurredAt,
    });
    return {
      projection: {
        storage: 'artifact_ref',
        generation: portableContextArtifactGeneration,
        sha256: artifactRef.sha256,
        contentSha256: artifactRef.contentSha256,
        contentByteLength: artifactRef.contentByteLength,
        summary: summarizePortableContext(input.content),
      },
      artifactRef,
    };
  }

  private compensateNewArtifact(id: string, artifactRef: ArtifactRef | null, occurredAt: string): void {
    if (!artifactRef) return;
    const owner = { kind: 'conversation_portable_context', id };
    this.artifacts.releaseOwnerHolds({ owner, sha256: artifactRef.sha256, releasedAt: occurredAt });
    this.artifacts.detachOwner({ sha256: artifactRef.sha256, owner });
  }
}

function summarizePortableContext(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return { valueType: value === null ? 'null' : typeof value };
  if (Array.isArray(value)) return { valueType: 'array', entries: value.length };
  const record = value as Record<string, unknown>;
  const summary: Record<string, unknown> = { valueType: 'object', keys: Object.keys(record).slice(0, 32) };
  for (const key of ['version', 'conversationId', 'throughModelHistorySequence']) {
    const item = record[key];
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' || item === null) summary[key] = item;
  }
  for (const key of ['history', 'messages', 'entries', 'capabilityLosses']) {
    if (Array.isArray(record[key])) summary[`${key}Count`] = record[key].length;
  }
  return summary;
}
