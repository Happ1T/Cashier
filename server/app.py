"""Flask-приложение «Копилка»: отдаёт страницу и API для операций и категорий."""

import os
import re
import sys
import threading
from datetime import date as date_cls

from flask import Flask, jsonify, request

import storage

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(SERVER_DIR, "..", "static")
DEFAULT_DATA_PATH = os.path.join(SERVER_DIR, "data.json")

# Сумма: цифры, затем по желанию точка или запятая и 1–2 цифры.
AMOUNT_RE = re.compile(r"^\d+([.,]\d{1,2})?$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_AMOUNT = 100_000_000_00  # 100 млн рублей в копейках — защита от опечаток
MAX_COMMENT = 200
MAX_CATEGORY_NAME = 30
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
OTHER_NAME = "Прочее"  # категорию «Прочее» нельзя удалить и переименовать
MAX_ACCOUNT_NAME = 30
MAIN_ACCOUNT_ID = 1  # счёт «Основной» удалить нельзя
# Обычные операции; у переводов типы transfer_out / transfer_in
MONEY_TYPES = ("expense", "income")


class ValidationError(Exception):
    """Ошибка в данных от пользователя. field — какое поле подсветить.

    status — HTTP-код ответа: 400 «неправильные данные».
    """

    status = 400

    def __init__(self, message, field=None):
        super().__init__(message)
        self.message = message
        self.field = field


class NotFoundError(ValidationError):
    """Запись с таким id не найдена."""

    status = 404


class ConflictError(ValidationError):
    """Данные правильные, но действие невозможно (дубль, категория занята)."""

    status = 409


def find_by_id(items, item_id, message):
    """Ищет запись по id в списке. Нет такой — ошибка 404."""
    for item in items:
        if item["id"] == item_id:
            return item
    raise NotFoundError(message)


def text_to_kopecks(text):
    """«2500,5» -> 250050. Текст уже проверен регулярным выражением AMOUNT_RE."""
    text = text.replace(",", ".")
    if "." in text:
        rubles, kopecks = text.split(".")
        kopecks = kopecks.ljust(2, "0")  # «5» -> «50»
    else:
        rubles, kopecks = text, "00"
    return int(rubles) * 100 + int(kopecks)


def parse_amount(value):
    """Ввод и перевод в копейки"""
    if isinstance(value, bool) or value is None:
        raise ValidationError("Введите сумму", "amount")
    text = str(value).strip().replace(" ", "")
    if text == "":
        raise ValidationError("Введите сумму", "amount")
    if not AMOUNT_RE.match(text):
        raise ValidationError(
            "Сумма должна быть положительным числом, не более 2 знаков после запятой",
            "amount",
        )
    amount = text_to_kopecks(text)
    if amount <= 0:
        raise ValidationError("Сумма должна быть больше нуля", "amount")
    if amount > MAX_AMOUNT:
        raise ValidationError("Слишком большая сумма", "amount")
    return amount


def parse_signed_amount(value):
    """Начальный остаток счёта: может быть 0 или отрицательным. Пусто — 0."""
    if isinstance(value, bool):
        raise ValidationError("Остаток должен быть числом", "initial")
    if value is None:
        return 0
    # Пробелы убираем, «−» (длинный минус) заменяем на обычный «-»
    text = str(value).strip().replace(" ", "").replace("\u2212", "-")
    if text == "":
        return 0
    sign = 1
    if text.startswith("-"):
        sign = -1
        text = text[1:]
    if not AMOUNT_RE.match(text):
        raise ValidationError(
            "Остаток должен быть числом, не более 2 знаков после запятой", "initial"
        )
    amount = text_to_kopecks(text)
    if amount > MAX_AMOUNT:
        raise ValidationError("Слишком большая сумма", "initial")
    return sign * amount


def parse_comment(value):
    """Комментарий: необязательная строка до MAX_COMMENT символов."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValidationError("Комментарий должен быть строкой", "comment")
    value = value.strip()
    if len(value) > MAX_COMMENT:
        raise ValidationError(f"Комментарий не длиннее {MAX_COMMENT} символов", "comment")
    return value


def find_account(data, account_id, field, message):
    """Ищет счёт по id из тела запроса. Нет такого — ошибка 400 у поля field."""
    if isinstance(account_id, int) and not isinstance(account_id, bool):
        for a in data["accounts"]:
            if a["id"] == account_id:
                return a
    raise ValidationError(message, field)


def parse_date(value):
    """Проверяет дату в формате YYYY-MM-DD."""
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValidationError("Дата должна быть в формате ГГГГ-ММ-ДД", "date")
    try:
        date_cls.fromisoformat(value)
    except ValueError:
        raise ValidationError("Такой даты не существует", "date")
    return value


def validate_operation(body, data):
    """Проверяет данные операции (новой или изменённой) и возвращает словарь полей."""
    if not isinstance(body, dict):
        raise ValidationError("Ожидались данные в формате JSON")

    op_type = body.get("type")
    if op_type not in ("expense", "income"):
        raise ValidationError("Тип операции должен быть «расход» или «доход»", "type")

    amount = parse_amount(body.get("amount"))
    op_date = parse_date(body.get("date"))

    category_id = body.get("categoryId")
    category = None
    if isinstance(category_id, bool):  # в Python True == 1, отсекаем
        category_id = None
    for c in data["categories"]:
        if c["id"] == category_id:
            category = c
    if category is None:
        raise ValidationError("Выберите категорию", "categoryId")
    if category["type"] != op_type:
        raise ValidationError("Категория не подходит к типу операции", "categoryId")

    comment = parse_comment(body.get("comment"))

    # Счёт не передали (старый клиент) — считаем, что «Основной»
    account_id = body.get("accountId", MAIN_ACCOUNT_ID)
    find_account(data, account_id, "accountId", "Выберите счёт")

    return {
        "type": op_type,
        "amount": amount,
        "date": op_date,
        "categoryId": category_id,
        "accountId": account_id,
        "comment": comment,
    }


def validate_category(body, data, current=None):
    """Проверяет данные категории и возвращает {name, type, color}.

    current — категория, которую редактируем (None — создаём новую).
    Тип задаётся только при создании: у старых операций категория должна
    оставаться того же типа, что и операция.
    """
    if not isinstance(body, dict):
        raise ValidationError("Ожидались данные в формате JSON")

    if current is None:
        cat_type = body.get("type")
        if cat_type not in ("expense", "income"):
            raise ValidationError("Тип категории должен быть «расход» или «доход»", "type")
    else:
        cat_type = current["type"]

    name = body.get("name")
    if not isinstance(name, str) or name.strip() == "":
        raise ValidationError("Введите название", "name")
    name = name.strip()
    if len(name) > MAX_CATEGORY_NAME:
        raise ValidationError(
            f"Название не длиннее {MAX_CATEGORY_NAME} символов", "name"
        )

    color = body.get("color")
    if not isinstance(color, str) or not COLOR_RE.match(color):
        raise ValidationError("Цвет должен быть в формате #rrggbb", "color")
    color = color.lower()

    if current is not None and current["name"] == OTHER_NAME and name != OTHER_NAME:
        raise ConflictError("Категорию «Прочее» нельзя переименовать", "name")

    # Дубль: то же имя у другой категории того же типа, без учёта регистра.
    # casefold() — «правильный» lower() для любых языков.
    for c in data["categories"]:
        if c is current or c["type"] != cat_type:
            continue
        if c["name"].casefold() == name.casefold():
            raise ConflictError("Такая категория уже есть", "name")

    return {"name": name, "type": cat_type, "color": color}


def validate_account(body, data, current=None):
    """Проверяет данные счёта и возвращает {name, initial}.

    current — счёт, который редактируем (None — создаём новый).
    """
    if not isinstance(body, dict):
        raise ValidationError("Ожидались данные в формате JSON")

    name = body.get("name")
    if not isinstance(name, str) or name.strip() == "":
        raise ValidationError("Введите название", "name")
    name = name.strip()
    if len(name) > MAX_ACCOUNT_NAME:
        raise ValidationError(f"Название не длиннее {MAX_ACCOUNT_NAME} символов", "name")

    initial = parse_signed_amount(body.get("initial"))

    for a in data["accounts"]:
        if a is not current and a["name"].casefold() == name.casefold():
            raise ConflictError("Такой счёт уже есть", "name")

    return {"name": name, "initial": initial}


def validate_transfer(body, data):
    """Проверяет перевод и возвращает {fromAccountId, toAccountId, amount, date, comment}."""
    if not isinstance(body, dict):
        raise ValidationError("Ожидались данные в формате JSON")

    from_id = body.get("fromAccountId")
    to_id = body.get("toAccountId")
    find_account(data, from_id, "fromAccountId", "Выберите счёт «Откуда»")
    find_account(data, to_id, "toAccountId", "Выберите счёт «Куда»")
    if from_id == to_id:
        raise ValidationError("Счета «Откуда» и «Куда» должны быть разными", "toAccountId")

    return {
        "fromAccountId": from_id,
        "toAccountId": to_id,
        "amount": parse_amount(body.get("amount")),
        "date": parse_date(body.get("date")),
        "comment": parse_comment(body.get("comment")),
    }


def find_transfer(data, transfer_id):
    """Возвращает пару операций перевода (списание, зачисление). Нет — ошибка 404."""
    out_op = None
    in_op = None
    for op in data["operations"]:
        if op.get("transferId") == transfer_id:
            if op["type"] == "transfer_out":
                out_op = op
            elif op["type"] == "transfer_in":
                in_op = op
    if out_op is None or in_op is None:
        raise NotFoundError("Перевод не найден")
    return out_op, in_op


def account_balances(data):
    """Баланс каждого счёта: {id счёта: копейки}.

    initial + доходы − расходы − переводы со счёта + переводы на счёт.
    """
    balances = {}
    for a in data["accounts"]:
        balances[a["id"]] = a["initial"]
    for op in data["operations"]:
        account_id = op["accountId"]
        if account_id not in balances:
            continue
        if op["type"] in ("income", "transfer_in"):
            balances[account_id] += op["amount"]
        else:  # expense, transfer_out
            balances[account_id] -= op["amount"]
    return balances


def build_list(data):
    """Список для экрана: обычные операции как есть, а пара перевода — одной записью.

    Запись перевода: {id, type: "transfer", transferId, fromAccountId, toAccountId,
    amount, date, comment}.
    """
    items = []
    transfers = {}  # transferId -> запись перевода (чтобы найти вторую половину пары)
    for op in data["operations"]:
        if op["type"] in MONEY_TYPES:
            items.append(op)
            continue
        item = transfers.get(op["transferId"])
        if item is None:
            item = {
                "id": op["id"],
                "type": "transfer",
                "transferId": op["transferId"],
                "fromAccountId": None,
                "toAccountId": None,
                "amount": op["amount"],
                "date": op["date"],
                "comment": op["comment"],
            }
            transfers[op["transferId"]] = item
            items.append(item)
        if op["type"] == "transfer_out":
            item["fromAccountId"] = op["accountId"]
        else:
            item["toAccountId"] = op["accountId"]
    return items


def parse_int_param(args, name, message):
    """Число из строки запроса (?accountId=2). Пусто — None."""
    text = args.get(name, "").strip()
    if text == "":
        return None
    if not text.isdigit():
        raise ValidationError(message, name)
    return int(text)


def read_filters(args):
    """Читает и проверяет параметры фильтров из строки запроса."""
    date_from = args.get("from", "").strip()
    date_to = args.get("to", "").strip()
    if date_from:
        try:
            parse_date(date_from)
        except ValidationError:
            raise ValidationError("Неверная дата «с»", "from")
    if date_to:
        try:
            parse_date(date_to)
        except ValidationError:
            raise ValidationError("Неверная дата «по»", "to")
    # Даты в формате ГГГГ-ММ-ДД можно сравнивать как строки
    if date_from and date_to and date_from > date_to:
        raise ValidationError("Дата «с» позже даты «по»", "from")

    op_type = args.get("type", "").strip()
    if op_type not in ("", "expense", "income", "transfer"):
        raise ValidationError("Неизвестный тип операции", "type")

    query = args.get("q", "").strip()
    # Если запрос похож на сумму («2500», «2500,50») — ищем ещё и по точной сумме
    query_amount = None
    if query:
        try:
            query_amount = parse_amount(query)
        except ValidationError:
            query_amount = None

    return {
        "from": date_from,
        "to": date_to,
        "categoryId": parse_int_param(args, "categoryId", "Неверная категория"),
        "accountId": parse_int_param(args, "accountId", "Неверный счёт"),
        "type": op_type,
        "q": query.casefold(),
        "qAmount": query_amount,
    }


def matches(item, f):
    """Подходит ли запись списка под все фильтры сразу."""
    if f["from"] and item["date"] < f["from"]:
        return False
    if f["to"] and item["date"] > f["to"]:
        return False
    if f["type"] and item["type"] != f["type"]:
        return False
    if f["categoryId"] is not None:
        # У перевода нет категории, поэтому он сюда не попадёт
        if item.get("categoryId") != f["categoryId"]:
            return False
    if f["accountId"] is not None:
        if item["type"] == "transfer":
            if f["accountId"] not in (item["fromAccountId"], item["toAccountId"]):
                return False
        elif item["accountId"] != f["accountId"]:
            return False
    if f["q"]:
        in_comment = f["q"] in item["comment"].casefold()
        same_amount = f["qAmount"] is not None and item["amount"] == f["qAmount"]
        if not in_comment and not same_amount:
            return False
    return True


def count_totals(items):
    """Итоги по списку. Переводы не доходы и не расходы — не считаем."""
    income = 0
    expense = 0
    for item in items:
        if item["type"] == "income":
            income += item["amount"]
        elif item["type"] == "expense":
            expense += item["amount"]
    return {"income": income, "expense": expense, "diff": income - expense}


def create_app(data_path=DEFAULT_DATA_PATH):
    """Создаёт приложение"""
    app = Flask(__name__, static_folder=STATIC_DIR, static_url_path="")
    app.json.ensure_ascii = False  # русские буквы в ответах API без с...
    lock = threading.Lock()  # чтобы два запроса не записывали файл одновременно

    storage.load_data(data_path)  # создаём data.json, если его ещё нет

    @app.errorhandler(ValidationError)
    def handle_validation_error(err):
        body = {"error": err.message}
        if err.field:
            body["field"] = err.field
        return jsonify(body), err.status

    @app.errorhandler(404)
    @app.errorhandler(405)
    def handle_bad_url(err):
        # Неизвестный адрес API (например, DELETE /api/operations/abc) — отвечаем
        # JSON, а не HTML-страницей, чтобы интерфейс мог показать ошибку.
        # 405 бывает потому, что статика отдаётся из корня сайта (GET /<путь>),
        # и Flask считает, что адрес есть, но только для GET.
        if request.path.startswith("/api/"):
            return jsonify({"error": "Такого адреса API нет"}), err.code
        return err

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.get("/api/categories")
    def get_categories():
        data = storage.load_data(data_path)
        return jsonify(data["categories"])

    @app.get("/api/operations")
    def get_operations():
        filters = read_filters(request.args)  # ошибка в параметрах — сразу 400
        data = storage.load_data(data_path)
        items = [item for item in build_list(data) if matches(item, filters)]
        # Новые сверху: сначала по дате, при равной дате — по id.
        items.sort(key=lambda item: (item["date"], item["id"]), reverse=True)
        return jsonify({"operations": items, "totals": count_totals(items)})

    @app.post("/api/operations")
    def create_operation():
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            operation = validate_operation(body, data)
            operation = {"id": storage.next_id(data["operations"]), **operation}
            data["operations"].append(operation)
            storage.save_data(data_path, data)
        return jsonify(operation), 201

    @app.put("/api/operations/<int:op_id>")
    def update_operation(op_id):
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            operation = find_by_id(data["operations"], op_id, "Операция не найдена")
            if operation["type"] not in MONEY_TYPES:
                raise ConflictError("Это перевод — измените его целиком")
            new_fields = validate_operation(body, data)
            operation.update(new_fields)  # id остаётся прежним
            storage.save_data(data_path, data)
        return jsonify(operation)

    @app.delete("/api/operations/<int:op_id>")
    def delete_operation(op_id):
        with lock:
            data = storage.load_data(data_path)
            operation = find_by_id(data["operations"], op_id, "Операция не найдена")
            if operation["type"] not in MONEY_TYPES:
                raise ConflictError("Это перевод — удалите его целиком")
            data["operations"].remove(operation)
            storage.save_data(data_path, data)
        return jsonify({"ok": True})

    @app.post("/api/categories")
    def create_category():
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            category = validate_category(body, data)
            category = {"id": storage.next_id(data["categories"]), **category}
            data["categories"].append(category)
            storage.save_data(data_path, data)
        return jsonify(category), 201

    @app.put("/api/categories/<int:cat_id>")
    def update_category(cat_id):
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            category = find_by_id(data["categories"], cat_id, "Категория не найдена")
            new_fields = validate_category(body, data, current=category)
            category["name"] = new_fields["name"]
            category["color"] = new_fields["color"]
            storage.save_data(data_path, data)
        return jsonify(category)

    @app.delete("/api/categories/<int:cat_id>")
    def delete_category(cat_id):
        with lock:
            data = storage.load_data(data_path)
            category = find_by_id(data["categories"], cat_id, "Категория не найдена")
            if category["name"] == OTHER_NAME:
                raise ConflictError("Категорию «Прочее» удалить нельзя")
            for op in data["operations"]:
                if op["categoryId"] == cat_id:
                    raise ConflictError("В категории есть операции — удалить нельзя")
            data["categories"].remove(category)
            storage.save_data(data_path, data)
        return jsonify({"ok": True})

    @app.get("/api/balance")
    def get_balance():
        data = storage.load_data(data_path)
        # Общий баланс — сумма балансов всех счетов (переводы его не меняют)
        return jsonify({"balance": sum(account_balances(data).values())})

    # ---------- Счета ----------

    @app.get("/api/accounts")
    def get_accounts():
        data = storage.load_data(data_path)
        balances = account_balances(data)
        accounts = []
        for a in data["accounts"]:
            accounts.append({**a, "balance": balances[a["id"]]})
        return jsonify({"accounts": accounts, "total": sum(balances.values())})

    @app.post("/api/accounts")
    def create_account():
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            account = validate_account(body, data)
            account = {"id": storage.next_id(data["accounts"]), **account}
            data["accounts"].append(account)
            storage.save_data(data_path, data)
        return jsonify(account), 201

    @app.put("/api/accounts/<int:acc_id>")
    def update_account(acc_id):
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            account = find_by_id(data["accounts"], acc_id, "Счёт не найден")
            account.update(validate_account(body, data, current=account))
            storage.save_data(data_path, data)
        return jsonify(account)

    @app.delete("/api/accounts/<int:acc_id>")
    def delete_account(acc_id):
        with lock:
            data = storage.load_data(data_path)
            account = find_by_id(data["accounts"], acc_id, "Счёт не найден")
            if acc_id == MAIN_ACCOUNT_ID:
                raise ConflictError("Основной счёт удалить нельзя")
            for op in data["operations"]:
                if op["accountId"] == acc_id:
                    raise ConflictError("На счёте есть операции — удалить нельзя")
            data["accounts"].remove(account)
            storage.save_data(data_path, data)
        return jsonify({"ok": True})

    # ---------- Переводы (пара операций transfer_out + transfer_in) ----------

    @app.post("/api/transfers")
    def create_transfer():
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            t = validate_transfer(body, data)
            # transferId — общий номер пары: максимальный + 1
            transfer_id = 1
            for op in data["operations"]:
                if op.get("transferId") is not None and op["transferId"] >= transfer_id:
                    transfer_id = op["transferId"] + 1
            out_id = storage.next_id(data["operations"])
            common = {
                "amount": t["amount"],
                "date": t["date"],
                "categoryId": None,
                "comment": t["comment"],
                "transferId": transfer_id,
            }
            out_op = {"id": out_id, "type": "transfer_out",
                      "accountId": t["fromAccountId"], **common}
            in_op = {"id": out_id + 1, "type": "transfer_in",
                     "accountId": t["toAccountId"], **common}
            data["operations"].append(out_op)
            data["operations"].append(in_op)
            storage.save_data(data_path, data)
        return jsonify({"transferId": transfer_id, **t}), 201

    @app.put("/api/transfers/<int:transfer_id>")
    def update_transfer(transfer_id):
        body = request.get_json(silent=True)
        with lock:
            data = storage.load_data(data_path)
            out_op, in_op = find_transfer(data, transfer_id)
            t = validate_transfer(body, data)
            for op in (out_op, in_op):  # обе операции пары меняются вместе
                op["amount"] = t["amount"]
                op["date"] = t["date"]
                op["comment"] = t["comment"]
            out_op["accountId"] = t["fromAccountId"]
            in_op["accountId"] = t["toAccountId"]
            storage.save_data(data_path, data)
        return jsonify({"transferId": transfer_id, **t})

    @app.delete("/api/transfers/<int:transfer_id>")
    def delete_transfer(transfer_id):
        with lock:
            data = storage.load_data(data_path)
            out_op, in_op = find_transfer(data, transfer_id)
            data["operations"].remove(out_op)
            data["operations"].remove(in_op)
            storage.save_data(data_path, data)
        return jsonify({"ok": True})

    return app


if __name__ == "__main__":
    # Можно указать другой файл данных: python server/app.py server/demo.json
    if len(sys.argv) > 1:
        path = os.path.abspath(sys.argv[1])
    else:
        path = DEFAULT_DATA_PATH
    create_app(path).run(debug=True)
