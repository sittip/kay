import test from "node:test";
import assert from "node:assert/strict";
import { validateExpense, validateTrip } from "../validate.js";

const trip = { name: " โตเกียว ", startDate: "2027-04-01", endDate: "2027-04-07", defaultRate: "0.21" };
const expense = {
  date: "2027-04-02", amount: "1,000", currency: "JPY", rate: "0.21",
  category: "อาหาร", paymentMethod: "เงินสด", owner: "shared", note: " ราเม็ง ",
};
const amountOf = (amount, currency) => validateExpense({ ...expense, amount, currency });

test("ทริปที่ถูกต้อง", () => {
  assert.deepEqual(validateTrip(trip), {
    errors: {}, value: { ...trip, name: "โตเกียว", defaultRate: 0.21 },
  });
});

test("วันกลับก่อนวันไปไม่ได้ แต่วันเดียวกันได้", () => {
  assert.deepEqual(validateTrip({ ...trip, endDate: "2027-03-31" }).errors, {
    endDate: "วันกลับต้องไม่มาก่อนวันไป",
  });
  assert.deepEqual(validateTrip({ ...trip, endDate: "2027-04-01" }).errors, {});
});

test("ช่องว่างแจ้งทุกช่องที่บังคับ แต่โน้ตเว้นได้", () => {
  assert.deepEqual(
    Object.keys(validateTrip({ name: " ", startDate: "", endDate: "", defaultRate: "" }).errors),
    ["name", "startDate", "endDate", "defaultRate"],
  );
  const empty = {
    date: "", amount: "", currency: "JPY", rate: "", category: "", paymentMethod: "", note: "",
  };
  assert.deepEqual(Object.keys(validateExpense(empty).errors), [
    "date", "amount", "rate", "category", "paymentMethod", "owner",
  ]);
});

test("รายการที่ถูกต้อง", () => {
  assert.deepEqual(validateExpense(expense), {
    errors: {}, value: { ...expense, amount: 1000, rate: 0.21, note: "ราเม็ง" },
  });
  const baht = validateExpense({ ...expense, amount: "1,234.50", currency: "THB", rate: "" });
  assert.deepEqual(baht.errors, {});
  assert.equal(baht.value.amount, 1234.5);
  assert.equal(baht.value.rate, null);
});

test("จำนวนเงินและเรตที่ผิด", () => {
  for (const bad of ["0", "-5", "abc", "1e3", "1,5", "1.2.3"]) {
    assert.equal(amountOf(bad, "THB").errors.amount, "จำนวนเงินต้องเป็นตัวเลขมากกว่า 0", bad);
    assert.ok(validateExpense({ ...expense, rate: bad }).errors.rate, bad);
    assert.ok(validateTrip({ ...trip, defaultRate: bad }).errors.defaultRate, bad);
  }
  assert.equal(amountOf("10.5", "JPY").errors.amount, "เงินเยนต้องเป็นจำนวนเต็ม");
  assert.equal(amountOf("10.555", "THB").errors.amount, "เงินบาทมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง");
  assert.equal(amountOf("9".repeat(20), "JPY").errors.amount, "จำนวนเงินมากเกินไป");
});
