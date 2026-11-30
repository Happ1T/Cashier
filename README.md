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
5000 операций за последние 12 месяцев, включая переводы. Рабочий `server/data.json` не меняется.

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
tools/generate_data.py — генератор демо-данных
```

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
| DELETE | /api/categories/&lt;id&gt; | удалить категорию без операций |

Суммы передаются строкой («2500,50»), хранятся в целых копейках.
Перевод хранится как пара операций `transfer_out` + `transfer_in` с общим `transferId`;
в доходы и расходы переводы не входят.

При ошибке сервер отвечает `{"error": "сообщение"}` и кодом:

| Код | Когда |
|---|---|
| 400 | неверные данные (сумма, дата, название, цвет…) |
| 404 | записи с таким id нет |
| 409 | конфликт: такая категория или счёт уже есть, в категории/на счёте есть операции, попытка удалить или переименовать «Прочее», удалить «Основной», изменить половинку перевода через /api/operations |
