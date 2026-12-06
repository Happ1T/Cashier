// Логика страницы «Копилка». Все данные берём и отправляем только через API.

const MONTHS = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

// Такое же правило, как на сервере: цифры и до 2 знаков после точки/запятой.
const AMOUNT_RE = /^\d+([.,]\d{1,2})?$/;
const OTHER_NAME = "Прочее";
const DEFAULT_CAT_COLOR = "#1a73e8";
const MAIN_ACCOUNT_ID = 1;   // счёт «Основной» удалить нельзя
const SEARCH_DELAY = 300;    // задержка поиска после ввода, мс

let categories = [];    // все категории с сервера
let accounts = [];      // все счета с балансами
let operations = [];    // последний загруженный (отфильтрованный) список
let editingId = null;   // id операции, открытой в форме (null — не редактируем)
let editingTransferId = null; // transferId перевода, открытого в форме
let editingCatId = null; // id категории, открытой в форме категорий
let editingAccId = null; // id счёта, открытого в форме счетов
let listRequest = 0;    // номер последнего запроса списка (см. loadOperations)
let searchTimer = null; // таймер задержки поиска

// Спринт 4: вкладки, аналитика, бюджеты
const MONTH_NAMES = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];
const TOAST_TIME = 4000;   // всплывающее сообщение висит 4 секунды
const INCOME_COLOR = "#1e8e3e";
const EXPENSE_COLOR = "#d93025";
let currentTab = "operations";  // открытая вкладка: operations / analytics / budgets
let analyticsMonth = null;      // месяц на вкладке «Аналитика», «2026-11»
let budgetsMonth = null;        // месяц на вкладке «Бюджеты»
let pieChart = null;            // объекты Chart.js (перед перерисовкой удаляем старые)
let barChart = null;
let budgets = [];               // бюджеты выбранного месяца с тратами
let editingBudgetId = null;     // null — форма бюджета добавляет новый
let analyticsRequest = 0;       // номера последних запросов (как listRequest)
let budgetsRequest = 0;
let toastTimer = null;

// ---------- Форматирование ----------

// 250050 -> «2 500,50 ₽». Считаем в целых копейках, без дробных чисел.
//   — неразрывный пробел: сумма не разорвётся на две строки.
function formatMoney(kopecks) {
  const sign = kopecks < 0 ? "−" : "";
  const abs = Math.abs(kopecks);
  const rubles = Math.floor(abs / 100);
  const kop = String(abs % 100).padStart(2, "0");
  const rublesText = String(rubles).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return sign + rublesText + "," + kop + " ₽";
}

// Сумма операции со знаком: «−2 500,50 ₽» для расхода, «+…» для дохода.
// У перевода знака нет: деньги не пропали, а переместились.
function signedMoney(op) {
  if (op.type === "transfer") return formatMoney(op.amount);
  const sign = op.type === "income" ? "+" : "−";
  return sign + formatMoney(op.amount);
}

// 250050 -> «2500,50» — так сумма подставляется в поле формы при редактировании.
// Работает и для отрицательных (начальный остаток счёта): −10050 -> «-100,50».
function amountForInput(kopecks) {
  const sign = kopecks < 0 ? "-" : "";
  const abs = Math.abs(kopecks);
  const rubles = Math.floor(abs / 100);
  const kop = abs % 100;
  if (kop === 0) return sign + rubles;
  return sign + rubles + "," + String(kop).padStart(2, "0");
}

// «2026-11-24» -> «24 ноября 2026»
function formatDay(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return day + " " + MONTHS[month - 1] + " " + year;
}

// Дата в формате YYYY-MM-DD (по местному времени)
function isoDate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + mm + "-" + dd;
}

function todayIso() {
  return isoDate(new Date());
}

function accountName(id) {
  const account = accounts.find((a) => a.id === id);
  return account ? account.name : "?";
}

// «Карта → Наличные»
function transferTitle(op) {
  return accountName(op.fromAccountId) + " → " + accountName(op.toAccountId);
}

// ---------- Работа с сервером ----------

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "Ошибка сервера");
    error.field = data.field;
    throw error;
  }
  return data;
}

