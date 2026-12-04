/** 内部提交的用户输入仅供模型使用。同一提交的助手输出仍进入时间线。 */
export const modelHistoryVisibleInTranscriptSql = `(conversation_model_history.role <> 'user' OR NOT EXISTS (
  SELECT 1 FROM conversation_submissions AS internal_submission
  WHERE internal_submission.conversation_id = conversation_model_history.conversation_id
    AND internal_submission.id = conversation_model_history.submission_id
    AND CASE WHEN json_valid(internal_submission.input_json) THEN json_type(internal_submission.input_json, '$.internalOperation') END = 'true'
))`;

/** 用户正文优先采用已保存的显示文本，执行输入可能包含额外的上下文。 */
export const modelHistoryUserDisplayTextSql = `COALESCE(NULLIF(json_extract(content_json, '$.displayText'), ''), NULLIF(json_extract(content_json, '$.taskPushLayout.displayText'), ''))`;

/** 旧任务推送的布局只写入提交时，历史与引用都从同一提交补回显示文本。 */
export const modelHistoryTaskPushSubmissionSql = `FROM conversation_submissions AS submission
   WHERE conversation_model_history.role = 'user'
     AND submission.id = conversation_model_history.submission_id
     AND submission.conversation_id = conversation_model_history.conversation_id
     AND json_valid(conversation_model_history.content_json)
     AND json_type(conversation_model_history.content_json, '$') = 'object'
     AND json_type(conversation_model_history.content_json, '$.taskPushLayout') IS NULL
     AND json_valid(submission.input_json)
     AND json_type(submission.input_json, '$.taskPushLayout') = 'object'`;

/** 旧任务推送的显示正文优先于保存的执行输入。 */
export const modelHistoryTaskPushDisplayTextSql = `COALESCE(
       NULLIF(json_extract(conversation_model_history.content_json, '$.displayText'), ''),
       NULLIF(json_extract(submission.input_json, '$.displayText'), ''),
       NULLIF(json_extract(submission.input_json, '$.taskPushLayout.displayText'), ''),
       json_extract(conversation_model_history.content_json, '$.text'))`;

/** 实际呈现给用户的完整正文，结构化附件和工具载荷不参与字面匹配。 */
export const modelHistoryDialogueTextSql = `CASE WHEN json_valid(content_json) THEN
    CASE json_type(content_json)
      WHEN 'text' THEN json_extract(content_json, '$')
      WHEN 'object' THEN COALESCE(
        CASE WHEN role = 'user' THEN COALESCE(
          (SELECT ${modelHistoryTaskPushDisplayTextSql} ${modelHistoryTaskPushSubmissionSql}),
          ${modelHistoryUserDisplayTextSql}
        ) END,
        CASE WHEN json_type(content_json, '$.text') = 'text' THEN json_extract(content_json, '$.text') END
      )
    END
    ELSE content_json
  END`;

/** 同轮 Provider 身份同时用于排除重复消息和标记需要重新索引的旧记录。 */
export function modelHistorySearchProviderItemSql(row: 'h' | 'OLD' | 'NEW'): string {
  return `COALESCE(
    CASE WHEN json_valid(${row}.content_json) THEN json_extract(${row}.content_json, '$.providerItemId') END,
    CASE WHEN json_valid(${row}.reasoning_source_json) THEN COALESCE(json_extract(${row}.reasoning_source_json, '$.itemId'), json_extract(${row}.reasoning_source_json, '$.providerItemId')) END)`;
}
