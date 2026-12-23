// Журнал только читает: каждые 3 секунды берёт список платежей.
const STATUSES = {
  processing: 'Ожидает оплаты',
  succeeded: 'Оплачен',
  failed: 'Не прошёл',
  refunded: 'Возвращён',
};
const WEBHOOKS = {
  none: 'Не отправлялся',
  waiting: 'Ждёт доставки',
  delivered: 'Доставлен',
  failed: 'Не доставлен',
};

const $ = (id) => document.getElementById(id);
let shown = ''; // что уже нарисовано, чтобы не перерисовывать без изменений

function cell(text, title) {
  const td = document.createElement('td');
  td.textContent = text;
  if (title) td.title = title;
  return td;
}

function badge(labels, value) {
  const span = document.createElement('span');
  span.className = 'badge';
  span.dataset.status = value;
  span.textContent = labels[value] ?? value;
  const td = document.createElement('td');
  td.append(span);
  return td;
}

// Время без часового пояса считаем временем UTC.
function localTime(value) {
  const zoned = /(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
  return new Date(zoned).toLocaleString('ru-RU');
}

function row(payment) {
  const tr = document.createElement('tr');
  tr.append(
    cell(localTime(payment.created_at)),
    cell(`${payment.payment_id.slice(0, 10)}…`, payment.payment_id),
    cell(`${payment.order_id.slice(0, 8)}…`, payment.order_id),
    cell(`${payment.amount} сомони`),
    badge(STATUSES, payment.status),
    badge(WEBHOOKS, payment.webhook),
  );
  return tr;
}

async function refresh() {
  try {
    const response = await fetch('/journal/api', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payments = await response.json();

    const snapshot = JSON.stringify(payments);
    if (snapshot !== shown) {
      $('rows').replaceChildren(...payments.map(row));
      shown = snapshot;
    }
    $('table').hidden = payments.length === 0;
    $('empty').hidden = payments.length > 0;
    $('empty').textContent = 'Платежей пока нет.';
    $('error').textContent = '';
  } catch {
    $('empty').hidden = true;
    $('error').textContent = 'Не удалось загрузить журнал. Пробуем ещё раз…';
  }
  setTimeout(refresh, 3000);
}

refresh();
