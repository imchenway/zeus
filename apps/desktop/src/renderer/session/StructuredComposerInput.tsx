import { DigitalEmployeeAvatar } from '../features/digital-employees/DigitalEmployeeAvatar.js';
import { MotionPresence, PopoverSurface } from '../ui/MotionPresence.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { type ClipboardEventHandler, type KeyboardEvent, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SkillCatalog } from '../features/codex/codexContracts.js';
import type { DigitalEmployeeRecord } from '../features/digital-employees/digitalEmployeeContracts.js';
import type { PluginSkillReference } from './sessionTypes.js';
import { MarkdownComposerEditor, type ComposerInputHandle } from './MarkdownComposerEditor.js';
import { Button } from '../ui/Button.js';

type StructuredTokenKind = 'expert' | 'skill' | 'plugin' | 'plugin-skill' | 'computer';

/** 保留标签展示范围、结构化身份与模型可识别的调用文本。 */
export interface StructuredToken {
  id: string;
  kind: StructuredTokenKind;
  start: number;
  end: number;
  label: string;
  stableId: string;
  /** 扩展与电脑操作的显式调用文本；员工标签通过结构化字段提交。 */
  invocation?: string;
}

interface TriggerRange {
  kind: '@' | '/';
  start: number;
  end: number;
  query: string;
}

interface MenuOption {
  id: string;
  group: string;
  label: string;
  detail: string;
  disabled?: boolean;
  disabledReason?: string;
  token?: Omit<StructuredToken, 'id' | 'start' | 'end'>;
  action?: 'plan' | 'goal' | 'computer-settings';
}

export interface StructuredComposerSelection {
  displayText: string;
  promptText: string;
  expertMentions: Array<{ employeeId: string }>;
  skillReferences: Array<{ id: string }>;
  pluginReferences: PluginSkillReference[];
  /** 可选的电脑操作意图，不是每轮授权开关。 */
  computerUseRequested: boolean;
  /** 保存可编辑草稿中引用的实际位置与身份。 */
  composerTokens?: StructuredToken[];
}

export interface StructuredComposerInputProps {
  value: string;
  tokenDraft?: { current: StructuredToken[] };
  onValueChange(value: string): void;
  onSelectionChange(selection: StructuredComposerSelection): void;
  textareaRef: RefObject<ComposerInputHandle | null>;
  projectId?: string;
  language: 'zh-CN' | 'en-US';
  disabled?: boolean;
  autoFocus?: boolean;
  ariaLabel: string;
  placeholder: string;
  /** 空输入建议独立标识，与结构化标签和发送正文分开。 */
  suggestion?: string | null;
  /** 草稿末尾的未采用补全，保持在文档之外。 */
  completion?: string | null;
  /** 菜单、焦点和选区共同决定是否允许末尾补全。 */
  onCompletionActiveChange?: (active: boolean) => void;
  ariaKeyShortcuts?: string;
  loadCatalog?: (projectId?: string, forceReload?: boolean) => Promise<SkillCatalog>;
  loadEmployees?: (projectId: string) => Promise<DigitalEmployeeRecord[]>;
  goalAvailable?: boolean;
  goalActive?: boolean;
  computerAvailable?: boolean;
  computerUnavailableReason?: string;
  onPlanMode(): void;
  onGoalMode(): void;
  onOpenComputerSettings?(): void;
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement | HTMLDivElement>): void;
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement | HTMLDivElement>;
  onCompositionStart?(): void;
  onCompositionEnd?(value: string): void;
  onBlur?(value: string): void;
}

