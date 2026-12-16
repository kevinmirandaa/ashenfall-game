/** Servidor completo en el equipo del jugador: el mismo `buildApp` de siempre, sin servicios externos. */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Redis } from 'ioredis';
import { buildApp } from '../app.js';
import { migrate } from '../db/migrate.js';
import { createEmbeddedPool } from './embedded-pool.js';
import { MemoryRedis } from './memory-redis.js';

export interface LocalOptions {
  /** Carpeta donde quedan la base de datos y el secreto de sesión. */
  readonly dataDir: string;
  /** Cliente compilado. */
  readonly clientDir: string;
  readonly port: number;
}

export interface LocalServer {
  readonly port: number;
  close(): Promise<void>;
}

async function loadSecret(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    const secret = randomBytes(48).toString('base64url');
    await writeFile(path, secret, { mode: 0o600 });
    return secret;
  }
}

export async function startLocalServer(options: LocalOptions): Promise<LocalServer> {
  await mkdir(options.dataDir, { recursive: true });
  const jwtSecret = await loadSecret(join(options.dataDir, 'jwt-secret'));
  const pool = await createEmbeddedPool(join(options.dataDir, 'db'));
  const client = await pool.connect();
  try {
    await migrate(client);
  } finally {
    client.release();
  }

  const redis = new MemoryRedis() as unknown as Redis;
  const app = buildApp({
    pool,
    logger: { level: 'warn' },
    clientDir: options.clientDir,
    auth: { jwtSecret, accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 30 * 24 * 3600 },
    rateLimit: { globalPerMinute: 600, authPerMinute: 20, loginPerAccountPerMinute: 10 },
    realtime: { redis, gateway: { allowedOrigins: [] } },
  });
  // Solo este equipo; jugar en red local lo abre la aplicación de escritorio a petición del usuario.
  await app.listen({ port: options.port, host: '127.0.0.1' });
  const address = app.server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : options.port,
    close: async () => {
      await app.close();
      // Las desconexiones de los WebSocket se registran después de cerrar; se les da tiempo antes de cerrar la base.
      await new Promise((resolve) => setTimeout(resolve, 250));
      await pool.end();
    },
  };
}
