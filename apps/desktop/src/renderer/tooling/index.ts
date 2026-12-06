import { lazy } from 'react';
/** 自动化页面只在用户打开时加载。 */
const AutomationsWorkspace = lazy(() => import('./tools/AutomationsWorkspace.js').then((module) => ({ default: module.AutomationsWorkspace })));

/** 扩展管理不参与本地主页模块加载。 */
const ExtensionsWorkspace = lazy(() => import('./tools/ExtensionsWorkspace.js').then((module) => ({ default: module.ExtensionsWorkspace })));

/** 桌面渲染端唯一的 Zeus 组装入口，不向工具页暴露工作台内部状态。 */
export const toolPages = { automations: AutomationsWorkspace, extensions: ExtensionsWorkspace } as const;
