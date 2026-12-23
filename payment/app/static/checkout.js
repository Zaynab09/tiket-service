// Страница оплаты: спрашиваем статус платежа и показываем нужный экран.
const TEST_CARDS = ['4242424242424242', '4000000000000002'];
const RESULTS = {
  succeeded: ['Оплата принята', 'Деньги получены. Билет подтвердит сайт — вернитесь на него.'],
  failed: ['Платёж не прошёл', 'Он отклонён или отменён. Деньги не списаны. Вернитесь на сайт и попробуйте снова.'],
  refunded: ['Деньги возвращены', 'Бронь уже закончилась, поэтому мы вернули оплату.'],
};

const $ = (id) => document.getElementById(id);
const orderId = new URLSearchParams(location.search).get('order_id');
const api = `/checkout/api/${encodeURIComponent(orderId)}`;
const startedAt = Date.now();

let payment = null;   // последний полученный платёж
let returnUrl = null;
let busy = false;     // идёт оплата или отмена
let version = 0;      // растёт при действиях, чтобы не принять устаревший ответ
let timer;

function notice(text) {
  if ($('notice').textContent !== text) $('notice').textContent = text;
  $('notice').hidden = !text;
}

async function request(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000), ...options });
  return { status: response.status, data: await response.json().catch(() => null) };
}

// Меняем только тексты и видимость, поэтому введённое в форму не пропадает.
function show(next) {
  const changed = payment && payment.status !== next.status;
  payment = next;
  returnUrl = next.return_url;
  const amount = `${next.amount} сомони`;
  $('amount').textContent = amount;
  $('pay').textContent = `Оплатить ${amount}`;
  $('order-id').textContent = `${next.order_id.slice(0, 8)}…`;
  $('order-id').title = next.order_id;
  $('payment-id').textContent = next.payment_id;

  const result = RESULTS[next.status];
  $('details').hidden = false;
  $('form').hidden = next.status !== 'processing';
  $('result').hidden = !result;
  $('back').hidden = !result;
  if (!result) return;

  $('form').reset();
  $('card-error').textContent = '';
  $('result').dataset.status = next.status;
  $('result-title').textContent = result[0];
  $('result-text').textContent = result[1];
  if (changed) $('result-title').focus();
}

async function poll() {
  clearTimeout(timer);
  const asked = version;
  let response;
  try {
    response = await request(api);
  } catch {
    response = { status: 0 };
  }
  if (asked !== version) return; // за это время пользователь нажал кнопку

  let delay = 3000;
  if (response.status === 200 && response.data) {
    notice('');
    show(response.data);
    if (payment.status === 'processing') delay = 2000;
  } else if (response.status === 404) {
    returnUrl = response.data?.return_url ?? returnUrl;
    const late = Date.now() - startedAt > 30000;
    notice(late
      ? 'Платёж всё ещё не создан. Вернитесь на сайт и попробуйте снова.'
      : 'Готовим платёж…');
    $('back').hidden = !late;
    if (!late) delay = 1000;
  } else if (response.status >= 400 && response.status < 500) {
    notice('Ссылка на оплату неверна. Откройте оплату на сайте ещё раз.');
    $('back').hidden = false;
    return; // повторять бесполезно
  } else {
    notice('Нет связи с платёжным сервисом. Пробуем ещё раз…');
  }
  timer = setTimeout(poll, delay);
  return response.status === 200; // true — статус свежий
}

function lock(value) {
  busy = value;
  for (const control of $('form').querySelectorAll('button, input')) control.disabled = value;
}

// Оплата или отмена. Если ответа нет, результат неизвестен — перечитываем статус.
async function send(action, body) {
  if (busy) return;
  lock(true);
  version += 1;
  clearTimeout(timer);
  notice('Отправляем запрос…');
  $('card-error').textContent = '';
  let unclear = false; // неизвестно, выполнил ли сервер действие

  try {
    const response = await request(`${api}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.status === 200 && response.data) {
      notice('');
      show(response.data);
    } else if (response.status === 422) {
      notice('');
      $('card-error').textContent = 'Сервис принимает только тестовые карты.';
    } else {
      unclear = true;
      notice('Проверяем статус платежа…');
    }
  } catch {
    unclear = true;
    notice('Связь прервалась. Проверяем статус платежа…');
  }

  version += 1;
  const fresh = await poll();
  if (unclear && fresh && payment.status === 'processing') {
    $('card-error').textContent = 'Платёж всё ещё ждёт оплаты. Можно попробовать снова.';
  }
  lock(false);
}

// Настоящий номер карты не должен уйти со страницы: пропускаем только два тестовых.
function checkForm() {
  const card = $('card').value.replace(/\s/g, '');
  if (!TEST_CARDS.includes(card)) return ['card', 'Введите тестовую карту: нажмите одну из кнопок выше.'];
  if (!/^(0[1-9]|1[0-2])\/\d\d$/.test($('expiry').value)) return ['expiry', 'Укажите срок в виде ММ/ГГ.'];
  if (!/^\d{3}$/.test($('cvc').value)) return ['cvc', 'Укажите три цифры CVC.'];
  return null;
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const problem = checkForm();
  if (problem) {
    $('card-error').textContent = problem[1];
    $(problem[0]).focus();
    return;
  }
  send('pay', { card: $('card').value.replace(/\s/g, '') }); // срок и CVC не отправляем
});

$('cancel').addEventListener('click', () => send('cancel'));

for (const chip of document.querySelectorAll('[data-card]')) {
  chip.addEventListener('click', () => {
    $('card').value = chip.dataset.card;
    $('expiry').value = '12/30';
    $('cvc').value = '123';
    $('card-error').textContent = '';
  });
}

// Вкладку открыл сайт, поэтому сначала пробуем её закрыть.
$('back').addEventListener('click', () => {
  window.close();
  setTimeout(() => {
    if (/^https?:\/\//i.test(returnUrl ?? '')) location.assign(returnUrl);
    else notice('Закройте эту вкладку и вернитесь на сайт.');
  }, 300);
});

if (orderId) {
  poll();
} else {
  notice('В ссылке нет номера брони. Откройте оплату на сайте ещё раз.');
  $('back').hidden = false;
}
