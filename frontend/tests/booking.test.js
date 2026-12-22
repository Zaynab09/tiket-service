import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveMode } from '../app.js';
import { fakeServer, fakeStorage, fakeTime, flush, launch, reply } from './helpers.js';

test('every id used by app.js exists in index.html', () => {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const ids = [...read('app.js').matchAll(/\$\('([a-z][a-z-]*)'\)/g)].map(match => match[1]);
  const html = read('index.html');
  assert.ok(ids.length > 10);
  assert.deepEqual(ids.filter(id => !html.includes('id="' + id + '"')), []);
});

test('API mode is the default and demo must be explicit', () => {
  assert.equal(resolveMode('', {}), 'api');
  assert.equal(resolveMode('?mode=demo', { mode: 'api' }), 'demo');
  assert.equal(resolveMode('?mode=api', { mode: 'demo' }), 'api');
  assert.equal(resolveMode('?mode=other', { mode: 'demo' }), 'demo');
});

test('booking shows the server hall and the held ticket', async t => {
  fakeTime(t);
  const updates = [];
  const ui = await launch(t, { theatre: { update: snapshot => updates.push(snapshot) } });
  assert.equal(ui.$('seats').children.length, 100);
  assert.equal(ui.$('ticket').dataset.status, 'none');
  assert.equal(ui.document.body.dataset.mode, 'api');
  ui.seat(15).click();
  assert.equal(ui.$('ticket').dataset.status, 'selected');
  assert.equal(ui.$('total').textContent, '100 TJS');
  await ui.press('reserve');
  assert.equal(ui.$('ticket').dataset.status, 'held');
  assert.equal(ui.$('timer').textContent, '05:00');
  assert.equal(ui.$('held-count').textContent, '1');
  assert.equal(ui.$('connection').className, 'connection live');
  assert.equal(updates.at(-1).booking.seat_id, 15);
  assert.deepEqual(ui.window.LuminaBooking.snapshot().booking.status, 'held');
});

test('a failing 3D update does not break booking', async t => {
  fakeTime(t);
  t.mock.method(console, 'warn', () => {});
  const ui = await launch(t, { theatre: { update() { throw new Error('webgl'); } } });
  await ui.book(3);
  assert.equal(ui.$('ticket').dataset.status, 'held');
});

test('polling keeps the same seat buttons', async t => {
  const advance = fakeTime(t);
  const ui = await launch(t);
  const before = [...ui.$('seats').children];
  ui.server.occupy(2);
  await advance(6000);
  assert.ok(ui.$('seats').children.every((button, i) => button === before[i]));
  assert.equal(ui.seat(2).className, 'seat held');
  assert.equal(ui.seat(2).disabled, true);
});

test('409 clears the selection and refreshes the hall', async t => {
  fakeTime(t);
  const ui = await launch(t);
  ui.seat(7).click();
  ui.server.occupy(7);
  await ui.press('reserve');
  assert.match(ui.$('notice').textContent, /уже занято/);
  assert.equal(ui.$('seat-number').textContent, '—');
  assert.equal(ui.seat(7).className, 'seat held');
  assert.equal(ui.$('ticket').dataset.status, 'none');
});

test('404 on booking is handled like a taken seat', async t => {
  fakeTime(t);
  const server = fakeServer();
  server.override = method => (method === 'POST' ? reply(404, {}) : null);
  const ui = await launch(t, { server });
  await ui.book(7);
  assert.match(ui.$('notice').textContent, /Такого места нет/);
  assert.equal(ui.$('seat-number').textContent, '—');
});

test('double click on reserve sends one POST', async t => {
  fakeTime(t);
  const ui = await launch(t);
  ui.seat(1).click();
  await Promise.all([ui.$('reserve').fire(), ui.$('reserve').fire()]);
  assert.equal(ui.server.count('POST', /^\/bookings$/), 1);
});

test('a lost POST /bookings is reported as unknown and not repeated', async t => {
  const advance = fakeTime(t);
  const server = fakeServer();
  // The server holds the seat, but the answer never arrives.
  server.override = (method, path, apply) => {
    if (method !== 'POST') return null;
    apply();
    return Promise.reject(new TypeError('connection reset'));
  };
  const ui = await launch(t, { server });
  await ui.book(9);
  await advance(20000);
  assert.match(ui.$('notice').textContent, /неизвестен.*удержаться/);
  assert.equal(server.count('POST', /^\/bookings$/), 1);
  assert.equal(ui.seat(9).className, 'seat held');
});

