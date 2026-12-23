import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, fakeStorage, fakeTime, flush, launch, reply } from './helpers.js';

const PAY = /\/pay$/;
const CHECKOUT = 'http://localhost:9000/checkout';
const PAGE = CHECKOUT + '?order_id=booking-1';

// Records what the app does with every tab, and when it was opened relative to the requests.
function fakeTabs(server) {
  const tabs = [];
  const open = (url, target) => {
    const tab = { url, target, opener: {}, urls: [], closed: false, paySent: server.count('POST', PAY) };
    tab.location = { replace: next => tab.urls.push(next) };
    tab.close = () => { tab.closed = true; };
    tabs.push(tab);
    return tab;
  };
  return { tabs, open };
}

async function held(t, { checkoutUrl = CHECKOUT, open, server = fakeServer(), ...options } = {}) {
  const advance = fakeTime(t);
  const fake = fakeTabs(server);
  const ui = await launch(t, { server, config: { checkoutUrl }, open: open === undefined ? fake.open : open, ...options });
  await ui.book(10);
  return { ui, advance, server, tabs: fake.tabs, booking: () => server.bookings.get('booking-1') };
}

test('the tab opens inside the click and gets the payment page after 202', async t => {
  const { ui, server, tabs } = await held(t);
  assert.equal(ui.$('checkout-link').hidden, true);
  ui.$('pay').click();
  assert.equal(tabs.length, 1); // synchronously, before any await
  await flush();
  const [tab] = tabs;
  assert.deepEqual([tab.url, tab.target, tab.opener, tab.paySent], ['', '_blank', null, 0]);
  assert.deepEqual(tab.urls, [PAGE]);
  assert.equal(tab.closed, false);
  assert.equal(server.count('POST', PAY), 1);
  assert.equal(ui.$('checkout-link').hidden, false);
  assert.equal(ui.$('checkout-link').href, PAGE);
  assert.match(ui.$('payment-state').textContent, /на странице оплаты в другой вкладке/);
  assert.equal(ui.$('ticket').dataset.status, 'pending');
});

test('one tab per accepted click, including the retry', async t => {
  const { ui, advance, tabs } = await held(t);
  await Promise.all([ui.$('pay').fire(), ui.$('pay').fire()]);
  await flush();
  await ui.$('pay').fire();
  await ui.$('pay-retry').fire(); // too early: no request, so no tab
  assert.equal(tabs.length, 1);
  await advance(31000);
  assert.match(ui.$('payment-state').textContent, /отклонён или отменён/);
  await Promise.all([ui.$('pay-retry').fire(), ui.$('pay-retry').fire()]);
  await flush();
  assert.equal(tabs.length, 2);
  assert.deepEqual(tabs[1].urls, [PAGE]);
});

test('a 409 answer closes the tab', async t => {
  const { ui, server, tabs } = await held(t);
  server.override = method => (method === 'POST' ? reply(409, { detail: 'no' }) : null);
  await ui.press('pay');
  assert.equal(tabs[0].closed, true);
  assert.deepEqual(tabs[0].urls, []);
  assert.equal(ui.$('checkout-link').hidden, true);
});

test('a 404 answer closes the tab', async t => {
  const { ui, server, tabs } = await held(t);
  server.payRoute = false;
  await ui.press('pay');
  assert.equal(tabs[0].closed, true);
  assert.deepEqual(tabs[0].urls, []);
  assert.equal(ui.$('checkout-link').hidden, true);
});

test('an unclear 502 still leads to the payment page', async t => {
  const { ui, server, tabs } = await held(t);
  server.override = method => (method === 'POST' ? reply(502, {}) : null);
  await ui.press('pay');
  assert.deepEqual(tabs[0].urls, [PAGE]);
  assert.equal(tabs[0].closed, false);
  assert.equal(ui.$('checkout-link').hidden, false);
});

for (const [name, open] of [
  ['a blocked popup', () => null],
  ['a throwing window.open', () => { throw new Error('blocked'); }],
]) {
  test(name + ' still pays and shows the link', async t => {
    const { ui, server } = await held(t, { open });
    await ui.press('pay');
    assert.equal(server.count('POST', PAY), 1);
    assert.equal(ui.$('payment-state').dataset.state, 'pending');
    assert.equal(ui.$('checkout-link').hidden, false);
    assert.equal(ui.$('checkout-link').href, PAGE);
  });
}

test('the link survives a reload and disappears once paid', async t => {
  const storage = fakeStorage();
  const { ui, advance, server, booking } = await held(t, { storage });
  await ui.press('pay');
  ui.app.stop();
  const next = await launch(t, { server, storage, config: { checkoutUrl: CHECKOUT } });
  assert.equal(next.$('checkout-link').hidden, false);
  assert.equal(next.$('checkout-link').href, PAGE);
  booking().status = 'paid';
  await advance(2000);
  assert.equal(next.$('checkout-link').hidden, true);
});

test('the link is hidden once the booking expires', async t => {
  const { ui, advance } = await held(t, { server: fakeServer({ holdSeconds: 10 }) });
  await ui.press('pay');
  assert.equal(ui.$('checkout-link').hidden, false);
  await advance(12000);
  assert.equal(ui.$('checkout-link').hidden, true);
});

for (const checkoutUrl of ['', 'javascript:alert(1)', '/checkout']) {
  test('no tab and no link for checkoutUrl ' + JSON.stringify(checkoutUrl), async t => {
    const { ui, server, tabs } = await held(t, { checkoutUrl });
    await ui.press('pay');
    assert.equal(server.count('POST', PAY), 1);
    assert.equal(tabs.length, 0);
    assert.equal(ui.$('checkout-link').hidden, true);
    assert.match(ui.$('payment-state').textContent, /Ожидаем подтверждение оплаты/);
  });
}

test('demo mode ignores checkoutUrl', async t => {
  const { ui, tabs } = await held(t, { search: '?mode=demo' });
  await ui.$('pay').fire();
  await flush();
  assert.equal(tabs.length, 0);
  assert.equal(ui.$('checkout-link').hidden, true);
});