/** 新建和继续会话共用 Markdown 输入、命令菜单和结构化引用。 */
export function StructuredComposerInput(props: StructuredComposerInputProps) {
  const zh = props.language === 'zh-CN';
  const listboxId = useId();
  /** 键盘高亮只滚动候选列表，避免带动会话正文。 */
  const menuRef = useRef<HTMLDivElement>(null);
  const [tokens, setTokens] = useState<StructuredToken[]>(() => props.tokenDraft?.current ?? []);
  const [trigger, setTrigger] = useState<TriggerRange | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const [catalog, setCatalog] = useState<SkillCatalog | null>(null);
  const [employees, setEmployees] = useState<DigitalEmployeeRecord[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [employeeError, setEmployeeError] = useState<string | null>(null);
  const [computerEnabled, setComputerEnabled] = useState(false);
  /** 输入法组词期间不显示命令菜单。 */
  const composingRef = useRef(false);
  /** 只在候选项内容真正变化时重置高亮，避免方向键更新选区后又被拉回第一项。 */
  const activeOptionKeyRef = useRef('');

  useEffect(() => {
    let active = true;
    setCatalog(null);
    setCatalogError(null);
    if (props.loadCatalog) {
      void props
        .loadCatalog(props.projectId)
        .then((value) => {
          if (active) setCatalog(value);
        })
        .catch((error: unknown) => {
          // 扩展候选不可用时保留输入能力，只在命令菜单解释失败原因。
          if (active) setCatalogError(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
        });
    }
    return () => {
      active = false;
    };
  }, [props.loadCatalog, props.projectId, zh]);

  useEffect(() => {
    let active = true;
    setEmployees([]);
    setEmployeeError(null);
    if (!props.projectId || !props.loadEmployees) return () => undefined;
    setLoadingEmployees(true);
    void props
      .loadEmployees(props.projectId)
      .then((value) => {
        if (active) setEmployees(value.filter((employee) => employee.enabled && employee.entrypointMigrationState === 'ready' && employee.entrypoint?.kind === 'agent'));
      })
      .catch((error: unknown) => {
        if (active) setEmployeeError(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
      })
      .finally(() => {
        if (active) setLoadingEmployees(false);
      });
    return () => {
      active = false;
    };
  }, [props.loadEmployees, props.projectId, zh]);

  useEffect(() => {
    let active = true;
    if (!window.zeus?.getComputerSettings) return () => undefined;
    void window.zeus
      .getComputerSettings()
      .then((settings) => {
        if (active) setComputerEnabled(settings.enabled);
      })
      .catch(() => {
        if (active) setComputerEnabled(false);
      });
    return () => {
      active = false;
    };
  }, [props.projectId]);

  useEffect(() => {
    setTokens((current) => current.filter((token) => props.value.slice(token.start, token.end) === token.label));
    if (!props.value) setTrigger(null);
  }, [props.value]);

  useEffect(() => {
    if (props.tokenDraft) props.tokenDraft.current = tokens;
  }, [props.tokenDraft, tokens]);

  const selection = useMemo(() => selectionFromTokens(props.value, tokens), [props.value, tokens]);
  useEffect(() => props.onSelectionChange(selection), [props.onSelectionChange, selection]);

  const options = useMemo(() => {
    if (!trigger) return [];
    const query = trigger.query.toLocaleLowerCase();
    const selectedIds = new Set(tokens.map((token) => `${token.kind}:${token.stableId}`));
    const selectedExpertCount = tokens.filter((token) => token.kind === 'expert').length;
    const selectedSkillCount = tokens.filter((token) => token.kind === 'skill').length;
    const values: MenuOption[] = [];
    if (trigger.kind === '@') {
      for (const employee of employees) {
        const haystack = `${employee.name} ${employee.role} ${employee.domain}`.toLocaleLowerCase();
        if (query && !haystack.includes(query)) continue;
        values.push({
          id: `expert:${employee.id}`,
          group: zh ? '数字员工' : 'Digital employees',
          label: `@${employee.name}`,
          detail: [employee.role, employee.domain].filter(Boolean).join(' · '),
          disabled: props.goalActive || selectedIds.has(`expert:${employee.id}`) || selectedExpertCount >= 8,
          disabledReason: props.goalActive
            ? zh
              ? '目标模式暂不支持指定数字员工'
              : 'Goal mode does not support choosing a digital employee'
            : selectedExpertCount >= 8
              ? zh
                ? '每轮最多点名 8 名数字员工'
                : 'Up to 8 digital employees per turn'
              : undefined,
          token: { kind: 'expert', label: `@${employee.name}`, stableId: employee.id },
        });
      }
      return values;
    }

    const fixed: MenuOption[] = [
      { id: 'mode:plan', group: zh ? '模式' : 'Modes', label: zh ? '计划模式' : 'Plan mode', detail: zh ? '切换对话模式' : 'Switch conversation mode', action: 'plan' },
      {
        id: 'mode:goal',
        group: zh ? '模式' : 'Modes',
        label: zh ? '目标模式' : 'Goal mode',
        detail: zh ? '编辑目标' : 'Edit goal',
        action: 'goal',
        disabled: !props.goalAvailable || tokens.some((token) => token.kind === 'expert'),
        disabledReason: tokens.some((token) => token.kind === 'expert') ? (zh ? '目标模式暂不支持指定数字员工' : 'Goal mode does not support choosing a digital employee') : undefined,
      },
      {
        id: 'computer:request',
        group: 'Computer Use',
        label: 'Computer Use',
        detail:
          props.computerAvailable === false
            ? (props.computerUnavailableReason ?? (zh ? '当前模型或运行时不支持 Computer Use' : 'Not supported by the selected model or runtime'))
            : computerEnabled
              ? zh
                ? '明确指定使用电脑操作'
                : 'Request computer interaction'
              : zh
                ? '需要先在设置中全局启用'
                : 'Enable globally in Settings first',
        disabled: props.computerAvailable === false || !computerEnabled || selectedIds.has('computer:computer-use'),
        disabledReason:
          props.computerAvailable === false
            ? (props.computerUnavailableReason ?? (zh ? '当前模型或运行时不支持 Computer Use' : 'Not supported by the selected model or runtime'))
            : !computerEnabled
              ? zh
                ? 'Computer Use 尚未启用'
                : 'Computer Use is disabled'
              : undefined,
        token: { kind: 'computer', label: '/Computer Use', stableId: 'computer-use', invocation: zh ? '使用 Computer Use。' : 'Use Computer Use.' },
      },
    ];
    if (props.computerAvailable !== false && !computerEnabled && props.onOpenComputerSettings) {
      fixed.push({
        id: 'computer:settings',
        group: 'Computer Use',
        label: zh ? '前往 Computer Use 设置' : 'Open Computer Use settings',
        detail: zh ? '在设置中启用并授权' : 'Enable and grant permissions in Settings',
        action: 'computer-settings',
      });
    }
    for (const option of fixed) {
      const haystack = `${option.label} ${option.detail} ${option.group}`.toLocaleLowerCase();
      if (!query || haystack.includes(query)) values.push(option);
    }
    for (const plugin of catalog?.plugins ?? []) {
      const haystack = `${plugin.name} ${plugin.displayName} ${plugin.description}`.toLocaleLowerCase();
      if (query && !haystack.includes(query)) continue;
      values.push({
        id: `plugin:${plugin.id}`,
        group: zh ? '插件' : 'Plugin',
        label: `/${plugin.displayName || plugin.name}`,
        detail: plugin.description,
        disabled: selectedIds.has(`plugin:${plugin.id}`),
        // 调用使用插件名称，界面仍展示用户可读名称。
        token: { kind: 'plugin', label: `/${plugin.displayName || plugin.name}`, stableId: plugin.id, invocation: `@${plugin.name}` },
      });
    }
    for (const skill of catalog?.skills ?? []) {
      const pluginSkill = skill.source === 'plugin';
      const kind: StructuredTokenKind = pluginSkill ? 'plugin-skill' : 'skill';
      /** 插件技能与供应商技能共用冒号命名空间，历史可以按命令显示而不混淆文件路径。 */
      const name = pluginSkill ? skill.name.replace('/', ':') : skill.name;
      const haystack = `${name} ${skill.description} ${skill.shortDescription ?? ''} ${skill.pluginName ?? ''}`.toLocaleLowerCase();
      if (query && !haystack.includes(query)) continue;
      values.push({
        id: `${kind}:${skill.id}`,
        group: pluginSkill ? (zh ? '插件技能' : 'Plugin skill') : zh ? '技能' : 'Skill',
        label: `/${name}`,
        detail: skill.shortDescription || skill.description,
        disabled: selectedIds.has(`${kind}:${skill.id}`) || (!pluginSkill && selectedSkillCount >= 8),
        disabledReason: !pluginSkill && selectedSkillCount >= 8 ? (zh ? '每次最多选择 8 项技能（Skill）' : 'Choose up to 8 skills per request') : undefined,
        // 只统一界面标签，实际调用继续使用目录提供的身份和文本。
        token: { kind, label: `/${name}`, stableId: skill.id, invocation: skill.invocation },
      });
    }
    if (!query) return values;
    return values.sort((left, right) => {
      /** 同级名称命中优先短命令；仅说明命中仍按目录顺序。 */
      const leftRank = commandMatchRank(left.label, query);
      return leftRank - commandMatchRank(right.label, query) || (leftRank < 3 ? left.label.length - right.label.length : 0);
    });
  }, [catalog?.plugins, catalog?.skills, computerEnabled, employees, props.computerAvailable, props.computerUnavailableReason, props.goalActive, props.goalAvailable, props.onOpenComputerSettings, tokens, trigger, zh]);

  useEffect(() => {
    const nextKey = options.map((option) => option.id).join('\u0000');
    if (nextKey === activeOptionKeyRef.current) return;
    activeOptionKeyRef.current = nextKey;
    /** 更换候选后立即显示第一条可用命令。 */
    const first = firstEnabledOption(options);
    setActiveOption(first);
    if (menuRef.current) menuRef.current.scrollTop = 0;
    revealCommandOption(menuRef.current, first);
  }, [options]);

  function updateTrigger(caret: number): void {
    if (composingRef.current || props.disabled) {
      setTrigger(null);
      return;
    }
    setTrigger(findTrigger(props.value, caret));
  }

  /** 正文与引用同步更新，输入法组词期间保持菜单关闭。 */
  function updateValue(nextValue: string, caret: number, restoredTokens?: StructuredToken[]): void {
    if (props.disabled) return;
    /** 润色及其原生撤销效果保留引用；普通输入继续沿用既有位置规则。 */
    const nextTokens = restoredTokens ?? reconcileTokens(props.value, nextValue, tokens);
    setTokens(nextTokens);
    props.onSelectionChange(selectionFromTokens(nextValue, nextTokens));
    props.onValueChange(nextValue);
    setTrigger(composingRef.current ? null : findTrigger(nextValue, caret));
  }

  function choose(option: MenuOption): void {
    if (!trigger || option.disabled || props.disabled) return;
    if (option.action) {
      const next = `${props.value.slice(0, trigger.start)}${props.value.slice(trigger.end)}`;
      const nextTokens = reconcileTokens(props.value, next, tokens);
      setTokens(nextTokens);
      // 选择模式后编辑器可能卸载，切换前同步保存去掉触发词后的引用位置。
      if (props.tokenDraft) props.tokenDraft.current = nextTokens;
      props.onSelectionChange(selectionFromTokens(next, nextTokens));
      setTrigger(null);
      props.onValueChange(next);
      if (option.action === 'plan') props.onPlanMode();
      else if (option.action === 'goal') props.onGoalMode();
      else props.onOpenComputerSettings?.();
      requestAnimationFrame(() => {
        props.textareaRef.current?.focus();
        props.textareaRef.current?.setSelectionRange(trigger.start, trigger.start);
      });
      return;
    }
    if (!option.token) return;
    const suffix = props.value.slice(trigger.end);
    const needsSpace = suffix.length === 0 || !/^\s/u.test(suffix);
    const replacement = `${option.token.label}${needsSpace ? ' ' : ''}`;
    const next = `${props.value.slice(0, trigger.start)}${replacement}${suffix}`;
    const delta = replacement.length - (trigger.end - trigger.start);
    const shifted = tokens.filter((token) => token.end <= trigger.start || token.start >= trigger.end).map((token) => (token.start >= trigger.end ? { ...token, start: token.start + delta, end: token.end + delta } : token));
    const token: StructuredToken = { ...option.token, id: createTokenId(), start: trigger.start, end: trigger.start + option.token.label.length };
    const nextTokens = [...shifted, token].sort((left, right) => left.start - right.start);
    setTokens(nextTokens);
    props.onSelectionChange(selectionFromTokens(next, nextTokens));
    setTrigger(null);
    props.onValueChange(next);
    const caret = trigger.start + replacement.length;
    requestAnimationFrame(() => {
      props.textareaRef.current?.focus();
      props.textareaRef.current?.setSelectionRange(caret, caret);
    });
  }

  /** 先处理命令与原子标签，再交给会话的发送与输入法保护。 */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (props.disabled) return;
    if (composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      props.onKeyDown(event);
      return;
    }
    if (trigger) {
      if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        /** 长描述和窄窗口中，高亮项也要随方向键带入可见区域。 */
        const next = nextEnabledOption(options, activeOption, event.key === 'ArrowDown' ? 1 : -1);
        setActiveOption(next);
        revealCommandOption(menuRef.current, next);
        return;
      }
      // 纯 Tab 优先选择命令，带修饰键的 Tab 保留焦点或窗口导航。
      if ((event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey)) && options[activeOption] && !options[activeOption]!.disabled) {
        event.preventDefault();
        choose(options[activeOption]!);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setTrigger(null);
        return;
      }
    }
    if (handleAtomicTokenKey(event, props.textareaRef.current, props.value, tokens, updateValue)) {
      setTrigger(null);
      return;
    }
    props.onKeyDown(event);
  }

  const activeDescendant = trigger && options[activeOption] ? `${listboxId}-${safeDomId(options[activeOption]!.id)}` : undefined;
  return (
    <div className="structured-composer-root">
      <MarkdownComposerEditor
        value={props.value}
        inputRef={props.textareaRef}
        tokens={tokens}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        ariaLabel={props.ariaLabel}
        ariaKeyShortcuts={props.ariaKeyShortcuts}
        placeholder={props.placeholder}
        suggestion={props.suggestion}
        completion={props.completion}
        onCompletionActiveChange={props.onCompletionActiveChange}
        language={props.language}
        listboxId={trigger ? listboxId : undefined}
        activeDescendant={activeDescendant}
        onChange={updateValue}
        onSelect={updateTrigger}
        onKeyDown={handleKeyDown}
        onPaste={props.onPaste}
        onCompositionStart={() => {
          composingRef.current = true;
          setTrigger(null);
          return props.onCompositionStart?.();
        }}
        onCompositionEnd={(value, caret) => {
          composingRef.current = false;
          // 上屏文本可能已在组合期间同步，结束事件仍须用最终光标重新计算候选。
          setTrigger(caret === null || props.disabled ? null : findTrigger(value, caret));
          return props.onCompositionEnd?.(value);
        }}
        onBlur={(value) => {
          composingRef.current = false;
          setTrigger(null);
          return props.onBlur?.(value);
        }}
      />
      {tokens.some((token) => token.kind === 'expert') ? (
        <details className="expert-round-settings">
          <summary>{zh ? '本轮接收成员' : 'Recipients'}</summary>
          <p>
            {zh
              ? '回复显示在当前任务或会话中；点名表示接收对象，不是私人消息。成员共用当前会话设置。'
              : 'Replies appear in this conversation. Mentions select recipients, not private visibility. Members use the current conversation settings.'}
          </p>
          {tokens
            .filter((token) => token.kind === 'expert')
            .map((token) => {
              /** 已选成员保持稳定身份，移除时同步清理正文标签。 */
              const employee = employees.find((candidate) => candidate.id === token.stableId);
              return (
                <div key={token.id} className="expert-round-member">
                  {employee ? <DigitalEmployeeAvatar {...employee} /> : null}
                  <span>{employee?.name ?? token.label}</span>
                  <Button
                    unstyled
                    type="button"
                    disabled={props.disabled}
                    aria-label={zh ? `移除${employee?.name ?? token.label}` : `Remove ${employee?.name ?? token.label}`}
                    onClick={() => updateValue(`${props.value.slice(0, token.start)}${props.value.slice(token.end)}`, token.start)}
                  >
                    {zh ? '移除' : 'Remove'}
                  </Button>
                </div>
              );
            })}
        </details>
      ) : null}
      <MotionPresence>
        {trigger && !props.disabled ? (
          <PopoverSurface ref={menuRef} className="structured-composer-menu" id={listboxId} role="listbox" aria-label={trigger.kind === '@' ? (zh ? '选择数字员工' : 'Select digital employees') : zh ? '选择命令' : 'Select command'}>
            {options.map((option, index) => (
              <div
                id={`${listboxId}-${safeDomId(option.id)}`}
                key={option.id}
                role="option"
                aria-selected={index === activeOption}
                aria-disabled={option.disabled || undefined}
                className="structured-composer-option"
                data-active={index === activeOption ? 'true' : 'false'}
                data-disabled={option.disabled ? 'true' : 'false'}
                onPointerMove={() => {
                  if (!option.disabled) setActiveOption(index);
                }}
                onMouseDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  choose(option);
                }}
              >
                <div className="structured-composer-option-heading">
                  <strong>{option.label}</strong>
                  {option.token?.kind === 'plugin' || option.token?.kind === 'plugin-skill' ? <span className="structured-composer-option-group">{option.group}</span> : null}
                </div>
                <small>{option.disabledReason || option.detail}</small>
              </div>
            ))}
            {options.length === 0 ? (
              <p className="structured-composer-empty" role="status">
                {trigger.kind === '@'
                  ? employeeError || (loadingEmployees ? (zh ? '正在加载数字员工…' : 'Loading digital employees…') : zh ? '没有匹配的数字员工' : 'No matching digital employees')
                  : catalogError || (zh ? '没有匹配的命令或扩展' : 'No matching commands or extensions')}
              </p>
            ) : null}
          </PopoverSurface>
        ) : null}
      </MotionPresence>
    </div>
  );
}

