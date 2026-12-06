# Копилка

Веб-приложение для учёта личных финансов (учебный проект по Scrum).
Сервер — Python + Flask, данные хранятся в файле `server/data.json`.

## Установка (один раз)

Нужен Python 3.10 или новее.

**Windows (PowerShell):**
```powershell
python -m venv venv
venv\Scripts\activate
pip install -r readable/requirements.txt
```

**macOS / Linux:**
```bash
python3 -m venv venv
source venv/bin/activate
pip install -r readable/requirements.txt
```

> Если PowerShell пишет, что запуск скриптов запрещён, выполните один раз:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

## Запуск

Сначала активируйте окружение (`venv\Scripts\activate` или `source venv/bin/activate`), затем:

```
python server/app.py
```

Откройте в браузере: http://127.0.0.1:5000
Остановить сервер — `Ctrl+C`.

Файл `server/data.json` создаётся автоматически при первом запуске.
Чтобы начать «с чистого листа», остановите сервер и удалите этот файл.

## Демо-данные (5000 операций)

Скрипт создаёт отдельный файл `server/demo.json`: 3 счёта, 10 категорий,
5000 операций за последние 12 месяцев, включая переводы, и 4 бюджета. Лимиты бюджетов
считаются от трат текущего месяца, поэтому на вкладке «Бюджеты» всегда видно все состояния:
«Кафе» — превышен (красный), «Продукты» — около 90 % (жёлтый), «Транспорт» и «Связь» — в норме.
Рабочий `server/data.json` не меняется.

```
python tools/generate_data.py
python server/app.py server/demo.json
```

Откройте http://127.0.0.1:5000 — приложение работает с демо-файлом.
Чтобы вернуться к своим данным, запустите сервер без аргумента: `python server/app.py`.
Файл данных можно указать любой: `python server/app.py путь/к/файлу.json`.

## Тесты

Автотесты не используются — проверка ручная, по чек-листу спринта.

## Структура

```
server/app.py       — Flask-приложение и API
server/storage.py   — чтение/запись data.json, миграция старых файлов
static/             — страница (index.html, style.css, app.js)
static/vendor/      — Chart.js 4.5.1 (графики работают без интернета)
tools/generate_data.py — генератор демо-данных
```

## Вкладки

- **Операции** — список с фильтрами и поиском.
- **Аналитика** — кольцевая диаграмма расходов по категориям за месяц (клик по сектору
  открывает операции этой категории за месяц) и столбцы доходов/расходов за 6 месяцев.
- **Бюджеты** — месячные лимиты на категории расходов. Полоса зелёная до 80 %,
  жёлтая от 80 % до 100 %, красная при перерасходе. Когда расход впервые переводит бюджет
  за 80 % или 100 %, внизу экрана на 4 секунды появляется уведомление.

Переводы между счетами не учитываются ни в аналитике, ни в бюджетах.

## API

| Метод | Адрес | Что делает |
|---|---|---|
| GET  | /api/categories | список категорий |
| GET  | /api/operations | операции с фильтрами `?from=&to=&categoryId=&accountId=&type=&q=` → `{"operations", "totals"}` |
| POST | /api/operations | создать операцию |
| PUT  | /api/operations/&lt;id&gt; | изменить операцию |
| DELETE | /api/operations/&lt;id&gt; | удалить операцию |
| GET  | /api/balance    | `{"balance": <копейки>}` — сумма балансов всех счетов |
| GET  | /api/accounts   | счета с балансами и общий итог `total` |
| POST | /api/accounts   | создать счёт (`name`, `initial`) |
| PUT  | /api/accounts/&lt;id&gt; | изменить счёт (`name`, `initial`) |
| DELETE | /api/accounts/&lt;id&gt; | удалить счёт без операций (кроме «Основного») |
| POST | /api/transfers  | перевод (`fromAccountId`, `toAccountId`, `amount`, `date`, `comment`) |
| PUT  | /api/transfers/&lt;transferId&gt; | изменить перевод (обе операции пары) |
| DELETE | /api/transfers/&lt;transferId&gt; | удалить перевод (обе операции пары) |
| POST | /api/categories | создать категорию (`name`, `type`, `color`) |
| PUT  | /api/categories/&lt;id&gt; | переименовать / сменить цвет (`name`, `color`) |
| DELETE | /api/categories/&lt;id&gt; | удалить категорию без операций (её бюджет удаляется тоже) |
| GET  | /api/stats/categories?month=YYYY-MM | расходы по категориям за месяц: `{"month", "total", "items"}` |
| GET  | /api/stats/monthly?months=6 | доходы и расходы по месяцам, от старого к новому |
| GET  | /api/budgets?month=YYYY-MM | бюджеты с тратами за месяц, `status`: `ok` / `warning` / `over` |
| POST | /api/budgets    | создать бюджет (`categoryId`, `limit`) |
| PUT  | /api/budgets/&lt;id&gt; | изменить лимит (`limit`) |
| DELETE | /api/budgets/&lt;id&gt; | удалить бюджет |

Если месяц не указан, берётся текущий. Ответ на POST/PUT `/api/operations` содержит поле
`budgetAlert` (`null` или уведомление о бюджете).

Суммы передаются строкой («2500,50»), хранятся в целых копейках.
Перевод хранится как пара операций `transfer_out` + `transfer_in` с общим `transferId`;
в доходы и расходы переводы не входят.

При ошибке сервер отвечает `{"error": "сообщение"}` и кодом:

| Код | Когда |
|---|---|
| 400 | неверные данные (сумма, дата, название, цвет, месяц не в формате ГГГГ-ММ, бюджет на категорию доходов…) |
| 404 | записи с таким id нет (в том числе категории при создании бюджета) |
| 409 | конфликт: такая категория, счёт или бюджет на категорию уже есть, в категории/на счёте есть операции, попытка удалить или переименовать «Прочее», удалить «Основной», изменить половинку перевода через /api/operations |
