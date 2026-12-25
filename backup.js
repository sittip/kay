// แปลงข้อมูลทั้งหมดเป็นข้อความในไฟล์สำรอง และตรวจไฟล์ก่อนกู้คืน
import { isValidAmount, isValidRate, toBaht } from "./calc.js";
import { CATEGORIES, OWNERS, PAYMENT_METHODS, isDate } from "./validate.js";

const APP = "japan-trip-expense";
const VERSION = 1;

export function createBackup({ trip, expenses }) {
  return JSON.stringify({ app: APP, version: VERSION, trip, expenses }, null, 2);
}

function check(condition) {
  if (!condition) throw new Error("ไฟล์สำรองไม่ถูกต้อง");
}

function readTrip({ name, startDate, endDate, defaultRate }) {
  check(typeof name === "string" && name.trim());
  check(isDate(startDate) && isDate(endDate) && startDate <= endDate);
  check(isValidRate(defaultRate));
  return { name, startDate, endDate, defaultRate };
}

function readExpense(item) {
  const { id, date, amount, currency, category, paymentMethod, note = "", owner = "shared" } = item;
  const rate = currency === "JPY" ? item.rate : null;
  check(typeof id === "string" && id && typeof note === "string");
  check(isDate(date) && isValidAmount(amount, currency));
  check(currency !== "JPY" || isValidRate(rate));
  check(CATEGORIES.includes(category) && PAYMENT_METHODS.includes(paymentMethod));
  check(Object.hasOwn(OWNERS, owner));
  const expense = { id, date, amount, currency, rate, category, paymentMethod, note, owner };
  check(Number.isFinite(toBaht(expense)));
  return expense;
}

// คืน { trip, expenses } หรือโยน error ถ้ามีจุดใดผิดแม้แต่รายการเดียว
export function parseBackup(text) {
  const data = JSON.parse(text);
  check(data?.app === APP && data.version === VERSION && data.trip && Array.isArray(data.expenses));
  const trip = readTrip(data.trip);
  const expenses = data.expenses.map(readExpense);
  check(new Set(expenses.map(({ id }) => id)).size === expenses.length);
  return { trip, expenses };
}
