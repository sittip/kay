// หน้าจอทั้งหมด สลับหน้าด้วย hash: #list, #trip, #add, #edit/<id>
import {
  groupByDate, sumBaht, sumByCategory, sumByPeriod, toBaht, toLocalDateString,
} from "./calc.js";
import { formatBaht, formatDate, formatYen } from "./format.js";
import { addExpense, deleteExpense, loadData, saveTrip, updateExpense } from "./storage.js";
import { CATEGORIES, PAYMENT_METHODS, validateExpense, validateTrip } from "./validate.js";

const $ = (id) => document.getElementById(id);
const tripForm = $("trip-form");
const expenseForm = $("expense-form");
const deleteDialog = $("delete-dialog");
let editingId = null;

// ---------- หน้าและข้อความ ----------

function showView(id) {
  const changed = $(id)?.hidden;
  for (const view of document.querySelectorAll("main")) view.hidden = view.id !== id;
  if (changed) scrollTo(0, 0);
}

function goToList() {
  // แทนที่ประวัติ เพื่อไม่ให้ปุ่มย้อนกลับพามาที่ฟอร์มที่บันทึกแล้ว
  // เมื่อ hash เปลี่ยน hashchange จะวาดหน้าให้เอง จึงไม่วาดซ้ำที่นี่
  if (location.hash === "#list") render();
  else location.replace("#list");
}

// คืน true เมื่อบันทึกสำเร็จ (อาจพลาดได้ เช่น พื้นที่เต็ม)
function trySave(action) {
  try {
    action();
    return true;
  } catch (error) {
    console.error(error);
    $("message").textContent = "บันทึกไม่สำเร็จ ข้อมูลเดิมยังไม่ถูกเปลี่ยน กรุณาลองใหม่";
    return false;
  }
}

// ---------- ฟอร์ม ----------

// วางที่แสดงข้อผิดพลาดไว้ใต้ทุกช่อง
for (const field of document.querySelectorAll("form[novalidate] :is(input, select)")) {
  const error = document.createElement("p");
  error.id = `${field.id}-error`;
  error.className = "error";
  field.after(error);
  field.setAttribute("aria-describedby", error.id);
}

function showErrors(form, errors) {
  for (const field of form.querySelectorAll("input, select")) {
    $(`${field.id}-error`).textContent = errors[field.name] ?? "";
    field.setAttribute("aria-invalid", String(field.name in errors));
  }
  form.querySelector('[aria-invalid="true"]')?.focus();
}

function fillForm(form, values) {
  for (const field of form.querySelectorAll("input, select")) {
    field.value = values[field.name] ?? "";
  }
  showErrors(form, {});
}

const readForm = (form) => Object.fromEntries(new FormData(form));

// เยนไม่มีทศนิยม จึงใช้แป้นตัวเลขล้วน ส่วนบาทต้องมีจุด
function updateCurrencyFields() {
  const isYen = $("currency").value === "JPY";
  $("rate-field").hidden = !isYen;
  $("amount").inputMode = isYen ? "numeric" : "decimal";
}

for (const [id, options] of [["category", CATEGORIES], ["paymentMethod", PAYMENT_METHODS]]) {
  $(id).append(...options.map((text) => new Option(text, text)));
}

$("currency").addEventListener("change", updateCurrencyFields);

tripForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { errors, value } = validateTrip(readForm(tripForm));
  showErrors(tripForm, errors);
  if (Object.keys(errors).length > 0) return;
  if (trySave(() => saveTrip(value))) goToList();
});

expenseForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { errors, value } = validateExpense(readForm(expenseForm));
  showErrors(expenseForm, errors);
  if (Object.keys(errors).length > 0) return;
  const save = () => (editingId ? updateExpense(editingId, value) : addExpense(value));
  if (trySave(save)) goToList();
});

// ---------- รายการ ----------

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text ?? "";
  return element;
}

function describeYen(expense) {
  return `${formatYen(expense.amount)} × ${expense.rate}`;
}

