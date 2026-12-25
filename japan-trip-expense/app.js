// หน้าจอทั้งหมด สลับหน้าด้วย hash: #list, #trip, #add, #edit/<id>
import {
  getTripProgress, groupByDate, sumBaht, sumByCategory, sumByPeriod, sumByPerson, toBaht, toLocalDateString,
} from "./calc.js";
import { formatBaht, formatDate, formatDateRange, formatYen } from "./format.js";
import { addExpense, deleteExpense, loadData, saveTrip, updateExpense } from "./storage.js";
import { CATEGORIES, OWNERS, PAYMENT_METHODS, validateExpense, validateTrip } from "./validate.js";

const $ = (id) => document.getElementById(id);
const tripForm = $("trip-form");
const expenseForm = $("expense-form");
const deleteDialog = $("delete-dialog");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let editingId = null;

const ICONS = {
  "ตั๋วเครื่องบิน": "plane",
  "ที่พัก": "bed",
  "วีซ่า/ประกัน": "shield",
  "ซิม/เน็ต": "signal",
  "เดินทางในญี่ปุ่น": "train",
  "อาหาร": "bowl",
  "ช้อปปิ้ง": "bag",
  "ตั๋วเข้าชม/กิจกรรม": "ticket",
  "เงินสด": "cash",
  "บัตรเครดิต": "card",
  "บัตร IC (Suica/PASMO)": "tap",
  "อื่นๆ": "more",
};

// ---------- หน้าและข้อความ ----------

function showView(id) {
  const changed = $(id)?.hidden;
  for (const view of document.querySelectorAll("main")) view.hidden = view.id !== id;
  if (id !== "list-view") $("toast").classList.remove("visible"); // ไม่ให้บังฟอร์ม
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

let toastTimer;

function showToast(text) {
  $("toast-text").textContent = text;
  $("toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("visible"), 3500);
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text ?? "";
  return element;
}

// ไอคอนเป็นของตกแต่ง มีข้อความกำกับเสมอ จึงซ่อนจากโปรแกรมอ่านหน้าจอ
function createIcon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  const use = document.createElementNS(namespace, "use");
  icon.setAttribute("class", "icon");
  icon.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#icon-${name}`);
  icon.append(use);
  return icon;
}

// ---------- ฟอร์ม ----------

function createChoice(name, value) {
  const label = createElement("label", "choice");
  const input = createElement("input");
  input.type = "radio";
  input.name = name;
  input.value = value;
  label.append(input, createIcon(ICONS[value]), createElement("span", "", value));
  return label;
}

for (const [name, values] of [["category", CATEGORIES], ["paymentMethod", PAYMENT_METHODS]]) {
  $(name).querySelector(".choices").append(...values.map((value) => createChoice(name, value)));
}

$("owner").querySelector(".segments").append(...Object.entries(OWNERS).map(([value, text]) => {
  const label = createElement("label", "choice");
  const input = createElement("input");
  input.type = "radio";
  input.name = "owner";
  input.value = value;
  label.append(input, createElement("span", "", text));
  return label;
}));

// ช่องกรอกหนึ่งช่อง หรือกลุ่มตัวเลือกหนึ่งกลุ่ม (id ตรงกับชื่อช่องเสมอ)
const getControls = (form) => form.querySelectorAll("input:not([type=radio]), [role=radiogroup]");

// วางที่แสดงข้อผิดพลาดไว้ใต้ทุกช่อง
for (const control of document.querySelectorAll("form[novalidate] :is(input:not([type=radio]), [role=radiogroup])")) {
  const error = createElement("p", "error");
  error.id = `${control.id}-error`;
  if (control.matches("input")) (control.closest(".amount-box") ?? control).after(error);
  else control.append(error);
  control.setAttribute("aria-describedby", error.id);
}

function showErrors(form, errors) {
  for (const control of getControls(form)) {
    $(`${control.id}-error`).textContent = errors[control.id] ?? "";
    control.setAttribute("aria-invalid", String(control.id in errors));
  }
  const invalid = form.querySelector('[aria-invalid="true"]');
  (invalid?.querySelector("input") ?? invalid)?.focus();
}

function fillForm(form, values) {
  for (const field of form.querySelectorAll("input")) {
    if (field.type === "radio") field.checked = field.value === values[field.name];
    else field.value = values[field.name] ?? "";
  }
  showErrors(form, {});
}

const readForm = (form) => Object.fromEntries(new FormData(form));

// เยนไม่มีทศนิยม จึงใช้แป้นตัวเลขล้วน ส่วนบาทต้องมีจุด
function updateCurrencyFields() {
  const isYen = expenseForm.elements.currency.value === "JPY";
  $("amount-symbol").textContent = isYen ? "¥" : "฿";
  $("rate-field").hidden = !isYen;
  $("amount").inputMode = isYen ? "numeric" : "decimal";

  // แปลงเป็นบาทให้เห็นทันทีที่พิมพ์ครบทั้งจำนวนเงินและเรต
  const { errors, value } = validateExpense(readForm(expenseForm));
  const ready = isYen && !errors.amount && !errors.rate;
  $("preview").textContent = ready ? `เท่ากับ ${formatBaht(toBaht(value))}` : "";
}

expenseForm.addEventListener("input", updateCurrencyFields);

tripForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { errors, value } = validateTrip(readForm(tripForm));
  showErrors(tripForm, errors);
  if (Object.keys(errors).length > 0) return;
  if (!trySave(() => saveTrip(value))) return;
  goToList();
  showToast("บันทึกทริปแล้ว");
});

expenseForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { errors, value } = validateExpense(readForm(expenseForm));
  showErrors(expenseForm, errors);
  if (Object.keys(errors).length > 0) return;
  const isNew = !editingId;
  if (!trySave(() => (isNew ? addExpense(value) : updateExpense(editingId, value)))) return;
  goToList();
  showToast(`${isNew ? "เพิ่ม" : "แก้ไข"}${value.category} ${formatBaht(toBaht(value))} แล้ว`);
  if (isNew) dropPetals();
});

// ---------- รายการ ----------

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
    if (!trySave(() => deleteExpense(expense.id))) return;
    render();
    showToast("ลบรายการแล้ว");
  };
  deleteDialog.showModal();
}

// แตะรายการเพื่อเปิดดูปุ่มแก้ไขและลบ
function createExpenseItem(expense) {
  const text = createElement("div", "item-text");
  text.append(createElement("strong", "", expense.category));
  text.append(createElement("span", "muted", expense.paymentMethod));
  if (expense.owner === "me" || expense.owner === "other") {
    text.append(createElement("span", "tag", OWNERS[expense.owner]));
  }
  if (expense.note) text.append(createElement("span", "note", expense.note));

  const money = createElement("div", "item-money money");
  money.append(createElement("strong", "", formatBaht(toBaht(expense))));
  if (expense.currency === "JPY") money.append(createElement("span", "muted", describeYen(expense)));

  const summary = createElement("summary");
  const badge = createElement("span", "badge");
  badge.append(createIcon(ICONS[expense.category] ?? "more"));
  summary.append(badge, text, money);

  const edit = createElement("a", "button");
  edit.href = `#edit/${expense.id}`;
  edit.append(createIcon("edit"), "แก้ไข");
  const remove = createElement("button");
  remove.type = "button";
  remove.append(createIcon("trash"), "ลบ");
  remove.addEventListener("click", () => askDelete(expense));
  const actions = createElement("div", "actions");
  actions.append(edit, remove);

  const details = createElement("details");
  details.append(summary, actions);
  const item = createElement("li");
  item.append(details);
  return item;
}

function createDay([date, expenses]) {
  const day = createElement("section");
  const list = createElement("ul", "card");
  list.append(...expenses.map(createExpenseItem));
  day.append(createElement("h3", "", formatDate(date)), list);
  return day;
}

function createSumRow([label, baht], icon) {
  const row = createElement("div", "row");
  const term = createElement("dt", "", label);
  if (icon) term.prepend(createIcon(icon));
  row.append(term, createElement("dd", "money", formatBaht(baht)));
  return row;
}