test('expiry is shown only after the server says so', async t => {
  const advance = fakeTime(t);
  const server = fakeServer({ holdSeconds: 20 });
  const ui = await launch(t, { server });
  await ui.book(4);
  // The server is slow to mark it expired.
  const late = { ...server.bookings.get('booking-1') };
  let slow = true;
  server.override = (method, path) => (slow && path.startsWith('/bookings/') ? reply(200, { ...late }) : null);
  await advance(10000);
  assert.equal(ui.$('timer').textContent, '00:10');
  assert.equal(ui.$('timer-bar').style.width, '50%');
  await advance(10000);
  assert.equal(ui.$('booking-status').textContent, 'Проверяем статус брони');
  assert.equal(ui.$('pay').disabled, true);
  assert.equal(ui.$('ticket').dataset.status, 'held');
  slow = false;
  await advance(2500);
  assert.equal(ui.$('ticket').dataset.status, 'expired');
  assert.equal(ui.$('new-selection').hidden, false);
  assert.equal(ui.seat(4).className, 'seat free');
});

test('the timer follows the server clock, not the client clock', async t => {
  fakeTime(t);
  const ui = await launch(t, { server: fakeServer({ skew: 600000 }) });
  await ui.book(1);
  assert.match(ui.$('timer').textContent, /^0(4:59|5:00)$/);
  assert.equal(ui.$('pay').disabled, false);
});

test('a reload restores the booking and the timer bar', async t => {
  const advance = fakeTime(t);
  const server = fakeServer();
  const storage = fakeStorage();
  const first = await launch(t, { server, storage });
  await first.book(12);
  first.app.stop();
  await advance(150000);
  const second = await launch(t, { server, storage });
  assert.equal(second.$('seat-number').textContent, '12');
  assert.equal(second.$('ticket').dataset.status, 'held');
  assert.equal(second.$('timer').textContent, '02:30');
  assert.equal(second.$('timer-bar').style.width, '50%');
  assert.equal(server.count('POST', /^\/bookings$/), 1);
});

test('a saved booking the server no longer knows is forgotten', async t => {
  fakeTime(t);
  const storage = fakeStorage();
  storage.setItem('lumina:api::booking', 'gone'); // old plain-id format
  const ui = await launch(t, { storage });
  assert.equal(storage.map.size, 0);
  assert.match(ui.$('notice').textContent, /больше не существует/);
  assert.equal(ui.seat(1).disabled, false);
});

test('a new seat cannot be booked until the saved booking is restored', async t => {
  const advance = fakeTime(t);
  const server = fakeServer();
  const booking = server.occupy(5);
  const storage = fakeStorage();
  storage.setItem('lumina:api::booking', JSON.stringify({ id: booking.id }));
  let down = true;
  server.override = (method, path) => (down && path.startsWith('/bookings/') ? reply(503, {}) : null);
  const ui = await launch(t, { server, storage });
  assert.equal(ui.seat(1).disabled, true);
  assert.match(ui.$('notice').textContent, /Не удалось восстановить/);
  down = false;
  await advance(15000);
  assert.equal(ui.$('seat-number').textContent, '5');
});

test('offline: longer pauses, no demo data, automatic recovery', async t => {
  const advance = fakeTime(t);
  const server = fakeServer();
  let down = true;
  server.override = () => (down ? Promise.reject(new TypeError('offline')) : null);
  const ui = await launch(t, { server });
  assert.equal(ui.$('seats').children.length, 0);
  assert.equal(ui.$('free-count').textContent, '—');
  assert.equal(ui.$('connection').className, 'connection offline');
  await advance(66000); // pauses: 6, 12, then 15 seconds
  assert.equal(server.count('GET', /seats/), 6);
  down = false;
  await advance(15000);
  assert.equal(ui.$('connection').className, 'connection live');
  assert.equal(ui.$('seats').children.length, 100);
  assert.doesNotMatch(ui.$('notice').textContent, /Не удалось/);
});

test('a hidden tab is not polled and refreshes on return', async t => {
  const advance = fakeTime(t);
  const ui = await launch(t);
  ui.document.visibilityState = 'hidden';
  await ui.document.fire('visibilitychange');
  const before = ui.server.calls.length;
  await advance(30000);
  assert.equal(ui.server.calls.length, before);
  ui.document.visibilityState = 'visible';
  await ui.document.fire('visibilitychange');
  await flush();
  assert.equal(ui.server.calls.length, before + 1);
});

test('an older seat list does not overwrite a newer one', async t => {
  fakeTime(t);
  const server = fakeServer();
  const ui = await launch(t, { server });
  let release;
  server.override = (method, path, apply) => {
    const stale = apply();
    server.override = null;
    return new Promise(resolve => { release = () => resolve(stale); });
  };
  ui.$('refresh').click();
  server.occupy(1);
  ui.$('refresh').click();
  await flush();
  release();
  await flush();
  assert.equal(ui.seat(1).className, 'seat held');
});