function askDelete(expense) {
  $("delete-detail").textContent = [
    expense.category,
    expense.currency === "JPY" ? `${describeYen(expense)} =` : "",
    formatBaht(toBaht(expense)),
  ].filter(Boolean).join(" ");
  deleteDialog.returnValue = "";
  deleteDialog.onclose = () => {
    if (deleteDialog.returnValue !== "delete") return;
    if (trySave(() => deleteExpense(expense.id))) render();
  };
  deleteDialog.showModal();
}

function createExpenseItem(expense) {
  const item = createElement("li", "card");

  const heading = createElement("div", "row");
  heading.append(
    createElement("strong", "", expense.category),
    createElement("strong", "money", formatBaht(toBaht(expense))),
  );
  const detail = createElement("div", "row muted");
  detail.append(createElement("span", "", expense.paymentMethod));
  if (expense.currency === "JPY") {
    detail.append(createElement("span", "money", describeYen(expense)));
  }
  item.append(heading, detail);
  if (expense.note) item.append(createElement("p", "note", expense.note));

  const edit = createElement("a", "button", "แก้ไข");
  edit.href = `#edit/${expense.id}`;
  const remove = createElement("button", "", "ลบ");
  remove.type = "button";
  remove.addEventListener("click", () => askDelete(expense));
  const actions = createElement("div", "actions");
  actions.append(edit, remove);
  item.append(actions);
  return item;
}

function createDay([date, expenses]) {
  const day = createElement("section");
  const list = createElement("ul");
  list.append(...expenses.map(createExpenseItem));
  day.append(createElement("h3", "", formatDate(date)), list);
  return day;
}

function createSumRow([label, baht]) {
  const row = createElement("div", "row");
  row.append(createElement("dt", "", label), createElement("dd", "money", formatBaht(baht)));
  return row;
}

// ---------- วาดหน้าตาม hash ----------

function renderTrip(trip) {
  fillForm(tripForm, trip ?? {});
  $("trip-cancel").hidden = !trip;
  showView("trip-view");
}

function renderExpenseForm(expense, trip) {
  editingId = expense?.id ?? null;
  $("expense-title").textContent = expense ? "แก้ไขรายการ" : "เพิ่มรายการ";
  const defaults = { date: toLocalDateString(), currency: "JPY" };
  // รายการบาทไม่มีเรต จึงเติมเรตเริ่มต้นไว้เผื่อเปลี่ยนเป็นเยน
  fillForm(expenseForm, {
    ...(expense ?? defaults),
    rate: expense?.rate ?? trip.defaultRate,
  });
  updateCurrencyFields();
  showView("expense-view");
}

function renderList({ trip, expenses }) {
  $("trip-name").textContent = trip.name;
  $("trip-info").textContent =
    `${formatDate(trip.startDate)} ถึง ${formatDate(trip.endDate)}`;
  $("total").textContent = formatBaht(sumBaht(expenses));
  $("periods").replaceChildren(...Object.entries(sumByPeriod(expenses, trip)).map(createSumRow));
  $("categories").replaceChildren(...sumByCategory(expenses).map(createSumRow));
  $("category-section").hidden = expenses.length === 0;
  $("empty").hidden = expenses.length > 0;
  $("expenses").replaceChildren(...groupByDate(expenses).map(createDay));
  showView("list-view");
}

function render() {
  $("message").textContent = "";
  if (deleteDialog.open) deleteDialog.close("cancel");

  let data;
  try {
    data = loadData();
  } catch (error) {
    console.error(error);
    showView(null);
    $("message").textContent = "อ่านข้อมูลที่บันทึกไว้ไม่ได้ แอพจึงหยุดไว้เพื่อไม่ให้ข้อมูลเดิมถูกเขียนทับ";
    return;
  }

  const [page, id] = location.hash.slice(1).split("/");
  const expense = data.expenses.find((item) => item.id === id);
  if (!data.trip || page === "trip") renderTrip(data.trip);
  else if (page === "add") renderExpenseForm(null, data.trip);
  else if (page === "edit" && expense) renderExpenseForm(expense, data.trip);
  else renderList(data);
}

window.addEventListener("hashchange", render);
render();

// ---------- ออฟไลน์ ----------

// ใช้ได้เฉพาะ https หรือ localhost ถ้าไม่รองรับ แอพยังใช้ออนไลน์ได้ตามปกติ
navigator.serviceWorker?.register("sw.js").catch(console.error);
