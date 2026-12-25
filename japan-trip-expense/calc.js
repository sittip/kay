// สูตรคำนวณทั้งหมด (ไม่ยุ่งกับหน้าจอหรือ localStorage)
// วันที่ทุกตัวเป็นข้อความ "YYYY-MM-DD" จึงเทียบกันตรงๆ ได้ ไม่ต้องผ่าน Date/UTC

// แยกเลขทศนิยมเป็นจำนวนเต็ม + จำนวนหลักทศนิยม เพื่อเลี่ยงความคลาดเคลื่อนของ float
function toDecimal(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:e-(\d+))?$/.exec(String(value));
  if (!match) throw new RangeError(`ตัวเลขไม่ถูกต้อง: ${value}`);
  const [, whole, fraction = "", exponent = "0"] = match;
  return {
    digits: BigInt(whole + fraction),
    scale: fraction.length + Number(exponent),
  };
}

export function isValidRate(rate) {
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0;
}

// JPY ต้องเป็นจำนวนเต็ม, THB ทศนิยมไม่เกิน 2 ตำแหน่ง, ทั้งคู่ต้องมากกว่า 0
export function isValidAmount(amount, currency) {
  if (typeof amount !== "number" || !(amount > 0)) return false;
  if (amount * 100 > Number.MAX_SAFE_INTEGER) return false;
  if (currency === "JPY") return Number.isInteger(amount);
  if (currency === "THB") return toDecimal(amount).scale <= 2;
  return false;
}

// ยอดบาทของหนึ่งรายการเป็นสตางค์ (จำนวนเต็ม) ปัดครึ่งขึ้น
function toSatang({ amount, currency, rate }) {
  if (!isValidAmount(amount, currency)) {
    throw new RangeError(`จำนวนเงินไม่ถูกต้อง: ${amount} ${currency}`);
  }
  if (currency === "THB") return Math.round(amount * 100);
  if (!isValidRate(rate)) throw new RangeError(`เรตไม่ถูกต้อง: ${rate}`);

  const { digits, scale } = toDecimal(rate);
  const divisor = 10n ** BigInt(scale);
  const satang = (BigInt(amount) * digits * 100n * 2n + divisor) / (divisor * 2n);
  return Number(satang);
}

export function toBaht(expense) {
  return toSatang(expense) / 100;
}

// รวมเป็นสตางค์ก่อน แล้วค่อยแปลงกลับเป็นบาท
export function sumBaht(expenses) {
  return expenses.reduce((sum, expense) => sum + toSatang(expense), 0) / 100;
}

export function getPeriod(date, trip) {
  if (date < trip.startDate) return "ก่อนเดินทาง";
  if (date > trip.endDate) return "หลังทริป";
  return "ระหว่างทริป";
}

export function sumByPeriod(expenses, trip) {
  const sumOf = (period) =>
    sumBaht(expenses.filter((expense) => getPeriod(expense.date, trip) === period));
  return {
    ก่อนเดินทาง: sumOf("ก่อนเดินทาง"),
    ระหว่างทริป: sumOf("ระหว่างทริป"),
    หลังทริป: sumOf("หลังทริป"),
  };
}

// ยอดของหมวดที่มีรายการ เรียงจากมากไปน้อย: [[หมวด, ยอดบาท], ...]
export function sumByCategory(expenses) {
  const categories = [...new Set(expenses.map((expense) => expense.category))];
  return categories
    .map((category) => [
      category,
      sumBaht(expenses.filter((expense) => expense.category === category)),
    ])
    .sort(([, a], [, b]) => b - a);
}

// จัดกลุ่มตามวัน ใหม่สุดก่อน ในวันเดียวกันรายการที่เพิ่มทีหลังอยู่บน: [[วันที่, รายการ], ...]
export function groupByDate(expenses) {
  const groups = new Map();
  for (const expense of [...expenses].reverse()) {
    groups.set(expense.date, [...(groups.get(expense.date) ?? []), expense]);
  }
  return [...groups].sort(([a], [b]) => (a < b ? 1 : -1));
}

// วันที่ตามเวลาเครื่อง (ไม่ใช้ toISOString เพราะจะแปลงเป็น UTC แล้ววันเลื่อน)
export function toLocalDateString(date = new Date()) {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