/** 按标签原位置保留显式调用意图，并继续独立提交展示文本和结构化引用。 */
export function selectionFromTokens(value: string, tokens: StructuredToken[]): StructuredComposerSelection {
  const ordered = [...tokens].sort((left, right) => left.start - right.start);
  let cursor = 0;
  let promptText = '';
  for (const token of ordered) {
    promptText += value.slice(cursor, token.start) + (token.invocation ?? '');
    cursor = token.end;
  }
  promptText += value.slice(cursor);
  return {
    displayText: value,
    // 空格、制表符和行尾双空格具有 Markdown 语义，不能为清理标签间距而压缩正文。
    promptText,
    expertMentions: ordered.filter((token) => token.kind === 'expert').map((token) => ({ employeeId: token.stableId })),
    skillReferences: ordered.filter((token) => token.kind === 'skill').map((token) => ({ id: token.stableId })),
    pluginReferences: ordered.filter((token) => token.kind === 'plugin' || token.kind === 'plugin-skill').map((token) => ({ kind: token.kind === 'plugin' ? ('plugin' as const) : ('skill' as const), id: token.stableId })),
    computerUseRequested: ordered.some((token) => token.kind === 'computer'),
    composerTokens: ordered,
  };
}

function findTrigger(value: string, caret: number): TriggerRange | null {
  const before = value.slice(0, caret);
  const match = /(^|\s)([/@])([^\s/@]*)$/u.exec(before);
  if (!match) return null;
  const prefixLength = match[1]?.length ?? 0;
  const start = match.index + prefixLength;
  return { kind: match[2] as '@' | '/', start, end: caret, query: match[3] ?? '' };
}

