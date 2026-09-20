import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { babel } from '@rollup/plugin-babel';
import commonjs from '@rollup/plugin-commonjs';
import nodeResolve from '@rollup/plugin-node-resolve';
import { rollup } from 'rollup';

const distDir = resolve('dist');
const assetDir = resolve(distDir, 'assets');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(assetDir, { recursive: true });

if (existsSync('public')) {
  cpSync('public', distDir, { recursive: true });
}

writeCssBundle();
await writeJsBundle();
writeHtml();

function writeCssBundle() {
  const cssFiles = [
    'node_modules/@ionic/react/css/core.css',
    'node_modules/@ionic/react/css/normalize.css',
    'node_modules/@ionic/react/css/structure.css',
    'node_modules/@ionic/react/css/typography.css',
    'node_modules/@ionic/react/css/display.css',
    'src/styles.css',
  ];

  const css = cssFiles
    .map((file) => readFileSync(resolve(file), 'utf8'))
    .join('\n\n');

  writeFileSync(resolve(assetDir, 'main.css'), css);
}

async function writeJsBundle() {
  const bundle = await rollup({
    input: 'src/main.tsx',
    plugins: [
      nodeResolve({
        browser: true,
        extensions: ['.mjs', '.js', '.jsx', '.json', '.ts', '.tsx'],
      }),
      commonjs(),
      babel({
        babelHelpers: 'bundled',
        exclude: /node_modules/,
        extensions: ['.js', '.jsx', '.ts', '.tsx'],
        presets: [
          ['@babel/preset-react', { runtime: 'automatic' }],
          ['@babel/preset-typescript', { allowDeclareFields: true }],
        ],
      }),
    ],
    onwarn(warning, defaultHandler) {
      if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
      defaultHandler(warning);
    },
  });

  await bundle.write({
    dir: assetDir,
    format: 'es',
    entryFileNames: 'main.js',
    chunkFileNames: '[name]-[hash].js',
    intro: "var process = { env: { NODE_ENV: 'production' } };",
    sourcemap: false,
  });
  await bundle.close();
}

function writeHtml() {
  const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#005257" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/png" href="/icon-192.png" />
    <link rel="apple-touch-icon" href="/icon-192.png" />
    <link rel="stylesheet" href="/assets/main.css" />
    <title>Plome-APP</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/main.js"></script>
  </body>
</html>
`;

  writeFileSync(resolve(distDir, 'index.html'), html);
}
