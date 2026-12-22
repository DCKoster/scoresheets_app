import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the PWA declares a manifest and versioned offline shell', async () => {
  const [manifest, worker, html, styles, marioKart] = await Promise.all([
    readFile(new URL('../web_app/manifest.webmanifest', import.meta.url), 'utf8'),
    readFile(new URL('../web_app/service-worker.js', import.meta.url), 'utf8'),
    readFile(new URL('../web_app/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../web_app/styles.css', import.meta.url), 'utf8'),
    readFile(new URL('../web_app/src/ui/mario-kart.js', import.meta.url), 'utf8'),
  ]);
  assert.match(manifest, /"start_url": "\.\/"/);
  assert.match(manifest, /icons\/icon\.svg/);
  assert.match(html, /manifest\.webmanifest/);
  assert.doesNotMatch(html, /family-marker|All projects/);
  const lemurPath = './lemur/dk-home-lemur.js';
  assert.ok(html.includes(`src="${lemurPath}"`));
  assert.ok(worker.includes(`'${lemurPath}'`));
  assert.ok((await readFile(new URL(`../web_app/${lemurPath}`, import.meta.url))).length > 0);
  assert.match(worker, /const APP_SHELL = \[\s*'\/'/);
  assert.match(worker, /CACHE_VERSION = 'scoresheets-shell-v\d+'/);
  assert.match(worker, /'\.\/src\/main\.js'/);
  assert.match(worker, /'\.\/src\/data\/mario-kart\.js'/);
  assert.match(worker, /'\.\/src\/ui\/mario-kart\.js'/);
  assert.match(worker, /'\.\/src\/ui\/copy-session\.js'/);
  assert.match(worker, /'\.\/src\/scoring\/elo\.js'/);
  assert.match(worker, /'\.\/src\/ui\/elo-chart\.js'/);
  assert.ok(worker.includes("'./src/utils/dates.js'"));
  assert.ok(worker.includes("'./src/ui/round-scores.js'"));
  assert.ok(worker.indexOf("url.pathname.startsWith('/api/')") < worker.indexOf('event.respondWith'));
  const mcpBypass = worker.indexOf("url.pathname === '/mcp'");
  const metadataBypass = worker.indexOf("url.pathname.startsWith('/.well-known/oauth-')");
  assert.ok(mcpBypass >= 0 && mcpBypass < worker.indexOf('event.respondWith'));
  assert.ok(metadataBypass >= 0 && metadataBypass < worker.indexOf('event.respondWith'));
  assert.match(worker, /request\.mode === 'navigate'/);
  assert.match(worker, /caches\.delete/);
  assert.match(worker, /!response\.redirected/);
  assert.doesNotMatch(worker, /cache\.put\(request, response\.clone\(\)\)\);/);
  const itemGridColumns = [...styles.matchAll(/\.mario-item-grid \{[^}]*grid-template-columns: repeat\((\d+),/g)];
  assert.deepEqual(itemGridColumns.map(([, columns]) => columns), ['6']);
  assert.equal([...styles.matchAll(/\.mario-placement-buttons \{[^}]*grid-template-columns: repeat\(12,/g)].length, 1);
  assert.match(marioKart, /element\('div', undefined, 'mario-placement-row'\)/);
  assert.doesNotMatch(html, /target-races/);
});
