/**
 * PostgreSQL embebido (PGlite) con la parte de la interfaz de `pg.Pool` que usa el servidor.
 * PGlite tiene una sola sesión, así que las conexiones se reparten de una en una: `connect()` retiene
 * el turno hasta `release()`, y una transacción nunca se mezcla con otras consultas.
 */
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';

const INT8 = 20;

export async function createEmbeddedPool(dataDir?: string): Promise<pg.Pool> {
  // Igual que `pg`: los enteros de 64 bits llegan como texto.
  const db = await PGlite.create({ ...(dataDir === undefined ? {} : { dataDir }), parsers: { [INT8]: (value: string) => value } });
  let tail: Promise<void> = Promise.resolve();

  const acquire = async (): Promise<() => void> => {
    const previous = tail;
    let release = (): void => undefined;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
  };

  const run = async (text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number }> => {
    // Sin parámetros puede haber varias sentencias (las migraciones).
    const result =
      values === undefined || values.length === 0 ? (await db.exec(text)).at(-1) : await db.query(text, values);
    const rows = result?.rows ?? [];
    return { rows, rowCount: (result?.fields.length ?? 0) > 0 ? rows.length : (result?.affectedRows ?? 0) };
  };

  const pool = {
    async query(text: string, values?: unknown[]) {
      const release = await acquire();
      try {
        return await run(text, values);
      } finally {
        release();
      }
    },
    async connect() {
      const release = await acquire();
      return { query: run, release };
    },
    on() {
      return pool;
    },
    async end() {
      const release = await acquire();
      await db.close();
      release();
    },
  };
  return pool as unknown as pg.Pool;
}