// ---------- ลูกเล่นหน้าหลัก ----------

let shownTotal = null;
let totalFrame;

// ยอดรวมวิ่งจากค่าเดิมไปค่าใหม่ เฉพาะเมื่อยอดเปลี่ยน
function showTotal(total) {
  cancelAnimationFrame(totalFrame);
  const from = shownTotal ?? total;
  shownTotal = total;
  $("total").textContent = formatBaht(total);
  if (from === total || reducedMotion.matches) return;

  const startedAt = performance.now();
  const step = (now) => {
    const time = Math.min(1, Math.max(0, now - startedAt) / 600);
    const eased = 1 - (1 - time) ** 3;
    $("total").textContent = formatBaht(time === 1 ? total : from + (total - from) * eased);
    if (time < 1) totalFrame = requestAnimationFrame(step);
  };
  step(startedAt);
}

// ดวงอาทิตย์ขึ้นทางซ้ายในวันไป อยู่เหนือฟูจิกลางทริป และตกทางขวาในวันกลับ
function showProgress(trip) {
  const { period, daysUntil, day, totalDays, progress } = getTripProgress(toLocalDateString(), trip);
  $("countdown").textContent = {
    ก่อนเดินทาง: `อีก ${daysUntil.toLocaleString("en-US")} วันออกเดินทาง`,
    ระหว่างทริป: `วันที่ ${day} จาก ${totalDays} วัน`,
    หลังทริป: "จบทริปแล้ว",
  }[period];
  const x = 60 + 255 * progress;
  const y = 98 - 62 * Math.sin(Math.PI * progress);
  $("sun").style.transform = `translate(${x}px, ${y}px)`;
  return period;
}

// กลีบซากุระร่วงผ่านฉากหนึ่งครั้งเมื่อเพิ่มรายการใหม่
function dropPetals() {
  if (reducedMotion.matches) return;
  const petals = Array.from({ length: 12 }, () => {
    const petal = createElement("i", "petal");
    petal.style.left = `${Math.random() * 100}%`;
    petal.style.animationDelay = `${Math.random() * 700}ms`;
    petal.style.setProperty("--drift", `${Math.random() * 120 - 60}px`);
    petal.addEventListener("animationend", () => petal.remove());
    return petal;
  });
  $("petals").replaceChildren(...petals);
}

// ---------- วาดหน้าตาม hash ----------

function renderTrip(trip) {
  fillForm(tripForm, trip ?? {});
  $("trip-cancel").hidden = !trip;
  $("trip-intro").hidden = Boolean(trip);
  showView("trip-view");
}

function renderExpenseForm(expense, trip) {
  editingId = expense?.id ?? null;
  $("expense-title").textContent = expense ? "แก้ไขรายการ" : "เพิ่มรายการ";
  const defaults = { date: toLocalDateString(), currency: "JPY" };
  // รายการบาทไม่มีเรต จึงเติมเรตเริ่มต้นไว้เผื่อเปลี่ยนเป็นเยน
  fillForm(expenseForm, {
    owner: "shared",
    ...(expense ?? defaults),
    rate: expense?.rate ?? trip.defaultRate,
  });
  updateCurrencyFields();
  showView("expense-view");
}

function renderList({ trip, expenses }) {
  $("trip-name").textContent = trip.name;
  $("trip-info").textContent = formatDateRange(trip.startDate, trip.endDate);
  const currentPeriod = showProgress(trip);
  showTotal(sumBaht(expenses));
  const { me, other } = sumByPerson(expenses);
  $("total-me").textContent = formatBaht(me);
  $("total-other").textContent = formatBaht(other);
  $("periods").replaceChildren(...Object.entries(sumByPeriod(expenses, trip)).map((entry) => {
    const row = createSumRow(entry);
    if (entry[0] === currentPeriod) row.firstChild.append(createElement("span", "tag", "ตอนนี้"));
    return row;
  }));
  $("categories").replaceChildren(
    ...sumByCategory(expenses).map((entry) => createSumRow(entry, ICONS[entry[0]] ?? "more")),
  );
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
