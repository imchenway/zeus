#!/usr/bin/env node
/* global console, process */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { requireReleaseManifestSignature } from '../packages/local-server/src/releaseManifestSignature.ts';
import { commandFailureDetail, commandResultSucceeded, githubAuthenticationRecoveryHint, isTransientRemoteReadFailure, releaseRemoteReadAttempts, releaseRemoteReadTimeoutMs, runRemoteReadWithRetrySync } from './release-remote-read.mjs';
import {
  parseBoolean,
  readReleaseCdnFiles,
  renderCdnReleaseNotes,
  requiredVersion,
  sha256File,
  sha256Text,
  validateReleaseNotes,
  validateReleaseNotesFile,
  verifyPublicCdnDownload,
  verifyPublicCdnManifest,
  waitForReleaseOperations,
} from './release-script-utils.mjs';
import {
  formatReleaseWorkflowDuration,
  observeReleaseWorkflowExecution,
  readReleaseWorkflowWaitState,
  ReleasePublicationUnconfirmedError,
  releasePublicationUnconfirmedExitCode,
  releaseWorkflowHeartbeatIntervalMs,
  releaseWorkflowPollIntervalMs,
  resolveReleaseWorkflowWaitWindow,
} from './release-workflow-wait-policy.mjs';

/** 从当前脚本位置固定源码和本地证据的根目录。 */
const repositoryRoot = resolve(import.meta.dirname, '..');
/** 正式发布只写入 Zeus 官方仓库。 */
const repository = 'imchenway/zeus';

// 直接运行才进入发布编排；导入回验函数不会触发远端写入。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    /** 保留原始失败详情，并为认证失败补充同一套恢复命令。 */
    const detail = error instanceof Error ? error.message : String(error);
    console.error(detail);
    /** 只有明确的认证失败才引导重新登录，其他故障仍保留原有提示。 */
    const recoveryHint = githubAuthenticationRecoveryHint(detail);
    if (recoveryHint) console.error(`下一步：${recoveryHint}认证通过后，使用原有参数重新执行本发布命令。`);
    process.exitCode = error instanceof ReleasePublicationUnconfirmedError ? releasePublicationUnconfirmedExitCode : 1;
  });
}

