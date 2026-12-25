// อ่านและบันทึกข้อมูลใน localStorage
// ทริป:   { name, startDate, endDate, defaultRate }
// รายการ: { id, date, amount, currency, rate, category, paymentMethod, note, owner }
//          owner: "shared" (หาร 2 คน), "me" หรือ "other" ถ้าไม่มีให้นับเป็น "shared"
import { isValidAmount, isValidRate } from "./calc.js";

export const STORAGE_KEY = "japan-trip-expense";

// ถ้าข้อมูลที่เก็บไว้เสีย จะโยน error แทนการคืนค่าว่าง เพื่อไม่ให้ถูกบันทึกทับโดยไม่รู้ตัว
export function loadData(storage = globalThis.localStorage) {
  const text = storage.getItem(STORAGE_KEY);
  if (text === null) return { trip: null, expenses: [] };

  let data;
  try {
    data = JSON.parse(text);
  } catch (cause) {
    throw new Error("อ่านข้อมูลที่บันทึกไว้ไม่ได้", { cause });
  }
  if (!Array.isArray(data?.expenses)) throw new Error("อ่านข้อมูลที่บันทึกไว้ไม่ได้");
  return data;
}

function saveData(data, storage) {
  storage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// แทนที่ข้อมูลทั้งหมด (ใช้ตอนกู้คืนจากไฟล์สำรองที่ตรวจแล้ว)
export function replaceData({ trip, expenses }, storage = globalThis.localStorage) {
  saveData({ trip, expenses }, storage);
}

// เปลี่ยนเฉพาะข้อมูลทริป ไม่แตะเรตของรายการเดิม
export function saveTrip(trip, storage = globalThis.localStorage) {
  const { name, startDate, endDate, defaultRate } = trip;
  saveData(
    { ...loadData(storage), trip: { name, startDate, endDate, defaultRate } },
    storage,
  );
}

// ตรวจและจัดรูปรายการก่อนบันทึก (THB ไม่ต้องมีเรต)
function buildExpense(id, input, fallbackRate) {
  const { date, amount, currency, category, paymentMethod, note = "", owner = "shared" } = input;
  const rate = currency === "JPY" ? (input.rate ?? fallbackRate) : null;

  if (!isValidAmount(amount, currency)) throw new RangeError("จำนวนเงินไม่ถูกต้อง");
  if (currency === "JPY" && !isValidRate(rate)) throw new RangeError("เรตไม่ถูกต้อง");
  return { id, date, amount, currency, rate, category, paymentMethod, note, owner };
}

function assertExists(expenses, id) {
  if (!expenses.some((expense) => expense.id === id)) throw new Error("ไม่พบรายการนี้");
}

// รายการ JPY เก็บเรตไว้กับตัวเอง: ใช้เรตที่ส่งมา หรือเรตเริ่มต้น ณ ตอนที่เพิ่ม
export function addExpense(input, storage = globalThis.localStorage) {
  const data = loadData(storage);
  // ไม่ใช้ crypto.randomUUID เพราะใช้ไม่ได้เมื่อเปิดผ่าน http บนมือถือ
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const expense = buildExpense(id, input, data.trip?.defaultRate);
  saveData({ ...data, expenses: [...data.expenses, expense] }, storage);
  return expense;
}

// ตอนแก้ไขต้องส่งเรตของรายการมาเอง ไม่ดึงเรตเริ่มต้นมาแทนเงียบๆ
export function updateExpense(id, input, storage = globalThis.localStorage) {
  const data = loadData(storage);
  assertExists(data.expenses, id);
  const expense = buildExpense(id, input);
  saveData({ ...data, expenses: data.expenses.map((item) => (item.id === id ? expense : item)) }, storage);
  return expense;
}

export function deleteExpense(id, storage = globalThis.localStorage) {
  const data = loadData(storage);
  assertExists(data.expenses, id);
  saveData({ ...data, expenses: data.expenses.filter((item) => item.id !== id) }, storage);
}
