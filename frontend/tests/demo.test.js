import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoApi } from '../demo-api.js';
import { fakeServer, fakeStorage, fakeTime, launch } from './helpers.js';

test('demo API: 100 seats, 409, 404 and expiry', async t => {
  const advance = fakeTime(t);
  const api = createDemoApi({ storage: fakeStorage(), holdSeconds: 10 });
  assert.equal((await api.getSeats()).length, 100);
  const booking = await api.createBooking(15);
  await assert.rejects(api.createBooking(15), { status: 409 });
  await assert.rejects(api.createBooking(101), { status: 404 });
  await assert.rejects(api.getBooking('none'), { status: 404 });
  await advance(10000);
  assert.equal((await api.getBooking(booking.id)).status, 'expired');
  assert.equal((await api.getSeats())[14].status, 'free');
});

test('demo mode is marked, has no payment and no network', async t => {
  const advance = fakeTime(t);
  const server = fakeServer();
  const ui = await launch(t, { server, search: '?mode=demo', config: { holdSeconds: 10 } });
  await ui.book(15);
  assert.equal(ui.document.body.dataset.mode, 'demo');
  assert.equal(ui.$('connection').className, 'connection demo');
  assert.match(ui.$('mode-banner').textContent, /Демонстрационный/);
  assert.match(ui.$('ticket-status').textContent, /^ДЕМО/);
  assert.match(ui.$('booking-id').textContent, /^Демо ID/);
  assert.equal(ui.$('pay').disabled, true);
  await ui.$('pay').fire();
  await advance(12000);
  assert.equal(ui.$('ticket').dataset.status, 'expired');
  await ui.press('new-selection');
  assert.equal(ui.$('seat-number').textContent, '—');
  assert.equal(ui.seat(15).disabled, false);
  assert.equal(server.calls.length, 0);
});
