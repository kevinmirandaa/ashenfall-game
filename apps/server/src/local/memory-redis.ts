/**
 * Sustituto en memoria de Redis para el juego local: un solo proceso, sin servicio aparte.
 * Implementa únicamente los comandos que usa el servidor. Todas las instancias comparten el almacén,
 * igual que varias conexiones a un mismo Redis.
 */
interface Entry {
  value: string | Map<string, number>;
  expiresAtMs: number | null;
}

type Listener = (...args: string[]) => void;

const store = new Map<string, Entry>();
const subscribers = new Map<string, Set<MemoryRedis>>();

function live(key: string): Entry | undefined {
  const entry = store.get(key);
  if (entry?.expiresAtMs != null && entry.expiresAtMs <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry;
}

function members(key: string): Map<string, number> {
  const entry = live(key);
  return entry !== undefined && typeof entry.value !== 'string' ? entry.value : new Map<string, number>();
}

export class MemoryRedis {
  private readonly listeners: Listener[] = [];

  set(key: string, value: string, mode?: 'EX', seconds?: number): Promise<'OK'> {
    const expiresAtMs = mode === 'EX' && seconds !== undefined ? Date.now() + seconds * 1000 : null;
    store.set(key, { value, expiresAtMs });
    return Promise.resolve('OK');
  }

  get(key: string): Promise<string | null> {
    const value = live(key)?.value;
    return Promise.resolve(typeof value === 'string' ? value : null);
  }

  async getdel(key: string): Promise<string | null> {
    const value = live(key)?.value;
    store.delete(key);
    return typeof value === 'string' ? value : null;
  }

  incr(key: string): Promise<number> {
    const entry = live(key);
    const next = (typeof entry?.value === 'string' ? Number(entry.value) : 0) + 1;
    store.set(key, { value: String(next), expiresAtMs: entry?.expiresAtMs ?? null });
    return Promise.resolve(next);
  }

  ttl(key: string): Promise<number> {
    const entry = live(key);
    if (entry === undefined) return Promise.resolve(-2);
    return Promise.resolve(entry.expiresAtMs === null ? -1 : Math.ceil((entry.expiresAtMs - Date.now()) / 1000));
  }

  expire(key: string, seconds: number): Promise<number> {
    return this.pexpire(key, seconds * 1000);
  }

  pexpire(key: string, milliseconds: number): Promise<number> {
    const entry = live(key);
    if (entry === undefined) return Promise.resolve(0);
    entry.expiresAtMs = Date.now() + milliseconds;
    return Promise.resolve(1);
  }

  zadd(key: string, score: number, member: string): Promise<number> {
    const entry = live(key);
    const set = members(key);
    const added = set.has(member) ? 0 : 1;
    set.set(member, score);
    store.set(key, { value: set, expiresAtMs: entry?.expiresAtMs ?? null });
    return Promise.resolve(added);
  }

  zrem(key: string, member: string): Promise<number> {
    return Promise.resolve(members(key).delete(member) ? 1 : 0);
  }

  zcount(key: string, min: number, max: number | '+inf'): Promise<number> {
    const top = max === '+inf' ? Number.POSITIVE_INFINITY : max;
    return Promise.resolve([...members(key).values()].filter((score) => score >= min && score <= top).length);
  }

  publish(channel: string, message: string): Promise<number> {
    const targets = [...(subscribers.get(channel) ?? [])];
    // Asíncrono como Redis: quien publica no espera a los suscriptores ni recibe sus errores.
    for (const target of targets) setImmediate(() => target.emit(channel, message));
    return Promise.resolve(targets.length);
  }

  subscribe(channel: string): Promise<number> {
    const set = subscribers.get(channel) ?? new Set<MemoryRedis>();
    set.add(this);
    subscribers.set(channel, set);
    return Promise.resolve(set.size);
  }

  duplicate(): MemoryRedis {
    return new MemoryRedis();
  }

  on(event: string, listener: Listener): this {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }

  ping(): Promise<'PONG'> {
    return Promise.resolve('PONG');
  }

  disconnect(): void {
    for (const set of subscribers.values()) set.delete(this);
  }

  private emit(channel: string, message: string): void {
    for (const listener of this.listeners) listener(channel, message);
  }
}
