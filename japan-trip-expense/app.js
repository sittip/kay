// หน้าจอทั้งหมด สลับหน้าด้วย hash: #list, #trip, #add, #edit/<id>
import { toBaht, toLocalDateString } from "./calc.js";
import { addExpense, deleteExpense, loadData, saveTrip, updateExpense } from "./storage.js";
import { CATEGORIES, PAYMENT_METHODS, validateExpense, validateTrip } from "./validate.js";

const $ = (id) => document.getElementById(id);
const tripForm = $("trip-form");
const expenseForm = $("expense-form");
const deleteDialog = $("delete-dialog");
let editingId = null;

// ---------- หน้าและข้อความ ----------

function showView(id) {
  for (const view of document.querySelectorAll("main")) view.hidden = view.id !== id;
}

function goToList() {
  location.replace("#list"); // แทนที่ประวัติ เพื่อไม่ให้ปุ่มย้อนกลับพามาที่ฟอร์มที่บันทึกแล้ว
  render();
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

function updateRateField() {
  $("rate-field").hidden = $("currency").value !== "JPY";
}

for (const [id, options] of [["category", CATEGORIES], ["paymentMethod", PAYMENT_METHODS]]) {
  $(id).append(...options.map((text) => new Option(text, text)));
}

$("currency").addEventListener("change", updateRateField);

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

function describeAmount(expense) {
  const baht = toBaht(expense).toFixed(2);
  return expense.currency === "JPY"
    ? `${expense.amount} เยน × ${expense.rate} = ${baht} บาท`
    : `${baht} บาท`;
}

function askDelete(expense) {
  $("delete-detail").textContent = `${expense.category} ${describeAmount(expense)}`;
  deleteDialog.returnValue = "";
  deleteDialog.onclose = () => {
    if (deleteDialog.returnValue !== "delete") return;
    if (trySave(() => deleteExpense(expense.id))) render();
  };
  deleteDialog.showModal();
}

function createExpenseItem(expense) {
  const item = document.createElement("li");
  const text = document.createElement("div");
  text.textContent = [
    expense.date, expense.category, describeAmount(expense), expense.paymentMethod, expense.note,
  ].filter(Boolean).join(" · ");

  const edit = document.createElement("a");
  edit.href = `#edit/${expense.id}`;
  edit.textContent = "แก้ไข";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "ลบ";
  remove.addEventListener("click", () => askDelete(expense));

  item.append(text, edit, " ", remove);
  return item;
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
  updateRateField();
  showView("expense-view");
}

function renderList({ trip, expenses }) {
  $("trip-name").textContent = trip.name;
  $("trip-info").textContent =
    `${trip.startDate} ถึง ${trip.endDate} · เรตเริ่มต้น 1 เยน = ${trip.defaultRate} บาท`;
  $("empty").hidden = expenses.length > 0;
  $("expenses").replaceChildren(...expenses.map(createExpenseItem));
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