/** 编排受控发布或指定候选的只读回验，成功时保存相同格式的凭证。 */
async function main() {
  const releaseVersion = requiredVersion(process.env.RELEASE_VERSION);
  const applyRemote = parseBoolean('APPLY_REMOTE', process.env.APPLY_REMOTE, false);
  /** 只读回验指定版本，不准备候选、不触发 Workflow。 */
  const verifyPublishedOnly = parseBoolean('VERIFY_PUBLISHED_ONLY', process.env.VERIFY_PUBLISHED_ONLY, false);
  const requireAppleDistribution = parseBoolean('REQUIRE_APPLE_DISTRIBUTION', process.env.REQUIRE_APPLE_DISTRIBUTION, false);
  const waitForCompletion = parseBoolean('WAIT_FOR_COMPLETION', process.env.WAIT_FOR_COMPLETION, true);
  const deepVerifyPublicDmg = parseBoolean('DEEP_VERIFY_PUBLIC_DMG', process.env.DEEP_VERIFY_PUBLIC_DMG, false);
  const confirmation = process.env.PUBLISH_CONFIRMATION?.trim() ?? '';
  const tag = `v${releaseVersion}`;
  const outputDirectory = resolveOutputDirectory(releaseVersion);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });

  /** 普通发布与只读回验使用同一套公开资产校验。 */
  const verificationInput = { releaseVersion, tag, outputDirectory, requireAppleDistribution, deepVerifyPublicDmg };
  if (verifyPublishedOnly) {
    if (applyRemote) throw new Error('只读发布回验不能同时启用 APPLY_REMOTE。');
    /** 候选身份必须显式指定，禁止按当前工作树或最新版本猜测。 */
    const headSha = process.env.RELEASE_COMMIT?.trim() ?? '';
    if (!/^[a-f0-9]{40}$/u.test(headSha)) throw new Error('只读发布回验要求 RELEASE_COMMIT 为完整候选提交。');
    /** 说明正文从固定候选读取，允许在后续工作树回验既有版本。 */
    const releaseNotes = gh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repository}/contents/releases/${tag}.md?ref=${headSha}`]);
    validateReleaseNotes(releaseNotes, releaseVersion);
    /** 已发布版本按固定候选判断当时是否启用清单签名。读取失败不能当成旧版本。 */
    const signingScript = ghJson(['api', `repos/${repository}/contents/scripts/sign-release-manifest.mjs?ref=${headSha}`], true);
    if (!signingScript.ok && !/\bHTTP 404\b/u.test(signingScript.error)) throw new Error(`无法核对固定候选的清单签名要求：${signingScript.error}`);
    /** 所有必要公开证据通过后才生成回验凭证。 */
    const verification = await readVerifiedPublishedRelease({ ...verificationInput, headSha, releaseNotes, requireReleaseSignatures: signingScript.ok });
    if (!verification) throw new Error(`目标版本尚未公开：${tag}；本次只读回验未触发发布。`);
    writePublishResult(verification, outputDirectory);
    return;
  }

  const localGateSummaryPath = optionalFile(process.env.LOCAL_GATE_SUMMARY_FILE, 'LOCAL_GATE_SUMMARY_FILE');

  /** 发布前先检查部分上传留下的固定版本身份，避免打包后才发现旧候选占用。 */
  const cdnFiles = await readReleaseCdnFiles(releaseVersion);
  const preflight = collectPreflight({ releaseVersion, tag, requireAppleDistribution, localGateSummaryPath, cdnFiles });
  const planPath = join(outputDirectory, `Zeus-${releaseVersion}-publish-${applyRemote ? 'execution' : 'plan'}.md`);
  writeFileSync(planPath, buildPlan(preflight, { releaseVersion, tag, applyRemote, requireAppleDistribution, waitForCompletion }), { mode: 0o600 });
  console.log(`ZEUS_ARTIFACT_FILE=${planPath}`);

  if (!applyRemote) {
    console.log(`公开发布计划：${planPath}`);
    console.log(preflight.blockers.length === 0 ? '只读前置检查通过；本次未执行任何 Git 或远程写操作。' : `只读前置检查发现 ${preflight.blockers.length} 个阻断项；本次未执行任何 Git 或远程写操作。`);
    /** 只读计划也在终端显示认证恢复步骤，避免用户只能打开计划文件查找。 */
    const recoveryHint = githubAuthenticationRecoveryHint(preflight.blockers.join('\n'));
    if (recoveryHint) console.error(`下一步：${recoveryHint}认证通过后，使用原有参数重新执行本发布命令。`);
    return;
  }

  const expectedConfirmation = `PUBLISH_${tag}`;
  if (confirmation !== expectedConfirmation) {
    throw new Error(`真实公开发布要求 PUBLISH_CONFIRMATION=${expectedConfirmation}。`);
  }
  if (preflight.blockers.length > 0) {
    throw new Error(`公开发布前置检查未通过：\n- ${preflight.blockers.join('\n- ')}\n详细计划：${planPath}`);
  }

  // 先复用前置检查的公开事实，已完成交付不再依赖 Workflow 列表读取。
  const release = preflight.release;
  /** 发布目标一旦完整交付，不因滞后的 Workflow 状态重新触发写入。 */
  const candidateVerificationInput = { ...verificationInput, headSha: preflight.headSha };
  if (release.exists) {
    /** 交付证据与本地凭证写入分别处理，写入失败不能触发新的远端发布。 */
    let existingVerification = null;
    try {
      existingVerification = await verifyPublishedRelease({ ...candidateVerificationInput, release });
    } catch (error) {
      console.warn(`既有版本尚未完成全部公开回验，继续原有发布恢复流程：${error instanceof Error ? error.message : String(error)}`);
    }
    if (existingVerification) {
      writePublishResult(existingVerification, outputDirectory);
      return;
    }
  }
  /** 回执随版本和候选保存，独立执行 release:publish 也能恢复同一次派发。 */
  const receiptDirectory = resolve(repositoryRoot, git(['rev-parse', '--git-common-dir']), 'zeus-release', tag, 'publish');
  const receiptPath = join(receiptDirectory, `workflow-${preflight.headSha}.id`);
  const receipt = existsSync(receiptPath) ? readFileSync(receiptPath, 'utf8').trim() : null;
  // 列表中即使只有一个同 SHA 的运行，也不能据此认定它就是回包丢失的那次派发。
  if (receipt === '') throw new ReleasePublicationUnconfirmedError(`上次派发尚未取得编号，请先核对 GitHub Actions。确认运行后可将其编号填入回执，确认未派发才可移除空回执：${receiptPath}`);
  const dispatchedRun = receipt ? readReleaseRun(Number(receipt), preflight.headSha) : null;
  let workflowRun = resumeReleasePublication(preflight.headSha, cdnFiles.length > 0, dispatchedRun);
  if (!release.exists && !workflowRun) {
    mkdirSync(receiptDirectory, { recursive: true, mode: 0o700 });
    workflowRun = dispatchReleaseWorkflow(tag, preflight.headSha, requireAppleDistribution, receiptPath);
  }
  if (workflowRun) console.log(`Release Workflow：${workflowRun.url}`);

  if (workflowRun && !waitForCompletion) {
    if (!workflowRun.headSha) workflowRun = readReleaseRun(workflowRun.databaseId, preflight.headSha);
    const resultPath = join(outputDirectory, `Zeus-${releaseVersion}-publish-dispatched.md`);
    writeFileSync(resultPath, buildDispatchedResult({ releaseVersion, tag, headSha: preflight.headSha, workflowRun }), { mode: 0o600 });
    console.log(`ZEUS_ARTIFACT_FILE=${resultPath}`);
    return;
  }

  /** Workflow 状态只提供进度，成功收尾必须来自完整公开资产回验。 */
  let verification = workflowRun ? await waitForPublishedRelease(workflowRun, candidateVerificationInput) : await verifyPublishedRelease({ ...candidateVerificationInput, release });
  if (deepVerifyPublicDmg && !verification.deepVerified) {
    // 完整 DMG 回下载是等待结束后的独立验收，保留原有十五分钟下载预算。
    verification = await readVerifiedPublishedRelease({ ...candidateVerificationInput, workflowRun });
    if (!verification) throw new Error(`完整 DMG 回验前无法读取目标公开版本：${tag}`);
  }
  writePublishResult(verification, outputDirectory);
}

/** 保存独立回验凭证，不改写命令历史的退出码或状态。 */
function writePublishResult(verification, outputDirectory) {
  /** 普通发布与只读回验共用同一份交付凭证格式。 */
  const resultPath = join(outputDirectory, `Zeus-${verification.releaseVersion}-publish-result.md`);
  writeFileSync(resultPath, buildPublishResult(verification), { mode: 0o600 });
  console.log(`公开发布与${verification.deepVerified ? '完整 DMG' : '轻量资产'}对账通过：${resultPath}`);
  for (const path of [resultPath, verification.releaseNotesSnapshotPath, verification.manifestSnapshotPath, verification.windowsManifestSnapshotPath]) {
    console.log(`ZEUS_ARTIFACT_FILE=${path}`);
  }
}

function collectPreflight(input) {
  const blockers = [];
  const headSha = git(['rev-parse', 'HEAD']);
  const branch = git(['branch', '--show-current']) || '(detached HEAD)';
  const worktreeStatus = git(['status', '--short']);
  const originUrl = git(['remote', 'get-url', 'origin']);
  const remoteMainSha = resolveRemoteReference('refs/heads/main');
  const localTagSha = resolveLocalTagSha(input.tag);
  const remoteTagSha = resolveRemoteTagSha(input.tag);
  const ghAuth = captureRemoteRead('检查 GitHub CLI 登录状态', 'gh', ['auth', 'status', '--hostname', 'github.com'], { allowFailure: true });
  const release = readRelease(input.tag);
  const ciRun = findSuccessfulCiRun(headSha);
  const workflow = readReleaseWorkflow();
  /** 严格 Apple 分发才需要读取签名和公证凭据的配置状态。 */
  const secretsRead = input.requireAppleDistribution ? readActionSecretNames() : { names: new Set(), error: null };
  const secretNames = secretsRead.names;
  const releaseNotesPath = join(repositoryRoot, 'releases', `${input.tag}.md`);
  let packageVersion = null;
  let desktopVersion = null;

  if (branch !== 'main') blockers.push(`当前分支必须是 main，实际为 ${branch}`);
  if (worktreeStatus) blockers.push('工作区必须干净');
  if (!isExpectedOrigin(originUrl)) blockers.push(`origin 不是 ${repository}：${originUrl}`);
  if (!remoteMainSha) blockers.push('无法读取 origin/main 远程提交');
  else if (remoteMainSha !== headSha) blockers.push(`本地 HEAD 与 origin/main 不一致：local=${headSha} remote=${remoteMainSha}`);
  if (ghAuth.status !== 0) blockers.push(`GitHub CLI 未完成可用登录：${commandFailureDetail(ghAuth)}`);

  try {
    packageVersion = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).version;
    desktopVersion = JSON.parse(readFileSync(join(repositoryRoot, 'apps', 'desktop', 'package.json'), 'utf8')).version;
    if (packageVersion !== input.releaseVersion || desktopVersion !== input.releaseVersion) {
      blockers.push(`包版本必须均为 ${input.releaseVersion}：root=${packageVersion ?? 'missing'} desktop=${desktopVersion ?? 'missing'}`);
    }
  } catch (error) {
    blockers.push(`无法读取包版本：${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    validateReleaseNotesFile(releaseNotesPath, input.releaseVersion);
  } catch (error) {
    blockers.push(error instanceof Error ? error.message : String(error));
  }

  if (input.localGateSummaryPath) {
    try {
      validateLocalGateSummary(input.localGateSummaryPath, input.releaseVersion, headSha);
    } catch (error) {
      blockers.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (!workflow.active) blockers.push(`Release Workflow 不可用：${workflow.detail}`);
  if (secretsRead.error) {
    blockers.push(`无法读取 GitHub Actions Secrets：${secretsRead.error}`);
  } else if (input.requireAppleDistribution) {
    for (const name of ['MACOS_CERTIFICATE', 'MACOS_CERTIFICATE_PASSWORD']) {
      if (!secretNames.has(name)) blockers.push(`严格 Apple 分发缺少 ${name}`);
    }
    const hasAppleId = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'].every((name) => secretNames.has(name));
    const hasApiKey = ['APPLE_API_KEY_P8', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'].every((name) => secretNames.has(name));
    if (!hasAppleId && !hasApiKey) blockers.push('严格 Apple 分发缺少一组完整公证凭据');
  }

  if (localTagSha && localTagSha !== headSha) blockers.push(`本地标签 ${input.tag} 指向其他提交：${localTagSha}`);
  if (remoteTagSha && remoteTagSha !== headSha) blockers.push(`远程标签 ${input.tag} 指向其他提交：${remoteTagSha}`);
  for (const file of input.cdnFiles) {
    if (file.sourceCommit !== headSha) blockers.push(`CDN ${input.tag}/${file.fileName} 已绑定其他候选 ${file.sourceCommit}；请通过 pnpm release 为修复提交准备新版本。`);
  }
  if (release.exists && (!remoteTagSha || remoteTagSha !== headSha)) blockers.push(`GitHub Release ${input.tag} 存在，但远程标签未指向候选提交`);
  if (release.exists && (release.data.isDraft || release.data.isPrerelease)) blockers.push(`GitHub Release ${input.tag} 仍是草稿或预发布`);
  if (release.error) blockers.push(`无法确认 GitHub Release 是否存在：${release.error}`);

  return {
    blockers,
    headSha,
    branch,
    worktreeStatus,
    originUrl,
    remoteMainSha,
    localTagSha,
    remoteTagSha,
    ghAuthenticated: ghAuth.status === 0,
    release,
    ciRun,
    workflow,
    secretNames: [...secretNames].sort(),
    releaseNotesPath,
    localGateSummaryPath: input.localGateSummaryPath,
    packageVersion,
    desktopVersion,
  };
}

/** 说明同一候选的并行构建、公开资产范围和远端写入前置条件。 */
function buildPlan(preflight, input) {
  return [
    `# Zeus ${input.releaseVersion} 公开发布${input.applyRemote ? '执行前置' : '计划'}`,
    '',
    '## 候选事实',
    '',
    `- 标签：${input.tag}`,
    `- 分支：${preflight.branch}`,
    `- 候选提交：${preflight.headSha}`,
    `- origin/main：${preflight.remoteMainSha || '未读取到'}`,
    `- 根包／桌面包版本：${preflight.packageVersion ?? '未读取到'} / ${preflight.desktopVersion ?? '未读取到'}`,
    `- Release notes：${preflight.releaseNotesPath}`,
    `- 本地快速检查摘要：${preflight.localGateSummaryPath || '未提供'}`,
    `- main CI：${preflight.ciRun ? `${preflight.ciRun.conclusion} ${preflight.ciRun.url}` : '未完成；快速发布不串行等待'}`,
    `- 本地／远程标签：${preflight.localTagSha || '无'} / ${preflight.remoteTagSha || '无'}`,
    `- GitHub Release：${preflight.release.exists ? preflight.release.data.url : '无'}`,
    `- GitHub CLI 登录：${preflight.ghAuthenticated ? '可用' : '不可用'}`,
    `- Release Workflow：${preflight.workflow.active ? '可用' : '不可用'}`,
    `- Actions Secrets 名称：${input.requireAppleDistribution ? preflight.secretNames.join(', ') || '无可见配置' : '当前分发模式无需读取'}`,
    '',
    '## 执行开关',
    '',
    `- APPLY_REMOTE：${input.applyRemote ? 'true' : 'false'}`,
    `- REQUIRE_APPLE_DISTRIBUTION：${input.requireAppleDistribution ? 'true' : 'false'}`,
    `- WAIT_FOR_COMPLETION：${input.waitForCompletion ? 'true' : 'false'}`,
    '',
    '## 阻断项',
    '',
    ...(preflight.blockers.length > 0 ? preflight.blockers.map((blocker) => `- ${blocker}`) : ['- 无。']),
    '',
    githubAuthenticationRecoveryHint(preflight.blockers.join('\n')),
    '## 受控写操作',
    '',
    `1. 仅在阻断项为空、APPLY_REMOTE=true 且确认值精确为 PUBLISH_${input.tag} 时继续。`,
    '2. 以精确候选 SHA 触发 Release Workflow；静态检查、macOS 与 Windows 两个原生架构并行执行。',
    `3. 全部构建和检查通过后，由 Workflow 创建不可变标签 ${input.tag}，上传两端安装包及平台清单。`,
    '4. 读取三份安装包和两份平台清单的服务端摘要，下载两端清单并核对候选、发布说明及 SHA-256。',
    '',
    '## 不在本命令中执行',
    '',
    '- 不创建或合入 PR；候选改动必须在进入本命令前已通过正常代码交付进入 main。',
    '- 不强推、不改写已存在标签、不删除失败发布留下的标签。',
    '- Workflow 在阻塞检查通过前不创建标签；失败后可对同一候选提交幂等重试。',
    '',
  ].join('\n');
}

/** 仅记录工作流已派发，不把尚未回验的两端资产宣称为发布完成。 */
function buildDispatchedResult(input) {
  return [
    `# Zeus ${input.releaseVersion} 公开发布已触发`,
    '',
    `- 标签：${input.tag}`,
    `- 提交：${input.headSha}`,
    `- Workflow：${input.workflowRun.url}`,
    '- 标签将在 Workflow 的阻塞检查及 macOS、Windows 两个架构的正式打包通过后创建。',
    '- WAIT_FOR_COMPLETION=false，本次不声称已完成两端 GitHub Release 或公开产物对账。',
    '- Workflow 结束后应使用同一版本重新执行本命令，完成幂等发布后验证。',
    '',
  ].join('\n');
}

/** 完整核对公开交付证据，缺少或不一致的证据不能被当作成功。 */
export async function verifyPublishedRelease(input) {
  if (input.release.data.tagName !== input.tag || input.release.data.isDraft || input.release.data.isPrerelease) {
    throw new Error(`GitHub Release 状态不符合稳定版要求：tag=${input.release.data.tagName ?? 'missing'} draft=${input.release.data.isDraft} prerelease=${input.release.data.isPrerelease}`);
  }
  // 公开标签与清单必须同时绑定候选，不能只相信 Release 页面或当前工作树。
  if (resolveRemoteTagSha(input.tag, publicVerificationReadOptions(input)) !== input.headSha) {
    throw new Error('公开标签未指向本次候选提交。');
  }
  const releaseNotesPath = join(repositoryRoot, 'releases', `${input.tag}.md`);
  /** 只读模式使用固定候选的说明，普通发布使用本次干净候选的说明。 */
  const releaseNotes = input.releaseNotes ?? readFileSync(releaseNotesPath, 'utf8');
  const expectedNotes = normalizeText(releaseNotes);
  const actualNotes = normalizeText(input.release.data.body ?? '');
  /** 历史候选无此区块；新候选的链接必须已经进入固定提交，不能仅修改远端正文。 */
  const includesCdnDownloads = expectedNotes.includes('<!-- zeus-cdn-downloads -->');
  if (actualNotes !== expectedNotes || (includesCdnDownloads && actualNotes !== normalizeText(renderCdnReleaseNotes(releaseNotes, input.releaseVersion)))) throw new Error('GitHub Release notes 与标签候选的仓库 Release notes 不一致。');

  const expectedDmgName = `Zeus-${input.releaseVersion}-arm64.dmg`;
  /** 完整发行必须同时具有 macOS、Windows 双架构安装器及两份平台清单。 */
  const expectedAssets = new Set([expectedDmgName, 'zeus-release-manifest.json', 'zeus-release-manifest-win32.json', ...['x64', 'arm64'].map((arch) => `Zeus-${input.releaseVersion}-win32-${arch}.exe`)]);
  const actualAssets = input.release.data.assets ?? [];
  const actualAssetNames = new Set(actualAssets.map((asset) => asset.name));
  /** 分别显示缺少和多出的文件，让平台遗漏能够直接定位。 */
  const missingAssets = [...expectedAssets].filter((name) => !actualAssetNames.has(name));
  /** 同一稳定版不接纳未在本次发行契约内声明的额外文件。 */
  const unexpectedAssets = [...actualAssetNames].filter((name) => !expectedAssets.has(name));
  if (actualAssets.length !== expectedAssets.size || missingAssets.length > 0 || unexpectedAssets.length > 0) {
    throw new Error(`GitHub Release 资产集合不一致：缺少=${missingAssets.join(', ') || '无'}；多余=${unexpectedAssets.join(', ') || '无'}；实际=${[...actualAssetNames].join(', ') || 'empty'}`);
  }
  // 所有平台都以 GitHub 服务端元数据为准，缺少摘要不能降级为仅核对文件名。
  for (const asset of actualAssets) {
    if (!/^sha256:[a-f0-9]{64}$/u.test(asset.digest ?? '') || !Number.isSafeInteger(asset.size) || asset.size <= 0) throw new Error(`GitHub 资产缺少可信的服务端 SHA-256 或字节数：${asset.name}`);
  }

  const dmgAsset = actualAssets.find((asset) => asset.name === expectedDmgName);

  const downloadDirectory = mkdtempSync(join(tmpdir(), `zeus-release-public-${input.releaseVersion}-`));
  try {
    /** gh 原生并发下载两份清单，字节和候选身份校验也分别并发执行。 */
    downloadReleaseAsset(input.tag, ['zeus-release-manifest.json', 'zeus-release-manifest-win32.json'], downloadDirectory, publicVerificationReadOptions(input));
    const [macRelease, windowsRelease] = await waitForReleaseOperations(['darwin', 'win32'].map((platform) => readVerifiedPlatformManifest(input, actualAssets, downloadDirectory, platform)));
    const { manifest, manifestPath, manifestSize, manifestSha256 } = macRelease;
    /** macOS 当前仅发布 Apple Silicon DMG，不允许其他记录混入此平台清单。 */
    const manifestArtifact = manifest.artifacts?.[0];
    if (
      !Array.isArray(manifest.artifacts) ||
      manifest.artifacts.length !== 1 ||
      !manifestArtifact ||
      manifestArtifact.arch !== 'arm64' ||
      manifestArtifact.platform !== 'darwin' ||
      manifestArtifact.kind !== 'dmg' ||
      manifestArtifact.fileName !== expectedDmgName ||
      manifestArtifact.downloadUrl !== `https://github.com/${repository}/releases/download/${input.tag}/${expectedDmgName}`
    )
      throw new Error('公开 macOS 清单的 DMG 记录不一致。');
    if (input.requireAppleDistribution && (!manifest.signed || !manifest.notarized)) {
      throw new Error('本次强制 Apple 正式分发，但公开 manifest 未同时记录 Developer ID 签名和 Apple 公证。');
    }
    const dmgSha256 = dmgAsset.digest.slice('sha256:'.length);
    const dmgSize = dmgAsset.size;
    if (manifestArtifact.sha256 !== dmgSha256 || manifestArtifact.sizeBytes !== dmgSize) {
      throw new Error('公开 manifest 与 GitHub DMG 服务端摘要或字节数不一致。');
    }

    /** Windows 清单必须列出同一候选的两个原生架构，并逐项匹配真实公开资产。 */
    if (!Array.isArray(windowsRelease.manifest.artifacts) || windowsRelease.manifest.artifacts.length !== 2) throw new Error('公开 Windows 清单必须恰好包含 x64 和 ARM64 两个安装器。');
    /** 安装器身份、官方地址、大小和摘要均通过后才写入发布凭证。 */
    const windowsArtifacts = ['x64', 'arm64'].map((arch) => {
      /** 每个架构的唯一版本化安装器名称。 */
      const fileName = `Zeus-${input.releaseVersion}-win32-${arch}.exe`;
      /** 架构记录与 GitHub 元数据分别读取，禁止以任一单方声明代替完整对账。 */
      const artifact = windowsRelease.manifest.artifacts.find((candidate) => candidate?.arch === arch);
      /** 资产集合与元数据格式已在清单下载前验证。 */
      const asset = actualAssets.find((candidate) => candidate.name === fileName);
      if (
        !artifact ||
        artifact.platform !== 'win32' ||
        artifact.kind !== 'exe' ||
        artifact.fileName !== fileName ||
        artifact.downloadUrl !== `https://github.com/${repository}/releases/download/${input.tag}/${fileName}` ||
        artifact.sha256 !== asset.digest.slice('sha256:'.length) ||
        artifact.sizeBytes !== asset.size
      )
        throw new Error(`公开 Windows ${arch} 清单与安装器的身份、地址、大小或摘要不一致。`);
      return { arch, fileName, sizeBytes: asset.size, sha256: artifact.sha256 };
    });

    if (includesCdnDownloads) {
      /** 带加速链接的正文只有在两端公开 CDN 清单与 GitHub 候选一致时才通过验收。 */
      await waitForReleaseOperations([
        verifyPublicCdnManifest(manifest, 'zeus-release-manifest.json'),
        verifyPublicCdnManifest(windowsRelease.manifest, 'zeus-release-manifest-win32.json'),
        verifyPublicCdnManifest(manifest, 'zeus-release-manifest.json', fetch, true),
        verifyPublicCdnManifest(windowsRelease.manifest, 'zeus-release-manifest-win32.json', fetch, true),
        ...manifest.artifacts.map((artifact) => verifyPublicCdnDownload(manifest, artifact)),
        ...windowsRelease.manifest.artifacts.map((artifact) => verifyPublicCdnDownload(windowsRelease.manifest, artifact)),
      ]);
    }

    if (input.deepVerifyPublicDmg) {
      downloadReleaseAsset(input.tag, expectedDmgName, downloadDirectory, { timeout: 15 * 60_000 });
      const dmgPath = join(downloadDirectory, expectedDmgName);
      run('/usr/bin/hdiutil', ['verify', dmgPath]);
      const downloadedDmgSha256 = await sha256File(dmgPath);
      const downloadedDmgSize = statSync(dmgPath).size;
      if (downloadedDmgSha256 !== dmgSha256 || downloadedDmgSize !== dmgSize) {
        throw new Error('回下载 DMG 与 GitHub 服务端资产元数据不一致。');
      }
    }

    const releaseNotesSnapshotPath = join(input.outputDirectory, `${input.tag}-release-notes.md`);
    const manifestSnapshotPath = join(input.outputDirectory, `${input.tag}-release-manifest.json`);
    /** Windows 的公开清单与 macOS 分开保留，现有客户端继续读取各自入口。 */
    const windowsManifestSnapshotPath = join(input.outputDirectory, `${input.tag}-release-manifest-win32.json`);
    writeFileSync(releaseNotesSnapshotPath, input.release.data.body ?? '', { mode: 0o600 });
    copyFileSync(manifestPath, manifestSnapshotPath);
    copyFileSync(windowsRelease.manifestPath, windowsManifestSnapshotPath);

    return {
      releaseVersion: input.releaseVersion,
      tag: input.tag,
      headSha: input.headSha,
      releaseUrl: input.release.data.url,
      workflowUrl: input.workflowRun?.url ?? '已有 Release，本次未触发新 Workflow',
      dmgName: expectedDmgName,
      dmgSize,
      dmgSha256,
      manifestSize,
      manifestSha256,
      /** 平台清单已通过发布公钥校验时，凭证记录对应的公开密钥标识。 */
      macReleaseSigningKeyId: manifest.releaseSignature?.keyId,
      releaseNotesSha256: sha256Text(releaseNotes),
      signed: Boolean(manifest.signed),
      notarized: Boolean(manifest.notarized),
      windowsArtifacts,
      windowsSigned: windowsRelease.manifest.signed,
      windowsManifestSize: windowsRelease.manifestSize,
      windowsManifestSha256: windowsRelease.manifestSha256,
      windowsReleaseSigningKeyId: windowsRelease.manifest.releaseSignature?.keyId,
      deepVerified: input.deepVerifyPublicDmg,
      releaseNotesSnapshotPath,
      manifestSnapshotPath,
      windowsManifestSnapshotPath,
    };
  } finally {
    rmSync(downloadDirectory, { recursive: true, force: true });
  }
}

/** 两端使用相同规则核对已下载的正式平台清单，且始终绑定当前候选提交。 */
async function readVerifiedPlatformManifest(input, actualAssets, downloadDirectory, platform) {
  /** 平台后缀保持已发行客户端使用的固定下载入口。 */
  const fileName = platform === 'win32' ? 'zeus-release-manifest-win32.json' : 'zeus-release-manifest.json';
  /** 服务端摘要和大小已由完整资产集合检查约束。 */
  const asset = actualAssets.find((candidate) => candidate.name === fileName);
  /** 仅读取本次任务临时目录中的固定文件名。 */
  const manifestPath = join(downloadDirectory, fileName);
  /** 实际下载字节必须与 GitHub 服务端公布的摘要一致。 */
  const manifestSha256 = await sha256File(manifestPath);
  /** 清单实际字节数也参与完整性检查。 */
  const manifestSize = statSync(manifestPath).size;
  if (asset.size !== manifestSize || asset.digest !== `sha256:${manifestSha256}`) throw new Error(`GitHub ${platform} 清单元数据与下载文件不一致。`);
  /** 每个平台都必须声明正式 Zeus 身份、固定候选和真实签名状态。 */
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (
    manifest.app !== 'Zeus' ||
    manifest.repository !== repository ||
    manifest.sourceCommit !== input.headSha ||
    manifest.platform !== platform ||
    manifest.version !== input.releaseVersion ||
    manifest.channel !== 'stable' ||
    typeof manifest.signed !== 'boolean'
  )
    throw new Error(`公开 ${platform} 清单的来源、平台、版本、签名状态或候选提交不一致。`);
  /** 只有固定候选早于签发功能的历史版本可以缺少清单签名。 */
  if (input.requireReleaseSignatures !== false || manifest.releaseSignature !== undefined) requireReleaseManifestSignature(manifest);
  return { manifest, manifestPath, manifestSize, manifestSha256 };
}

/** 发布凭证分别列明两端真实资产与签名状态，不能用 macOS 成功代表 Windows 成功。 */
function buildPublishResult(input) {
  return [
    `# Zeus ${input.releaseVersion} 公开发布结果`,
    '',
    `- 标签：${input.tag}`,
    `- 发布提交：${input.headSha}`,
    `- GitHub Release：${input.releaseUrl}`,
    `- Release Workflow：${input.workflowUrl}`,
    '- 核对范围：macOS DMG、Windows x64 / ARM64 安装包及两端更新清单。',
    `- DMG：${input.dmgName}，${input.dmgSize} 字节，SHA-256 ${input.dmgSha256}`,
    `- manifest：${input.manifestSize} 字节，SHA-256 ${input.manifestSha256}`,
    ...input.windowsArtifacts.map((artifact) => `- Windows ${artifact.arch}：${artifact.fileName}，${artifact.sizeBytes} 字节，SHA-256 ${artifact.sha256}`),
    `- Windows manifest：${input.windowsManifestSize} 字节，SHA-256 ${input.windowsManifestSha256}`,
    `- Release notes SHA-256：${input.releaseNotesSha256}`,
    `- Developer ID 签名：${input.signed ? '是' : '否'}`,
    `- Apple 公证：${input.notarized ? '是' : '否'}`,
    `- Windows 签名：${input.windowsSigned ? '是' : '否'}`,
    `- macOS 清单发布签名：${input.macReleaseSigningKeyId ? `已验证，keyId ${input.macReleaseSigningKeyId}` : '历史清单未提供'}`,
    `- Windows 清单发布签名：${input.windowsReleaseSigningKeyId ? `已验证，keyId ${input.windowsReleaseSigningKeyId}` : '历史清单未提供'}`,
    input.deepVerified ? '- 公开 DMG 已回下载并通过 `hdiutil verify`。' : '- 默认快速模式未回下载完整 DMG；正式 DMG 已在上传前通过 `hdiutil verify`。',
    `- GitHub 服务端资产元数据、更新清单和发布说明已完成一致性对账${input.deepVerified ? '，并额外完成公开 DMG 回下载复核' : ''}。`,
    '',
  ].join('\n');
}

function optionalFile(rawValue, name) {
  const value = rawValue?.trim() ?? '';
  if (!value) return null;
  const path = resolve(repositoryRoot, value);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`${name} 不是可读文件：${path}`);
  if (statSync(path).size > 128 * 1024) throw new Error(`${name} 超过 128 KiB。`);
  return path;
}

function validateLocalGateSummary(path, version, headSha) {
  const content = readFileSync(path, 'utf8');
  const validTitle = content.includes(`# Zeus ${version} 快速发布前置摘要`) || content.includes(`# Zeus ${version} 发布门禁摘要`);
  if (!validTitle) throw new Error(`本地检查摘要与候选版本不一致，缺少 Zeus ${version} 标题。`);
  for (const expected of [`- 候选提交：${headSha}`]) {
    if (!content.includes(expected)) throw new Error(`本地检查摘要与候选版本不一致，缺少：${expected}`);
  }
}

function findSuccessfulCiRun(headSha) {
  const result = ghJson(['run', 'list', '--repo', repository, '--workflow', 'CI', '--branch', 'main', '--commit', headSha, '--limit', '20', '--json', 'databaseId,status,conclusion,event,headSha,url,createdAt,workflowName'], true);
  if (!result.ok || !Array.isArray(result.value)) return null;
  return result.value.find((run) => run.headSha === headSha && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success') ?? null;
}

function readReleaseWorkflow() {
  const result = ghJson(['workflow', 'list', '--repo', repository, '--json', 'name,state,path,id'], true);
  if (!result.ok || !Array.isArray(result.value)) return { active: false, detail: result.error || '无法读取 Workflow' };
  const workflow = result.value.find((candidate) => candidate.name === 'Release' || candidate.path === '.github/workflows/release.yml');
  return { active: workflow?.state === 'active', detail: workflow ? `${workflow.name}/${workflow.state}` : '未找到 Release Workflow' };
}

function readActionSecretNames() {
  const result = captureRemoteRead('读取 GitHub Actions Secrets', 'gh', ['secret', 'list', '--repo', repository, '--app', 'actions'], { allowFailure: true });
  if (result.status !== 0) return { names: new Set(), error: commandFailureDetail(result) };
  return {
    names: new Set(
      result.stdout
        .split(/\r?\n/u)
        .map((line) => line.split(/\s+/u)[0]?.trim())
        .filter(Boolean),
    ),
    error: null,
  };
}

/** 在调用方预算内读取正式公开版本，区分不存在和读取失败。 */
function readRelease(tag, options = {}) {
  const result = ghJson(['release', 'view', tag, '--repo', repository, '--json', 'tagName,name,isDraft,isPrerelease,url,body,assets'], true, options);
  if (result.ok) return { exists: true, data: result.value };
  if (/release not found|HTTP 404/iu.test(result.error)) return { exists: false, data: null };
  return { exists: false, data: null, error: result.error };
}

/** 一次读取候选运行列表，读取失败时禁止猜测并重复触发发布。 */
function listReleaseRuns(headSha) {
  const result = ghJson(['api', '--paginate', '--slurp', `repos/${repository}/actions/workflows/release.yml/runs?event=workflow_dispatch&head_sha=${headSha}&per_page=100`], true);
  if (!result.ok || !Array.isArray(result.value) || result.value.some((page) => !Array.isArray(page?.workflow_runs)))
    throw new ReleasePublicationUnconfirmedError(`无法确认候选提交是否已有 Release Workflow：${result.error || 'GitHub 返回了无效运行列表'}`);
  return result.value.flatMap((page) => page.workflow_runs.map((run) => ({ databaseId: run.id, createdAt: run.created_at })));
}

/** 按编号核对候选和最新作业，保留读取失败信息以供等待循环判断。 */
function queryReleaseRun(databaseId, headSha, options) {
  if (!Number.isSafeInteger(databaseId) || databaseId <= 0) throw new ReleasePublicationUnconfirmedError('发布回执中的运行编号无效，请核对 GitHub Actions。');
  const result = ghJson(['run', 'view', String(databaseId), '--repo', repository, '--json', 'databaseId,workflowName,event,createdAt,headSha,status,conclusion,url,attempt,jobs'], true, options);
  if (!result.ok) return result;
  const workflowRun = result.value;
  if (workflowRun?.databaseId !== databaseId || typeof workflowRun.status !== 'string' || !Array.isArray(workflowRun.jobs) || !Number.isSafeInteger(workflowRun.attempt)) return { ok: false, error: 'GitHub 返回了无效的运行详情' };
  if (workflowRun.workflowName !== 'Release' || workflowRun.event !== 'workflow_dispatch') throw new Error(`运行 #${databaseId} 不是由 workflow_dispatch 触发的 Release 工作流。`);
  if (workflowRun.headSha !== headSha) throw new Error(`Release Workflow #${databaseId} 的提交与候选不一致：expected=${headSha} actual=${workflowRun.headSha}`);
  return result;
}

/** 恢复作业前必须取得同一运行的最新状态。 */
function readReleaseRun(databaseId, headSha) {
  const result = queryReleaseRun(databaseId, headSha);
  if (!result.ok) throw new ReleasePublicationUnconfirmedError(`无法读取 Release Workflow #${databaseId}：${result.error}`);
  return result.value;
}

/** 优先复用已经进入分发的运行；打包阶段失败也保留同一候选的成功制品。 */
function resumeReleasePublication(headSha, hasStoredFiles, dispatchedRun) {
  /** 有回执直接接续；已有 CDN 制品时，仍需核对是否有更早进入分发的原始运行。 */
  const workflowRuns = !dispatchedRun || hasStoredFiles ? listReleaseRuns(headSha) : [];
  if (dispatchedRun && !workflowRuns.some((run) => run.databaseId === dispatchedRun.databaseId)) workflowRuns.push(dispatchedRun);
  /** 尚未进入发布的活跃运行仅作后备，已有原始发布制品时不能抢占恢复入口。 */
  let activeRun = null;
  /** 公开输入已经验证的打包运行，可以在上传开始前接续失败分支。 */
  let buildRun = null;
  /** 版本目录已有制品时，必须优先恢复最早进入分发的原始运行。 */
  let publicationRun = null;
  for (const candidate of workflowRuns.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))) {
    /** 读取该运行的最新 attempt，避免对过时的失败状态重复提交重跑。 */
    const workflowRun = candidate.databaseId === dispatchedRun?.databaseId ? dispatchedRun : readReleaseRun(candidate.databaseId, headSha);
    /** 矩阵上传可能在 publish 启动前失败，也必须复用这一运行的原始构建。 */
    const publicationJobs = workflowRun.jobs.filter((job) => (job.name === 'publish' || job.name.startsWith('stage-cdn')) && job.conclusion !== 'skipped' && Date.parse(job.startedAt) > 0);
    if (publicationJobs.length) {
      publicationRun = workflowRun;
      break;
    }
    if (['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(workflowRun.status)) activeRun ??= workflowRun;
    // 只构建模式会跳过该步骤，不能把它误认为已通过公开发布输入校验的运行。
    if (workflowRun === dispatchedRun || workflowRun.jobs.some((job) => job.name === 'preflight' && job.steps?.some((step) => step.name === '校验公开发布输入、目标占用与必要凭据' && step.conclusion === 'success'))) buildRun ??= workflowRun;
  }
  /** 已有活跃运行时先等待，不能为较早的打包失败再启动并行恢复。 */
  const recoveryRun = publicationRun ?? activeRun ?? buildRun;
  if (hasStoredFiles && !publicationRun) throw new Error('CDN 已有固定版本制品，但找不到原始发布运行；禁止重新打包覆盖同版本，请设置 RELEASE_VERSION 为更高的未占用版本后执行 pnpm release。');
  if (!recoveryRun || recoveryRun.status !== 'completed' || recoveryRun.conclusion === 'success') return recoveryRun;
  if (!['failure', 'cancelled', 'timed_out'].includes(recoveryRun.conclusion)) throw new Error(`原发布作业状态未知，未重新打包：${recoveryRun.url}`);
  /** 发布作业下载原运行的附件，不接受其他运行的同名安装包。 */
  const artifacts = ghJson(['api', `repos/${repository}/actions/runs/${recoveryRun.databaseId}/artifacts?per_page=100`], true);
  if (!artifacts.ok || !Array.isArray(artifacts.value?.artifacts)) throw new Error(`无法读取原构建制品，未重跑发布：${artifacts.error || recoveryRun.url}`);
  /** 打包尚未完成时只要求成功分支的附件；进入分发后必须保留三个原始安装包。 */
  const requiredArtifacts = [
    ...(publicationRun || recoveryRun.jobs.some((job) => job.name === 'package-mac' && job.conclusion === 'success') ? [`zeus-macos-${headSha}`] : []),
    ...['x64', 'arm64'].flatMap((arch) =>
      publicationRun || recoveryRun.jobs.some((job) => job.name.startsWith('package-windows /') && job.name.endsWith(`, ${arch})`) && job.conclusion === 'success') ? [`zeus-windows-${headSha}-${arch}`] : [],
    ),
  ];
  for (const name of requiredArtifacts) {
    /** 同名附件必须唯一且未过期，成功作业的输出不能被重建文件悄悄替换。 */
    const matches = artifacts.value.artifacts.filter((artifact) => artifact.name === name);
    if (matches.length !== 1 || matches[0].expired !== false) throw new Error(`原构建制品缺失或已过期，禁止用重建文件替换同版本：${name}；${recoveryRun.url}`);
  }
  /** 单个取消作业按实际编号恢复，覆盖未取得 Runner 就结束的情况。 */
  const retryJobs = recoveryRun.jobs.filter((job) => ['failure', 'cancelled', 'timed_out'].includes(job.conclusion));
  /** 多个未成功分支由 GitHub 同次恢复，成功作业保持原样。 */
  const retryArgs = retryJobs.length === 1 && Number.isSafeInteger(retryJobs[0].databaseId) && retryJobs[0].databaseId > 0 ? ['--job', String(retryJobs[0].databaseId)] : ['--failed'];
  console.log(`恢复原运行的未成功作业，复用已成功的构建和上传：${recoveryRun.url}`);
  run('gh', ['run', 'rerun', String(recoveryRun.databaseId), '--repo', repository, ...retryArgs]);
  return { ...recoveryRun, attempt: recoveryRun.attempt + 1 };
}

/** 空回执表示派发结果待确认，收到 GitHub 的运行编号后再原子替换。 */
function dispatchReleaseWorkflow(tag, headSha, requireAppleDistribution, receiptPath) {
  try {
    writeFileSync(receiptPath, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new ReleasePublicationUnconfirmedError(`同一候选已有派发记录，请接续该运行：${receiptPath}`);
    throw error;
  }
  // 派发只执行一次。连接中断时，GitHub 可能已经创建运行。
  const inputs = { commit_sha: headSha, tag, publish_release: true, require_apple_distribution: requireAppleDistribution };
  const result = spawnSync(
    'gh',
    ['api', '--hostname', 'github.com', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2026-03-10', `repos/${repository}/actions/workflows/release.yml/dispatches`, '--input', '-', '--jq', '.workflow_run_id'],
    {
      cwd: repositoryRoot,
      encoding: 'utf8',
      input: JSON.stringify({ ref: 'main', inputs }),
    },
  );
  const databaseId = Number(result.stdout?.trim());
  if (!commandResultSucceeded(result) || !Number.isSafeInteger(databaseId) || databaseId <= 0) {
    const reason = commandResultSucceeded(result) ? 'GitHub 未返回有效的运行编号' : commandFailureDetail(result);
    if (result.error?.code === 'ENOENT' || /\bHTTP (?:400|401|403|404|422|429)\b/u.test(reason)) {
      rmSync(receiptPath);
      throw new Error(`未能派发 Release Workflow：${reason}`);
    }
    throw new ReleasePublicationUnconfirmedError(`Release Workflow 派发结果未确认：${reason}。请核对 GitHub Actions 后继续：${receiptPath}`);
  }
  const workflowRun = { databaseId, url: `https://github.com/${repository}/actions/runs/${databaseId}` };
  const temporary = `${receiptPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${workflowRun.databaseId}\n`, { mode: 0o600 });
    renameSync(temporary, receiptPath);
  } catch (error) {
    throw new ReleasePublicationUnconfirmedError(`Release Workflow 已派发，回执保存失败：${workflowRun.url}（${error.message}）`);
  }
  return workflowRun;
}

/** 在剩余预算内读取公开事实；轮询只尝试一次，下一轮负责继续恢复。 */
function publicVerificationReadOptions(input) {
  if (!input.waitWindow) return {};
  /** 每次联网前重新读取预算，避免多条串行请求分别消耗完整超时时间。 */
  const waitState = readReleaseWorkflowWaitState(input.waitWindow);
  if (waitState.timedOut) throw new Error('本轮本地等待预算已用尽，公开发布结果仍须回验。');
  return { attempts: 1, timeout: Math.min(releaseRemoteReadTimeoutMs, waitState.remainingMs) };
}

/** 只有正式公开且全部交付证据一致时才返回凭证；不存在的版本继续等待。 */
async function readVerifiedPublishedRelease(input) {
  /** 公开 Release 存在后仍需复核安装包和更新清单。 */
  const release = readRelease(input.tag, publicVerificationReadOptions(input));
  if (release.error) throw new Error(`无法读取目标公开版本：${release.error}`);
  if (!release.exists) return null;
  return verifyPublishedRelease({ ...input, release });
}

/** 用完整轻量交付证据结束等待，不把滞后的 Workflow 状态当成最终发布结果。 */
export async function waitForPublishedRelease(workflowRun, input) {
  /** 本次进入等待时建立预算，远端运行年龄不参与本地超时计算。 */
  const waitWindow = resolveReleaseWorkflowWaitWindow(performance.now(), workflowRun);
  /** 等待只回验轻量证据；显式完整 DMG 回下载在等待结束后单独执行。 */
  const verificationInput = { ...input, workflowRun, waitWindow, deepVerifyPublicDmg: false };
  let previousSnapshot = null;
  /** 连续故障次数只用于进度说明，瞬时故障不会另设提前退出次数。 */
  let consecutiveReadFailures = 0;
  /** 最近的缺失证据只作为未确认原因，不把未确认改成远端发布失败。 */
  let lastVerificationFailure = '';
  /** 进入等待就回验一次，随后按既有心跳间隔检查实际交付。 */
  let nextVerificationAtMs = waitWindow.startedAtMs;
  /** 进度心跳与等待预算使用同一个单调时钟。 */
  let nextHeartbeatAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
  while (true) {
    /** 回验本身也消耗预算，完成后必须重新计算下一条请求的剩余时间。 */
    let beforeRead = readReleaseWorkflowWaitState(waitWindow);
    if (!beforeRead.timedOut && (performance.now() >= nextVerificationAtMs || beforeRead.remainingMs <= releaseRemoteReadTimeoutMs)) {
      try {
        /** 公开版本、候选和资产一致后才完成发布。 */
        const verification = await readVerifiedPublishedRelease(verificationInput);
        if (verification) return verification;
      } catch (error) {
        lastVerificationFailure = error instanceof Error ? error.message : String(error);
      }
      nextVerificationAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
      beforeRead = readReleaseWorkflowWaitState(waitWindow);
    }
    if (beforeRead.timedOut) throw releaseWorkflowWaitTimeoutError(workflowRun, previousSnapshot, beforeRead, lastVerificationFailure);

    const result = queryReleaseRun(workflowRun.databaseId, input.headSha, {
      attempts: 1,
      timeout: Math.max(1, Math.min(releaseRemoteReadTimeoutMs, beforeRead.remainingMs)),
    });
    if (!result.ok) {
      consecutiveReadFailures += 1;
      const reason = result.error || 'GitHub CLI 返回了无效响应';
      // 网络故障由同一等待预算约束，不能在三次瞬时失败后提前放弃已派发的发布。
      // 确定的权限、命令或响应错误仍先回验实际交付，再结束本地等待。
      const awaitingVisibility = !workflowRun.headSha && !previousSnapshot && /\bHTTP 404\b/iu.test(reason);
      if (!result.transient && !awaitingVisibility) {
        try {
          /** 状态读取确定不可继续时，完整公开证据仍能证明真实发布结果。 */
          const verification = await readVerifiedPublishedRelease(verificationInput);
          if (verification) return verification;
        } catch (error) {
          lastVerificationFailure = error instanceof Error ? error.message : String(error);
        }
        throw new ReleasePublicationUnconfirmedError(`无法继续读取 Release Workflow 状态，公开发布结果仍未确认：${reason}${lastVerificationFailure ? `\n最近公开回验：${lastVerificationFailure}` : ''}`);
      }
      const waitState = readReleaseWorkflowWaitState(waitWindow);
      if (waitState.timedOut) throw releaseWorkflowWaitTimeoutError(workflowRun, previousSnapshot, waitState, lastVerificationFailure);
      console.warn(`暂时无法读取 Release Workflow 状态，仍在本轮等待时限内继续查询（连续 ${consecutiveReadFailures} 次）：${reason}`);
      printWorkflowWaitHeartbeatIfDue(workflowRun, previousSnapshot, waitState, nextHeartbeatAtMs);
      if (performance.now() >= nextHeartbeatAtMs) nextHeartbeatAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
      await delay(Math.min(releaseWorkflowPollIntervalMs, waitState.remainingMs));
      continue;
    }
    consecutiveReadFailures = 0;

    /** 重跑请求可能先于 GitHub 状态刷新返回，旧 attempt 的失败不能终止本次恢复。 */
    if (result.value.attempt < (workflowRun.attempt ?? 1)) {
      /** 状态传播等待仍使用原有预算和心跳，不发起第二次重跑。 */
      const waitState = readReleaseWorkflowWaitState(waitWindow);
      printWorkflowWaitHeartbeatIfDue(workflowRun, previousSnapshot, waitState, nextHeartbeatAtMs);
      if (performance.now() >= nextHeartbeatAtMs) nextHeartbeatAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
      await delay(Math.min(releaseWorkflowPollIntervalMs, waitState.remainingMs));
      continue;
    }

    const snapshot = buildWorkflowProgressSnapshot(result.value);
    observeReleaseWorkflowExecution(waitWindow, snapshot);
    /** 终态变化时立即回验，后续成功终态仍按一分钟间隔等待公开证据。 */
    const completedStateChanged = snapshot.status === 'completed' && (previousSnapshot?.status !== 'completed' || previousSnapshot.conclusion !== snapshot.conclusion);
    printWorkflowProgressChanges(snapshot, previousSnapshot);
    previousSnapshot = snapshot;

    if (snapshot.status === 'completed' && completedStateChanged) {
      /** 状态服务报告结束也必须核对实际交付，失败状态不能抹掉既有完整交付。 */
      try {
        /** 成功终态下的短暂读取失败仍保留本轮等待预算，不立即误报发布失败。 */
        const verification = await readVerifiedPublishedRelease({ ...verificationInput, workflowRun: { ...workflowRun, ...result.value } });
        if (verification) return verification;
        lastVerificationFailure = `目标版本尚未公开：${input.tag}`;
      } catch (error) {
        lastVerificationFailure = error instanceof Error ? error.message : String(error);
      }
      nextVerificationAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
      if (snapshot.conclusion !== 'success') {
        /** GitHub 原始注释区分执行机调度失败与真正开始后的构建错误。 */
        const failureDetails = readWorkflowFailureDetails(result.value, verificationInput);
        throw new Error([`Release Workflow 未成功完成：conclusion=${snapshot.conclusion || 'unknown'} ${result.value.url || workflowRun.url}`, failureDetails, `公开回验：${lastVerificationFailure}`].filter(Boolean).join('\n'));
      }
    }

    const waitState = readReleaseWorkflowWaitState(waitWindow);
    if (waitState.timedOut) throw releaseWorkflowWaitTimeoutError(workflowRun, snapshot, waitState, lastVerificationFailure);
    printWorkflowWaitHeartbeatIfDue(workflowRun, snapshot, waitState, nextHeartbeatAtMs);
    if (performance.now() >= nextHeartbeatAtMs) nextHeartbeatAtMs = performance.now() + releaseWorkflowHeartbeatIntervalMs;
    await delay(Math.min(releaseWorkflowPollIntervalMs, waitState.remainingMs));
  }
}

/** 在既有等待预算内读取失败作业的原始注释，诊断读取失败不覆盖原发布结果。 */
function readWorkflowFailureDetails(workflowRun, input) {
  /** 每个失败分支保留名称、执行阶段和去重后的平台说明。 */
  const details = [];
  /** 成功作业不再额外读取诊断，只核对当前未成功的分支。 */
  for (const job of workflowRun.jobs ?? []) {
    if (!['failure', 'cancelled', 'timed_out'].includes(job.conclusion)) continue;
    details.push(`故障作业：${job.name} (${job.conclusion})${Array.isArray(job.steps) && job.steps.length === 0 ? '；未执行任何步骤' : ''}`);
    try {
      if (!Number.isSafeInteger(job.databaseId) || job.databaseId <= 0) throw new Error('作业编号无效。');
      /** 作业与 Check Run 的关系以 GitHub 返回为准，不假定两者编号相同。 */
      const metadata = ghJson(['api', `repos/${repository}/actions/jobs/${job.databaseId}`], true, publicVerificationReadOptions(input));
      if (!metadata.ok) throw new Error(metadata.error);
      /** 诊断只读取当前官方仓库的检查，不向其他地址转发 GitHub 认证。 */
      const checkPrefix = `https://api.github.com/repos/${repository}/check-runs/`;
      /** 从已绑定的作业元数据提取检查编号。 */
      const checkId = typeof metadata.value?.check_run_url === 'string' && metadata.value.check_run_url.startsWith(checkPrefix) ? metadata.value.check_run_url.slice(checkPrefix.length) : '';
      if (!/^\d+$/u.test(checkId)) throw new Error('作业没有有效的同仓库检查来源。');
      /** 注释分页仍受同一个剩余等待时限约束。 */
      const annotations = ghJson(['api', '--paginate', '--slurp', `repos/${repository}/check-runs/${checkId}/annotations?per_page=100`], true, publicVerificationReadOptions(input));
      if (!annotations.ok || !Array.isArray(annotations.value) || !annotations.value.every(Array.isArray)) throw new Error(annotations.error || 'GitHub 故障注释格式无效。');
      /** 重复的容量提示只显示一次，每个作业最多展示八条原始说明。 */
      const messages = [...new Set(annotations.value.flat().flatMap((entry) => (typeof entry?.message === 'string' && entry.message.trim() ? [`${entry.annotation_level ?? 'notice'}: ${entry.message.trim()}`] : [])))].slice(0, 8);
      details.push(...messages);
    } catch (error) {
      details.push(`故障注释未取得：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return details.join('\n');
}

/** 达到单调时钟约定的间隔后输出实际等待时长。 */
function printWorkflowWaitHeartbeatIfDue(workflowRun, snapshot, waitState, nextHeartbeatAtMs) {
  if (performance.now() < nextHeartbeatAtMs) return;
  const status = snapshot?.status ?? workflowRun.status ?? 'unknown';
  console.log(`Release Workflow 仍在等待：${status}，已等待 ${formatReleaseWorkflowDuration(waitState.elapsedMs)} / 上限 ${formatReleaseWorkflowDuration(waitState.limitMs)}；${workflowRun.url}`);
}

/** 本地等待结束只代表结果未确认，保留远端运行和具体缺失证据。 */
function releaseWorkflowWaitTimeoutError(workflowRun, snapshot, waitState, verificationFailure = '') {
  const status = snapshot?.status ?? workflowRun.status ?? 'unknown';
  return new ReleasePublicationUnconfirmedError(
    [
      `等待已达到 ${formatReleaseWorkflowDuration(waitState.limitMs)} 上限，本地等待结束，公开发布结果仍未确认：status=${status}，elapsed=${formatReleaseWorkflowDuration(waitState.elapsedMs)} ${workflowRun.url}`,
      ...(verificationFailure ? [`最近公开回验：${verificationFailure}`] : []),
      '远程 Workflow 未被自动取消；可查看该次运行，或重新执行发布命令继续识别并回验同一候选。',
    ].join('\n'),
  );
}

function buildWorkflowProgressSnapshot(workflowRun) {
  return {
    status: workflowRun.status,
    conclusion: workflowRun.conclusion || null,
    jobs: Array.isArray(workflowRun.jobs)
      ? workflowRun.jobs.map((job) => {
          const steps = Array.isArray(job.steps) ? job.steps : [];
          const phase = steps.find((step) => step.status === 'in_progress') ?? steps.find((step) => ['queued', 'pending', 'waiting'].includes(step.status)) ?? steps.findLast((step) => step.status === 'completed') ?? null;
          return {
            name: job.name,
            status: job.status,
            conclusion: job.conclusion || null,
            phaseName: phase?.name ?? null,
            phaseStatus: phase?.status ?? null,
            phaseConclusion: phase?.conclusion || null,
          };
        })
      : [],
  };
}

function printWorkflowProgressChanges(snapshot, previousSnapshot) {
  if (!previousSnapshot || snapshot.status !== previousSnapshot.status || snapshot.conclusion !== previousSnapshot.conclusion) {
    console.log(`Release Workflow 状态：${snapshot.status}${snapshot.conclusion ? `/${snapshot.conclusion}` : ''}`);
  }

  const previousJobs = new Map((previousSnapshot?.jobs ?? []).map((job) => [job.name, job]));
  for (const job of snapshot.jobs) {
    const previousJob = previousJobs.get(job.name);
    if (previousJob && JSON.stringify(job) === JSON.stringify(previousJob)) continue;
    const phase = job.phaseName ? `，阶段=${job.phaseName} (${job.phaseStatus}${job.phaseConclusion ? `/${job.phaseConclusion}` : ''})` : '';
    console.log(`Release Workflow 作业：${job.name}=${job.status}${job.conclusion ? `/${job.conclusion}` : ''}${phase}`);
  }
}

function resolveLocalTagSha(tag) {
  const result = capture('git', ['rev-list', '-n', '1', tag], true);
  return result.status === 0 ? result.stdout.trim() : null;
}

/** 从官方仓库读取真实标签提交，兼顾轻量标签和附注标签。 */
function resolveRemoteTagSha(tag, options = {}) {
  /** 固定官方来源，使只读回验不受执行目录的 origin 配置影响。 */
  const result = captureRemoteRead(`读取远程标签 ${tag}`, 'git', ['ls-remote', '--tags', `https://github.com/${repository}.git`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], options);
  /** 同一次响应优先选择附注标签解析后的提交。 */
  const lines = result.stdout.trim().split(/\r?\n/u).filter(Boolean);
  /** 轻量标签没有解析行，此时使用直接引用。 */
  const peeled = lines.find((line) => line.endsWith(`refs/tags/${tag}^{}`));
  return (peeled ?? lines[0])?.split(/\s+/u)[0] ?? null;
}

function resolveRemoteReference(reference) {
  const result = captureRemoteRead(`读取远程引用 ${reference}`, 'git', ['ls-remote', 'origin', reference]);
  return result.stdout.trim().split(/\s+/u)[0] || null;
}

function isExpectedOrigin(url) {
  return url === `https://github.com/${repository}.git` || url === `https://github.com/${repository}` || url === `git@github.com:${repository}.git`;
}

function resolveOutputDirectory(version) {
  const commandRunDirectory = process.env.ZEUS_COMMAND_RUN_DIR?.trim();
  if (commandRunDirectory) return resolve(commandRunDirectory);
  return mkdtempSync(join(tmpdir(), `zeus-release-publish-${version}-`));
}

function git(args) {
  const result = capture('git', ['-c', 'core.quotePath=false', ...args]);
  return result.stdout.trim();
}

/** 复用既有只读重试入口，并接受等待阶段的剩余预算。 */
function gh(args, options = {}) {
  const result = captureRemoteRead('读取 GitHub 公开事实', 'gh', args, options);
  return result.stdout;
}

/** 保留远程读取的真实故障类型，等待循环只对瞬时故障继续查询。 */
function ghJson(args, allowFailure = false, options = {}) {
  const result = captureRemoteRead('读取 GitHub 公开事实', 'gh', args, { ...options, allowFailure });
  if (!commandResultSucceeded(result)) return { ok: false, error: [result.stdout, result.stderr].filter(Boolean).join('\n') || commandFailureDetail(result), transient: isTransientRemoteReadFailure(result) };
  try {
    return { ok: true, value: JSON.parse(result.stdout) };
  } catch (error) {
    return { ok: false, error: `gh JSON 响应无效：${error instanceof Error ? error.message : String(error)}`, transient: false };
  }
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 执行失败，退出码 ${result.status ?? 'unknown'}。`);
}

/** gh 原生并发下载指定公开资产，轮询与独立回验分别保留原有预算和重试次数。 */
function downloadReleaseAsset(tag, assetName, destinationDirectory, options = {}) {
  /** 轮询内只使用本轮剩余预算，独立回验保留既有重试规则。 */
  const timeout = options.timeout ?? releaseRemoteReadTimeoutMs;
  /** 多份清单在同一下载批次中完成；显式完整 DMG 回下载继续使用单文件。 */
  const assetNames = Array.isArray(assetName) ? assetName : [assetName];
  const args = ['release', 'download', tag, '--repo', repository, ...assetNames.flatMap((name) => ['--pattern', name]), '--dir', destinationDirectory];
  const outcome = runRemoteReadWithRetrySync({
    attempts: options.attempts,
    execute: () => {
      for (const name of assetNames) rmSync(join(destinationDirectory, name), { force: true });
      return spawnSync('gh', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout,
      });
    },
    onRetry: (retry) => {
      console.warn(`公开资产下载暂时失败：${assetName}；${retry.delayMs / 1_000} 秒后重试（第 ${retry.nextAttempt}/${retry.attempts} 次）：${retry.detail}`);
    },
  });
  if (!commandResultSucceeded(outcome.result)) {
    throw new Error(`下载 GitHub Release 资产 ${assetName} 失败：${commandFailureDetail(outcome.result)}`);
  }
}

function capture(command, args, allowFailure = false) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 执行失败：${result.stderr.trim() || `退出码 ${result.status ?? 'unknown'}`}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function captureRemoteRead(label, command, args, options = {}) {
  const timeout = options.timeout ?? releaseRemoteReadTimeoutMs;
  const attempts = options.attempts ?? releaseRemoteReadAttempts;
  const outcome = runRemoteReadWithRetrySync({
    attempts,
    execute: () =>
      spawnSync(command, args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout,
      }),
    onRetry: (retry) => {
      console.warn(`远程只读操作暂时失败：${label}；${retry.delayMs / 1_000} 秒后重试（第 ${retry.nextAttempt}/${retry.attempts} 次）：${retry.detail}`);
    },
  });
  const result = {
    status: outcome.result.status,
    stdout: outcome.result.stdout ?? '',
    stderr: outcome.result.stderr ?? '',
    error: outcome.result.error ?? null,
  };
  if (!options.allowFailure && !commandResultSucceeded(result)) {
    throw new Error(`${label}失败：${commandFailureDetail(result)}`);
  }
  return result;
}

function normalizeText(value) {
  return value.replace(/\r\n/gu, '\n').trim();
}