// Запрос с телом в формате JSON (POST / PUT)
function sendJson(url, method, body) {
  return api(url, {
    method: method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Счета с балансами. Общий баланс = сумма балансов счетов.
async function loadAccounts() {
  const data = await api("/api/accounts");
  accounts = data.accounts;
  document.getElementById("balance").textContent = formatMoney(data.total);
  document.getElementById("acc-total").textContent = formatMoney(data.total);
  renderAccounts();
  fillAccountSelects();
}

async function loadOperations() {
  const params = readFilters();
  if (params === null) return; // в фильтре ошибка — список не трогаем

  // Ответы могут прийти не в том порядке, в каком ушли запросы (быстро печатаем
  // в поиске). Показываем только ответ на самый последний запрос.
  listRequest += 1;
  const myRequest = listRequest;
  const data = await api("/api/operations?" + params.toString());
  if (myRequest !== listRequest) return;

  operations = data.operations;
  renderOperations();
  renderTotals(data.totals);
}

// После изменения операций обновляем и счета с балансом, и список,
// и открытую вкладку аналитики/бюджетов. Счета — первыми: в строках переводов видны их названия.
async function reloadAll() {
  await loadAccounts();
  await loadOperations();
  await reloadTab();
}

// Ошибка над списком операций (например, не удалось удалить)
function showListError(message) {
  const box = document.getElementById("list-error");
  box.textContent = message;
  box.hidden = !message;
}

// ---------- Окно подтверждения ----------

// Показывает окно с текстом. Возвращает Promise: true — «Удалить», false — «Отмена»/Esc.
function askConfirm(text) {
  const dialog = document.getElementById("confirm-dialog");
  document.getElementById("confirm-text").textContent = text;
  dialog.returnValue = ""; // сбрасываем ответ с прошлого раза
  dialog.showModal();
  return new Promise((resolve) => {
    // Событие close приходит при любом закрытии: кнопкой или клавишей Esc
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

// ---------- Фильтры и поиск ----------

// Границы периода { from, to } для выбранного пункта «Период».
// Возвращает null, если в своём периоде «с» позже «по».
function periodDates() {
  const period = document.getElementById("f-period").value;
  const now = new Date();

  if (period === "today") {
    return { from: todayIso(), to: todayIso() };
  }
  if (period === "week") {
    // getDay(): 0 — воскресенье, 1 — понедельник… Считаем, сколько дней прошло с понедельника.
    const sinceMonday = (now.getDay() + 6) % 7;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return { from: isoDate(monday), to: isoDate(sunday) };
  }
  if (period === "month") {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0); // 0-е число = последний день прошлого
    return { from: isoDate(first), to: isoDate(last) };
  }
  if (period === "custom") {
    const from = document.getElementById("f-from").value;
    const to = document.getElementById("f-to").value;
    if (from && to && from > to) return null;
    return { from: from, to: to };
  }
  return { from: "", to: "" }; // «Всё время»
}

// Собирает параметры запроса из панели фильтров.
// Если фильтр заполнен с ошибкой — показывает сообщение и возвращает null.
function readFilters() {
  const errorBox = document.getElementById("filter-error");
  const dates = periodDates();
  const custom = document.getElementById("f-custom");
  for (const input of custom.querySelectorAll("input")) {
    input.classList.toggle("invalid", dates === null);
  }
  if (dates === null) {
    errorBox.textContent = "Дата «с» позже даты «по» — фильтр не применён";
    return null;
  }
  errorBox.textContent = "";

  const params = new URLSearchParams();
  if (dates.from) params.set("from", dates.from);
  if (dates.to) params.set("to", dates.to);
  const categoryId = document.getElementById("f-category").value;
  if (categoryId) params.set("categoryId", categoryId);
  const accountId = document.getElementById("f-account").value;
  if (accountId) params.set("accountId", accountId);
  const type = document.getElementById("f-type").value;
  if (type) params.set("type", type);
  const query = document.getElementById("search").value.trim();
  if (query) params.set("q", query);
  return params;
}

// Включён ли хоть один фильтр или поиск (чтобы отличить «пусто» от «не найдено»)
function filtersActive() {
  return (
    document.getElementById("f-period").value !== "all" ||
    document.getElementById("f-category").value !== "" ||
    document.getElementById("f-account").value !== "" ||
    document.getElementById("f-type").value !== "" ||
    document.getElementById("search").value.trim() !== ""
  );
}

function resetFilters() {
  clearTimeout(searchTimer);
  document.getElementById("search").value = "";
  document.getElementById("f-period").value = "all";
  document.getElementById("f-from").value = "";
  document.getElementById("f-to").value = "";
  document.getElementById("f-custom").hidden = true;
  document.getElementById("f-category").value = "";
  document.getElementById("f-account").value = "";
  document.getElementById("f-type").value = "";
  reloadList();
}

// Перезагрузить список по текущим фильтрам, показав ошибку, если что-то не так
async function reloadList() {
  showListError("");
  try {
    await loadOperations();
  } catch (error) {
    showListError("Не удалось загрузить операции: " + error.message);
  }
}

// Список категорий в фильтре: «Все» и две группы
function fillCategoryFilter() {
  const select = document.getElementById("f-category");
  const current = select.value;
  select.innerHTML = "";
  select.appendChild(new Option("Все", ""));
  const groups = [["expense", "Расходы"], ["income", "Доходы"]];
  for (const [type, title] of groups) {
    const group = document.createElement("optgroup");
    group.label = title;
    for (const c of categories.filter((c) => c.type === type)) {
      group.appendChild(new Option(c.name, c.id));
    }
    select.appendChild(group);
  }
  select.value = current;
  if (select.value !== current) select.value = ""; // категорию удалили
}

// ---------- Список операций ----------

function renderOperations() {
  const list = document.getElementById("operations");
  const empty = document.getElementById("empty");
  const notFound = document.getElementById("not-found");
  list.innerHTML = "";

  if (operations.length === 0) {
    // Пусто из-за фильтров — «Ничего не найдено», иначе операций просто ещё нет
    const filtered = filtersActive();
    notFound.hidden = !filtered;
    empty.hidden = filtered;
    document.getElementById("totals").hidden = true;
    return;
  }
  empty.hidden = true;
  notFound.hidden = true;
  document.getElementById("totals").hidden = false;

  // Операции уже отсортированы сервером, просто группируем подряд идущие дни.
  // Собираем всё во «фрагменте» и вставляем на страницу один раз — так быстрее.
  const fragment = document.createDocumentFragment();
  let currentDate = null;
  let dayBlock = null;

  for (const op of operations) {
    if (op.date !== currentDate) {
      currentDate = op.date;
      dayBlock = document.createElement("div");
      dayBlock.className = "day";
      const title = document.createElement("div");
      title.className = "day-title";
      title.textContent = formatDay(op.date);
      dayBlock.appendChild(title);
      fragment.appendChild(dayBlock);
    }
    dayBlock.appendChild(renderOperation(op));
  }
  list.appendChild(fragment);
}

function renderOperation(op) {
  const isTransfer = op.type === "transfer";
  const category = categories.find((c) => c.id === op.categoryId);

  const row = document.createElement("div");
  row.className = "op";
  if (isTransfer) row.classList.add("op-transfer");
  if (isTransfer ? op.transferId === editingTransferId : op.id === editingId) {
    row.classList.add("selected");
  }
  row.title = "Нажмите, чтобы изменить";
  row.addEventListener("click", () => startEdit(op));

  const dot = document.createElement("span");
  dot.className = "dot";
  const name = document.createElement("span");
  name.className = "op-category";

  if (isTransfer) {
    dot.style.background = "#9aa0a6";
    name.textContent = transferTitle(op);
  } else {
    dot.style.background = category ? category.color : "#ccc";
    name.textContent = category ? category.name : "Без категории";
  }

  // textContent (а не innerHTML) — чтобы комментарий не мог «сломать» страницу
  const comment = document.createElement("span");
  comment.className = "op-comment";
  comment.textContent = op.comment;

  // Счёт показываем у обычных операций, только если счетов больше одного
  if (!isTransfer && accounts.length > 1) {
    const acc = document.createElement("span");
    acc.className = "op-account";
    acc.textContent = accountName(op.accountId);
    row.append(dot, name, acc);
  } else {
    row.append(dot, name);
  }

  const amount = document.createElement("span");
  amount.className = "op-amount " + op.type;
  amount.textContent = signedMoney(op);

  // Корзина видна только при наведении на строку (см. style.css)
  const del = document.createElement("button");
  del.type = "button";
  del.className = "op-delete";
  del.textContent = "🗑";
  del.title = "Удалить";
  del.addEventListener("click", (event) => {
    event.stopPropagation(); // иначе клик «дойдёт» до строки и откроет редактирование
    deleteOperation(op);
  });

  row.append(comment, amount, del);
  return row;
}

function renderTotals(totals) {
  document.getElementById("t-income").textContent = "+" + formatMoney(totals.income);
  document.getElementById("t-expense").textContent = "−" + formatMoney(totals.expense);
  const diff = document.getElementById("t-diff");
  diff.textContent = (totals.diff > 0 ? "+" : "") + formatMoney(totals.diff);
  diff.className = totals.diff < 0 ? "expense" : "income";
}

async function deleteOperation(op) {
  const isTransfer = op.type === "transfer";
  const what = isTransfer ? "Удалить перевод " + transferTitle(op) + ": " : "Удалить операцию: ";
  const ok = await askConfirm(what + signedMoney(op) + ", " + formatDay(op.date) + "?");
  if (!ok) return;

  showListError("");
  try {
    if (isTransfer) {
      // Сервер удалит сразу обе операции пары
      await api("/api/transfers/" + op.transferId, { method: "DELETE" });
      if (editingTransferId === op.transferId) stopEdit();
    } else {
      await api("/api/operations/" + op.id, { method: "DELETE" });
      if (editingId === op.id) stopEdit(); // удалили то, что было открыто в форме
    }
    await reloadAll();
  } catch (error) {
    showListError("Не удалось удалить: " + error.message);
  }
}

// ---------- Форма операции ----------

function selectedType() {
  return document.querySelector('input[name="type"]:checked').value;
}

function setType(type) {
  document.querySelector('input[name="type"][value="' + type + '"]').checked = true;
  updateFormMode();
}

// Показывает поля нужного режима: у перевода «Откуда/Куда», у остальных «Счёт/Категория»
function updateFormMode() {
  const isTransfer = selectedType() === "transfer";
  for (const field of document.querySelectorAll(".money-only")) field.hidden = isTransfer;
  for (const field of document.querySelectorAll(".transfer-only")) field.hidden = !isTransfer;
}

// При редактировании нельзя превратить операцию в перевод и наоборот:
// это разные записи на сервере. Такие переключатели блокируем.
function lockTypeSwitch(mode) {
  for (const radio of document.querySelectorAll('input[name="type"]')) {
    const isTransferRadio = radio.value === "transfer";
    radio.disabled =
      (mode === "operation" && isTransferRadio) || (mode === "transfer" && !isTransferRadio);
  }
}

// Заполняет список категорий нужного типа.
// Выбирает категорию selectedId, если она есть в списке, иначе — «Прочее».
function fillCategories(selectedId) {
  const select = document.getElementById("category");
  let type = selectedType();
  if (type === "transfer") type = "expense"; // поле скрыто, но пусть будет заполнено
  const list = categories.filter((c) => c.type === type);
  const hasSelected = list.some((c) => c.id === selectedId);
  select.innerHTML = "";
  for (const c of list) {
    const option = document.createElement("option");
    option.value = c.id;
    option.textContent = c.name;
    if (hasSelected ? c.id === selectedId : c.name === OTHER_NAME) option.selected = true;
    select.appendChild(option);
  }
}

// Заполняет выпадающий список счетов и выбирает selectedId (если такой есть)
function fillAccountSelect(selectId, selectedId) {
  const select = document.getElementById(selectId);
  select.innerHTML = "";
  for (const a of accounts) {
    select.appendChild(new Option(a.name, a.id));
  }
  if (accounts.some((a) => a.id === selectedId)) select.value = selectedId;
}

// Счёт по умолчанию для новой операции: выбранный в фильтре или «Основной»
function defaultAccountId() {
  const fromFilter = Number(document.getElementById("f-account").value);
  return fromFilter || MAIN_ACCOUNT_ID;
}

// Счёт «Куда» по умолчанию — первый счёт, не совпадающий с «Откуда»
function otherAccountId(id) {
  const other = accounts.find((a) => a.id !== id);
  return other ? other.id : id;
}

// Перезаполняет все списки счетов (в форме и в фильтре), сохраняя выбранные значения
function fillAccountSelects() {
  const keep = (id) => Number(document.getElementById(id).value);
  fillAccountSelect("account", keep("account") || defaultAccountId());
  fillAccountSelect("from-account", keep("from-account") || defaultAccountId());
  const from = Number(document.getElementById("from-account").value);
  fillAccountSelect("to-account", keep("to-account") || otherAccountId(from));

  const filter = document.getElementById("f-account");
  const current = filter.value;
  filter.innerHTML = "";
  filter.appendChild(new Option("Все", ""));
  for (const a of accounts) filter.appendChild(new Option(a.name, a.id));
  filter.value = current;
  if (filter.value !== current) filter.value = ""; // счёт удалили
}

// Открыть операцию или перевод в форме (режим «Редактирование»)
function startEdit(op) {
  clearErrors();
  if (op.type === "transfer") {
    editingId = null;
    editingTransferId = op.transferId;
    setType("transfer");
    lockTypeSwitch("transfer");
    fillAccountSelect("from-account", op.fromAccountId);
    fillAccountSelect("to-account", op.toAccountId);
    document.getElementById("form-title").textContent = "Редактирование перевода";
  } else {
    editingId = op.id;
    editingTransferId = null;
    setType(op.type);
    lockTypeSwitch("operation");
    fillCategories(op.categoryId);
    fillAccountSelect("account", op.accountId);
    document.getElementById("form-title").textContent = "Редактирование операции";
  }
  document.getElementById("amount").value = amountForInput(op.amount);
  document.getElementById("date").value = op.date;
  document.getElementById("comment").value = op.comment;

  document.getElementById("op-submit").textContent = "Сохранить";
  document.getElementById("op-cancel").hidden = false;
  renderOperations(); // подсветить выбранную строку
  document.getElementById("amount").focus();
}

// Вернуть форму в режим добавления (данные на сервере не меняются)
function stopEdit() {
  editingId = null;
  editingTransferId = null;
  clearErrors();
  lockTypeSwitch(null);
  setType("expense");
  fillCategories();
  const accountId = defaultAccountId();
  fillAccountSelect("account", accountId);
  fillAccountSelect("from-account", accountId);
  fillAccountSelect("to-account", otherAccountId(accountId));
  document.getElementById("amount").value = "";
  document.getElementById("date").value = todayIso();
  document.getElementById("comment").value = "";

  document.getElementById("form-title").textContent = "Новая операция";
  document.getElementById("op-submit").textContent = "Добавить";
  document.getElementById("op-cancel").hidden = true;
  renderOperations(); // снять подсветку
}

// Поле ответа сервера -> id элемента формы
const FIELD_INPUTS = {
  amount: "amount",
  date: "date",
  accountId: "account",
  categoryId: "category",
  fromAccountId: "from-account",
  toAccountId: "to-account",
  comment: "comment",
};

function showFieldError(field, message) {
  const inputId = FIELD_INPUTS[field];
  if (inputId) {
    document.getElementById(inputId).classList.add("invalid");
    document.getElementById(field + "-error").textContent = message;
  } else {
    document.getElementById("form-error").textContent = message;
  }
}

function clearErrors() {
  for (const field in FIELD_INPUTS) {
    document.getElementById(FIELD_INPUTS[field]).classList.remove("invalid");
    document.getElementById(field + "-error").textContent = "";
  }
  document.getElementById("form-error").textContent = "";
}

// Проверка на клиенте — для удобства. Главная проверка всё равно на сервере.
function checkAmount(text) {
  const value = text.trim().replace(/\s/g, "");
  if (value === "") return "Введите сумму";
  if (!AMOUNT_RE.test(value)) {
    return "Сумма должна быть положительным числом, не более 2 знаков после запятой";
  }
  if (/^[0.,]+$/.test(value)) return "Сумма должна быть больше нуля";
  return null;
}

async function onSubmit(event) {
  event.preventDefault();
  clearErrors();

  const amountText = document.getElementById("amount").value;
  const amountError = checkAmount(amountText);
  if (amountError) {
    showFieldError("amount", amountError);
    return;
  }

  const isTransfer = selectedType() === "transfer";
  let body;
  if (isTransfer) {
    body = {
      fromAccountId: Number(document.getElementById("from-account").value),
      toAccountId: Number(document.getElementById("to-account").value),
      amount: amountText,
      date: document.getElementById("date").value,
      comment: document.getElementById("comment").value,
    };
    if (body.fromAccountId === body.toAccountId) {
      showFieldError("toAccountId", "Счета «Откуда» и «Куда» должны быть разными");
      return;
    }
  } else {
    body = {
      type: selectedType(),
      amount: amountText,
      date: document.getElementById("date").value,
      categoryId: Number(document.getElementById("category").value),
      accountId: Number(document.getElementById("account").value),
      comment: document.getElementById("comment").value,
    };
  }

  const button = document.getElementById("op-submit");
  button.disabled = true;
  try {
    let saved;
    if (editingTransferId !== null) {
      saved = await sendJson("/api/transfers/" + editingTransferId, "PUT", body);
      stopEdit();
    } else if (editingId !== null) {
      saved = await sendJson("/api/operations/" + editingId, "PUT", body);
      stopEdit();
    } else {
      saved = await sendJson(isTransfer ? "/api/transfers" : "/api/operations", "POST", body);
      // Успех: очищаем сумму и комментарий, дата, тип и счета остаются для следующей записи
      document.getElementById("amount").value = "";
      document.getElementById("comment").value = "";
    }
    // Сервер сообщает, если бюджет категории впервые перешёл 80 % или 100 %
    if (saved.budgetAlert) showBudgetAlert(saved.budgetAlert);
    await reloadAll();
    document.getElementById("amount").focus();
  } catch (error) {
    showFieldError(error.field, error.message);
  } finally {
    button.disabled = false;
  }
}

// ---------- Счета (левая панель) ----------

function renderAccounts() {
  const list = document.getElementById("accounts");
  list.innerHTML = "";
  for (const a of accounts) {
    const item = document.createElement("li");
    item.className = "acc-item";
    if (a.id === editingAccId) item.classList.add("selected");
    item.title = "Нажмите, чтобы изменить";
    item.addEventListener("click", () => startAccEdit(a));

    const name = document.createElement("span");
    name.className = "acc-name";
    name.textContent = a.name;

    const balance = document.createElement("span");
    balance.className = "acc-balance";
    if (a.balance < 0) balance.classList.add("negative");
    balance.textContent = formatMoney(a.balance);

    item.append(name, balance);
    list.appendChild(item);
  }
}

function showAccError(message, field) {
  document.getElementById("acc-error").textContent = message;
  document.getElementById("acc-name").classList.toggle("invalid", Boolean(message) && field !== "initial");
  document.getElementById("acc-initial").classList.toggle("invalid", Boolean(message) && field === "initial");
}

function startAccEdit(a) {
  editingAccId = a.id;
  showAccError("");
  document.getElementById("acc-name").value = a.name;
  document.getElementById("acc-initial").value = amountForInput(a.initial);
  document.getElementById("acc-form-title").textContent = "Изменить счёт";
  document.getElementById("acc-submit").textContent = "Сохранить";
  document.getElementById("acc-delete").hidden = a.id === MAIN_ACCOUNT_ID; // «Основной» не удаляется
  document.getElementById("acc-cancel").hidden = false;
  renderAccounts();
  document.getElementById("acc-name").focus();
}

function stopAccEdit() {
  editingAccId = null;
  showAccError("");
  document.getElementById("acc-name").value = "";
  document.getElementById("acc-initial").value = "";
  document.getElementById("acc-form-title").textContent = "Новый счёт";
  document.getElementById("acc-submit").textContent = "Добавить";
  document.getElementById("acc-delete").hidden = true;
  document.getElementById("acc-cancel").hidden = true;
  renderAccounts();
}

async function onAccSubmit(event) {
  event.preventDefault();
  const name = document.getElementById("acc-name").value.trim();
  if (name === "") {
    showAccError("Введите название", "name");
    return;
  }
  // Начальный остаток: пусто, 0, «15000», «-500,50»
  const initial = document.getElementById("acc-initial").value.trim().replace(/\s/g, "").replace("−", "-");
  if (initial !== "" && !/^-?\d+([.,]\d{1,2})?$/.test(initial)) {
    showAccError("Остаток должен быть числом, не более 2 знаков после запятой", "initial");
    return;
  }

  const body = { name: name, initial: initial };
  const button = document.getElementById("acc-submit");
  button.disabled = true;
  try {
    if (editingAccId === null) {
      await sendJson("/api/accounts", "POST", body);
    } else {
      await sendJson("/api/accounts/" + editingAccId, "PUT", body);
    }
    stopAccEdit();
    await reloadAll(); // новые имена счетов в списке операций и в формах
  } catch (error) {
    showAccError(error.message, error.field); // например, «Такой счёт уже есть»
  } finally {
    button.disabled = false;
  }
}

async function onAccDelete() {
  const account = accounts.find((a) => a.id === editingAccId);
  if (!account) return;
  const ok = await askConfirm("Удалить счёт «" + account.name + "»?");
  if (!ok) return;

  try {
    await api("/api/accounts/" + account.id, { method: "DELETE" });
    stopAccEdit();
    await reloadAll();
  } catch (error) {
    showAccError(error.message); // «На счёте есть операции — удалить нельзя»
  }
}

// ---------- Категории (левая панель) ----------

function renderCategories() {
  for (const type of ["expense", "income"]) {
    const list = document.getElementById("cats-" + type);
    list.innerHTML = "";
    for (const c of categories.filter((c) => c.type === type)) {
      const item = document.createElement("li");
      item.className = "cat-item";
      if (c.id === editingCatId) item.classList.add("selected");
      item.title = "Нажмите, чтобы изменить";
      item.addEventListener("click", () => startCatEdit(c));

      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = c.color;

      const name = document.createElement("span");
      name.textContent = c.name;

      item.append(dot, name);
      list.appendChild(item);
    }
  }
}

// Загрузить категории заново и перерисовать всё, где они видны
async function reloadCategories() {
  categories = await api("/api/categories");
  renderCategories();
  fillCategoryFilter();
  // В форме операции сохраняем выбранную категорию, если она ещё существует
  fillCategories(Number(document.getElementById("category").value));
  await reloadList(); // новые имена и цвета; фильтр по удалённой категории сброшен
  await reloadTab();  // цвета в диаграммах; бюджет удалённой категории пропал
}

function showCatError(message) {
  document.getElementById("cat-error").textContent = message;
  document.getElementById("cat-name").classList.toggle("invalid", Boolean(message));
}

function startCatEdit(c) {
  editingCatId = c.id;
  showCatError("");
  document.getElementById("cat-name").value = c.name;
  document.getElementById("cat-type").value = c.type;
  document.getElementById("cat-type").disabled = true; // тип категории не меняется
  document.getElementById("cat-color").value = c.color;
  document.getElementById("cat-form-title").textContent = "Изменить категорию";
  document.getElementById("cat-submit").textContent = "Сохранить";
  document.getElementById("cat-delete").hidden = false;
  document.getElementById("cat-cancel").hidden = false;
  renderCategories();
  document.getElementById("cat-name").focus();
}

function stopCatEdit() {
  editingCatId = null;
  showCatError("");
  document.getElementById("cat-name").value = "";
  document.getElementById("cat-type").disabled = false;
  document.getElementById("cat-color").value = DEFAULT_CAT_COLOR;
  document.getElementById("cat-form-title").textContent = "Новая категория";
  document.getElementById("cat-submit").textContent = "Добавить";
  document.getElementById("cat-delete").hidden = true;
  document.getElementById("cat-cancel").hidden = true;
  renderCategories();
}

async function onCatSubmit(event) {
  event.preventDefault();
  const name = document.getElementById("cat-name").value.trim();
  if (name === "") {
    showCatError("Введите название");
    return;
  }

  const body = {
    name: name,
    type: document.getElementById("cat-type").value,
    color: document.getElementById("cat-color").value,
  };

  const button = document.getElementById("cat-submit");
  button.disabled = true;
  try {
    if (editingCatId === null) {
      await sendJson("/api/categories", "POST", body);
    } else {
      await sendJson("/api/categories/" + editingCatId, "PUT", body);
    }
    stopCatEdit();
    await reloadCategories();
  } catch (error) {
    showCatError(error.message); // например, «Такая категория уже есть»
  } finally {
    button.disabled = false;
  }
}

async function onCatDelete() {
  const category = categories.find((c) => c.id === editingCatId);
  if (!category) return;
  const ok = await askConfirm("Удалить категорию «" + category.name + "»?");
  if (!ok) return;

  try {
    await api("/api/categories/" + category.id, { method: "DELETE" });
    stopCatEdit();
    await reloadCategories();
  } catch (error) {
    showCatError(error.message); // «В категории есть операции — удалить нельзя»
  }
}

// ---------- Месяцы ----------

// Текущий месяц: «2026-12»
function currentMonth() {
  return todayIso().slice(0, 7);
}

// Сдвиг месяца: shiftMonth("2026-01", -1) -> «2025-12»
function shiftMonth(month, delta) {
  const [year, number] = month.split("-").map(Number);
  // new Date сам переносит год: месяц −1 становится декабрём прошлого года
  const d = new Date(year, number - 1 + delta, 1);
  return isoDate(d).slice(0, 7);
}

// «2026-11» -> «ноябрь 2026»
function monthTitle(month) {
  const [year, number] = month.split("-").map(Number);
  return MONTH_NAMES[number - 1] + " " + year;
}

// Первый и последний день месяца: { from: «2026-11-01», to: «2026-11-30» }
function monthBounds(month) {
  const [year, number] = month.split("-").map(Number);
  const last = new Date(year, number, 0); // 0-е число следующего = последний день этого
  return { from: month + "-01", to: isoDate(last) };
}

// Подпись «‹ ноябрь 2026 ›»; «›» неактивна, если следующий месяц ещё не наступил
function renderMonthSwitch(prefix, month) {
  document.getElementById(prefix + "-month").textContent = monthTitle(month);
  // Месяцы «ГГГГ-ММ» можно сравнивать как строки
  document.getElementById(prefix + "-next").disabled = month >= currentMonth();
}

// 12.3 -> «12,3 %»
function formatPercent(value) {
  return value.toFixed(1).replace(".", ",") + " %";
}

// ---------- Вкладки ----------

function showTab(name) {
  currentTab = name;
  for (const button of document.querySelectorAll(".tab")) {
    button.classList.toggle("active", button.dataset.tab === name);
  }
  for (const panel of document.querySelectorAll(".tab-panel")) {
    panel.hidden = panel.id !== "tab-" + name;
  }
  // Графики рисуем только на видимой вкладке: у скрытой нулевой размер
  reloadTab();
}

// Перезагрузить данные открытой вкладки (список операций обновляется отдельно)
async function reloadTab() {
  if (currentTab === "analytics") await loadAnalytics();
  if (currentTab === "budgets") await loadBudgets();
}

// ---------- Аналитика (US-10, US-12) ----------

async function loadAnalytics() {
  renderMonthSwitch("an", analyticsMonth);
  const errorBox = document.getElementById("an-error");
  analyticsRequest += 1;
  const myRequest = analyticsRequest;
  try {
    const stats = await api("/api/stats/categories?month=" + analyticsMonth);
    const monthly = await api("/api/stats/monthly?months=6");
    if (myRequest !== analyticsRequest) return; // уже переключили месяц ещё раз
    errorBox.textContent = "";
    renderPie(stats);
    renderBars(monthly);
  } catch (error) {
    errorBox.textContent = "Не удалось загрузить аналитику: " + error.message;
  }
}

// Кольцевая диаграмма расходов по категориям и таблица рядом
function renderPie(stats) {
  if (pieChart) {
    pieChart.destroy(); // старый график удаляем, иначе Chart.js ругается на занятый canvas
    pieChart = null;
  }
  const items = stats.items;
  document.getElementById("pie-block").hidden = items.length === 0;
  document.getElementById("pie-empty").hidden = items.length > 0;
  if (items.length === 0) return;

  const canvas = document.getElementById("pie-chart");
  pieChart = new Chart(canvas, {
    type: "doughnut",
    data: {
      labels: items.map((item) => item.name),
      datasets: [{
        data: items.map((item) => item.amount), // копейки: сумма секторов = итог до копейки
        backgroundColor: items.map((item) => item.color),
        borderWidth: 2,
        borderColor: "#fff",
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }, // роль легенды играет таблица
        tooltip: {
          callbacks: {
            // «Кафе: 2 500,00 ₽ (12,3 %)»
            label: (ctx) => {
              const item = items[ctx.dataIndex];
              return " " + item.name + ": " + formatMoney(item.amount) + " (" + formatPercent(item.percent) + ")";
            },
          },
        },
      },
      // Клик по сектору — к операциям этой категории за этот месяц
      onClick: (event, elements) => {
        if (elements.length > 0) {
          openCategoryOperations(items[elements[0].index].categoryId, stats.month);
        }
      },
      // Над сектором курсор-«рука», чтобы было видно, что можно нажать
      onHover: (event, elements) => {
        canvas.style.cursor = elements.length > 0 ? "pointer" : "default";
      },
    },
  });

  const rows = document.getElementById("stats-rows");
  rows.innerHTML = "";
  for (const item of items) {
    const tr = document.createElement("tr");
    tr.title = "Показать операции";
    tr.addEventListener("click", () => openCategoryOperations(item.categoryId, stats.month));

    const nameCell = document.createElement("td");
    const nameBox = document.createElement("span");
    nameBox.className = "stats-name";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = item.color;
    const name = document.createElement("span");
    name.textContent = item.name;
    nameBox.append(dot, name);
    nameCell.appendChild(nameBox);

    const amount = document.createElement("td");
    amount.className = "num";
    amount.textContent = formatMoney(item.amount);

    const percent = document.createElement("td");
    percent.className = "num";
    percent.textContent = formatPercent(item.percent);

    tr.append(nameCell, amount, percent);
    rows.appendChild(tr);
  }
  document.getElementById("stats-total").textContent = formatMoney(stats.total);
}

// Столбцы «доходы / расходы» за последние 6 месяцев
function renderBars(monthly) {
  if (barChart) {
    barChart.destroy();
    barChart = null;
  }
  barChart = new Chart(document.getElementById("bar-chart"), {
    type: "bar",
    data: {
      labels: monthly.map((m) => monthTitle(m.month)),
      datasets: [
        { label: "Доходы", data: monthly.map((m) => m.income), backgroundColor: INCOME_COLOR },
        { label: "Расходы", data: monthly.map((m) => m.expense), backgroundColor: EXPENSE_COLOR },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          beginAtZero: true,
          suggestedMax: 100000, // если операций нет — ось хотя бы до 1 000 ₽
          ticks: {
            // Значения в копейках; на оси — рубли без копеек: «50 000 ₽»
            callback: (value) => formatMoney(Math.round(value / 100) * 100).replace(",00", ""),
          },
        },
      },
      plugins: {
        tooltip: {
          callbacks: {
            label: (ctx) => " " + ctx.dataset.label + ": " + formatMoney(ctx.raw),
          },
        },
      },
    },
  });

  let income = 0;
  let expense = 0;
  for (const m of monthly) {
    income += m.income;
    expense += m.expense;
  }
  const diff = income - expense;
  document.getElementById("bar-summary").textContent =
    "За 6 месяцев: доходы " + formatMoney(income) +
    ", расходы " + formatMoney(expense) +
    ", разница " + (diff > 0 ? "+" : "") + formatMoney(diff);
}

// Перейти на «Операции» с фильтром: этот месяц + эта категория.
// Остальные фильтры сбрасываем, чтобы итог списка совпал с диаграммой.
function openCategoryOperations(categoryId, month) {
  const bounds = monthBounds(month);
  clearTimeout(searchTimer);
  document.getElementById("search").value = "";
  document.getElementById("f-period").value = "custom";
  document.getElementById("f-custom").hidden = false;
  document.getElementById("f-from").value = bounds.from;
  document.getElementById("f-to").value = bounds.to;
  document.getElementById("f-category").value = categoryId;
  document.getElementById("f-account").value = "";
  document.getElementById("f-type").value = "";
  showTab("operations");
  reloadList();
}

// ---------- Бюджеты (US-11) ----------

async function loadBudgets() {
  renderMonthSwitch("bu", budgetsMonth);
  const errorBox = document.getElementById("bu-list-error");
  budgetsRequest += 1;
  const myRequest = budgetsRequest;
  try {
    const list = await api("/api/budgets?month=" + budgetsMonth);
    if (myRequest !== budgetsRequest) return;
    budgets = list;
    errorBox.textContent = "";
    // Бюджет, открытый в форме, мог исчезнуть (удалили категорию)
    if (editingBudgetId !== null && !budgets.some((b) => b.id === editingBudgetId)) {
      closeBudgetForm();
    }
    renderBudgets();
  } catch (error) {
    errorBox.textContent = "Не удалось загрузить бюджеты: " + error.message;
  }
}

function renderBudgets() {
  const box = document.getElementById("budgets");
  box.innerHTML = "";
  const formOpen = !document.getElementById("bu-form").hidden;
  document.getElementById("bu-empty").hidden = budgets.length > 0 || formOpen;
  document.getElementById("bu-add").hidden = budgets.length === 0;

  for (const b of budgets) {
    const card = document.createElement("div");
    card.className = "budget";
    if (b.id === editingBudgetId) card.classList.add("selected");
    card.title = "Нажмите, чтобы изменить";
    card.addEventListener("click", () => startBudgetEdit(b));

    const title = document.createElement("div");
    title.className = "budget-title";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = b.color;
    const name = document.createElement("span");
    name.textContent = b.name;
    const percent = document.createElement("span");
    percent.className = "budget-percent";
    percent.textContent = b.percent + " %";
    title.append(dot, name, percent);

    // Полоса: ширина не больше 100 %, цвет по статусу (ok / warning / over)
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("div");
    fill.className = "bar-fill " + b.status;
    fill.style.width = Math.min(b.percent, 100) + "%";
    bar.appendChild(fill);

    const spent = document.createElement("div");
    spent.className = "budget-line";
    spent.textContent = "Потрачено " + formatMoney(b.spent) + " из " + formatMoney(b.limit);

    const rest = document.createElement("div");
    rest.className = "budget-line";
    if (b.status === "over") {
      rest.classList.add("over");
      rest.textContent = "Перерасход " + formatMoney(-b.remaining);
    } else {
      rest.textContent = "Осталось " + formatMoney(b.remaining);
    }

    card.append(title, bar, spent, rest);
    box.appendChild(card);
  }
}

function showBudgetError(message, field) {
  document.getElementById("bu-error").textContent = message;
  document.getElementById("bu-limit").classList.toggle("invalid", Boolean(message) && field === "limit");
  document.getElementById("bu-category").classList.toggle("invalid", Boolean(message) && field === "categoryId");
}

// Форма нового бюджета: в списке только категории расходов без бюджета
function openBudgetForm() {
  const used = budgets.map((b) => b.categoryId);
  const free = categories.filter((c) => c.type === "expense" && !used.includes(c.id));
  if (free.length === 0) {
    document.getElementById("bu-list-error").textContent =
      "Для всех категорий расходов бюджет уже задан";
    return;
  }
  editingBudgetId = null;
  const select = document.getElementById("bu-category");
  select.innerHTML = "";
  for (const c of free) select.appendChild(new Option(c.name, c.id));
  select.disabled = false;
  document.getElementById("bu-limit").value = "";
  document.getElementById("bu-form-title").textContent = "Новый бюджет";
  document.getElementById("bu-submit").textContent = "Добавить";
  document.getElementById("bu-delete").hidden = true;
  showBudgetError("");
  document.getElementById("bu-form").hidden = false;
  renderBudgets();
  document.getElementById("bu-limit").focus();
}

// Изменение бюджета: категория не меняется, только лимит
function startBudgetEdit(b) {
  editingBudgetId = b.id;
  const select = document.getElementById("bu-category");
  select.innerHTML = "";
  select.appendChild(new Option(b.name, b.categoryId));
  select.disabled = true;
  document.getElementById("bu-limit").value = amountForInput(b.limit);
  document.getElementById("bu-form-title").textContent = "Изменить бюджет";
  document.getElementById("bu-submit").textContent = "Сохранить";
  document.getElementById("bu-delete").hidden = false;
  showBudgetError("");
  document.getElementById("bu-form").hidden = false;
  renderBudgets();
  document.getElementById("bu-limit").focus();
}

function closeBudgetForm() {
  editingBudgetId = null;
  showBudgetError("");
  document.getElementById("bu-form").hidden = true;
  renderBudgets();
}

async function onBudgetSubmit(event) {
  event.preventDefault();
  const limit = document.getElementById("bu-limit").value;
  const limitError = checkAmount(limit);
  if (limitError) {
    showBudgetError(limitError, "limit");
    return;
  }

  const button = document.getElementById("bu-submit");
  button.disabled = true;
  try {
    if (editingBudgetId === null) {
      const categoryId = Number(document.getElementById("bu-category").value);
      await sendJson("/api/budgets", "POST", { categoryId: categoryId, limit: limit });
    } else {
      await sendJson("/api/budgets/" + editingBudgetId, "PUT", { limit: limit });
    }
    closeBudgetForm();
    await loadBudgets();
  } catch (error) {
    showBudgetError(error.message, error.field); // например, «Для этой категории бюджет уже задан»
  } finally {
    button.disabled = false;
  }
}

async function onBudgetDelete() {
  const budget = budgets.find((b) => b.id === editingBudgetId);
  if (!budget) return;
  const ok = await askConfirm("Удалить бюджет «" + budget.name + "» (" + formatMoney(budget.limit) + " в месяц)?");
  if (!ok) return;
  try {
    await api("/api/budgets/" + budget.id, { method: "DELETE" });
    closeBudgetForm();
    await loadBudgets();
  } catch (error) {
    showBudgetError(error.message);
  }
}

// ---------- Всплывающее сообщение ----------

// kind: "warning" / "over" — цвет фона
function showToast(text, kind) {
  const toast = document.getElementById("toast");
  toast.textContent = text;
  toast.className = "toast " + (kind || "");
  toast.hidden = false;
  clearTimeout(toastTimer); // новое сообщение заменяет старое и висит свои 4 секунды
  toastTimer = setTimeout(() => { toast.hidden = true; }, TOAST_TIME);
}

// «Бюджет „Кафе“ израсходован на 85 %» / «Бюджет „Кафе“ превышен на 500,00 ₽»
function showBudgetAlert(alert) {
  const name = "Бюджет „" + alert.name + "“ ";
  if (alert.type === "over") {
    showToast(name + "превышен на " + formatMoney(alert.amount), "over");
  } else {
    showToast(name + "израсходован на " + alert.percent + " %", "warning");
  }
}

// ---------- Запуск ----------

function initAnalyticsAndBudgets() {
  analyticsMonth = currentMonth();
  budgetsMonth = currentMonth();

  for (const button of document.querySelectorAll(".tab")) {
    button.addEventListener("click", () => showTab(button.dataset.tab));
  }

  document.getElementById("an-prev").addEventListener("click", () => {
    analyticsMonth = shiftMonth(analyticsMonth, -1);
    loadAnalytics();
  });
  document.getElementById("an-next").addEventListener("click", () => {
    if (analyticsMonth >= currentMonth()) return;
    analyticsMonth = shiftMonth(analyticsMonth, 1);
    loadAnalytics();
  });
  document.getElementById("bu-prev").addEventListener("click", () => {
    budgetsMonth = shiftMonth(budgetsMonth, -1);
    loadBudgets();
  });
  document.getElementById("bu-next").addEventListener("click", () => {
    if (budgetsMonth >= currentMonth()) return;
    budgetsMonth = shiftMonth(budgetsMonth, 1);
    loadBudgets();
  });

  document.getElementById("bu-add").addEventListener("click", openBudgetForm);
  document.getElementById("bu-add-first").addEventListener("click", openBudgetForm);
  document.getElementById("bu-form").addEventListener("submit", onBudgetSubmit);
  document.getElementById("bu-cancel").addEventListener("click", closeBudgetForm);
  document.getElementById("bu-delete").addEventListener("click", onBudgetDelete);
  document.getElementById("bu-limit").addEventListener("input", () => showBudgetError(""));
}

function initFilters() {
  // Поиск: ждём 300 мс после последнего нажатия клавиши и только потом спрашиваем сервер
  document.getElementById("search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reloadList, SEARCH_DELAY);
  });

  document.getElementById("f-period").addEventListener("change", () => {
    document.getElementById("f-custom").hidden =
      document.getElementById("f-period").value !== "custom";
    reloadList();
  });

  for (const id of ["f-from", "f-to", "f-category", "f-type"]) {
    document.getElementById(id).addEventListener("change", reloadList);
  }

  // Смена счёта в фильтре меняет и счёт по умолчанию в форме новой операции
  document.getElementById("f-account").addEventListener("change", () => {
    if (editingId === null && editingTransferId === null) {
      const accountId = defaultAccountId();
      fillAccountSelect("account", accountId);
      fillAccountSelect("from-account", accountId);
      fillAccountSelect("to-account", otherAccountId(accountId));
    }
    reloadList();
  });

  document.getElementById("f-reset").addEventListener("click", resetFilters);
  document.getElementById("not-found-reset").addEventListener("click", resetFilters);
}

async function init() {
  document.getElementById("date").value = todayIso();
  document.getElementById("op-form").addEventListener("submit", onSubmit);
  document.getElementById("op-cancel").addEventListener("click", stopEdit);

  // Смена типа: категория сбрасывается на «Прочее» нужного типа
  for (const radio of document.querySelectorAll('input[name="type"]')) {
    radio.addEventListener("change", () => {
      updateFormMode();
      fillCategories();
      clearErrors();
    });
  }

  // Ошибка у поля пропадает, как только пользователь начинает его исправлять
  document.getElementById("amount").addEventListener("input", () => {
    document.getElementById("amount").classList.remove("invalid");
    document.getElementById("amount-error").textContent = "";
  });

  document.getElementById("add-first").addEventListener("click", () => {
    document.getElementById("amount").focus();
  });

  // Кнопки окна подтверждения: close(значение) закрывает окно и запоминает ответ
  const dialog = document.getElementById("confirm-dialog");
  document.getElementById("confirm-ok").addEventListener("click", () => dialog.close("ok"));
  document.getElementById("confirm-cancel").addEventListener("click", () => dialog.close("cancel"));

  document.getElementById("acc-form").addEventListener("submit", onAccSubmit);
  document.getElementById("acc-cancel").addEventListener("click", stopAccEdit);
  document.getElementById("acc-delete").addEventListener("click", onAccDelete);
  document.getElementById("acc-name").addEventListener("input", () => showAccError(""));
  document.getElementById("acc-initial").addEventListener("input", () => showAccError(""));

  document.getElementById("cat-form").addEventListener("submit", onCatSubmit);
  document.getElementById("cat-cancel").addEventListener("click", stopCatEdit);
  document.getElementById("cat-delete").addEventListener("click", onCatDelete);
  document.getElementById("cat-name").addEventListener("input", () => showCatError(""));

  initFilters();
  initAnalyticsAndBudgets();

  try {
    categories = await api("/api/categories");
    renderCategories();
    fillCategoryFilter();
    fillCategories();
    await loadAccounts(); // счета нужны до списка: в нём есть их названия
    await loadOperations();
  } catch (error) {
    showListError("Не удалось загрузить данные: " + error.message);
  }
}

init();