/** 完整名称、名称前缀、名称包含、描述命中依次降低优先级。 */
function commandMatchRank(label: string, query: string): number {
  /** 显示名称可带命令前缀和扩展命名空间。 */
  const qualified = label.replace(/^\//u, '').toLocaleLowerCase();
  /** 允许用技能本名找到带命名空间的命令。 */
  const name = qualified.split(/[:/]/u).at(-1) ?? qualified;
  if (qualified === query || name === query) return 0;
  if (qualified.startsWith(query) || name.startsWith(query)) return 1;
  return qualified.includes(query) ? 2 : 3;
}

/** 只移动菜单自身的滚动位置，优先露出高亮项的命令名。 */
function revealCommandOption(menu: HTMLDivElement | null, index: number): void {
  /** 菜单按候选顺序渲染，高亮索引直接定位子项。 */
  const option = menu?.children.item(index);
  if (!menu || !(option instanceof HTMLElement)) return;
  /** 超出窗口高度的候选从标题开始显示。 */
  const top = option.offsetTop;
  /** 单行候选的高度足够时，保留底部的整段说明。 */
  const bottom = top + option.offsetHeight;
  if (top < menu.scrollTop || option.offsetHeight >= menu.clientHeight) menu.scrollTop = top;
  else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
}

/** 保留正文编辑范围外的引用，并更新后续标签的位置。 */
export function reconcileTokens(previousValue: string, nextValue: string, tokens: StructuredToken[]): StructuredToken[] {
  if (tokens.length === 0) return tokens;
  let prefix = 0;
  while (prefix < previousValue.length && prefix < nextValue.length && previousValue[prefix] === nextValue[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < previousValue.length - prefix && suffix < nextValue.length - prefix && previousValue[previousValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]) suffix += 1;
  const previousEnd = previousValue.length - suffix;
  const delta = nextValue.length - previousValue.length;
  return tokens
    .flatMap((token) => {
      if (token.end <= prefix) return [token];
      if (token.start >= previousEnd) return [{ ...token, start: token.start + delta, end: token.end + delta }];
      return [];
    })
    .filter((token) => nextValue.slice(token.start, token.end) === token.label);
}

/** 标签按原文坐标整体移动或删除，避免只留下半个结构化身份。 */
function handleAtomicTokenKey(event: KeyboardEvent<HTMLDivElement>, input: ComposerInputHandle | null, value: string, tokens: StructuredToken[], update: (value: string, caret: number) => void): boolean {
  if (!input) return false;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  if (event.key === 'ArrowLeft' && start === end) {
    const token = tokens.find((candidate) => start > candidate.start && start <= candidate.end);
    if (!token) return false;
    event.preventDefault();
    input.setSelectionRange(token.start, token.start);
    return true;
  }
  if (event.key === 'ArrowRight' && start === end) {
    const token = tokens.find((candidate) => start >= candidate.start && start < candidate.end);
    if (!token) return false;
    event.preventDefault();
    input.setSelectionRange(token.end, token.end);
    return true;
  }
  if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
  const overlapped = tokens.filter((token) => (start === end ? (event.key === 'Backspace' ? start > token.start && start <= token.end : start >= token.start && start < token.end) : token.start < end && token.end > start));
  if (overlapped.length === 0) return false;
  event.preventDefault();
  let removeStart = Math.min(start, ...overlapped.map((token) => token.start));
  let removeEnd = Math.max(end, ...overlapped.map((token) => token.end));
  if (removeEnd < value.length && value[removeEnd] === ' ') removeEnd += 1;
  else if (removeStart > 0 && value[removeStart - 1] === ' ') removeStart -= 1;
  update(`${value.slice(0, removeStart)}${value.slice(removeEnd)}`, removeStart);
  requestAnimationFrame(() => input.setSelectionRange(removeStart, removeStart));
  return true;
}

function firstEnabledOption(options: MenuOption[]): number {
  const index = options.findIndex((option) => !option.disabled);
  return index < 0 ? 0 : index;
}

function nextEnabledOption(options: MenuOption[], current: number, direction: 1 | -1): number {
  if (options.length === 0) return 0;
  for (let offset = 1; offset <= options.length; offset += 1) {
    const index = (current + direction * offset + options.length) % options.length;
    if (!options[index]?.disabled) return index;
  }
  return current;
}

function createTokenId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `composer-token-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function safeDomId(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9_-]/gu, '-');
}
