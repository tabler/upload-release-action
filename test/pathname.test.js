import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPathname, sanitizeFileName, versionFromFileName } from '../src/pathname.js';

test('reads the version from a file name', () => {
  assert.equal(versionFromFileName('tabler-1.6.1.zip'), '1.6.1');
  assert.equal(versionFromFileName('tabler-icons-3.40.0.zip'), '3.40.0');
  assert.equal(versionFromFileName('tabler-emails-v3.0.zip'), '3.0');
  assert.equal(versionFromFileName('tabler-2.0.0-next.3.zip'), '2.0.0-next.3');
  assert.equal(versionFromFileName('tabler.zip'), null);
});

test('builds the pathname the site expects', () => {
  assert.equal(
    buildPathname({ product: 'icons', version: '3.40.0', fileName: 'tabler-icons-3.40.0.zip' }),
    'products/icons/3.40.0/tabler-icons-3.40.0.zip',
  );
  assert.equal(sanitizeFileName('My Package (1).ZIP'), 'My-Package-1.zip');
});

test('rejects a bad product or version', () => {
  assert.throws(() => buildPathname({ product: '../ui', version: '1.0.0', fileName: 'a.zip' }), /Invalid product/);
  assert.throws(() => buildPathname({ product: 'ui', version: 'latest', fileName: 'a.zip' }), /Invalid version/);
});
