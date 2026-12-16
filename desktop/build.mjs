// Reúne en desktop/ todo lo que la aplicación necesita. Requiere haber ejecutado `npm run build` en la raíz.
import { cp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

await rm(here('dist/bundle'), { recursive: true, force: true });
await build({
  entryPoints: [here('src/main.ts')],
  outfile: here('dist/bundle/main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Con binarios o ficheros propios: se copian con la app en node_modules.
  external: ['electron', 'argon2', '@electric-sql/pglite', '@fastify/static', '@fastify/swagger-ui'],
  alias: { '@ashenfall/domain': here('../packages/domain/src/index.ts') },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
// El servidor busca las migraciones en ../../migrations respecto a su propio fichero.
for (const [from, to] of [['../apps/server/migrations', 'migrations'], ['../apps/client/dist', 'client']]) {
  await rm(here(to), { recursive: true, force: true });
  await cp(here(from), here(to), { recursive: true });
}
