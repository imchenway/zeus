import { conversationMarkdownReferences, taskPushHistoryResourceKey, type ConversationMessageClipboardAttachment, type ConversationResource, type TaskPushMessageLayout } from '@zeus/shared';
import { copyText } from '../ui/clipboard.js';
import { matchingInlineResource } from './ConversationMarkdown.js';
import { isImageResource } from './ConversationResources.js';
import type { ThreadItemRole } from './ThreadItemView.js';
import { isAssistantDeliverableItem, type NativeSessionItemBuffer } from './sessionTypes.js';

function attachmentRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)) : [];
}

/** 同一消息的附件声明按顺序与已登记资源逐个配对，同名附件各保留一份。 */
function messageClipboardAttachments(item: NativeSessionItemBuffer, taskLayout: TaskPushMessageLayout | null, role: ThreadItemRole): ConversationMessageClipboardAttachment[] {
  const delivered = isAssistantDeliverableItem(item);
  const resources = item.resources.filter((resource) => {
    if (delivered && !resource.delivery && (role === 'image' || resource.presentation !== 'inline')) return false;
    return resource.kind === 'attachment' || (resource.kind === 'file' && (resource.presentation === 'card' || resource.delivery === 'assistant' || isImageResource(resource)));
  });
  const fromResource = (resource: ConversationResource) => ({ name: resource.displayName, resource: { projectId: resource.projectId, conversationId: resource.conversationId, resourceId: resource.id } });
  const content = typeof item.payload.content === 'object' && item.payload.content !== null && 'attachments' in item.payload.content ? item.payload.content : null;
  const raw = Array.isArray(item.payload.attachments) && item.payload.attachments.length ? item.payload.attachments : content?.attachments;
  const entries = attachmentRecords(raw);
  // 资源页补载前也保留消息明确交付的文件，不能提前回执为纯文本复制成功。
  const presentation = item.payload.presentation;
  const structured = attachmentRecords(item.payload.resources ?? item.payload.artifacts).filter((entry) => !delivered || entry.delivery === 'assistant' || entry.presentation === 'deliverable');
  const declared = [item.payload.deliverables, presentation && typeof presentation === 'object' && 'deliverables' in presentation ? presentation.deliverables : null, structured];
  for (const entry of declared.flatMap(attachmentRecords)) {
    const path = entry.localPath ?? entry.path ?? entry.filePath;
    if (typeof path !== 'string' || !path || /^(?:https?:|mailto:)/iu.test(String(entry.url ?? entry.href ?? ''))) continue;
    if (!entries.some((existing) => (existing.localPath ?? existing.path ?? existing.filePath) === path)) entries.push({ ...entry, name: entry.title ?? entry.name, localPath: path });
  }
  if (taskLayout) {
    const keyed = new Set(entries.map((entry) => entry.taskPushAttachmentKey));
    for (const attachment of [
      ...taskLayout.blocks.flatMap((block) => [
        ...block.attachments,
        ...(block.conversationHistory ?? [])
          .filter((history) => history.filePath)
          .map((history) => ({ name: `${history.title}.jsonl`, key: taskPushHistoryResourceKey(block.contextKind, block.taskId, history.id), localPath: history.filePath })),
      ]),
      ...taskLayout.supplementalAttachments,
    ]) {
      if (keyed.has(attachment.key)) continue;
      keyed.add(attachment.key);
      const index = entries.findIndex((entry) => !entry.taskPushAttachmentKey && entry.name === attachment.name);
      if (index >= 0) entries[index] = { ...entries[index], taskPushAttachmentKey: attachment.key };
      else entries.push({ ...attachment, taskPushAttachmentKey: attachment.key });
    }
  }
  const attachments: ConversationMessageClipboardAttachment[] = [];
  for (const entry of entries) {
    const path = entry.localPath ?? entry.path ?? entry.filePath;
    const localPath = typeof path === 'string' ? path : undefined;
    const name = typeof entry.name === 'string' && entry.name ? entry.name : localPath?.split(/[\\/]/u).pop();
    if (!name) continue;
    const key = entry.taskPushAttachmentKey;
    let index = resources.findIndex((resource) => (key && resource.kind === 'attachment' && resource.taskPushAttachmentKey === key) || (resource.kind === 'attachment' && resource.attachmentRef === entry.uploadRef));
    if (index < 0) index = resources.findIndex((resource) => resource.displayName === name && (!key || resource.kind !== 'attachment' || !resource.taskPushAttachmentKey));
    const resource = index >= 0 ? resources.splice(index, 1)[0] : undefined;
    attachments.push({ ...(resource ? fromResource(resource) : {}), name, localPath, uploadRef: typeof entry.uploadRef === 'string' ? entry.uploadRef : undefined });
  }
  return [...attachments, ...resources.map(fromResource)];
}

/** 旧消息直接携带的可展示图片。 */
export function itemImageSources(item: NativeSessionItemBuffer): string[] {
  return Array.isArray(item.payload.images) ? item.payload.images.filter((value): value is string => typeof value === 'string' && (value.startsWith('data:image/') || value.startsWith('file://'))) : [];
}

/** 消息复制与当前条目的展示范围一致，点击时才读取附件内容。 */
export function conversationMessageCopyAction(item: NativeSessionItemBuffer, text: string, taskLayout: TaskPushMessageLayout | null, role: ThreadItemRole) {
  const clipboardAttachments = role === 'user' || role === 'assistant' || (role === 'image' && item.status === 'completed') ? messageClipboardAttachments(item, taskLayout, role) : [];
  const inlineImages = role === 'assistant' || role === 'image' ? itemImageSources(item) : [];
  const hasCopyFiles = clipboardAttachments.length > 0 || inlineImages.length > 0;

  async function copyMessage(): Promise<boolean> {
    const attachments = [...clipboardAttachments];
    if (role === 'assistant' && text.includes('![')) {
      // 未登记的本地插图不能降级为复制 Markdown 路径，也不能从正文取得读取权限。
      for (const reference of conversationMarkdownReferences(text)) {
        if (reference.image && !/^(?:https?:|data:|\/\/)/iu.test(reference.href) && !matchingInlineResource(item.resources, reference.label, reference.href, 'image')) {
          throw new Error(`无法读取附件「${reference.label || reference.href}」，请在图片恢复后重试。`);
        }
      }
    }
    if (!attachments.length && !inlineImages.length) return copyText(text);
    const bridge = window.zeus;
    if (!bridge?.writeClipboardMessage) throw new Error('当前窗口无法写入剪贴板附件。');
    for (const [index, source] of inlineImages.entries()) {
      if (item.resources.some((resource) => 'sourceReference' in resource && resource.sourceReference === source)) continue;
      if (source.startsWith('file://')) {
        attachments.push({ name: decodeURIComponent(new URL(source).pathname.split('/').pop() || 'Image'), localPath: source });
      } else {
        // 旧消息中的图片本体沿用现有附件物化权限，保留原始编码。
        let name = `image-${index + 1}`;
        try {
          const image = await (await fetch(source)).blob();
          name += `.${image.type.split('/')[1]?.replace('svg+xml', 'svg') || 'png'}`;
          const [file] = await bridge.materializeConversationResources([{ name, type: image.type, data: await image.arrayBuffer(), kind: 'image' }]);
          if (!file) throw new Error();
          attachments.push(file);
        } catch (cause) {
          throw new Error(`无法读取附件「${name}」。`, { cause });
        }
      }
    }
    await bridge.writeClipboardMessage(text, attachments);
    return true;
  }

  return { hasCopyFiles, copyMessage };
}
