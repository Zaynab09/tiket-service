# Ticket Service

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

Модели и маршруты бронирования появятся в feature/booking после объединения общей основы.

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
