/** 会话搜索结果只携带展示与打开所需的元数据，运行态在打开后读取。 */
export interface ConversationSearchChoice {
  id: string;
  projectId: string;
  taskId: string | null;
  title: string;
  summary: string | null;
  updatedAt: string;
  activityAt?: string;
}

/** 搜索层级依次为完整标题、连续短语和同一段正文中的全部词。 */
export interface ConversationSearchRank {
  tier: number;
  span: number;
}

export interface ConversationSearchHit {
  id: string;
  turnId: string | null;
  role: 'user' | 'assistant';
  createdAt: string;
  snippet: string;
  terms: string[];
}

/** 后台索引线程只返回已核对的命中与排序证据，完整正文留在事实库。 */
export interface ConversationSearchIndexHit extends ConversationSearchHit {
  conversationId: string;
  rank: ConversationSearchRank;
}

export interface ConversationSearchGroup<TConversation> {
  conversation: TConversation;
  taskTitle: string;
  hitCount: number;
  preview: ConversationSearchHit[];
  rank: ConversationSearchRank;
  matchedAt: string;
}

/** continuation 继续收集并替换当前结果，nextCursor 只翻阅已确定排序的结果。 */
export interface ConversationSearchPage<TConversation> {
  complete: boolean;
  continuation: string | null;
  nextCursor: string | null;
  groups: ConversationSearchGroup<TConversation>[];
  messages: ConversationSearchHit[];
}

const chineseWordBoundaries = new Intl.Segmenter('zh-CN', { granularity: 'word' });

/** 分词只影响查询。正文索引覆盖所有可见字符，包括首次出现的词。 */
export function prepareConversationSearch(query: string) {
  const input = query.trim().toLowerCase();
  const words = input.split(/\s+/u).filter(Boolean);
  const alternatives: string[][] = [words];
  if (/^\p{Script=Han}{4,}$/u.test(input)) {
    for (const { index } of chineseWordBoundaries.segment(input)) {
      const left = input.slice(0, index);
      const right = input.slice(index);
      if ([...left].length >= 2 && [...right].length >= 2) alternatives.push([left, right]);
    }
  }
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s*');
  return { words, alternatives, phrase: new RegExp(pattern, 'u'), fts: conversationSearchFtsExpression(alternatives) };
}

type PreparedSearch = ReturnType<typeof prepareConversationSearch>;
interface SearchMatch extends ConversationSearchRank {
  start: number;
  end: number;
  terms: string[];
}

/** 单字符占据 Unicode 码点区间，双字符从下一区间开始编码，均小于安全整数上限。 */
const unicodeRange = 0x110000;
function searchGrams(text: string, includeSingles: boolean): Set<number> {
  const grams = new Set<number>();
  let previous = -1;
  for (const character of text) {
    const value = character.codePointAt(0)!;
    if (includeSingles) grams.add(value);
    if (previous >= 0) grams.add((previous + 1) * unicodeRange + value);
    previous = value;
  }
  return grams;
}

/** 去重后才转换为 SQLite ASCII 词项，常见字符和相邻字符无需按出现次数分配字符串。 */
function encodedGram(gram: number): string {
  return 'g' + gram.toString(36);
}

export function conversationSearchIndexTerms(text: string): string {
  return Array.from(searchGrams(text.toLowerCase(), true), encodedGram).join(' ');
}

/** 使用所有可选拆分都要求的词项召回候选，最终命中由原文判断。 */
export function conversationSearchFtsExpression(alternatives: readonly (readonly string[])[]): string {
  const branches = alternatives.map((terms) => {
    const grams = new Set<number>();
    for (const term of terms) {
      for (const gram of searchGrams(term, [...term].length === 1)) grams.add(gram);
    }
    return grams;
  });
  const common = [...(branches[0] ?? [])].filter((gram) => branches.every((branch) => branch.has(gram)));
  if (common.length) return common.map(encodedGram).join(' AND ');
  return branches
    .filter((branch) => branch.size)
    .map((branch) => '(' + Array.from(branch, encodedGram).join(' AND ') + ')')
    .join(' OR ');
}

export function compareConversationSearchRank(left: ConversationSearchRank, right: ConversationSearchRank): number {
  return left.tier - right.tier || left.span - right.span;
}

export function compareConversationSearchGroups<T extends { id: string }>(left: ConversationSearchGroup<T>, right: ConversationSearchGroup<T>): number {
  return compareConversationSearchRank(left.rank, right.rank) || Date.parse(right.matchedAt) - Date.parse(left.matchedAt) || left.conversation.id.localeCompare(right.conversation.id);
}

/** 每个词只向前移动，从所有出现位置中选取同时容纳所有词的最短窗口。 */
function shortestWindow(text: string, terms: string[]): SearchMatch | null {
  const words = [...new Set(terms)];
  const positions = words.map((word) => text.indexOf(word));
  if (positions.includes(-1)) return null;
  let best: SearchMatch | null = null;
  for (;;) {
    let earliest = 0;
    let end = 0;
    for (let i = 0; i < positions.length; i++) {
      if (positions[i] < positions[earliest]) earliest = i;
      end = Math.max(end, positions[i] + words[i].length);
    }
    const start = positions[earliest];
    if (!best || end - start < best.span) best = { tier: 2, span: end - start, start, end, terms: words };
    positions[earliest] = text.indexOf(words[earliest], start + 1);
    if (positions[earliest] < 0) return best;
  }
}

/** 索引候选与存量扫描共用同一匹配器，各词只在当前一条正文或一个元数据字段内组合。 */
export function matchConversationSearch(original: string, search: PreparedSearch, title = false): SearchMatch | null {
  if (!original || !search.words.length) return null;
  const text = original.toLowerCase();
  if (title && text.replace(/\s+/gu, '') === search.words.join('')) return { tier: 0, span: 0, start: 0, end: text.length, terms: search.words };
  const phrase = search.phrase.exec(text);
  if (phrase) return { tier: 1, span: 0, start: phrase.index, end: phrase.index + phrase[0].length, terms: search.words };
  let best: SearchMatch | null = null;
  for (const terms of search.alternatives) {
    if (terms.length < 2) continue;
    const match = shortestWindow(text, terms);
    if (match && (!best || match.span < best.span)) best = match;
  }
  return best;
}

/** 搜索位置来自小写文本，遇到会展开的 Unicode 字符时换回原文坐标。 */
export function conversationSearchSnippet(text: string, match: SearchMatch): string {
  let { start, end } = match;
  if (text.toLowerCase().length !== text.length) {
    let folded = 0;
    let offset = 0;
    for (const character of text) {
      const next = folded + character.toLowerCase().length;
      if (match.start >= folded && match.start < next) start = offset;
      offset += character.length;
      if (match.end > folded && match.end <= next) {
        end = offset;
        break;
      }
      folded = next;
    }
  }
  const from = Math.max(0, start - 20);
  const to = Math.min(text.length, end + 30);
  const excerpt = to - from <= 180 ? text.slice(from, to) : text.slice(from, from + 88) + '…' + text.slice(to - 88, to);
  return (from ? '…' : '') + excerpt + (to < text.length ? '…' : '');
}
