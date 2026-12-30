// Runs the built action against a fake tabler.io and a fake Vercel Blob API.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ACTION = fileURLToPath(new URL('../dist/index.cjs', import.meta.url));
const STATIC_TOKEN = 'static-secret';
const OIDC_TOKEN = 'oidc-jwt';
const dir = mkdtempSync(join(tmpdir(), 'upload-action-'));

/** pathname -> bytes, what the fake store holds. */
let store;
let registered;
let calls;
let server;
let origin;

const readBody = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
};

const json = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};

const authorized = (request) =>
  [`Bearer ${STATIC_TOKEN}`, `Bearer ${OIDC_TOKEN}`].includes(request.headers.authorization);

before(async () => {
  const uploads = new Map();

  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const body = await readBody(request);
    calls.push(`${request.method} ${url.pathname}${request.headers['x-mpu-action'] ? ` ${request.headers['x-mpu-action']}` : ''}`);

    if (url.pathname === '/oidc') {
      assert.equal(request.headers.authorization, 'Bearer runner-token');
      calls.push(`audience ${url.searchParams.get('audience')}`);
      return json(response, 200, { value: OIDC_TOKEN });
    }

    if (url.pathname === '/api/product-files/register') {
      if (!authorized(request)) return json(response, 401, { error: 'Unauthorized' });
      const { pathname } = JSON.parse(body);
      if (!store.has(pathname)) return json(response, 404, { status: 'missing' });
      if (registered.has(pathname)) return json(response, 200, { status: 'exists' });
      registered.add(pathname);
      return json(response, 200, { status: 'registered' });
    }

    if (url.pathname === '/api/product-files/upload') {
      if (!authorized(request)) return json(response, 401, { error: 'Unauthorized' });
      const event = JSON.parse(body);
      assert.equal(event.type, 'blob.generate-presigned-url');
      assert.equal(event.payload.multipart, true);
      const delegation = Buffer.from(JSON.stringify({ storeId: 'store_test' })).toString('base64url');
      return json(response, 200, {
        type: event.type,
        presignedUrlPayload: { delegationToken: `${delegation}.sig`, signature: 'sig', params: {} },
      });
    }

    if (url.pathname === '/blob/mpu') {
      const pathname = url.searchParams.get('pathname');
      const action = request.headers['x-mpu-action'];

      if (action === 'create') {
        uploads.set('upload-1', []);
        return json(response, 200, { key: pathname, uploadId: 'upload-1' });
      }

      if (action === 'upload') {
        uploads.get('upload-1')[Number(request.headers['x-mpu-part-number']) - 1] = body;
        return json(response, 200, { etag: `etag-${request.headers['x-mpu-part-number']}` });
      }

      if (action === 'complete') {
        store.set(pathname, Buffer.concat(uploads.get('upload-1')));
        return json(response, 200, {
          url: `https://test.private.blob.vercel-storage.com/${pathname}`,
          downloadUrl: `https://test.private.blob.vercel-storage.com/${pathname}?download=1`,
          pathname,
          contentType: 'application/zip',
          contentDisposition: 'attachment',
        });
      }
    }

    json(response, 404, { error: 'Not found' });
  });

  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  store = new Map();
  registered = new Set();
  calls = [];
});

function runAction(inputs, env = {}) {
  const outputFile = join(dir, `output-${Math.random().toString(36).slice(2)}`);
  writeFileSync(outputFile, '');

  const inputEnv = Object.fromEntries(
    Object.entries({ url: origin, ...inputs }).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]),
  );

  return new Promise((done) => {
    const child = spawn(process.execPath, [ACTION], {
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: outputFile,
        VERCEL_BLOB_API_URL: `${origin}/blob`,
        ...inputEnv,
        ...env,
      },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stdout += chunk));
    child.on('close', (code) => {
      const outputs = {};
      const lines = readFileSync(outputFile, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        const match = /^(.+)<<(.+)$/.exec(lines[i]);
        if (match) outputs[match[1]] = lines[i + 1];
      }
      done({ code, stdout, outputs });
    });
  });
}

function zip(name, content = 'PK-fake-zip-content') {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

test('uploads and registers a new file with a static token', async () => {
  const file = zip('tabler-icons-3.40.0.zip');
  const result = await runAction({ file, product: 'icons', token: STATIC_TOKEN });

  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(result.outputs, {
    pathname: 'products/icons/3.40.0/tabler-icons-3.40.0.zip',
    version: '3.40.0',
    status: 'registered',
  });
  assert.equal(store.get('products/icons/3.40.0/tabler-icons-3.40.0.zip').toString(), 'PK-fake-zip-content');
  assert.deepEqual(calls, [
    'POST /api/product-files/register',
    'POST /api/product-files/upload',
    'POST /blob/mpu create',
    'POST /blob/mpu upload',
    'POST /blob/mpu complete',
    'POST /api/product-files/register',
  ]);
  // The token shows up only in the command that tells the runner to mask it.
  assert.match(result.stdout, /^::add-mask::static-secret$/m);
  assert.ok(!result.stdout.replace(/^::add-mask::.*$/m, '').includes(STATIC_TOKEN));
});

test('a rerun does not upload again', async () => {
  const file = zip('tabler-1.6.1.zip');
  await runAction({ file, product: 'ui', token: STATIC_TOKEN });
  calls = [];

  const result = await runAction({ file, product: 'ui', token: STATIC_TOKEN });

  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.outputs.status, 'exists');
  assert.deepEqual(calls, ['POST /api/product-files/register']);
});

