# Ticket Service

## Запуск всего проекта

Нужны Docker с Compose (для HTTPS-варианта — версия 2.24.4 или новее). Node.js на хосте для этого не требуется: интерфейс собирается внутри образа.

1. Скопируйте `.env.example` в `.env` (`cp .env.example .env`, в PowerShell — `Copy-Item .env.example .env`).
2. Задайте `POSTGRES_PASSWORD` и `DATABASE_URL=postgresql+asyncpg://tickets:<пароль>@db:5432/tickets` с тем же паролем.
3. Из корня проекта выполните `docker compose up --build`.

| Адрес | Что там |
|---|---|
| http://localhost:8080/ui/ | интерфейс LUMINA (`/ui` перенаправляет сюда) |
| http://localhost:8000/docs | Swagger API напрямую |
| http://localhost:8080/docs | тот же Swagger через Nginx |

Одной командой поднимаются PostgreSQL (`db`), FastAPI (`api`) и Nginx с собранным интерфейсом (`nginx`). Nginx отдаёт статику из `/ui/`, остальные запросы передаёт в `api`. Секреты из `.env` в контейнер `nginx` и в сборку интерфейса не передаются.

Оплата: маршрут `POST /bookings/{id}/pay` реализует платёжный модуль Student 2. Пока его нет в вашей ветке, сервер отвечает 404, а интерфейс сообщает, что оплата ещё не подключена.

**Демо-режим без сервера:** http://localhost:8080/ui/?mode=demo. Брони хранятся только в браузере (`localStorage`), оплата отключена, реальные данные не меняются. Вернуться: `?mode=api` или ссылка внизу страницы.

### Если не запускается

- **Порт 8080 или 8000 занят.** Добавьте в `.env`, например, `WEB_HOST_PORT=8081` и `API_HOST_PORT=8001`; адреса изменятся соответственно. Оба порта слушают только `127.0.0.1`.
- **`all predefined address pools have been fully subnetted`.** У Docker кончились подсети: посмотрите `docker network ls` и удалите только свои ненужные сети (`docker network rm <имя>`), чужие не трогайте.
- **Изменили файлы интерфейса** — пересоберите: `docker compose up --build`. **Изменили файлы в `nginx/`** — `docker compose restart nginx`.

### Разработка интерфейса

Нужен Node.js `^20.19.0` или `>=22.12.0` (для `npm test` — 22 или новее). Поднимите backend (`docker compose up --build api`), затем:

```bash
cd frontend
npm ci
npm run dev
```

Откройте http://127.0.0.1:5173. Vite передаёт `/seats` и `/bookings` на `http://127.0.0.1:8000`; другой адрес задаётся переменной `LUMINA_API_PROXY`. Подробнее — [frontend/README.md](frontend/README.md) и [объяснение интерфейса для защиты](docs/FRONTEND_GUIDE.md).

### Тесты

- Интерфейс: `cd frontend && npm test`, проверка сборки — `npm run build`.
- Backend: раздел «Проверка инфраструктуры» ниже.
- Контейнерная проверка с HTTPS и нагрузкой: `.venv/bin/python scripts/check_compose.py`.

## Запуск общей основы

Скопируйте `.env.example` в `.env`. Задайте локальный пароль PostgreSQL и тот же пароль в
`DATABASE_URL=postgresql+asyncpg://tickets:<пароль>@db:5432/tickets`.
Спецсимволы пароля в URL требуют процентного кодирования. TEAM_TOKEN и PAYMENT_URL выдаёт преподаватель.
Запустите `docker compose up`, откройте http://localhost:8000/docs.
Миграции выполняются перед запуском API. Данные PostgreSQL сохраняются в томе pgdata.

Для работы без Compose используйте Python 3.12, `python3 -m venv .venv`,
`.venv/bin/pip install -r requirements-dev.txt`, укажите адрес доступного PostgreSQL
в DATABASE_URL, выполните `.venv/bin/alembic upgrade head` и
`.venv/bin/uvicorn app.main:app`.

