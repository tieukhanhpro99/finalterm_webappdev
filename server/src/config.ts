import path from 'node:path';
import type { NekoMode } from '@fauve/shared';

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  cookieSecure: boolean;
  maxImageBytes: number;
  maxMp4Bytes: number;
  maxDocumentBytes: number;
  maxDocumentPages: number;
  userQuotaBytes: number;
  sessionTtlMs: number;
  guestSessionTtlMs: number;
  nekoMode: NekoMode;
  nekoInternalUrl: string;
  nekoAdminPassword: string;
  nekoUserPassword: string;
  nekoImage: string;
  nekoPublicIp: string;
  nekoPortStart: number;
  nekoMaxContainers: number;
  nekoIdleTimeoutMs: number;
  dockerSocketPath: string;
  dockerNetwork: string;
  hostProfilesDir: string;
  hostChromiumConfPath: string;
  hostBrowserPoliciesPath: string;
  publicOrigin: string;
  clientDistDir: string;
  turnUrls: string[];
  turnUsername: string;
  turnCredential: string;
}

function parseEnvInt(
  override: number | undefined,
  rawEnv: string | undefined,
  fallback: number,
  allowZero = false
): number {
  if (override !== undefined) {
    return Number.isFinite(override) && (allowZero ? override >= 0 : override > 0)
      ? override
      : fallback;
  }
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    const n = Number(rawEnv);
    if (Number.isFinite(n) && (allowZero ? n >= 0 : n > 0)) {
      return n;
    }
  }
  return fallback;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? './data');
  const rawMode = (overrides.nekoMode ?? process.env.NEKO_MODE ?? 'demo').toLowerCase();
  const nekoMode: NekoMode =
    rawMode === 'single' || rawMode === 'docker' ? rawMode : 'demo';

  return {
    port: parseEnvInt(overrides.port, process.env.PORT, 3001, true),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    dataDir,
    cookieSecure:
      overrides.cookieSecure ??
      (process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : false),
    maxImageBytes: parseEnvInt(
      overrides.maxImageBytes,
      process.env.MAX_IMAGE_BYTES,
      10 * 1024 * 1024
    ),
    maxMp4Bytes: parseEnvInt(
      overrides.maxMp4Bytes,
      process.env.MAX_MP4_BYTES,
      500 * 1024 * 1024
    ),
    maxDocumentBytes: parseEnvInt(
      overrides.maxDocumentBytes,
      process.env.MAX_DOCUMENT_BYTES,
      50 * 1024 * 1024
    ),
    maxDocumentPages: parseEnvInt(
      overrides.maxDocumentPages,
      process.env.MAX_DOCUMENT_PAGES,
      60
    ),
    userQuotaBytes: parseEnvInt(
      overrides.userQuotaBytes,
      process.env.USER_QUOTA_BYTES,
      2 * 1024 * 1024 * 1024
    ),
    sessionTtlMs: overrides.sessionTtlMs ?? 7 * 24 * 60 * 60 * 1000,
    guestSessionTtlMs: overrides.guestSessionTtlMs ?? 24 * 60 * 60 * 1000,
    nekoMode,
    nekoInternalUrl:
      overrides.nekoInternalUrl ?? process.env.NEKO_INTERNAL_URL ?? 'http://127.0.0.1:8080',
    nekoAdminPassword:
      overrides.nekoAdminPassword ?? process.env.NEKO_ADMIN_PASSWORD ?? 'fauve-admin',
    nekoUserPassword:
      overrides.nekoUserPassword ?? process.env.NEKO_USER_PASSWORD ?? 'fauve-user',
    nekoImage:
      overrides.nekoImage ?? process.env.NEKO_IMAGE ?? 'ghcr.io/m1k1o/neko/google-chrome:3',
    nekoPublicIp:
      overrides.nekoPublicIp ?? process.env.ORACLE_PUBLIC_IP ?? '127.0.0.1',
    nekoPortStart: parseEnvInt(overrides.nekoPortStart, process.env.NEKO_PORT_START, 52000),
    nekoMaxContainers: parseEnvInt(
      overrides.nekoMaxContainers,
      process.env.NEKO_MAX_CONTAINERS,
      4
    ),
    nekoIdleTimeoutMs: parseEnvInt(
      overrides.nekoIdleTimeoutMs,
      process.env.NEKO_IDLE_TIMEOUT_MS,
      15 * 60 * 1000
    ),
    dockerSocketPath:
      overrides.dockerSocketPath ?? process.env.DOCKER_SOCKET_PATH ?? '/var/run/docker.sock',
    dockerNetwork:
      overrides.dockerNetwork ?? process.env.DOCKER_NETWORK ?? 'deploy_fauve_internal',
    hostProfilesDir:
      overrides.hostProfilesDir ??
      process.env.HOST_PROFILES_DIR ??
      path.join(dataDir, 'profiles'),
    hostChromiumConfPath:
      overrides.hostChromiumConfPath ?? process.env.HOST_CHROMIUM_CONF ?? '',
    hostBrowserPoliciesPath:
      overrides.hostBrowserPoliciesPath ?? process.env.HOST_BROWSER_POLICIES ?? '',
    publicOrigin:
      overrides.publicOrigin ?? process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173',
    clientDistDir:
      overrides.clientDistDir ??
      path.resolve(import.meta.dirname, '../../client/dist'),
    turnUrls:
      overrides.turnUrls ??
      (process.env.TURN_URLS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    turnUsername: overrides.turnUsername ?? process.env.TURN_USERNAME ?? '',
    turnCredential: overrides.turnCredential ?? process.env.TURN_CREDENTIAL ?? '',
  };
}
