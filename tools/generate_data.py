"""Генератор демо-данных для «Копилки» (НФ-03).

Пишет в отдельный файл (по умолчанию server/demo.json):
3 счёта, 10 категорий, 5000 операций за последние 12 месяцев, в том числе переводы.
Рабочий server/data.json не трогается.

Запуск из корня проекта:
    venv\\Scripts\\python tools/generate_data.py                 -> server/demo.json
    venv\\Scripts\\python tools/generate_data.py путь/к/файлу.json
"""

import os
import random
import sys
from datetime import date, timedelta

# Чтобы взять storage.save_data (безопасная запись через data.tmp)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))
import storage  # noqa: E402

OPERATIONS_COUNT = 5000
TRANSFER_SHARE = 0.1  # примерно каждая десятая запись — перевод

ACCOUNTS = [
    {"id": 1, "name": "Основной", "initial": 0},
    {"id": 2, "name": "Карта", "initial": 1500000},     # 15 000 ₽
    {"id": 3, "name": "Наличные", "initial": 300000},   # 3 000 ₽
]

CATEGORIES = [
    {"id": 1, "name": "Продукты", "type": "expense", "color": "#e67e22"},
    {"id": 2, "name": "Транспорт", "type": "expense", "color": "#3498db"},
    {"id": 3, "name": "Кафе", "type": "expense", "color": "#9b59b6"},
    {"id": 4, "name": "Развлечения", "type": "expense", "color": "#e84393"},
    {"id": 5, "name": "Прочее", "type": "expense", "color": "#7f8c8d"},
    {"id": 6, "name": "Зарплата", "type": "income", "color": "#27ae60"},
    {"id": 7, "name": "Стипендия", "type": "income", "color": "#16a085"},
    {"id": 8, "name": "Прочее", "type": "income", "color": "#95a5a6"},
    {"id": 9, "name": "Связь", "type": "expense", "color": "#2c3e50"},
    {"id": 10, "name": "Подарки", "type": "income", "color": "#f1c40f"},
]

# Для каждой категории: (мин. сумма в рублях, макс. сумма, примеры комментариев)
EXPENSE_RULES = {
    1: (150, 4000, ["Магазин у дома", "Пятёрочка", "Рынок", "Овощи", ""]),
    2: (40, 900, ["Метро", "Автобус", "Такси", "Электричка", ""]),
    3: (200, 2500, ["Кофе", "Обед", "Пицца с друзьями", "Столовая", ""]),
    4: (300, 5000, ["Кино", "Концерт", "Игра", "Боулинг", ""]),
    5: (100, 3000, ["Канцтовары", "Аптека", "Хозтовары", ""]),
    9: (300, 800, ["Мобильная связь", "Интернет"]),
}
INCOME_RULES = {
    6: (25000, 60000, ["Зарплата", "Аванс", "Премия"]),
    7: (2500, 5000, ["Стипендия"]),
    8: (200, 5000, ["Возврат долга", "Кэшбэк", "Продал книгу"]),
    10: (500, 10000, ["День рождения", "Подарок от бабушки"]),
}
TRANSFER_COMMENTS = ["Снял наличные", "Пополнил карту", "Перекинул на карту", ""]


def random_amount(min_rub, max_rub):
    """Случайная сумма в КОПЕЙКАХ. Половина сумм — круглые рубли."""
    rubles = random.randint(min_rub, max_rub)
    kopecks = random.choice([0, random.randint(1, 99)])
    return rubles * 100 + kopecks


def generate(path):
    random.seed(2026)  # одинаковые данные при каждом запуске
    today = date.today()
    first_day = today - timedelta(days=365)

    operations = []
    transfer_id = 0
    while len(operations) < OPERATIONS_COUNT:
        op_date = (first_day + timedelta(days=random.randint(0, 365))).isoformat()
        next_id = len(operations) + 1

        # Перевод — сразу две операции, поэтому нужно место для пары
        if random.random() < TRANSFER_SHARE and len(operations) <= OPERATIONS_COUNT - 2:
            transfer_id += 1
            from_id, to_id = random.sample([1, 2, 3], 2)
            common = {
                "amount": random_amount(500, 10000),
                "date": op_date,
                "categoryId": None,
                "comment": random.choice(TRANSFER_COMMENTS),
                "transferId": transfer_id,
            }
            operations.append({"id": next_id, "type": "transfer_out",
                               "accountId": from_id, **common})
            operations.append({"id": next_id + 1, "type": "transfer_in",
                               "accountId": to_id, **common})
            continue

        # Доходов меньше, чем расходов
        if random.random() < 0.15:
            op_type, rules = "income", INCOME_RULES
        else:
            op_type, rules = "expense", EXPENSE_RULES
        category_id = random.choice(list(rules))
        min_rub, max_rub, comments = rules[category_id]
        operations.append({
            "id": next_id,
            "type": op_type,
            "amount": random_amount(min_rub, max_rub),
            "date": op_date,
            "categoryId": category_id,
            "accountId": random.choice([1, 2, 2, 3]),  # картой платим чаще
            "comment": random.choice(comments),
        })

    data = {
        "accounts": ACCOUNTS,
        "categories": CATEGORIES,
        "operations": operations,
        "budgets": [],
        "recurring": [],
    }
    storage.save_data(path, data)
    print(f"Готово: {path}")
    print(f"Счетов: {len(ACCOUNTS)}, категорий: {len(CATEGORIES)}, "
          f"операций: {len(operations)} (из них переводов: {transfer_id} пар)")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        target = os.path.abspath(sys.argv[1])
    else:
        target = os.path.join(ROOT, "server", "demo.json")
    generate(target)
