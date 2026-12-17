// รัน:  node --test tests/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { features, windows, split, train, predict, evaluate, Decider, WINDOW } from "../docs/js/ai.js";
import { parseLine, simulator } from "../docs/js/board.js";

const round = (motion, seed, n = 400) => {
  const sim = simulator(seed); sim.set(motion);
  return Array.from({ length: n }, () => sim.next());
};
const fit = (classes, seed) => {
  const { train: tr, test: te } = split(classes);
  let last; const losses = [];
  for (const s of train(tr.X, tr.y, classes.length, { seed })) { last = s; losses.push(s.loss); }
  return { model: last.model, losses, result: evaluate(last.model, te.X, te.y, classes.length) };
};

test("features: 24 ค่า และคำนวณค่าเฉลี่ย/ช่วงถูก", () => {
  const win = Array.from({ length: WINDOW }, (_, i) => [i % 2 ? 1000 : 0, 0, 1000, 0, 0, 100]);
  const f = features(win);
  assert.equal(f.length, 24);
  assert.deepEqual([f[0], f[1], f[2], f[3]].map((v) => +v.toFixed(3)), [0.5, 0.5, 1, 1]);
  assert.equal(f[8], 1); assert.equal(f[20], 1);
});
test("windows: 8 วินาที = 36 หน้าต่าง", () => assert.equal(windows(round(0, 1)).length, 36));
test("split: รอบสุดท้ายเป็นชุดสอบ ไม่ปนกับชุดสอน", () => {
  const s = split([[round(0, 1), round(0, 2), round(0, 3)], [round(1, 4), round(1, 5)]]);
  assert.equal(s.train.y.length, 36 * 3); assert.equal(s.test.y.length, 36 * 2);
  const seen = new Set(s.train.X.map(String));
  assert.ok(s.test.X.every((x) => !seen.has(String(x))));
});
test("เรียนท่าจำลอง 3 ท่าได้ ทุก seed", () => {
  for (let k = 1; k <= 10; k++) {
    const { result, losses } = fit([0, 1, 2].map((m) => [0, 1].map((r) => round(m, k * 100 + m * 10 + r))), k);
    assert.ok(losses.at(-1) < losses[0]);
    assert.ok(result.accuracy > 0.95, `seed ${k}: ${result.accuracy}`);
  }
});
test("ข้อมูลมั่ว (ป้ายชื่อสุ่ม) ต้องไม่ได้คะแนนสูง", () => {
  // ทั้งสามท่าเป็นสัญญาณชนิดเดียวกัน AI ไม่ควรแยกได้ ถ้าได้คะแนนสูงแปลว่าวิธีวัดผลโกงตัวเอง
  let sum = 0;
  for (let k = 1; k <= 10; k++) sum += fit([0, 1, 2].map((m) => [0, 1].map((r) => round(1, 7000 + k * 100 + m * 10 + r))), k).result.accuracy;
  assert.ok(sum / 10 < 0.6, `ได้ ${sum / 10}`);
});
test("ความมั่นใจรวมกันได้ 1", () => {
  const { model } = fit([[round(0, 1), round(0, 2)], [round(1, 3), round(1, 4)]], 1);
  const p = predict(model, windows(round(1, 9))[0]);
  assert.ok(Math.abs(p[0] + p[1] - 1) < 1e-9);
});
test("Decider: เปลี่ยนเมื่อมั่นใจและซ้ำครบ 3 ครั้งเท่านั้น", () => {
  const d = new Decider(3), A = [0.9, 0.1], B = [0.1, 0.9], unsure = [0.55, 0.45];
  assert.equal(d.update(A, 0.8).changed, false);
  assert.equal(d.update(A, 0.8).changed, false);
  assert.equal(d.update(A, 0.8).changed, true);
  assert.equal(d.update(A, 0.8).changed, false);       // ท่าเดิม ไม่ส่งคำสั่งซ้ำ
  d.update(B, 0.8); d.update(B, 0.8); d.update(unsure, 0.8);
  assert.equal(d.update(B, 0.8).changed, false);       // มีไม่แน่ใจคั่น ต้องนับใหม่
  assert.equal(d.current, 0);
});
test("parseLine: รับเฉพาะข้อความที่ถูกรูปแบบ", () => {
  const d = Array(60).fill(1);
  assert.equal(parseLine(JSON.stringify({ t: "imu", n: 0, d })).rows.length, 10);
  for (const bad of ["", "null", "boot: ESP-ROM", "[]", '{"t":"imu"}', JSON.stringify({ t: "imu", n: 0, d: d.slice(1) }),
    JSON.stringify({ t: "imu", n: 0, d: [...d.slice(1), "x"] }), JSON.stringify({ t: "imu", n: 0, d: [...d.slice(1), 1e9] })])
    assert.equal(parseLine(bad), null, bad);
});
