import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = ['sql-wasm.wasm', 'sql-wasm-browser.wasm'];

for (const file of files) {
  const source = resolve('node_modules/sql.js/dist', file);
  const target = resolve('public', file);

  if (!existsSync(source)) {
    continue;
  }

  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}
