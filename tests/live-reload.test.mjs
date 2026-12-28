import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startServer, withLiveReload } from '../scripts/serve.mjs';

test('the live-reload script goes in before the last </body>', () => {
  const out = withLiveReload('<html><body><p>hi</p></body></html>', '123');
  assert.match(out, /"123".*<\/script><\/body><\/html>$/s);
  assert.equal((out.match(/<script>/g) || []).length, 1);
});

test('/version changes when the page file is rebuilt, and the page carries the script', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-')), page = join(dir, 'p.html');
  writeFileSync(page, '<html><body>one</body></html>');
  utimesSync(page, 1000, 1000);
  const server = await startServer({ page, port: 0, log: () => {} });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const v1 = await (await fetch(base + '/version')).text();
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /one/); assert.match(html, /\/version/);
    writeFileSync(page, '<html><body>two</body></html>');
    utimesSync(page, 2000, 2000);
    const v2 = await (await fetch(base + '/version')).text();
    assert.notEqual(v1, v2);
    assert.match(await (await fetch(base + '/')).text(), /two/);
  } finally { server.close(); }
});