## Предлагаемый контракт для согласования со Student 2

Модели и маршруты бронирования реализованы в feature/booking. Платёжный модуль интегрируется с этой схемой после объединения веток.

Оба модуля используют одну БД. Booking.id (UUID) передаётся как order_id, цена места — 100 сомони.
Booking.status принимает held, paid, expired, refunded. Время expires_at — PostgreSQL timestamptz.
Статус места вычисляется по брони. Для изменения состояния порядок блокировок во всех модулях одинаковый:
сначала строка hall_settings (FOR SHARE, для reset — FOR UPDATE), затем строка seats (FOR UPDATE).
После получения блокировки места перечитайте бронь и проверьте срок по времени PostgreSQL.
Сетевые запросы платёжному сервису выполняйте вне транзакции блокировки места.
Сбой оплаты оставляет бронь held до дедлайна. Поздняя оплата требует возврата даже при свободном месте.
При добавлении таблиц платежей определите порядок удаления тестовых данных в транзакции reset.
Правила 4, 5 и 7 (однократный учёт, возврат и сверка денег) реализует Student 2 в feature/payment.

## Проверка инфраструктуры

Для тестов укажите в DATABASE_URL отдельную тестовую базу PostgreSQL.
Выполните `.venv/bin/alembic upgrade head` и `.venv/bin/python -m pytest -q`.
Первый тест проверяет HTML Swagger и JSON OpenAPI, второй открывает сессию БД и проверяет,
что Alembic зарегистрировал миграцию. Общая ревизия 0001_baseline оставляет создание
предметных таблиц миграциям модулей. При добавлении модели импортируйте её в migrations/env.py,
чтобы Alembic видел таблицу в Base.metadata.

История работы и проверок хранится в [журнале разработки](docs/DEVELOPMENT_LOG.md).

## Бронирование

Миграция 0002_hall создаёт места 1–100. GET /seats возвращает их по возрастанию ID.
POST /bookings принимает JSON с seat_id, создаёт бронь с UUID и возвращает 201.
Если место отсутствует, ответ — 404, если занято — 409. GET /bookings/{id} показывает
состояние и срок в UTC. На чтении сервис вычисляет истечение по времени PostgreSQL,
поэтому место видно свободным сразу после дедлайна. При следующем бронировании сервис
сохраняет expired у старой строки и создаёт новую в той же транзакции.

Начальный срок берётся из HOLD_SECONDS (по умолчанию 300). POST /test/reset принимает
заголовок X-Team-Token и JSON с seats и hold_seconds. Операция заменяет зал и все брони,
сохраняет новый срок в БД. Используйте её только на предназначенном для сброса экземпляре.
В тестах нужен отдельный сервер PostgreSQL и пользователь с правом CREATEDB:
каждый бизнес-тест создаёт собственную временную базу и удаляет её после прогона.

Для повторной нагрузки на тестовый экземпляр с местом 1 выполните
`.venv/bin/locust -f tests/load/locustfile.py --headless -u 500 -r 500 -t 15s --host http://127.0.0.1:8000`.
Locust проверяет ответы 201 и 409. Точный результат одной одновременной волны
(1 созданная бронь, 499 конфликтов, срок до 30 секунд) отдельно проверяет Pytest.

[Диагностика и варианты настройки доступа к Docker](docs/DOCKER_ACCESS.md).

## Docker, HTTPS и эксплуатация

Порядок запуска, проверка восстановления под нагрузкой, конфигурация Nginx и выпуск сертификата описаны в [инструкции развёртывания](docs/DEPLOYMENT.md). Команда локальной контейнерной проверки — `.venv/bin/python scripts/check_compose.py`.

[Чек-лист сдачи Student 1](docs/STUDENT_1_CHECKLIST.md) · [Получение основы и контракт для Student 2](docs/STUDENT_2_HANDOFF.md) · Подготовка к защите: [Student 1](docs/DEFENSE_STUDENT_1.md), [Student 2](docs/DEFENSE_STUDENT_2.md).
