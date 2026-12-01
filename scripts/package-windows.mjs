#!/usr/bin/env node
/* global process, console */
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFile, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { generateReleaseManifest } from './generate-release-manifest.mjs';
import { assertPackagedPreloadEntrypoint, assertPackagedRendererEntrypoint } from './verify-packaged-app-health.mjs';
import { archivePackageSymbols } from './archive-package-symbols.mjs';

/** 所有路径固定到当前工作树，不依赖调用终端的目录。 */
const root = resolve(import.meta.dirname, '..');
/** 显式编译模式只检查原生产物，安装器由普通或正式打包入口生成。 */
const compileOnly = process.argv.includes('--compile-only');
/** 每个架构由原生 Windows runner 构建，避免把 x64 DLL 放进 ARM 包。 */
const arch = process.arch;
/** 当前 pnpm 入口由包脚本传入，Windows 不经过 cmd 的二次参数解析。 */
const pnpmEntry = process.env.npm_execpath;
/** 当前包使用的 Electron 版本及应用版本只有根清单这一来源。 */
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
/** Windows 安装器统一使用正式 Zeus 身份和输出目录。 */
const output = resolve(root, process.env.ZEUS_PACKAGE_OUTPUT_DIR || 'dist');
/** 签名取决于实际凭据，不决定产品身份；显式配置的凭据失败时禁止降级。 */
const requireSignature = Boolean(process.env.WIN_CSC_LINK?.trim() || process.env.CSC_LINK?.trim());

