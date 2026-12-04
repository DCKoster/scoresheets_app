import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const [url, fixtureFile, traceFile] = process.argv.slice(2);
assert(url && fixtureFile, 'Usage: npm run verify:browser -- <origin> <fixture-file> [new-cpu-trace-file]');
const origin = new URL(url).origin;
const fixture = JSON.parse(await readFile(fixtureFile, 'utf8'));
const { groupA, groupB, game, accounts, identities } = fixture;
const [owner, alice, bob] = identities;
const groupPath = (resource) => `/api/groups/${groupA.id}/${resource}`;
const profile = await mkdtemp(join(tmpdir(), 'scoresheets-browser-'));
let context;
let page;
let replaying = false;
const samples = [];

async function request(path, actor, { method = 'GET', body, status = 200 } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      Origin: origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(actor ? { Cookie: actor.cookie, 'X-Scoresheets-Account': actor.id } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data?.error)}`);
  return data;
}

async function open(offline = false) {
  context = await chromium.launchPersistentContext(profile, { locale: 'en-GB', offline });
  page = context.pages()[0];
  page.on('pageerror', (error) => console.error('Browser error:', error.message));
  page.on('dialog', (dialog) => dialog.accept());
  page.on('response', (response) => {
    if (!replaying || !new URL(response.url()).pathname.endsWith('/sync')) return;
    const ray = response.headers()['cf-ray'] ?? null;
    samples.push({ scenario: 'syncOfflineReplay', ray, status: response.status(), start: response.request().timing().startTime });
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
}

async function signIn(identity, targetPage = page) {
  const form = targetPage.locator('#group-login');
  if (!(await form.isVisible())) await targetPage.locator('#group-show-login').click();
  await form.locator('[name=username]').fill(identity.username);
  await form.locator('[name=code]').fill(identity.code);
  const reply = targetPage.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/sign-in');
  await form.getByRole('button', { name: 'Sign in' }).click();
  const response = await reply;
  assert.equal(response.status(), 200, 'Browser username and login code accepted');
  await form.waitFor({ state: 'hidden' });
}

async function verifyCompactLogin() {
  const trigger = page.locator('#group-show-login');
  const dialog = page.getByRole('dialog', { name: 'Sign in' });
  const tabs = page.locator('.tabs');
  const originalViewport = page.viewportSize();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 720 });
    const before = await tabs.boundingBox();
    await trigger.click();
    await dialog.waitFor();
    const box = await dialog.boundingBox();
    assert(box.width <= Math.min(352, width - 32), 'Sign-in dialog is compact with room at the sides');
    assert.equal((await tabs.boundingBox()).y, before.y, 'Opening sign-in does not move the tabs');
    assert.equal(await page.locator('#group-panel').isVisible(), false);
    assert(await dialog.getByLabel('Username').evaluate((input) => input === document.activeElement));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await trigger.evaluate((button) => button === document.activeElement));
  }
  await page.setViewportSize(originalViewport);
  await trigger.click();
  await dialog.getByLabel('Username').fill('bad-login');
  await dialog.getByLabel('Login code').fill('invalid');
  await page.route('**/api/auth/sign-in', (route) => route.fulfill({ status: 401, json: { error: 'cloud.invalidLogin' } }), { times: 1 });
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await dialog.getByRole('alert').getByText('Incorrect username or login code.').waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'hidden' });
}

async function selectGroup() {
  const control = page.locator('#group-choice');
  await control.selectOption(groupA.id);
  await page.getByRole('button', { name: 'New Session' }).click();
  await page.locator('#group-players').waitFor({ state: 'visible' });
}

async function verifyGroupPanelDisclosure() {
  const toggle = page.locator('#group-toggle');
  const panel = page.locator('#group-panel');
  const controls = page.locator('#group-account-controls');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await toggle.press('Enter');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.getByText(groupA.name, { exact: true }).waitFor();
  assert.equal(await page.locator('#group-players').isVisible(), true);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await toggle.getByText(groupA.name, { exact: true }).waitFor();
  assert.equal(await panel.isVisible(), false, 'Reload keeps the group panel collapsed');

  await toggle.click();
  await controls.waitFor({ state: 'visible' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#group-choice').inputValue(), groupA.id);
}

async function record(guest, gameId = game.id) {
  await page.getByRole('button', { name: 'New Session' }).click();
  await page.locator('#game').selectOption(gameId);
  await page.getByRole('combobox', { name: 'Player 1' }).selectOption(accounts.alice.id);
  await page.getByLabel('Guest name').fill(guest);
  await page.getByRole('button', { name: 'Start session' }).click();
  const scores = page.locator('#entry-panel input[type=number]');
  await scores.nth(0).fill('7');
  await scores.nth(1).fill('11');
  await page.getByRole('button', { name: 'Save session' }).click();
  await page.locator('#view-history').getByText(guest, { exact: false }).waitFor();
}

async function status(text) {
  await page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor({ state: 'visible' });
}

async function cachedGroup() {
  return page.evaluate(async ({ accountId, groupId }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('scoresheets-groups', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('groups').objectStore('groups').get([accountId, groupId]);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  }, { accountId: accounts.alice.id, groupId: groupA.id });
}

async function countPending(expected) {
  const deadline = Date.now() + 20000;
  let actual;
  do {
    actual = (await cachedGroup())?.operations.length ?? 0;
    if (actual === expected) return;
    await delay(100);
  } while (Date.now() < deadline);
  assert.equal(actual, expected, 'IndexedDB pending operation count');
}

const history = () => request(groupPath('matches'), accounts.bob);
const find = async (guest) => (await history()).sessions.find(({ participants }) => participants.some(({ displayName }) => displayName === guest));

async function verifyElo() {
  const id = randomUUID();
  const teamName = `Elo team ${id.slice(0, 8)} ${'LongRacerName'.repeat(7)} / ${'AnotherRacerName'.repeat(5)}`;
  const participants = [
    { id: 'alice', userId: accounts.alice.id, displayName: 'Alice' },
    { id: 'team', displayName: teamName, sharedSeat: [
      { userId: accounts.bob.id, displayName: 'Bob' },
      { userId: accounts.owner.id, displayName: 'Owner' },
    ] },
  ];
  const races = ['Mario Kart Stadium', 'Water Park'].map((track) => ({
    id: randomUUID(), track, cc: '150cc', itemSet: 'normal', itemIds: [],
    participantIds: ['alice', 'team'], placements: { alice: 1, team: 2 },
  }));
  const response = await page.request.post(origin + groupPath('sync'), {
    headers: { Origin: origin, 'X-Scoresheets-Account': accounts.alice.id },
    data: {
      id, type: 'save', operationId: randomUUID(), expectedRevision: 0,
      match: { id, gameId: 'mario-kart-8', createdAt: '2021-01-02T12:00:00.000Z', participants, entries: { races } },
    },
  });
  assert.equal(response.status(), 200, 'Seed a synced two-race Mario Kart session');
  await page.locator('#group-refresh').click();

  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  const solo = page.getByRole('table', { name: 'Solo players' }).getByRole('row').filter({ hasText: 'Alice' });
  const shared = page.getByRole('table', { name: 'Shared-seat teams' }).getByRole('row').filter({ hasText: teamName });
  await solo.getByText('1,530.5*', { exact: true }).waitFor();
  await shared.getByText('1,469.5*', { exact: true }).waitFor();
  assert.deepEqual(await solo.getByRole('cell').allTextContents(), ['Alice', '1,530.5*', '2']);
  const eloSection = page.locator('.statistics-elo');
  const note = eloSection.getByText('* Provisional rating. Fewer than 5 rated races.', { exact: true });
  await note.waitFor();
  assert.equal(await note.count(), 1);
  assert.equal(await eloSection.locator(':scope > :last-child').getAttribute('class'), 'elo-provisional-note');
  await page.locator('#elo-solo-title').press('Enter');
  await solo.waitFor({ state: 'hidden' });
  await shared.waitFor();
  await page.locator('#elo-shared-title').click();
  await shared.waitFor({ state: 'hidden' });
  await eloSection.getByRole('button', { name: 'Merge lists' }).click();
  const combined = eloSection.getByRole('table', { name: 'Combined rankings' });
  assert.deepEqual(await combined.locator('tbody tr').allTextContents(), ['Alice1,530.5*2Solo', `${teamName}1,469.5*2Shared seat`]);
  assert.equal(await note.count(), 1);
  await page.locator('#elo-combined-title').click();
  await combined.waitFor({ state: 'hidden' });
  await note.waitFor();
  await eloSection.getByRole('button', { name: 'Split lists' }).click();
  assert.equal(await solo.isVisible(), false);
  assert.equal(await shared.isVisible(), false);
  await page.locator('#elo-solo-title').click();
  await page.locator('#elo-shared-title').click();
  const chart = page.locator('.elo-history');
  const scrubber = chart.getByRole('slider');
  const legend = chart.locator('.elo-chart-legend');
  await chart.locator(':scope > summary').click();
  await scrubber.waitFor({ state: 'hidden' });
  await solo.waitFor();
  await chart.locator(':scope > summary').click();
  await chart.getByRole('img', { name: 'Elo over time' }).waitFor();
  await legend.getByText('1,530.5', { exact: true }).waitFor();
  await scrubber.press('Home');
  await legend.getByText('1,516.0', { exact: true }).waitFor();
  await chart.locator('.elo-chart-controls select').first().selectOption('true');
  await legend.getByText('1,469.5', { exact: true }).waitFor();
  const viewport = page.viewportSize();
  for (const locale of ['en', 'nl']) {
    if (locale === 'nl') await page.locator('#language').click();
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await chart.locator('.elo-chart-picker summary').click();
      const metrics = await chart.evaluate((el) => {
        const outer = el.getBoundingClientRect();
        const contained = (selector) => {
          const box = el.querySelector(selector).getBoundingClientRect();
          return box.width > 0 && box.right <= outer.right + 1;
        };
        return {
          font: parseFloat(getComputedStyle(el.querySelector('.elo-axis-label')).fontSize),
          picker: contained('.elo-chart-picker fieldset'),
          name: contained('.elo-chart-picker label span'),
          legend: contained('.elo-chart-legend > span'),
        };
      });
      assert(metrics.font >= 12 && metrics.picker && metrics.name && metrics.legend, JSON.stringify({ width, locale, metrics }));
      await chart.locator('.elo-chart-picker summary').click();
    }
  }
  await page.locator('#language').click();
  await page.setViewportSize(viewport);
  await chart.getByText('Compare racers (1)', { exact: true }).click();
  await chart.getByRole('checkbox', { name: teamName }).uncheck();
  await chart.getByText('Select racers to compare their Elo history.', { exact: true }).waitFor();
  await chart.getByRole('checkbox', { name: teamName }).check();
  await chart.getByText('Compare racers (1)', { exact: true }).click();
  await chart.locator('.elo-chart-controls select').first().selectOption('false');
  await chart.locator('.elo-chart-controls select').nth(1).selectOption('50');
  await legend.getByText('1,530.5', { exact: true }).waitFor();
  await page.locator('.statistics-filter-panel select').selectOption('30');
  await solo.getByText('1,530.5*', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Session History' }).click();
  const card = page.locator('#saved-list .list-item').filter({ hasText: teamName });
  await card.getByText('Round details', { exact: true }).click();
  await card.getByText(/Session Elo change: Alice \+30\.5/).waitFor();
  assert.equal(await card.getByText(/Race Elo change:/).count(), 2);
  await card.getByText(/Race Elo change: Alice \+16\.0/).waitFor();

  await context.setOffline(true);
  await card.getByRole('button', { name: 'Edit session' }).click();
  await page.locator('.mario-races .round-row').first().getByRole('button', { name: 'Edit', exact: true }).click();
  const positions = page.locator('.mario-placement-row');
  await positions.nth(0).getByRole('button', { name: 'Place 3', exact: true }).click();
  await positions.nth(1).getByRole('button', { name: 'Place 1', exact: true }).click();
  await positions.nth(0).getByRole('button', { name: 'Place 2', exact: true }).click();
  await page.getByRole('button', { name: 'Update race' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await card.getByText('Pending sync', { exact: true }).waitFor();
  assert.equal(await card.locator('.history-elo-change').count(), 0, 'Pending session edits have no Elo annotations');
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await solo.getByText('1,530.5*', { exact: true }).waitFor();
  await legend.getByText('1,530.5', { exact: true }).waitFor();

  await context.setOffline(false);
  await countPending(0);
  await solo.getByText('1,501.5*', { exact: true }).waitFor();
  await legend.getByText('1,501.5', { exact: true }).waitFor();
  await shared.getByText('1,498.5*', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Session History' }).click();
  await card.getByText('Round details', { exact: true }).click();
  await card.getByText(/Session Elo change: Alice \+1\.5/).waitFor();
  await card.getByText(/Race Elo change: Alice -16\.0/).waitFor();
}

async function verifyUnlimitedEloSelection() {
  const id = randomUUID();
  const participants = [];
  for (let index = 0; index < 6; index += 1) {
    const name = `Chart racer ${index + 1}`;
    const { userId } = await request(groupPath('members'), accounts.owner, {
      method: 'POST', status: 201, body: { username: `chart-${id.slice(0, 8)}-${index}`, name },
    });
    participants.push({ id: `racer-${index}`, userId, displayName: name });
  }
  const participantIds = participants.map(({ id }) => id);
  const placements = Object.fromEntries(participantIds.map((id, rank) => [id, rank + 1]));
  const races = Array.from({ length: 5 }, () => ({ id: randomUUID(), track: 'Mario Kart Stadium', cc: '150cc', itemSet: 'normal', itemIds: [], participantIds, placements }));
  await request(groupPath('sync'), accounts.owner, {
    method: 'POST', body: {
      id, type: 'save', operationId: randomUUID(), expectedRevision: 0,
      match: { id, gameId: 'mario-kart-8', createdAt: '2021-01-03T12:00:00.000Z', participants, entries: { races } },
    },
  });
  await page.locator('#group-refresh').click();
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  const solo = page.getByRole('table', { name: 'Solo players' }).getByRole('row').filter({ hasText: 'Chart racer 1' });
  await solo.waitFor();
  const [, rating, count] = await solo.getByRole('cell').allTextContents();
  assert.equal(count, '5');
  assert(!rating.includes('*'), 'Established ratings do not have an asterisk');
  const chart = page.locator('.elo-history');
  await chart.locator('.elo-chart-picker summary').click();
  const racers = chart.getByRole('checkbox');
  assert.equal(await racers.count(), 7);
  for (const racer of await racers.all()) await racer.check();
  assert.equal(await chart.getByRole('checkbox', { checked: true }).count(), 7);
  assert.equal(await chart.locator('.elo-chart-legend > span').count(), 7);
  const colors = await chart.locator('.elo-plot path').evaluateAll((paths) => paths.map((path) => path.getAttribute('stroke')));
  assert.equal(new Set(colors).size, 7, 'Every selected racer has a plotted series with its own color');
}

async function verifyCopy() {
  const localId = randomUUID();
  const guest = `Local guest ${localId.slice(0, 8)}`;
  const original = {
    schemaVersion: 3, id: localId, gameId: 'regenwormen', gameNameAtPlay: 'Pick-omino',
    createdAt: '2020-04-06T13:45:00.000Z', playMode: 'competitive', scoreCategories: [],
    scoring: { engineId: 'final-total', ranking: 'highest' },
    participants: [{ id: 'player', displayName: 'Daniël' }, { id: 'guest', displayName: guest }],
    entries: { values: { player: 7, guest: 3 } }, totals: { player: 7, guest: 3 },
  };
  const backup = {
    name: 'overlapping-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, sessions: [original], customGames: [] })),
  };

  async function review(targetPage) {
    await targetPage.locator('#group-choice').selectOption('');
    await targetPage.getByRole('button', { name: 'Session History' }).click();
    await targetPage.locator('#saved-list input[type=file]').setInputFiles(backup);
    const card = targetPage.locator('.list-item').filter({ hasText: guest });
    await card.getByRole('button', { name: 'Copy to group' }).click();
    const dialog = targetPage.getByRole('dialog', { name: 'Copy to group' });
    await dialog.getByLabel('Destination group').selectOption(groupA.id);
    const daniel = dialog.getByRole('combobox', { name: 'Link player Daniël' });
    await daniel.locator(`option[value="${accounts.alice.id}"]`).waitFor({ state: 'attached' });
    assert.equal(await daniel.inputValue(), '', 'A different name is not linked automatically');
    assert.equal(await daniel.getByRole('option', { name: 'Create new user' }).count(), 0, 'Only the owner can create accounts');
    await daniel.selectOption(accounts.alice.id);
    return dialog;
  }

  const phoneProfile = await mkdtemp(join(tmpdir(), 'scoresheets-phone-'));
  let phone;
  try {
    phone = await chromium.launchPersistentContext(phoneProfile, { locale: 'en-GB', viewport: { width: 390, height: 844 } });
    const phonePage = phone.pages()[0];
    await phonePage.goto(origin, { waitUntil: 'domcontentloaded' });
    await signIn(alice, phonePage);
    const dialogs = await Promise.all([review(page), review(phonePage)]);
    await Promise.all(dialogs.map((dialog) => dialog.getByRole('button', { name: 'Copy to group' }).click()));
    await Promise.all(dialogs.map((dialog) => dialog.getByRole('button', { name: 'Open group history' }).waitFor()));
    const messages = await Promise.all(dialogs.map((dialog) => dialog.getByRole('status').textContent()));
    assert.deepEqual(messages.sort(), [`Already in ${groupA.name}.`, `Copied to ${groupA.name}.`]);
    const matching = (await history()).sessions.filter(({ participants }) => participants.some(({ displayName }) => displayName === guest));
    assert.equal(matching.length, 1);
    assert.equal(matching[0].createdAt, original.createdAt);
    assert.deepEqual(matching[0].totals, original.totals);
    assert.deepEqual(matching[0].participants, [
      { ...original.participants[0], userId: accounts.alice.id },
      { ...original.participants[1], userId: null },
    ]);
    await dialogs[0].getByRole('button', { name: 'Open group history' }).click();
    await page.waitForFunction((id) => document.querySelector('#group-choice').value === id, groupA.id);
    await page.locator('#saved-list').getByText(guest, { exact: false }).waitFor();
    assert.equal(await page.locator('#group-choice').inputValue(), groupA.id);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('scoresheets-web-sessions-v2')));
    assert.deepEqual(stored.find(({ id }) => id === localId), original);
  } finally {
    if (phone) await phone.close();
    await rm(phoneProfile, { recursive: true, force: true });
  }
}

async function verifyBatchCopy() {
  const browser = await chromium.launch();
  try {
    const ownerPage = await browser.newPage({ locale: 'en-GB', serviceWorkers: 'block' });
    await ownerPage.goto(origin, { waitUntil: 'domcontentloaded' });
    await signIn(owner, ownerPage);
    await ownerPage.waitForFunction(() => Boolean(document.querySelector('#group-choice').value));
    await ownerPage.locator('#group-choice').selectOption('');
    await ownerPage.getByRole('button', { name: 'Session History' }).click();
    const suffix = randomUUID().slice(0, 8);
    const newName = `New player ${suffix}`;
    const guest = `Batch guest ${suffix}`;
    const singleName = `Single user ${suffix}`;
    const sources = [newName, newName.toUpperCase(), singleName].map((name, index) => ({
      schemaVersion: 3, id: randomUUID(), gameId: 'regenwormen', gameNameAtPlay: 'Pick-omino',
      createdAt: `2022-01-0${index + 1}T12:00:00.000Z`, playMode: 'competitive', scoreCategories: [],
      scoring: { engineId: 'final-total', ranking: 'highest' },
      participants: [{ id: 'existing', displayName: 'Bob' }, { id: 'new', displayName: name }, { id: 'guest', displayName: guest }],
      entries: { values: { existing: index + 4, new: 2, guest: 3 } },
      totals: { existing: index + 4, new: 2, guest: 3 },
    }));
    await ownerPage.locator('#saved-list input[type=file]').setInputFiles({
      name: 'batch-mock-backup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, sessions: sources, customGames: [] })),
    });
    await ownerPage.getByRole('button', { name: 'Select sessions' }).click();
    await ownerPage.getByRole('button', { name: 'Select all' }).click();
    const singleCard = ownerPage.locator('.list-item').filter({ hasText: singleName });
    await singleCard.getByRole('checkbox').uncheck();
    assert.equal(await ownerPage.getByRole('checkbox', { checked: true }).count(), 2);
    await ownerPage.getByRole('button', { name: 'Copy sessions' }).click();
    const dialog = ownerPage.getByRole('dialog', { name: 'Copy sessions' });
    await dialog.getByLabel('Destination group').selectOption(groupB.id);
    const bobPicker = dialog.getByRole('combobox', { name: 'Link player Bob' });
    await bobPicker.waitFor();
    assert.equal(await bobPicker.inputValue(), accounts.bob.id, 'Exact display name is auto-linked');
    const newPicker = dialog.getByRole('combobox', { name: new RegExp(`Link player ${newName}`, 'i') });
    assert.equal(await newPicker.count(), 1, 'A name shared across sessions is reviewed once');
    const guestPicker = dialog.getByRole('combobox', { name: `Link player ${guest}` });
    await dialog.getByRole('button', { name: 'Create accounts for all' }).click();
    assert.equal(await guestPicker.getByRole('option', { name: 'Create new user', selected: true }).count(), 1);
    await dialog.getByRole('button', { name: 'Keep all as guests' }).click();
    assert.equal(await newPicker.inputValue(), '');
    await dialog.getByRole('button', { name: 'Create accounts for all' }).click();
    await guestPicker.selectOption({ label: 'Guest' });
    const username = `batch-user-${suffix}`;
    await dialog.getByRole('textbox', { name: new RegExp(`Username for ${newName}`, 'i') }).fill(username);
    const route = `**/api/groups/${groupB.id}/sync`;
    let interruption = true;
    await ownerPage.route(route, async (intercept) => {
      if (interruption && intercept.request().postDataJSON().match.id === sources[0].id) {
        interruption = false;
        await intercept.fulfill({ status: 500, json: { error: 'cloud.serverError' } });
      } else await intercept.continue();
    });
    await dialog.getByRole('button', { name: 'Copy sessions' }).click();
    await dialog.getByRole('status').getByText(/Still to copy 1/).waitFor();
    const login = dialog.getByRole('textbox', { name: new RegExp(`^${newName}$`, 'i') });
    assert.match(await login.inputValue(), new RegExp(`^${username} · [0-9a-f]{32}$`));
    await dialog.getByRole('button', { name: 'Copy sessions' }).click();
    await dialog.getByRole('status').getByText(/Copied 2, already there 0/).waitFor();

    const groupURL = (path) => `/api/groups/${groupB.id}/${path}`;
    const { members } = await request(groupURL('data'), accounts.owner);
    const created = members.filter((member) => member.username === username);
    assert.equal(created.length, 1, 'Retry does not create another account');
    assert(!members.some(({ name }) => name === guest || name === singleName));
    const { sessions } = await request(groupURL('matches'), accounts.owner);
    const copies = sessions.filter(({ participants }) => participants.some(({ displayName }) => displayName === guest));
    assert.equal(copies.length, 2, 'Only the checked sessions were copied');
    for (const [index, original] of sources.slice(0, 2).entries()) {
      const copy = copies.find(({ createdAt }) => createdAt === original.createdAt);
      assert.deepEqual(copy?.totals, original.totals);
      assert.equal(copy.participants[0].userId, accounts.bob.id);
      assert.equal(copy.participants[1].userId, created[0].id);
      assert.equal(copy.participants[1].displayName, sources[index].participants[1].displayName);
      assert.equal(copy.participants[2].userId, null);
    }

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'Copy sessions' }).click();
    await dialog.getByLabel('Destination group').selectOption(groupB.id);
    await dialog.getByRole('status').getByText(/Copied 0, already there 2/).waitFor();
    assert.equal(await dialog.getByRole('combobox', { name: /^Link player/ }).count(), 0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'Cancel', exact: true }).filter({ visible: true }).click();
    await singleCard.getByRole('button', { name: 'Copy to group' }).click();
    const single = ownerPage.getByRole('dialog', { name: 'Copy to group' });
    await single.getByLabel('Destination group').selectOption(groupB.id);
    await single.getByRole('combobox', { name: `Link player ${singleName}` }).selectOption({ label: 'Create new user' });
    await single.getByRole('button', { name: 'Copy to group' }).click();
    await single.getByRole('button', { name: 'Open group history' }).waitFor();
    assert.match(await single.getByRole('textbox', { name: singleName, exact: true }).inputValue(), / · [0-9a-f]{32}$/);
    const stored = await ownerPage.evaluate(() => JSON.parse(localStorage.getItem('scoresheets-web-sessions-v2')));
    assert.deepEqual(sources.map(({ id }) => stored.find((session) => session.id === id)), sources);

    await single.getByRole('button', { name: 'Close', exact: true }).click();
    const ownerName = members.find(({ id }) => id === accounts.owner.id).name;
    const legacyLabel = `Bob/${ownerName}`;
    const legacyOpponent = `Legacy seat opponent ${suffix}`;
    const legacy = {
      ...sources[0], id: randomUUID(), createdAt: '2022-01-04T12:00:00.000Z',
      participants: [{ id: 'pair', displayName: legacyLabel }, { id: 'other', displayName: legacyOpponent }],
      entries: { values: { pair: 42, other: 12 } }, totals: { pair: 42, other: 12 },
    };
    await ownerPage.locator('#saved-list input[type=file]').setInputFiles({
      name: 'shared-mock-backup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, sessions: [legacy], customGames: [] })),
    });
    const legacyCard = ownerPage.locator('#saved-list .list-item').filter({ hasText: legacyOpponent });
    await legacyCard.getByRole('button', { name: 'Copy to group' }).click();
    await single.getByLabel('Destination group').selectOption(groupB.id);
    const pair = single.getByRole('combobox', { name: `Link player ${legacyLabel}`, exact: true });
    await pair.waitFor();
    assert.equal(await pair.getByRole('option', { name: 'Guest', selected: true }).count(), 1);
    assert.equal(await pair.getByRole('option', { name: 'Create new user' }).count(), 1);
    await pair.selectOption({ label: 'Shared seat' });
    assert.equal(await single.getByLabel(`${legacyLabel} — Shared member 1`).inputValue(), accounts.bob.id);
    assert.equal(await single.getByLabel(`${legacyLabel} — Shared member 2`).inputValue(), accounts.owner.id);
    await single.getByRole('button', { name: 'Copy to group' }).click();
    await single.getByRole('button', { name: 'Open group history' }).click();
    await legacyCard.getByText(`Shared seat: Bob + ${ownerName}`, { exact: true }).waitFor();
    await legacyCard.getByText(`${legacyLabel}: 42`, { exact: false }).waitFor();

    await ownerPage.getByRole('button', { name: 'New Session' }).click();
    for (const [width, gameId] of [[320, 'mario-kart-8'], [390, 'regenwormen']]) {
      await ownerPage.setViewportSize({ width, height: 844 });
      await ownerPage.locator('#game').selectOption(gameId);
      await ownerPage.getByRole('combobox', { name: 'Player 1', exact: true }).selectOption(accounts.owner.id);
      await ownerPage.getByLabel('Guest name').fill('Full guest name');
      await ownerPage.getByRole('button', { name: 'Add player' }).click();
      await ownerPage.getByRole('combobox', { name: 'Player 3', exact: true }).selectOption({ label: 'Shared seat' });
      await ownerPage.getByLabel('Player 3 — Shared member 1').selectOption(accounts.bob.id);
      const remove = ownerPage.getByRole('button', { name: 'Remove player 3' });
      assert.equal(await remove.innerText(), '×');
      assert.equal((await remove.boundingBox()).width, 44);
      const guestWidth = (await ownerPage.getByLabel('Guest name').boundingBox()).width;
      assert(guestWidth > 200 && guestWidth > (await remove.boundingBox()).width * 4);
      await remove.click();
      assert.equal(await ownerPage.getByRole('button', { name: /^Remove player/ }).count(), 0);
      assert.equal(await ownerPage.getByLabel('Guest name').inputValue(), 'Full guest name');
    }
    await ownerPage.locator('#game').selectOption('regenwormen');
    await ownerPage.getByRole('combobox', { name: 'Player 1', exact: true }).selectOption({ label: 'Shared seat' });
    await ownerPage.getByLabel('Player 1 — Shared member 1').selectOption(accounts.owner.id);
    await ownerPage.getByLabel('Player 1 — Shared member 2').selectOption(accounts.bob.id);
    const newOpponent = `Shared seat opponent ${suffix}`;
    await ownerPage.getByLabel('Guest name').fill(newOpponent);
    await ownerPage.getByRole('button', { name: 'Start session' }).click();
    const scores = ownerPage.locator('#entry-panel input[type=number]');
    assert.equal(await scores.count(), 2, 'The pair occupies one scored position');
    await scores.nth(0).fill('16');
    await scores.nth(1).fill('12');
    await ownerPage.getByRole('button', { name: 'Save session' }).click();
    const pairedCard = ownerPage.locator('#saved-list .list-item').filter({ hasText: newOpponent });
    await pairedCard.getByText(`Shared seat: ${ownerName} + Bob`, { exact: true }).waitFor();
    await pairedCard.getByRole('button', { name: 'Edit session' }).click();
    assert.equal(await ownerPage.locator('#group-edit-players').getByLabel('Player 1 — Shared member 1').inputValue(), accounts.owner.id);
    await scores.nth(0).fill('17');
    await ownerPage.getByRole('button', { name: 'Save changes' }).click();
    await pairedCard.getByText(`${ownerName} / Bob: 17`, { exact: false }).waitFor();
  } finally {
    await browser.close();
  }
}

async function verifyRegressionEdges() {
  const browser = await chromium.launch();
  try {
    const local = await browser.newPage({ locale: 'en-GB', serviceWorkers: 'block' });
    const marker = randomUUID().slice(0, 7);
    const recovered = `Recovered ${marker}`;
    const oversizedPlayer = `Oversized ${marker}`;
    const source = {
      id: randomUUID(), gameId: `review-${marker}`, gameNameAtPlay: `Category review ${marker}`,
      createdAt: '2021-01-03T11:00:00.000Z', playMode: 'competitive',
      scoreCategories: ['Stars', 'Tools'], categoryScoring: 'per-round',
      scoring: { engineId: 'round-sum', ranking: 'lowest' },
      participants: [{ id: 'a', displayName: recovered }, { id: 'b', displayName: 'Bob' }],
      entries: { rounds: [{ id: 'r1', scores: { a: { Stars: 5, Tools: 3 }, b: { Stars: 3, Tools: 2 } } }] },
      totals: { a: 8, b: 5 },
    };
    const long = {
      ...source, id: randomUUID(), participants: [{ id: 'a', displayName: oversizedPlayer }, source.participants[1]],
      entries: { rounds: Array.from({ length: 101 }, (_, index) => ({ ...source.entries.rounds[0], id: `round-${index}` })) },
      totals: { a: 808, b: 505 },
    };
    const invalid = { ...source, id: randomUUID(), createdAt: '', participants: [{ id: 'a', displayName: 'Bad date' }, source.participants[1]] };
    const backup = (sessions) => ({
      name: 'review.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, sessions, customGames: [] })),
    });
    await local.goto(origin, { waitUntil: 'domcontentloaded' });
    await signIn(owner, local);
    await local.waitForFunction(() => Boolean(document.querySelector('#group-choice').value));
    await local.locator('#group-choice').selectOption('');
    await local.getByRole('button', { name: 'Session History' }).click();
    const importButton = local.getByRole('button', { name: 'Import backup' });
    const chooser = local.waitForEvent('filechooser');
    await importButton.focus();
    await local.keyboard.press('Enter');
    await (await chooser).setFiles(backup([source, invalid]));
    await local.locator('#app-error').getByText('This backup file is invalid. Nothing was imported.').waitFor();
    assert.equal(await local.evaluate(() => localStorage.getItem('scoresheets-web-sessions-v2')), null);
    await local.locator('#saved-list input[type=file]').setInputFiles(backup([source, long]));
    await local.locator('#app-notice').getByText(/Imported 2 sessions/).waitFor();
    await local.evaluate((bad) => {
      const key = 'scoresheets-web-sessions-v2';
      localStorage.setItem(key, JSON.stringify([bad, ...JSON.parse(localStorage.getItem(key))]));
    }, invalid);
    await local.reload({ waitUntil: 'domcontentloaded' });
    await local.getByRole('button', { name: 'Session History' }).click();
    const cards = local.locator('#saved-list .list-item');
    await cards.filter({ hasText: 'Bad date' }).getByText('Unknown date').waitFor();
    assert.equal(await cards.filter({ hasText: 'Bad date' }).getByRole('button', { name: 'Copy to group' }).count(), 0);
    assert.equal(await cards.filter({ hasText: 'Bad date' }).getByRole('button', { name: 'Delete', exact: true }).count(), 1);
    const valid = cards.filter({ hasText: recovered });
    await valid.getByText('Round details', { exact: true }).click();
    await valid.getByText(`${recovered} (Stars 5, Tools 3)`, { exact: false }).waitFor();
    await valid.getByRole('button', { name: 'Edit session' }).click();
    await local.locator('#entry-panel .round-row').getByText(`${recovered} (Stars 5, Tools 3)`, { exact: false }).waitFor();
    await local.getByRole('button', { name: 'Cancel editing' }).click();
    await local.getByRole('button', { name: 'Select sessions' }).click();
    await local.getByRole('button', { name: 'Select all' }).click();
    assert.equal(await cards.getByRole('checkbox', { checked: true }).count(), 2);
    await local.getByRole('button', { name: 'Copy sessions' }).click();
    const dialog = local.getByRole('dialog', { name: 'Copy sessions' });
    await dialog.getByLabel('Destination group').selectOption(groupB.id);
    await dialog.getByRole('button', { name: 'Create accounts for all' }).click();
    let dropped = false;
    await local.route(`**/api/groups/${groupB.id}/members`, async (route) => {
      if (route.request().method() !== 'POST' || route.request().postDataJSON().name !== recovered || dropped) return route.continue();
      assert.equal((await route.fetch()).status(), 201);
      dropped = true;
      await route.abort('failed');
    });
    const submit = dialog.getByRole('button', { name: 'Copy sessions' });
    await submit.click();
    await dialog.getByRole('status').getByText(/Could not create an account/).waitFor();
    assert(dropped);
    assert.equal(await dialog.locator('.copy-credentials:not(.hidden)').count(), 0);
    await submit.click();
    const recover = dialog.getByRole('button', { name: 'Link account and replace code' });
    await recover.waitFor();
    local.once('dialog', (confirmation) => confirmation.dismiss());
    await recover.click();
    assert.equal(await dialog.locator('.copy-credentials:not(.hidden)').count(), 0);
    local.once('dialog', (confirmation) => confirmation.accept());
    await recover.click();
    await dialog.getByRole('status').getByText(/Copied 1.*Still to copy 1/).waitFor();
    await dialog.getByText('A group session can contain at most 100 rounds or races.', { exact: false }).waitFor();
    assert.match(await dialog.getByRole('textbox', { name: recovered, exact: true }).inputValue(), / · [0-9a-f]{32}$/);
    const roster = await request(`/api/groups/${groupB.id}/data`, accounts.owner);
    assert.equal(roster.members.filter(({ name }) => name === recovered).length, 1);
    assert.equal(roster.members.filter(({ name }) => name === oversizedPlayer).length, 0);
    const statuses = await request(`/api/groups/${groupB.id}/import-status`, accounts.owner, {
      method: 'POST', body: { ids: [source.id, long.id] },
    });
    assert.deepEqual(statuses.matches, [{ id: source.id, status: 'already' }]);
  } finally {
    await browser.close();
  }
}

async function verifyShellUpgrade() {
  const browser = await chromium.launch();
  try {
    const shell = await browser.newContext({ locale: 'en-GB' });
    const local = await shell.newPage();
    await local.goto(origin + '/icons/icon.svg');
    await local.evaluate(async () => {
      const old = await caches.open('scoresheets-shell-v30');
      await old.put('/', new Response('<title>Previous shell</title>', { headers: { 'Content-Type': 'text/html' } }));
    });
    await local.goto(origin);
    await local.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const cached = await local.evaluate(async () => ({
      legacy: (await caches.keys()).includes('scoresheets-shell-v30'),
      dateHelper: Boolean(await caches.match('/src/utils/dates.js')),
      roundFormatter: Boolean(await caches.match('/src/ui/round-scores.js')),
    }));
    assert.deepEqual(cached, { legacy: false, dateHelper: true, roundFormatter: true });
    await shell.setOffline(true);
    await local.reload({ waitUntil: 'domcontentloaded' });
    await local.getByRole('button', { name: 'Session History' }).click();
    await local.getByRole('button', { name: 'Import backup' }).waitFor();
  } finally {
    await browser.close();
  }
}

try {
  await request(groupPath('members'), accounts.owner, { method: 'POST', body: { username: alice.username } });
  await verifyShellUpgrade();
  await verifyRegressionEdges();
  await verifyBatchCopy();
  await open();
  assert.equal(await page.locator('#group-toggle').isVisible(), false);
  await verifyCompactLogin();
  await signIn(alice);
  await verifyCopy();
  await selectGroup();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await verifyGroupPanelDisclosure();
  await verifyElo();
  await verifyUnlimitedEloSelection();
  const guest = `Offline ${randomUUID().slice(0, 7)}`;
  await context.setOffline(true);
  await page.locator('#group-toggle').click();
  await status('Offline. Saved group changes');
  await page.locator('#group-account-controls').waitFor({ state: 'hidden' });
  await page.locator('#group-toggle').click();
  await record(guest);
  await countPending(1);
  await context.close();

  await open(true);
  await page.getByRole('button', { name: 'Session History' }).click();
  await status(guest);
  await status('Pending sync');
  await countPending(1);

  const { games } = await request(groupPath('data'), accounts.owner);
  const previous = games.find(({ id }) => id === game.id);
  await request(groupPath(`games/${game.id}`), accounts.owner, {
    method: 'PUT',
    body: { ...previous, scoring: { ...previous.scoring, ranking: previous.scoring.ranking === 'highest' ? 'lowest' : 'highest' } },
  });
  replaying = true;
  await context.setOffline(false);
  await countPending(0);
  replaying = false;
  const original = await find(guest);
  assert(original, 'A second account sees the synced match');
  assert.equal(original.gameRevision, previous.revision);
  assert.equal(original.scoring.ranking, previous.scoring.ranking);
  const cachesHaveApi = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if ((await (await caches.open(name)).keys()).some((request) => new URL(request.url).pathname.startsWith('/api/'))) return true;
    }
    return false;
  });
  assert.equal(cachesHaveApi, false, 'The service worker cache contains only app assets');

  await context.setOffline(true);
  const card = page.locator('.list-item').filter({ hasText: guest }).first();
  await card.getByRole('button', { name: 'Edit session' }).click();
  await page.locator('#entry-panel input[type=number]').first().fill('22');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await countPending(1);
  const remote = { ...original, entries: { values: { ...original.entries.values, [original.participants[0].id]: 19 } } };
  await request(groupPath('sync'), accounts.owner, {
    method: 'POST',
    body: { type: 'save', operationId: randomUUID(), id: remote.id, expectedRevision: remote.revision, match: remote },
  });
  await context.setOffline(false);
  await status('Sync conflict');
  const conflicted = page.locator('.list-item').filter({ hasText: guest }).first();
  await conflicted.getByText('Alice: 22', { exact: false }).waitFor();
  assert.equal((await find(guest)).totals[original.participants[0].id], 19);
  await page.locator('#group-pending summary').click();
  await page.getByRole('button', { name: 'Discard local change' }).click();
  await countPending(0);

  await context.setOffline(true);
  const duringExpiry = `Expiry ${randomUUID().slice(0, 7)}`;
  await record(duringExpiry, 'regenwormen');
  // A pre-migration browser has a cached account ID and email but no username.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open('scoresheets-groups', 1);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction('browser', 'readwrite');
      const store = tx.objectStore('browser');
      const request = store.get('session');
      request.onsuccess = () => {
        const session = request.result;
        delete session.account.username;
        store.put(session, 'session');
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  await context.close();
  await open(true);

  const { code } = await request(groupPath(`codes/${accounts.alice.id}`), accounts.owner, { method: 'POST' });
  alice.code = code;
  await writeFile(fixtureFile, JSON.stringify(fixture), { mode: 0o600 });
  await context.setOffline(false);
  await status('Sign in again to sync');
  assert.equal(await page.locator('#group-login-dialog').isVisible(), false, 'Session expiry leaves cached scoresheets usable');
  await countPending(1);
  const pending = (await cachedGroup()).operations[0];
  const rejected = await fetch(origin + groupPath('sync'), {
    method: 'POST',
    headers: { Origin: origin, Cookie: accounts.bob.cookie, 'X-Scoresheets-Account': accounts.alice.id, 'Content-Type': 'application/json' },
    body: JSON.stringify(pending),
  });
  assert.equal(rejected.status, 401, "Another account cannot replay Alice's queued operation");
  assert.equal(await find(duringExpiry), undefined);
  await countPending(1);
  replaying = true;
  await signIn(alice);
  await countPending(0);
  replaying = false;
  assert(await find(duringExpiry));

  await context.setOffline(true);
  const whileRemoved = `Removal ${randomUUID().slice(0, 7)}`;
  await record(whileRemoved, 'regenwormen');
  await request(groupPath(`members/${accounts.alice.id}`), accounts.owner, { method: 'DELETE' });
  await context.setOffline(false);
  await status('You no longer have access to this group');
  await countPending(1);
  assert.equal(await find(whileRemoved), undefined);
  assert.equal((await cachedGroup()).snapshot, null);
  assert.equal(await page.locator('#group-choice').inputValue(), '');
  assert.equal(await page.locator('#saved-list').getByText(guest, { exact: false }).count(), 0);
  assert.equal(await page.locator('.statistics-elo').count(), 0, 'Local mode does not retain a private group rating');

  await context.setOffline(true);
  await page.locator('#group-sign-out').click();
  await page.locator('#group-sign-out').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#group-toggle').isVisible(), false);
  await page.waitForFunction(() => Boolean(localStorage.getItem('scoresheets-sign-out')));
  await context.close();
  await open(true);
  await page.locator('#group-show-login').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#group-choice').isVisible(), false);
  await context.setOffline(false);
  await page.waitForFunction(() => !localStorage.getItem('scoresheets-sign-out'));
  await signIn(bob);
  await page.locator('#group-choice').selectOption(groupA.id);
  await page.getByRole('button', { name: 'Session History' }).click();
  await status(guest);
  assert.equal(await page.locator('#group-pending').isVisible(), false);
  console.log('Browser verified race Elo, shared seats, batch copying, deduplication, and offline group sync.');
} finally {
  if (context) await context.close();
  if (traceFile) await writeFile(traceFile, JSON.stringify(samples), { mode: 0o600, flag: 'wx' });
  await rm(profile, { recursive: true, force: true });
}
