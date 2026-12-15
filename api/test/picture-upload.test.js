import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (f) => readFile(new URL(`../../${f}`, import.meta.url), 'utf8');

// Every homework picture failed with "That picture could not be opened here" because the
// photo was loaded from a blob: URL, which the page's security policy does not allow for images.
test('homework pictures are read as data: URLs, which the page policy allows', async () => {
  const server = await read('api/src/server.js');
  const imgSrc = server.match(/img-src ([^;]+);/)[1];
  const admin = await read('web/admin/admin.js');
  const shrink = admin.slice(admin.indexOf('function shrinkPhoto'), admin.indexOf('function shrinkPhoto') + 2500);
  assert.ok(shrink.length > 100, 'shrinkPhoto is still in the teacher console');
  if (!imgSrc.includes('blob:')) {
    assert.ok(!shrink.includes('createObjectURL'), 'a blob: URL would be blocked by img-src');
  }
  assert.ok(imgSrc.includes('data:'));
  assert.match(shrink, /readAsDataURL\(file\)/);
});
