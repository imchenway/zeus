import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

/** 应用与发布脚本使用同一组公钥，键为公钥 DER 的 SHA-256 前 16 位。 */
const trustedReleaseSigningPublicKeys: Readonly<Record<string, string>> = {
  // 正式公钥使用 SPKI Base64，随新客户端一起分发。
  fdd6a9918df3d76d: 'MCowBQYDK2VwAyEAObyclJjy39GA1jkHkhp+qsks/1C9hMQ1cuIuxVnl+Uc=',
};

/** 签名覆盖发布身份及安装包内容。同一安装包在不同官方源的下载地址可以不同。 */
interface ReleaseManifestSignaturePayload {
  app: string;
  schemaVersion: number;
  repository: string;
  platform?: string;
  channel: string;
  version: string;
  sourceCommit?: string;
  publishedAt: string;
  releasePageUrl: string;
  latestReleaseUrl: string;
  releaseNotesUrl: string;
  signed: boolean;
  notarized: boolean;
  minimumSystemVersion: string;
  executionHostProtocolVersion: number;
  artifacts: ReadonlyArray<{ platform?: string; arch: string; kind: string; fileName: string; sha256: string; sizeBytes: number | null }>;
}

/** 两个发布源和所有客户端按相同字段顺序编码，并按架构排序安装包。 */
export function releaseManifestSignatureBytes(manifest: ReleaseManifestSignaturePayload): Buffer {
  /** 旧 macOS 清单可以省略平台字段，新签名将平台写入签名内容。 */
  const platform = manifest.platform ?? 'darwin';
  /** 同平台每个架构只允许一个安装包，否则排序会改变客户端所选产物。 */
  const artifacts = manifest.artifacts
    .map(({ platform: artifactPlatform, arch, kind, fileName, sha256, sizeBytes }) => ({ platform: artifactPlatform ?? platform, arch, kind, fileName, sha256, sizeBytes }))
    .sort((left, right) => left.arch.localeCompare(right.arch, 'en'));
  if (!/^[a-f0-9]{40}$/u.test(manifest.sourceCommit ?? '') || artifacts.length === 0 || new Set(artifacts.map(({ arch }) => arch)).size !== artifacts.length) {
    throw new Error('发布清单缺少固定提交或唯一安装包。');
  }
  if (artifacts.some(({ sizeBytes }) => sizeBytes === null || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0)) throw new Error('发布清单缺少安装包字节数。');
  return Buffer.from(
    JSON.stringify({
      app: manifest.app,
      schemaVersion: manifest.schemaVersion,
      repository: manifest.repository,
      platform,
      channel: manifest.channel,
      version: manifest.version,
      sourceCommit: manifest.sourceCommit,
      publishedAt: manifest.publishedAt,
      releasePageUrl: manifest.releasePageUrl,
      latestReleaseUrl: manifest.latestReleaseUrl,
      releaseNotesUrl: manifest.releaseNotesUrl,
      signed: manifest.signed,
      notarized: manifest.notarized,
      minimumSystemVersion: manifest.minimumSystemVersion,
      executionHostProtocolVersion: manifest.executionHostProtocolVersion,
      artifacts,
    }),
    'utf8',
  );
}

/** 由公开材料计算发布密钥标识，私钥内容不参与标识计算。 */
export function releaseSigningKeyId(publicKey: KeyObject): string {
  return createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16);
}

/** 只接受客户端内置的 Ed25519 公钥，清单和运行环境都无法添加信任。 */
export function trustedReleaseSigningKey(keyId: string): KeyObject {
  /** 校验标识后才查询内置公钥，排除不属于 SHA-256 标识的属性名。 */
  const encoded = /^[a-f0-9]{16}$/u.test(keyId) ? trustedReleaseSigningPublicKeys[keyId] : undefined;
  if (!encoded) throw new Error('发布签名密钥不在内置公钥列表中。');
  /** 公钥格式与 keyId 必须同时匹配，以免轮换时误配。 */
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || releaseSigningKeyId(key) !== keyId) throw new Error('内置发布公钥与 keyId 不匹配。');
  return key;
}

/** 已携带签名的清单必须通过验证，未知密钥或无效签名均不能用于更新。 */
export function requireReleaseManifestSignature(manifest: ReleaseManifestSignaturePayload & { releaseSignature?: unknown }): void {
  /** Ed25519 签名固定为 64 字节，以标准 Base64 存储。 */
  const envelope = manifest.releaseSignature as { keyId?: unknown; signature?: unknown } | undefined;
  if (typeof envelope?.keyId !== 'string' || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/u.test(envelope.signature)) throw new Error('发布清单缺少有效的 Ed25519 签名。');
  if (!verify(null, releaseManifestSignatureBytes(manifest), trustedReleaseSigningKey(envelope.keyId), Buffer.from(envelope.signature, 'base64'))) throw new Error('发布清单 Ed25519 验签失败。');
}
