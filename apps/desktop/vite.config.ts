import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** 普通渲染模块按此体积分块；有初始化依赖的运行库单独保留完整共享模块。 */
const rendererChunkTargetBytes = 360 * 1024;

export default defineConfig(({ command }) => ({
  root: '.',
  // Electron 打包后通过 file:// 加载 index.html，必须使用相对资源路径，避免 /assets 指向磁盘根目录导致白屏。
  base: './',
  // 启动入口含一次性宿主初始化，不可作为 Fast Refresh 边界重复执行。
  plugins: [react(command === 'serve' ? { exclude: /\/src\/renderer\/main\.tsx$/ } : {})],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    // 保留匹配构建的错误栈映射，不向运行时脚本添加 sourceMappingURL。
    sourcemap: 'hidden',
    rolldownOptions: {
      output: {
        codeSplitting: {
          maxSize: rendererChunkTargetBytes,
          groups: [
            {
              // Vite 预加载助手也要独立，避免它把 Markdown 等业务运行库重新带回启动入口。
              name: 'startup-runtime',
              test: /(?:src[\\/]renderer[\\/]bootstrap\.ts$|vite\/preload-helper\.js$)/u,
              priority: 110,
            },
            {
              name: 'react-runtime',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/u,
              priority: 100,
            },
            {
              // 会话正文与文件预览共用同一 Markdown 运行时，保持其内部模块在同一代码包中。
              name: 'markdown-runtime',
              test: /node_modules[\\/](?:markstream-react|markstream-core|stream-markdown-parser|markdown-it(?:-[^\\/]+)?|linkify-it|mdurl|uc\.micro|entities|punycode\.js|@floating-ui[\\/][^\\/]+|clsx)[\\/]/u,
              priority: 95,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // Mermaid 共享模块之间含初始化依赖，拆分会在首次加载时调用尚未初始化的函数。
              // 只合并主入口与共享模块，各图表类型继续按需加载，避免把所有图表放入首屏。
              name: 'mermaid-runtime',
              test: /node_modules[\\/]mermaid[\\/]dist[\\/](?:mermaid\.core\.mjs$|chunks[\\/]mermaid\.core[\\/]chunk-[^\\/]+\.mjs$)/u,
              priority: 94,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // Streamdown 与 unified/mdast/unist 存在模块顶层初始化依赖，必须保持同一分块，避免按体积切分形成循环依赖。
              name: 'streamdown-runtime',
              test: /node_modules[\\/](?:streamdown|remend|marked|tailwind-merge|unified|vfile(?:-[^\\/]+)?|trough|bail|zwitch|devlop|ccount|extend|is-plain-obj|longest-streak|markdown-table|parse5|property-information|web-namespaces|hastscript|html-url-attributes|html-void-elements|inline-style-parser|style-to-object|trim-lines|comma-separated-tokens|space-separated-tokens|decode-named-character-reference|escape-string-regexp|estree-util-[^\\/]+|remark(?:-[^\\/]+)?|rehype(?:-[^\\/]+)?|mdast-util-[^\\/]+|hast-util-[^\\/]+|unist-util-[^\\/]+|micromark(?:-[^\\/]+)?)[\\/]/u,
              priority: 93,
              maxSize: 4 * 1024 * 1024,
            },
            {
              // CodeMirror 与 Lezer 存在双向运行时引用，必须保持同一分块，避免体积拆分后构造器尚未初始化。
              name: 'code-editor-runtime',
              test: /node_modules[\\/](?:codemirror|@codemirror[\\/][^/]+|@lezer[\\/][^/]+|crelt|style-mod|w3c-keyname)[\\/]/u,
              priority: 96,
              // maxSize 依据压缩前模块体积切分；2 MiB 会把最终约 1.1 MiB 的运行时拆成循环依赖分块。
              // 提高内部切分阈值后，产物仍低于仓库 2 MiB 的实际单文件门禁，同时保证构造器初始化顺序。
              maxSize: 8 * 1024 * 1024,
            },
            {
              name: 'floating-ui-runtime',
              test: /node_modules[\\/]@floating-ui[\\/]/u,
              priority: 90,
            },
            {
              name: 'icon-runtime',
              test: /node_modules[\\/]@phosphor-icons[\\/]react[\\/]/u,
              priority: 80,
            },
            {
              name: 'session-workspace',
              test: /src[\\/]renderer[\\/]session[\\/]/u,
              priority: 60,
            },
            {
              name: 'task-workspace',
              test: /src[\\/]renderer[\\/]task[\\/]/u,
              priority: 50,
            },
            {
              name: 'settings-workspace',
              test: /src[\\/]renderer[\\/](?:settings|release)[\\/]/u,
              priority: 40,
            },
            {
              name: 'vendor-runtime',
              test: /node_modules[\\/]/u,
              priority: 20,
            },
            {
              name: 'renderer-runtime',
              // 源码预览与高亮重模块必须保留为动态入口；renderer-runtime 若吞入它们，Vite 会重新在首屏预加载全部语法解析器。
              // 轻量启动入口也必须独立，否则业务模块初始化失败会发生在错误捕获之前。
              test: /src[\\/]renderer[\\/](?!bootstrap\.ts$|code[\\/](?:CodeEditor|CodeDiffView|ConflictCodeEditor|SourceCodePreview|sourceLanguageRegistry)\.(?:ts|tsx)$)/u,
              priority: 10,
            },
          ],
        },
      },
    },
  },
}));
