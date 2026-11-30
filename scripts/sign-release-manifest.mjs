#!/usr/bin/env node
/* global console, process */
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { releaseManifestSignatureBytes, releaseSigningKeyId, requireReleaseManifestSignature, trustedReleaseSigningKey } from '../packages/local-server/src/releaseManifestSignature.ts';

/** CI 仅使用和客户端内置公钥匹配的 Ed25519 私钥，错误消息不包含密钥内容。 */
function readReleaseSigningIdentity() {
  /** 私钥由当前步骤的 Secret 提供，不能从命令参数、清单或工作区文件读取。 */
  const pem = process.env.ZEUS_RELEASE_SIGNING_PRIVATE_KEY?.trim();
  if (!pem) throw new Error('缺少 ZEUS_RELEASE_SIGNING_PRIVATE_KEY。');
  /** 密钥解析器的原始错误留在当前进程，发布日志只记录配置问题。 */
  let privateKey;
  try {
    privateKey = createPrivateKey(pem);
  } catch {
    throw new Error('ZEUS_RELEASE_SIGNING_PRIVATE_KEY 必须是 Ed25519 PKCS#8 PEM 私钥。');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('发布私钥必须使用 Ed25519。');
  /** 以派生公钥定位信任项，再核对完整公钥。 */
  const publicKey = createPublicKey(privateKey);
  const keyId = releaseSigningKeyId(publicKey);
  if (!publicKey.equals(trustedReleaseSigningKey(keyId))) throw new Error('发布私钥与内置公钥不匹配。');
  return { keyId, privateKey };
}

/** 只签固定候选最终产出的平台清单。已有合法签名保持原样。 */
async function signManifest(directory, platform, { keyId, privateKey }) {
  /** 每个平台只公开一份最终更新清单。 */
  const fileName = platform === 'win32' ? 'zeus-release-manifest-win32.json' : 'zeus-release-manifest.json';
  const path = join(directory, fileName);
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  if (
    manifest.app !== 'Zeus' ||
    manifest.schemaVersion !== 1 ||
    manifest.repository !== 'imchenway/zeus' ||
    manifest.channel !== 'stable' ||
    manifest.platform !== platform ||
    manifest.sourceCommit !== process.env.RELEASE_COMMIT ||
    `v${manifest.version}` !== process.env.RELEASE_TAG
  ) {
    throw new Error(`待签发清单与固定发布候选不一致：${fileName}`);
  }
  if (manifest.releaseSignature !== undefined) {
    requireReleaseManifestSignature(manifest);
    return;
  }
  manifest.releaseSignature = { keyId, signature: sign(null, releaseManifestSignatureBytes(manifest), privateKey).toString('base64') };
  requireReleaseManifestSignature(manifest);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/** 预检只核对密钥。公开发布在产物准备完成后签发所需平台的清单。 */
async function main() {
  /** 以下命令仅允许在官方仓库 main 的正式发布步骤使用。 */
  if (process.env.GITHUB_REPOSITORY !== 'imchenway/zeus' || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('发布签名只能在官方仓库的 main 分支使用。');
  const [operation, directory, platform] = process.argv.slice(2);
  if (operation === 'check-key') {
    readReleaseSigningIdentity();
    return;
  }
  if (operation !== 'sign' || !directory || (platform !== undefined && platform !== 'win32')) throw new Error('用法：sign-release-manifest.mjs check-key 或 sign dist [win32]。');
  /** 同一密钥用于此次发布的所有平台，下载地址变化无需重新签发。 */
  const identity = readReleaseSigningIdentity();
  if (!platform) await signManifest(directory, 'darwin', identity);
  await signManifest(directory, 'win32', identity);
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : '发布清单签发失败。');
  process.exitCode = 1;
});
