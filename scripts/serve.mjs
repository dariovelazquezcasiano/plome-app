import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

const root = resolve('dist');
const startPort = Number(process.env.PORT ?? 5173);

if (!existsSync(root)) {
  console.error('No existe dist. Ejecuta npm run build primero.');
  process.exit(1);
}

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.db': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

const server = createServer((request, response) => {
  const safePath = decodeURIComponent((request.url ?? '/').split('?')[0]);
  let filePath = join(root, safePath);

  if (!filePath.startsWith(root)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    filePath = join(root, 'index.html');
  }

  const mimeType = mimeTypes[extname(filePath)] ?? 'application/octet-stream';
  response.writeHead(200, {
    'Content-Type': mimeType,
    'Cache-Control': 'no-store',
  });
  createReadStream(filePath).pipe(response);
});

listen(startPort);

function listen(port) {
  server.once('error', (error) => {
    if (error.code === 'EADDRINUSE' && port < startPort + 20) {
      listen(port + 1);
      return;
    }

    throw error;
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`App Plomeria lista en http://localhost:${port}`);
  });
}
