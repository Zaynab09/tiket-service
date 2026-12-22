import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, ApiError } from '../api.js';
import { reply, fakeTime, flush } from './helpers.js';

const booking = { id: 'a1', seat_id: 5, status: 'held', expires_at: '2026-01-01T12:05:00+00:00' };
const answering = response => createApi({ fetch: async () => response });

test('requests use the base address, method and JSON body', async () => {
  const calls = [];
  const api = createApi({ base: 'http://host/', fetch: async (url, options) => {
    calls.push([url, options.method, options.body]);
    return reply(options.method === 'POST' ? 201 : 200, url.endsWith('/seats') ? [{ id: 1, status: 'free' }] : booking);
  } });
  assert.deepEqual(await api.getSeats(), [{ id: 1, status: 'free' }]);
  await api.createBooking(5);
  await api.getBooking('a1');
  await api.pay('a1');
  assert.deepEqual(calls, [
    ['http://host/seats', 'GET', undefined],
    ['http://host/bookings', 'POST', '{"seat_id":5}'],
    ['http://host/bookings/a1', 'GET', undefined],
    ['http://host/bookings/a1/pay', 'POST', undefined],
  ]);
});

test('HTTP errors carry the status and a Russian message', async () => {
  const cases = [
    [404, api => api.getBooking('a1'), /Бронь не найдена/],
    [409, api => api.createBooking(5), /уже занято/],
    [422, api => api.createBooking(5), /отклонил данные/],
    [500, api => api.getSeats(), /Внутренняя ошибка/],
    [502, api => api.getSeats(), /временно недоступен/],
    [503, api => api.getSeats(), /временно недоступен/],
    [504, api => api.pay('a1'), /временно недоступен/],
  ];
  for (const [status, call, message] of cases) {
    await assert.rejects(call(answering(reply(status, {}))), error =>
      error instanceof ApiError && error.kind === 'http' && error.status === status && message.test(error.message));
  }
});

test('a broken connection is a network error', async () => {
  const api = createApi({ fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(api.getSeats(), { kind: 'network', message: /Нет связи/ });
  const cut = answering({ ...reply(200), json: async () => { throw new TypeError('terminated'); } });
  await assert.rejects(cut.getSeats(), { kind: 'network' });
});

test('a silent server is a timeout after 30 seconds', async t => {
  const advance = fakeTime(t);
  const api = createApi({ fetch: (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }) });
  let failure;
  api.getSeats().catch(error => { failure = error; });
  await advance(29500);
  assert.equal(failure, undefined);
  await advance(500);
  await flush();
  assert.equal(failure.kind, 'timeout');
});

test('unexpected answers are format errors', async () => {
  const bad = [
    answering({ ...reply(200), json: async () => { throw new SyntaxError('<html>'); } }).getSeats(),
    answering(reply(200, { seats: [] })).getSeats(),
    answering(reply(200, [{ id: 1, status: 'mine' }])).getSeats(),
    answering(reply(200, [{ id: 1, status: 'free' }, { id: 1, status: 'free' }])).getSeats(),
    answering(reply(201, { ...booking, expires_at: 'soon' })).createBooking(5),
    answering(reply(201, booking)).createBooking(6),
    answering(reply(200, booking)).getBooking('other'),
    answering(reply(202, { ...booking, status: 'ok' })).pay('a1'),
  ];
  for (const request of bad) await assert.rejects(request, { kind: 'format' });
});

test('the clock offset comes from the Date header only', async t => {
  fakeTime(t);
  const without = answering(reply(200, []));
  await without.getSeats();
  assert.equal(without.clockOffset, 0);
  const ahead = answering(reply(200, [], Date.now() + 600000));
  await ahead.getSeats();
  assert.equal(ahead.clockOffset, 600500);
});
