// ตรวจค่าจากฟอร์ม (ข้อความล้วน) คืน { errors, value }
// errors มีคีย์ตรงกับชื่อช่อง, value ใช้ได้เมื่อ errors ว่าง
import { isValidAmount, isValidRate } from "./calc.js";

export const CATEGORIES = [
  "ตั๋วเครื่องบิน", "ที่พัก", "วีซ่า/ประกัน", "ซิม/เน็ต", "เดินทางในญี่ปุ่น",
  "อาหาร", "ช้อปปิ้ง", "ตั๋วเข้าชม/กิจกรรม", "อื่นๆ",
];
export const PAYMENT_METHODS = ["เงินสด", "บัตรเครดิต", "บัตร IC (Suica/PASMO)", "อื่นๆ"];

export const OWNERS = { shared: "หาร 2 คน", me: "ของฉัน", other: "ของอีกคน" };

export const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text);

function parseNumber(text) {
  const trimmed = text.trim();
  return /^(\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : NaN;
}

// รับจำนวนเงินที่มีจุลภาคคั่นหลักพัน เช่น 15,000 (แต่ไม่รับ 1,5)
function parseAmount(text) {
  const trimmed = text.trim();
  return parseNumber(
    /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(trimmed) ? trimmed.replaceAll(",", "") : trimmed,
  );
}

function rateError(text, rate) {
  if (!text.trim()) return "กรุณากรอกเรต";
  if (!isValidRate(rate)) return "เรตต้องเป็นตัวเลขมากกว่า 0 เช่น 0.21";
  return null;
}

function amountError(text, amount, currency) {
  if (!text.trim()) return "กรุณากรอกจำนวนเงิน";
  if (!(amount > 0)) return "จำนวนเงินต้องเป็นตัวเลขมากกว่า 0";
  if (isValidAmount(amount, currency)) return null;
  if (amount >= 1e12) return "จำนวนเงินมากเกินไป";
  return currency === "JPY"
    ? "เงินเยนต้องเป็นจำนวนเต็ม"
    : "เงินบาทมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง";
}

// ตัดช่องที่ไม่มีข้อผิดพลาดออก
const onlyErrors = (errors) =>
  Object.fromEntries(Object.entries(errors).filter(([, message]) => message));

export function validateTrip(form) {
  const name = form.name.trim();
  const { startDate, endDate } = form;
  const defaultRate = parseNumber(form.defaultRate);

  let endError = null;
  if (!isDate(endDate)) endError = "กรุณาเลือกวันกลับ";
  else if (isDate(startDate) && endDate < startDate) endError = "วันกลับต้องไม่มาก่อนวันไป";

  return {
    errors: onlyErrors({
      name: name ? null : "กรุณากรอกชื่อทริป",
      startDate: isDate(startDate) ? null : "กรุณาเลือกวันไป",
      endDate: endError,
      defaultRate: rateError(form.defaultRate, defaultRate),
    }),
    value: { name, startDate, endDate, defaultRate },
  };
}

export function validateExpense(form) {
  const { date, currency, category, paymentMethod, owner } = form;
  const amount = parseAmount(form.amount);
  const isYen = currency === "JPY";
  const rate = isYen ? parseNumber(form.rate) : null;

  return {
    errors: onlyErrors({
      date: isDate(date) ? null : "กรุณาเลือกวันที่จ่าย",
      amount: amountError(form.amount, amount, currency),
      rate: isYen ? rateError(form.rate, rate) : null,
      category: CATEGORIES.includes(category) ? null : "กรุณาเลือกหมวด",
      paymentMethod: PAYMENT_METHODS.includes(paymentMethod) ? null : "กรุณาเลือกวิธีจ่าย",
      owner: Object.hasOwn(OWNERS, owner ?? "") ? null : "กรุณาเลือกว่าเป็นของใคร",
    }),
    value: {
      date, amount, currency, rate, category, paymentMethod, owner, note: form.note.trim(),
    },
  };
}