test('registers a file that an earlier run uploaded but did not record', async () => {
  const file = zip('tabler-1.6.2.zip');
  store.set('products/ui/1.6.2/tabler-1.6.2.zip', Buffer.from('x'));

  const result = await runAction({ file, product: 'ui', token: STATIC_TOKEN });

  assert.equal(result.outputs.status, 'registered');
  assert.deepEqual(calls, ['POST /api/product-files/register']);
});

test('authenticates with GitHub OIDC when no token is given', async () => {
  const file = zip('tabler-icons-3.41.0.zip');
  const result = await runAction(
    { file, product: 'icons', version: 'v3.41.0' },
    { ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?api=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-token' },
  );

  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.outputs.status, 'registered');
  assert.ok(calls.includes(`audience ${origin}`));
  // A fresh token for each of the three calls to the site.
  assert.equal(calls.filter((call) => call === 'GET /oidc').length, 3);
});

test('fails with the reason when the site rejects the token', async () => {
  const result = await runAction({ file: zip('tabler-1.7.0.zip'), product: 'ui', token: 'wrong' });

  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::.*answered 401: Unauthorized/);
  assert.equal(store.size, 0);
});

test('fails without a token and without OIDC', async () => {
  const result = await runAction({ file: zip('tabler-1.7.1.zip'), product: 'ui' });

  assert.equal(result.code, 1);
  assert.match(result.stdout, /id-token: write/);
});

test('fails early on bad input', async () => {
  const missing = await runAction({ file: join(dir, 'nope.zip'), product: 'ui', token: STATIC_TOKEN });
  assert.match(missing.stdout, /File not found/);

  const noVersion = await runAction({ file: zip('tabler.zip'), product: 'ui', token: STATIC_TOKEN });
  assert.match(noVersion.stdout, /No version in the file name/);

  assert.deepEqual(calls, []);
});

test('a site without the endpoint is not mistaken for a missing file', async () => {
  const result = await runAction({ file: zip('tabler-1.8.0.zip'), product: 'ui', token: STATIC_TOKEN, url: `${origin}/blob` });
  // `url` is reduced to its origin, so this still reaches the fake site.
  assert.equal(result.code, 0, result.stdout);

  const closed = createServer((_, response) => response.writeHead(404).end('Not found'));
  await new Promise((done) => closed.listen(0, '127.0.0.1', done));
  const other = await runAction({
    file: zip('tabler-1.8.1.zip'),
    product: 'ui',
    token: STATIC_TOKEN,
    url: `http://127.0.0.1:${closed.address().port}`,
  });
  closed.close();

  assert.equal(other.code, 1);
  assert.match(other.stdout, /answered 404/);
});

test('sends a large file in several parts, byte for byte', async () => {
  const content = randomBytes(20 * 1024 * 1024);
  const file = zip('tabler-icons-3.42.0.zip', content);
  const result = await runAction({ file, product: 'icons', token: STATIC_TOKEN });

  assert.equal(result.code, 0, result.stdout);
  assert.ok(calls.filter((call) => call === 'POST /blob/mpu upload').length > 1);
  assert.ok(store.get('products/icons/3.42.0/tabler-icons-3.42.0.zip').equals(content));
  assert.match(result.stdout, /Uploaded 100%/);
});

test('accepts a pattern that matches one file', async () => {
  const patternDir = mkdtempSync(join(tmpdir(), 'upload-action-glob-'));
  writeFileSync(join(patternDir, 'tabler-2.0.0.zip'), 'PK');

  const one = await runAction({ file: join(patternDir, 'tabler-*.zip'), product: 'ui', token: STATIC_TOKEN });
  assert.equal(one.code, 0, one.stdout);
  assert.equal(one.outputs.pathname, 'products/ui/2.0.0/tabler-2.0.0.zip');

  writeFileSync(join(patternDir, 'tabler-2.0.1.zip'), 'PK');
  const two = await runAction({ file: join(patternDir, 'tabler-*.zip'), product: 'ui', token: STATIC_TOKEN });
  assert.equal(two.code, 1);
  assert.match(two.stdout, /matches 2 files/);
});
