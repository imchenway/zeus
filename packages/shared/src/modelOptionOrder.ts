/** 模型展示排序只依赖名称和稳定目录身份。 */
interface ModelOrderSource {
  id: string;
  model: string;
  displayName?: string;
}

function modelName(model: ModelOrderSource): string {
  return model.displayName?.trim() || model.model;
}

/** 固定英文排序避免系统语言改变 A–Z 顺序，忽略大小写及名称分隔符。 */
const modelNameCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base', ignorePunctuation: true });

/** 文本按 A–Z，数字段默认降序；点分型号按各段数值比较。 */
export function compareModelNames(left: string, right: string, numericOrder: 'ascending' | 'descending' = 'descending'): number {
  if (numericOrder === 'ascending') return modelNameCollator.compare(left, right);
  /** 连续点分数字作为一个型号段，确保 6.10 在 6.2 和 6 之前。 */
  const leftParts = left.match(/\d+(?:\.\d+)*|[^\d]+/g) ?? [];
  /** 保留文本段以维持同一型号内的名称升序。 */
  const rightParts = right.match(/\d+(?:\.\d+)*|[^\d]+/g) ?? [];
  for (let index = 0; index < Math.min(leftParts.length, rightParts.length); index += 1) {
    /** 只有两侧均为数字段时反转比较方向。 */
    const order = modelNameCollator.compare(leftParts[index]!, rightParts[index]!);
    if (order) return /^\d/.test(leftParts[index]!) && /^\d/.test(rightParts[index]!) ? -order : order;
  }
  return leftParts.length - rightParts.length;
}

/** 展示名称相同时按模型名和完整身份确定顺序，不改变选择或可用性。 */
export function compareModelOptions(left: ModelOrderSource, right: ModelOrderSource): number {
  return compareModelNames(modelName(left), modelName(right)) || compareModelNames(left.model, right.model) || compareModelNames(left.id, right.id);
}
