import { globSync, openAsBlob, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';

import * as core from '@actions/core';
import { uploadPresigned } from '@vercel/blob/client';

import { buildPathname, CONTENT_TYPE, EXTENSION, MAX_SIZE, versionFromFileName } from './pathname.js';

const UPLOAD_PATH = '/api/product-files/upload';
const REGISTER_PATH = '/api/product-files/register';
const REQUEST_TIMEOUT_MS = 60_000;

function formatBytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A plain path, or a pattern such as `packages-zip/tabler-*.zip` that matches exactly one file. */
function resolveFile(input) {
  if (!/[*?[\]{}]/.test(input)) {
    return resolve(input);
  }

  const matches = globSync(input);

  if (matches.length !== 1) {
    throw new Error(
      matches.length === 0
        ? `File not found: ${input}`
        : `"${input}" matches ${matches.length} files, expected one: ${matches.join(', ')}`,
    );
  }

  return resolve(matches[0]);
}

function readFile(input) {
  const path = resolveFile(input);
  let stats;

  try {
    stats = statSync(path);
  } catch {
    throw new Error(`File not found: ${input}`);
  }

  if (!stats.isFile()) {
    throw new Error(`Not a file: ${input}`);
  }

  if (!path.toLowerCase().endsWith(EXTENSION)) {
    throw new Error(`Only ${EXTENSION} files can be uploaded: ${input}`);
  }

  if (stats.size === 0) {
    throw new Error(`File is empty: ${input}`);
  }

  if (stats.size > MAX_SIZE) {
    throw new Error(`File is larger than ${formatBytes(MAX_SIZE)}: ${input} (${formatBytes(stats.size)})`);
  }

  return { path, name: basename(path), size: stats.size };
}

/**
 * A static token when one is given, otherwise a GitHub OIDC token. OIDC tokens
 * live for a few minutes and an upload can take longer, so a fresh one is
 * requested for every call to the site.
 */
async function authorization({ token, audience }) {
  if (token) {
    return `Bearer ${token}`;
  }

  try {
    return `Bearer ${await core.getIDToken(audience)}`;
  } catch (error) {
    throw new Error(
      `Could not get a GitHub OIDC token (${error instanceof Error ? error.message : error}). ` +
        'Add `permissions: id-token: write` to the job or pass the `token` input.',
    );
  }
}

/**
 * Asks the site to record the file. The site looks the blob up in the store
 * itself, so `missing` means it has not been uploaded yet.
 */
async function register({ origin, pathname, auth }) {
  const response = await fetch(`${origin}${REGISTER_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: await authorization(auth) },
    body: JSON.stringify({ pathname }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const body = await response.json().catch(() => null);
  const status = typeof body?.status === 'string' ? body.status : null;

  if (response.ok && (status === 'registered' || status === 'exists')) {
    return status;
  }

  // Only the endpoint's own answer counts: a plain 404 means the endpoint is not there.
  if (response.status === 404 && status === 'missing') {
    return 'missing';
  }

  const reason = body?.error ?? status ?? response.statusText;
  throw new Error(`${origin}${REGISTER_PATH} answered ${response.status}${reason ? `: ${reason}` : ''}`);
}

async function upload({ origin, pathname, file, auth }) {
  let logged = -1;

  await uploadPresigned(pathname, await openAsBlob(file.path, { type: CONTENT_TYPE }), {
    access: 'private',
    handleUploadUrl: `${origin}${UPLOAD_PATH}`,
    headers: { authorization: await authorization(auth) },
    contentType: CONTENT_TYPE,
    multipart: true,
    onUploadProgress: ({ percentage }) => {
      const step = Math.floor(percentage / 10) * 10;

      if (step > logged) {
        logged = step;
        core.info(`Uploaded ${step}%`);
      }
    },
  });
}

async function run() {
  const file = readFile(core.getInput('file', { required: true }));
  const product = core.getInput('product', { required: true });
  const origin = new URL(core.getInput('url') || 'https://tabler.io').origin;
  const token = core.getInput('token');
  const auth = { token, audience: core.getInput('audience') || origin };

  if (token) {
    core.setSecret(token);
  }

  const version = core.getInput('version').replace(/^v/, '') || versionFromFileName(file.name);

  if (!version) {
    throw new Error(`No version in the file name "${file.name}". Pass the \`version\` input.`);
  }

  const pathname = buildPathname({ product, version, fileName: file.name });

  core.setOutput('pathname', pathname);
  core.setOutput('version', version);

  // Registering first makes a rerun safe: a file that is already in the store is
  // not uploaded again (the store refuses to overwrite), only recorded if needed.
  let status = await register({ origin, pathname, auth });

  if (status === 'missing') {
    core.info(`Uploading ${file.name} (${formatBytes(file.size)}) to ${origin} as ${pathname}`);
    await upload({ origin, pathname, file, auth });

    status = await register({ origin, pathname, auth });

    if (status === 'missing') {
      throw new Error(`The upload finished, but ${pathname} is not in the store.`);
    }
  }

  core.setOutput('status', status);
  core.info(status === 'registered' ? `Registered ${pathname}` : `${pathname} was already registered`);
}

run().catch((error) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
