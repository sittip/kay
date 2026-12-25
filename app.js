// หน้าจอทั้งหมด สลับหน้าด้วย hash: #list, #trip, #add, #edit/<id>
import {
  getTripProgress, groupByDate, sumBaht, sumByCategory, sumByPeriod, sumByPerson, toBaht, toLocalDateString,
} from "./calc.js";
import { createBackup, parseBackup } from "./backup.js";
import { formatBaht, formatDate, formatDateRange, formatYen } from "./format.js";
import {
  addExpense, deleteExpense, loadData, replaceData, saveTrip, updateExpense,
} from "./storage.js";
import { CATEGORIES, OWNERS, PAYMENT_METHODS, validateExpense, validateTrip } from "./validate.js";

const $ = (id) => document.getElementById(id);
const tripForm = $("trip-form");
const expenseForm = $("expense-form");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let editingId = null;
let freshId = null; // รายการที่เพิ่งบันทึก ใช้ไฮไลต์หนึ่งครั้ง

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
  $("backup").hidden = id !== "trip-view" && id !== null;
  $("backup-error").textContent = "";
  if (id !== "list-view") {
    $("toast").classList.remove("visible"); // ไม่ให้บังฟอร์ม
    $("stamp").classList.remove("stamped"); // ไม่ให้เล่นซ้ำเมื่อกลับมาหน้าหลัก
    $("petals").replaceChildren();
  }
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

function confirmWith(dialog, action) {
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue === "confirm") action();
  };
  dialog.showModal();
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
  const save = () => (isNew ? addExpense(value) : updateExpense(editingId, value));
  if (!trySave(() => { freshId = save().id; })) return;
  goToList();
  showToast(`${isNew ? "เพิ่ม" : "แก้ไข"}${value.category} ${formatBaht(toBaht(value))} แล้ว`);
  if (isNew) celebrate();
});

// ---------- รายการ ----------

function describeYen(expense) {
  return `${formatYen(expense.amount)} × ${expense.rate}`;
}

function askDelete(expense, item) {
  $("delete-detail").textContent = [
    expense.category,
    expense.currency === "JPY" ? `${describeYen(expense)} =` : "",
    formatBaht(toBaht(expense)),
  ].filter(Boolean).join(" ");
  confirmWith($("delete-dialog"), async () => {
    if (!trySave(() => deleteExpense(expense.id))) return;
    await slideAway(item);
    if (!$("list-view").hidden) render(); // ระหว่างแอนิเมชันผู้ใช้อาจเปิดหน้าอื่นไปแล้ว
    showToast("ลบรายการแล้ว");
  });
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
  remove.addEventListener("click", () => askDelete(expense, item));
  const actions = createElement("div", "actions");
  actions.append(edit, remove);

  const details = createElement("details");
  details.append(summary, actions);
  const item = createElement("li", expense.id === freshId ? "fresh" : "");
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
  $("scene").dataset.period = { ก่อนเดินทาง: "before", ระหว่างทริป: "during", หลังทริป: "after" }[period];
  const x = 60 + 255 * progress;
  const y = 98 - 62 * Math.sin(Math.PI * progress);
  $("sun").style.transform = `translate(${x}px, ${y}px)`;
  return period;
}

// เล่นแอนิเมชัน CSS ของ element ใหม่ตั้งแต่ต้น
function replay(element) {
  element.style.animation = "none";
  element.getBoundingClientRect();
  element.style.animation = "";
}

async function slideAway(item) {
  if (reducedMotion.matches) return;
  await item.animate(
    { opacity: 0, transform: "translateX(-2rem)" },
    { duration: 200, easing: "ease-in", fill: "forwards" },
  ).finished;
}

// เพิ่มรายการใหม่: ประทับตราแดงบนบัตร และกลีบซากุระร่วงผ่านฉากหนึ่งครั้ง
function celebrate() {
  $("stamp").classList.add("stamped");
  dropPetals();
}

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

// แตะฉากเพื่อให้เครื่องบินหรือรถไฟผ่านมาอีกรอบ (ถ้ายังวิ่งอยู่ให้วิ่งจนจบก่อน)
$("scene").addEventListener("click", () => {
  for (const traveller of $("scene").querySelectorAll(".traveller")) {
    if (traveller.getAnimations().length === 0) replay(traveller);
  }
});

// ---------- สำรองและกู้คืน ----------

const describeData = ({ trip, expenses }) => `${trip.name} ${expenses.length} รายการ`;

function downloadFile(file) {
  const link = createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

$("backup-button").addEventListener("click", async () => {
  // ใช้ .txt เพราะเมนูแชร์ของมือถือบางรุ่นไม่ยอมส่งไฟล์ .json
  const name = `japan-trip-backup-${toLocalDateString()}.txt`;
  const file = new File([createBackup(loadData())], name, { type: "text/plain" });

  // มือถือเปิดเมนูแชร์ คอมพิวเตอร์ดาวน์โหลดไฟล์
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error.name === "AbortError") return; // ผู้ใช้ปิดเมนูแชร์เอง
      console.warn(error);
    }
  }
  downloadFile(file);
  showToast("สร้างไฟล์สำรองแล้ว");
});

$("restore-button").addEventListener("click", () => $("restore-file").click());

$("restore-file").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  $("backup-error").textContent = "";

  let backup;
  try {
    backup = parseBackup(await file.text());
  } catch (error) {
    console.warn(error);
    $("backup-error").textContent = "ไฟล์นี้ใช้กู้คืนไม่ได้ อาจไม่ใช่ไฟล์สำรองของแอพหรือไฟล์เสียหาย ข้อมูลเดิมยังไม่ถูกเปลี่ยน";
    return;
  } finally {
    event.target.value = ""; // ให้เลือกไฟล์เดิมซ้ำได้
  }

  let current = "ข้อมูลที่เสียหายในเครื่องนี้";
  try {
    const data = loadData();
    current = data.trip ? describeData(data) : null;
  } catch { /* ข้อมูลในเครื่องเสีย ใช้ข้อความเริ่มต้น */ }

  $("restore-detail").textContent = `${describeData(backup)} รวม ${formatBaht(sumBaht(backup.expenses))}`;
  $("restore-warning").textContent = current
    ? `จะแทนที่ข้อมูลเดิมทั้งหมด (${current}) และย้อนกลับไม่ได้` : "";
  confirmWith($("restore-dialog"), () => {
    if (!trySave(() => replaceData(backup))) return;
    goToList();
    showToast("กู้คืนข้อมูลแล้ว");
  });
});

// ---------- วาดหน้าตาม hash ----------

function renderTrip(trip) {
  fillForm(tripForm, trip ?? {});
  $("trip-cancel").hidden = !trip;
  $("trip-intro").hidden = Boolean(trip);
  $("backup-button").hidden = !trip;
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
  freshId = null;
  showView("list-view");
}

function render() {
  $("message").textContent = "";
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close("cancel");

  let data;
  try {
    data = loadData();
  } catch (error) {
    console.error(error);
    showView(null);
    $("backup-button").hidden = true;
    $("message").textContent = "อ่านข้อมูลที่บันทึกไว้ไม่ได้ แอพจึงหยุดไว้เพื่อไม่ให้ข้อมูลเดิมถูกเขียนทับ ถ้ามีไฟล์สำรอง กดกู้คืนได้";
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
