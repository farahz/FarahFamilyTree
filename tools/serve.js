// Local web server for www/, for development, with the live site's security policy. The browser tests use `respond` directly.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { csp } from '../infra/csp.js';

const root = fileURLToPath(new URL('../www', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.jpg': 'image/jpeg' };
const policy = csp({ cognito: 'https://cognito-idp.eu-central-1.amazonaws.com' });

/** The answer for an address: { status, headers, body }. */
export async function respond(url) {
  try {
    const name = decodeURIComponent(new URL(url, 'http://x').pathname);
    const file = path.join(root, name.endsWith('/') ? `${name}index.html` : name);
    if (!file.startsWith(root + path.sep)) throw new Error('outside');
    const body = await fs.readFile(file);
    const type = types[path.extname(file)] ?? 'application/octet-stream';
    return { status: 200, body, headers: { 'Content-Type': type.startsWith('image/') ? type : `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Content-Security-Policy': policy } };
  } catch { return { status: 404, headers: {}, body: '' }; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  http.createServer(async (req, res) => {
    const { status, headers, body } = await respond(req.url);
    res.writeHead(status, headers).end(body);
  }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
}
