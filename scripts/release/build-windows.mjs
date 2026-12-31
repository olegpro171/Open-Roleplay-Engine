// npm's Windows script shims use CALL and re-expand metacharacters in the
// installation path. Run the same checked-in build tools directly with Node.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildPhase } from './build-timing.mjs';

// Developer type checking remains in npm run check before distribution.
for (const [phase, tool, ...args] of [
  ['bundle-interface', 'node_modules/vite/bin/vite.js', 'build'],
  ['emit-server', 'node_modules/typescript/bin/tsc', '-p', 'tsconfig.server.json', '--noCheck'],
  ['build-knowledge', 'dist/server/server/knowledge/cli.js', 'build'],
]) {
  await buildPhase(phase, () => {
    // The private Node runtime can load our TypeScript config directly. Keep
    // Vite's temporary bundled configs out of shared development dependencies.
    const configLoader = phase === 'bundle-interface' && process.argv.includes('--local-development') ? ['--configLoader', 'native'] : [];
    const result = spawnSync(process.execPath, [resolve(tool), ...args, ...configLoader], { stdio: 'inherit', env: process.env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${phase} failed (exit ${result.status}, signal ${result.signal}).`);
  });
}
