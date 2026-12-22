import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, fakeStorage, fakeTime, flush, launch, reply } from './helpers.js';

const PAY = /\/pay$/;

async function held(t, options = {}) {
  const advance = fakeTime(t);
  const ui = await launch(t, options);
  await ui.book(10);
  return { ui, advance, server: ui.server, booking: () => ui.server.bookings.get('booking-1') };
}

test('double click pays once; paid only after the server says so', async t => {
  const { ui, advance, server, booking } = await held(t);
  await Promise.all([ui.$('pay').fire(), ui.$('pay').fire()]);
  await flush();
  await ui.$('pay').fire();
  assert.equal(server.count('POST', PAY), 1);
  assert.equal(ui.$('ticket').dataset.status, 'pending');
  assert.equal(ui.$('payment-state').dataset.state, 'pending');
  assert.match(ui.$('payment-state').textContent, /Ожидаем подтверждение оплаты/);
  assert.doesNotMatch(ui.$('notice').textContent, /Выбери свободное место/);
  await advance(10000);
  assert.equal(ui.$('ticket').dataset.status, 'pending');
  booking().status = 'paid';
  await advance(2000);
  assert.equal(ui.$('ticket').dataset.status, 'paid');
  assert.equal(ui.$('payment-state').dataset.state, 'idle');
  assert.equal(ui.$('payment-state').hidden, true);
  assert.equal(ui.seat(10).className, 'seat sold mine');
});

for (const [name, failure] of [
  ['a broken connection', () => Promise.reject(new TypeError('reset'))],
  ['a 502 answer', () => reply(502, {})],
  ['an unreadable answer', () => reply(202, { oops: true })],
]) {
  test(name + ' on /pay is uncertain and is not repeated', async t => {
    const { ui, advance, server, booking } = await held(t);
    server.override = method => (method === 'POST' ? failure() : null);
    await ui.press('pay');
    assert.equal(ui.$('payment-state').dataset.state, 'uncertain');
    assert.match(ui.$('payment-state').textContent, /Результат неизвестен/);
    await advance(40000);
    assert.equal(server.count('POST', PAY), 1);
    booking().status = 'paid';
    await advance(2000);
    assert.equal(ui.$('ticket').dataset.status, 'paid');
  });
}

test('a silent /pay times out into uncertain', async t => {
  const { ui, advance, server } = await held(t);
  server.override = method => (method === 'POST' ? 'hang' : null);
  await ui.press('pay');
  assert.equal(ui.$('payment-state').dataset.state, 'pending');
  assert.equal(ui.$('pay').disabled, true);
  await advance(30500);
  assert.equal(ui.$('payment-state').dataset.state, 'uncertain');
  assert.equal(server.count('POST', PAY), 1);
});

test('after 30 seconds still held offers one safe retry', async t => {
  const { ui, advance, server } = await held(t);
  await ui.press('pay');
  await advance(29000);
  assert.equal(ui.$('pay-retry').hidden, true);
  await advance(1500);
  assert.equal(ui.$('pay-retry').hidden, false);
  assert.match(ui.$('payment-state').textContent, /Повторный запрос безопасен/);
  assert.equal(server.count('POST', PAY), 1);
  await Promise.all([ui.$('pay-retry').fire(), ui.$('pay-retry').fire()]);
  await flush();
  assert.equal(server.count('POST', PAY), 2);
  assert.equal(ui.$('pay-retry').hidden, true);
});

test('409 on /pay shows the real status', async t => {
  const { ui, server, booking } = await held(t);
  server.override = (method, path, apply) => {
    if (method !== 'POST') return null;
    booking().status = 'paid';
    return apply();
  };
  await ui.press('pay');
  assert.equal(ui.$('ticket').dataset.status, 'paid');
});

test('404 on /pay while the booking exists: payment is not connected', async t => {
  const { ui, server } = await held(t);
  server.payRoute = false;
  await ui.press('pay');
  assert.match(ui.$('notice').textContent, /ещё не подключена/);
  assert.equal(ui.$('ticket').dataset.status, 'held');
  assert.equal(ui.$('payment-state').dataset.state, 'idle');
  assert.equal(ui.$('pay').disabled, false);
});

test('404 on /pay and on the booking: the booking is gone', async t => {
  const { ui, server } = await held(t);
  server.bookings.clear();
  await ui.press('pay');
  assert.match(ui.$('notice').textContent, /Бронь не найдена/);
  assert.equal(ui.$('ticket').dataset.status, 'none');
  assert.equal(ui.storage.map.size, 0);
});

test('a reload during /pay stays uncertain without a second POST', async t => {
  const server = fakeServer();
  const storage = fakeStorage();
  const { ui, advance } = await held(t, { server, storage });
  server.override = method => (method === 'POST' ? 'hang' : null);
  ui.$('pay').click();
  await flush();
  ui.app.stop();
  const next = await launch(t, { server, storage });
  assert.equal(next.$('payment-state').dataset.state, 'uncertain');
  assert.equal(next.$('pay').disabled, true);
  await advance(5000);
  assert.equal(server.count('POST', PAY), 1);
});

test('expired while pending: warn, keep watching and show the refund', async t => {
  const { ui, advance, server, booking } = await held(t, { server: fakeServer({ holdSeconds: 10 }) });
  await ui.press('pay');
  await advance(12000);
  assert.equal(ui.$('ticket').dataset.status, 'expired');
  assert.match(ui.$('payment-state').textContent, /сервер их вернёт/);
  booking().status = 'refunded';
  await advance(5500);
  assert.equal(ui.$('ticket').dataset.status, 'refunded');
  assert.equal(ui.$('payment-state').dataset.state, 'idle');
  const gets = server.count('GET', /bookings/);
  await advance(20000);
  assert.equal(server.count('GET', /bookings/), gets);
});

test('the refund watch ends two minutes after expiry', async t => {
  const { ui, advance, server } = await held(t, { server: fakeServer({ holdSeconds: 10 }) });
  await ui.press('pay');
  await advance(140000);
  const gets = server.count('GET', /bookings/);
  await advance(20000);
  assert.equal(server.count('GET', /bookings/), gets);
  assert.equal(ui.$('payment-state').dataset.state, 'idle');
});