if (process.platform !== 'win32' || !['x64', 'arm64'].includes(arch)) throw new Error('Windows 安装包必须在对应架构的原生 Windows 上构建。');
if (!pnpmEntry || !/\.(?:c?js|mjs)$/u.test(pnpmEntry)) throw new Error('请通过 pnpm package:windows 执行构建。');
await mkdir(output, { recursive: true });
await run(process.execPath, [pnpmEntry, 'build']);
if (compileOnly) {
  await assertNativeArchitecture(join(root, 'apps/desktop/dist/native'));
  console.log('Windows 编译与原生 PE 架构检查通过；未生成安装器。');
  process.exit(0);
}
/** 使用已安装的 electron-builder，禁止在打包时联网拉取另一个版本。 */
const require = createRequire(import.meta.url);
// ponytail: 当前 Windows 依赖中仅 node-pty 需要 Electron rebuild；若新增其他带 binding.gyp 的原生依赖需同步纳入缓存或移除 npmRebuild=false。
const nodePtyCache = await restoreWindowsNodePtyRebuild(manifest.devDependencies.electron);
await run(
  process.execPath,
  [
    require.resolve('electron-builder/cli.js'),
    '--win',
    '--' + arch,
    '--publish',
    'never',
    '--config',
    'electron-builder.windows.yml',
    `--config.electronVersion=${manifest.devDependencies.electron}`,
    `--config.directories.output=${output}`,
    `--config.forceCodeSigning=${requireSignature}`,
    ...(nodePtyCache.cached ? ['--config.npmRebuild=false'] : []),
  ],
  join(root, 'apps/desktop'),
);
if (!nodePtyCache.cached) await saveWindowsNodePtyRebuild(nodePtyCache);
/** 安装器必须实际存在且非空；原生资源必须出现在解包后的物理目录。 */
const installerName = `Zeus-${manifest.version}-win32-${arch}.exe`;
if ((await stat(join(output, installerName))).size === 0) throw new Error('Windows 安装器为空。');
/** electron-builder 对非 x64 目标使用架构后缀。 */
const unpacked = join(output, arch === 'x64' ? 'win-unpacked' : `win-${arch}-unpacked`);
/** Windows 与 macOS 共用页面和沙箱 preload 检查，不能只检查原生二进制。 */
const asarPath = join(unpacked, 'resources/app.asar');
assertPackagedRendererEntrypoint(asarPath);
assertPackagedPreloadEntrypoint(asarPath);
await assertNativeArchitecture(join(unpacked, 'resources/native'));
await assertPeArchitecture(join(unpacked, 'Zeus.exe'), arch);
/** 产品身份始终为 Zeus；使用当前 PowerShell 自带模块，避免继承其他版本的模块路径。 */
await run(
  'powershell.exe',
  [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$ErrorActionPreference='Stop'; $env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules'); $requireSignature=${requireSignature ? '$true' : '$false'}; $main=Get-Item -LiteralPath (Join-Path $env:ZEUS_VERIFY_APP 'Zeus.exe'); if ($main.VersionInfo.ProductName -cne 'Zeus') { throw 'Windows installer must use the Zeus product identity' }; $files=@($env:ZEUS_VERIFY_INSTALLER,$main.FullName); if ($requireSignature) { $files+=@(Get-ChildItem -LiteralPath (Join-Path $env:ZEUS_VERIFY_APP 'resources/native') -Recurse -File | Where-Object { $_.Extension -in '.exe','.dll','.node' } | ForEach-Object { $_.FullName }); $subject=$null; foreach($file in $files) { $s=Get-AuthenticodeSignature -LiteralPath $file; if ($s.Status -ne 'Valid') { throw ('Windows signature is invalid: '+$file) }; if ($null -eq $subject) { $subject=$s.SignerCertificate.Subject }; if ($s.SignerCertificate.Subject -ne $subject) { throw ('Windows publisher mismatch: '+$file) } } } else { foreach($file in $files) { if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned') { throw ('Windows unsigned artifact has an unexpected signature: '+$file) } } }; $runtime=Get-Item -LiteralPath (Join-Path $env:ZEUS_VERIFY_APP 'resources/native/ZeusWindowsRuntime.exe'); if ($runtime.VersionInfo.InternalName -cne 'ZeusWindowsRuntime') { throw 'Windows runtime component identity is invalid' }`,
  ],
  root,
  { ZEUS_VERIFY_INSTALLER: join(output, installerName), ZEUS_VERIFY_APP: unpacked },
);
await generateReleaseManifest({ version: manifest.version, platform: 'win32', distDir: output, outputPath: join(output, `zeus-release-manifest-win32-${arch}.json`), signed: requireSignature });
/** 在最终安装器签名和校验完成后保存对应定位文件。 */
const symbols = await archivePackageSymbols({ asarPath, outputRoot: output, platform: 'win32', arch, variant: 'release', installerPaths: [join(output, installerName)] });
console.log(`Zeus 定位文件已归档：${symbols}`);
console.log(`Windows Zeus ${requireSignature ? '已签名' : '未签名'}正式安装包已生成：${join(output, installerName)}`);

/** 构建命令直接传参，输出由调用方保存到构建日志。 */
async function run(command, args, cwd = root, extraEnvironment = {}) {
  await new Promise((resolveRun, rejectRun) => {
    /** 无证书时关闭自动证书发现；正式产品身份与签名状态分别设置。 */
    const environment = { ...process.env, ...extraEnvironment, ...(requireSignature ? {} : { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }), ZEUS_PACKAGE_VARIANT: 'release', ZEUS_RELEASE_BUILD: '1' };
    /** 当前步骤拥有的唯一构建进程。 */
    const child = spawn(command, args, { cwd, env: environment, stdio: 'inherit', windowsHide: true });
    child.once('error', rejectRun);
    child.once('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`${command} 执行失败：${code}`))));
  });
}

/** 编译检查和正式打包共用相同原生资源架构门禁。 */
async function assertNativeArchitecture(directory) {
  for (const name of ['ZeusWindowsRuntime.exe', 'zeus-windows-security.exe', 'ZeusGitAskpass.exe', 'cua-driver.exe']) await assertPeArchitecture(join(directory, name), arch);
  for (const name of ['cua_driver_sdk.dll', 'cua_driver_node_runtime.node']) await assertPeArchitecture(join(directory, `node_modules/@trycua/cua-driver-win32-${arch}-msvc`, name), arch);
}

/** Windows node-pty rebuild 必须产出的原生二进制集合。 */
const requiredNodePtyReleaseFiles = ['conpty.node', 'conpty_console_list.node', 'pty.node', 'winpty-agent.exe', 'winpty.dll'];

/** 解析 node-pty 真实目录并按 Electron 版本、补丁与架构计算精确缓存身份。 */
async function resolveWindowsNodePtyCacheInputs(electronVersion) {
  try {
    const aiRuntimeRequire = createRequire(join(root, 'packages/ai-runtime/package.json'));
    const ptyPackagePath = await realpath(aiRuntimeRequire.resolve('node-pty/package.json'));
    const ptyDir = dirname(ptyPackagePath);
    const ptyVersion = JSON.parse(await readFile(ptyPackagePath, 'utf8')).version;
    const patchRelativePath = manifest.pnpm?.patchedDependencies?.[`node-pty@${ptyVersion}`];
    const patchSha256 = patchRelativePath ? sha256Bytes(await readFile(join(root, patchRelativePath))) : null;
    const inputSha256 = sha256Bytes(JSON.stringify({ platform: 'win32', arch, electronVersion, ptyVersion, patchSha256 }));
    const cacheDir = join(root, '.tmp/windows-node-pty-cache', arch);
    return {
      ptyDir,
      releaseDir: join(ptyDir, 'build/Release'),
      cacheDir,
      cachedReleaseDir: join(cacheDir, 'Release'),
      receiptPath: join(cacheDir, 'build-receipt.json'),
      inputSha256,
    };
  } catch {
    return null;
  }
}

/** 命中已校验的 node-pty rebuild 成品时回填 build/Release，跳过 90~110 秒重复编译。 */
async function restoreWindowsNodePtyRebuild(electronVersion) {
  const inputs = await resolveWindowsNodePtyCacheInputs(electronVersion);
  if (!inputs) return { cached: false, inputs: null };
  try {
    const receipt = JSON.parse(await readFile(inputs.receiptPath, 'utf8'));
    if (receipt.inputSha256 !== inputs.inputSha256 || !Array.isArray(receipt.files) || receipt.files.length < requiredNodePtyReleaseFiles.length) return { cached: false, inputs };
    const recordedNames = new Set(receipt.files.map((entry) => entry.name));
    if (!requiredNodePtyReleaseFiles.every((name) => recordedNames.has(name))) return { cached: false, inputs };
    for (const entry of receipt.files) {
      if (typeof entry.name !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(entry.name)) return { cached: false, inputs };
      const cachedFilePath = join(inputs.cachedReleaseDir, entry.name);
      if (sha256Bytes(await readFile(cachedFilePath)) !== entry.sha256) return { cached: false, inputs };
      if (/\.(?:node|dll|exe)$/iu.test(entry.name)) await assertPeArchitecture(cachedFilePath, arch);
    }
    await rm(inputs.releaseDir, { recursive: true, force: true });
    await mkdir(inputs.releaseDir, { recursive: true });
    for (const entry of receipt.files) {
      await copyFile(join(inputs.cachedReleaseDir, entry.name), join(inputs.releaseDir, entry.name));
    }
    console.log(`Windows node-pty Electron rebuild 缓存命中（${receipt.files.length} 个二进制），跳过重复编译。`);
    return { cached: true, inputs };
  } catch {
    return { cached: false, inputs };
  }
}

/** 编译完成后保存通过架构校验的 node-pty Release 二进制，供后续同 Electron 版本复用。 */
async function saveWindowsNodePtyRebuild(cacheState) {
  const inputs = cacheState.inputs;
  if (!inputs) return;
  try {
    const entries = (await readdir(inputs.releaseDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:node|dll|exe)$/iu.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    if (!requiredNodePtyReleaseFiles.every((name) => entries.includes(name))) return;
    const files = [];
    for (const name of entries) {
      const sourcePath = join(inputs.releaseDir, name);
      await assertPeArchitecture(sourcePath, arch);
      files.push({ name, sha256: sha256Bytes(await readFile(sourcePath)) });
    }
    await rm(inputs.cacheDir, { recursive: true, force: true });
    await mkdir(inputs.cachedReleaseDir, { recursive: true });
    for (const file of files) {
      await copyFile(join(inputs.releaseDir, file.name), join(inputs.cachedReleaseDir, file.name));
    }
    await writeFile(inputs.receiptPath, JSON.stringify({ inputSha256: inputs.inputSha256, files }));
    console.log(`Windows node-pty rebuild 成品已写入缓存目录：${inputs.cacheDir}`);
  } catch (error) {
    console.warn(`跳过写入 Windows node-pty rebuild 缓存：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 计算二进制摘要用于缓存收据校验。 */
function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 校验实际 PE 头，文件名和打包参数不能替代二进制架构事实。 */
async function assertPeArchitecture(path, architecture) {
  /** 有界读取 PE 头，避免把大型 .NET 单文件程序全部加载进内存。 */
  const handle = await open(path, 'r');
  try {
    const dos = Buffer.alloc(64);
    if ((await handle.read(dos, 0, dos.length, 0)).bytesRead !== 64 || dos.readUInt16LE(0) !== 0x5a4d) throw new Error(`Windows 二进制格式无效：${path}`);
    const pe = Buffer.alloc(6);
    if ((await handle.read(pe, 0, pe.length, dos.readUInt32LE(60))).bytesRead !== 6 || pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== (architecture === 'arm64' ? 0xaa64 : 0x8664))
      throw new Error(`Windows 二进制架构与 ${architecture} 不一致：${path}`);
  } finally {
    await handle.close();
  }
}
