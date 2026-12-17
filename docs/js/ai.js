// ส่วน AI ทั้งหมดอยู่ในไฟล์นี้ ไม่ใช้ไลบรารีภายนอก และไม่ส่งข้อมูลออกจากเบราว์เซอร์
//   ตัวเลขดิบ 1 วินาที -> features() 24 ค่า -> เครือข่ายประสาทเล็ก ๆ -> ความมั่นใจของแต่ละท่า

export const RATE = 50;        // ตัวอย่างต่อวินาที
export const WINDOW = 50;      // AI มองทีละ 1 วินาที
export const HOP = 10;         // เลื่อนทีละ 0.2 วินาที
export const FEATURES = 24;    // 6 แกน x 4 ค่า
const HIDDEN = 12;
const SCALE = [1 / 1000, 1 / 1000, 1 / 1000, 1 / 100, 1 / 100, 1 / 100]; // เป็นหน่วย g และ 100 องศา/วินาที

// สรุป 1 วินาที (50 แถว x 6 แกน) เหลือ 24 ตัวเลข
export function features(win) {
  const out = [];
  for (let axis = 0; axis < 6; axis++) {
    const v = win.map((row) => row[axis] * SCALE[axis]);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const std = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
    const range = Math.max(...v) - Math.min(...v);
    let jump = 0;
    for (let i = 1; i < v.length; i++) jump += Math.abs(v[i] - v[i - 1]);
    out.push(mean, std, range, jump / (v.length - 1)); // เอียงไปทางไหน, แกว่งแค่ไหน, สุดช่วง, เร็วแค่ไหน
  }
  return out;
}

// ตัด 1 รอบที่เก็บมา เป็นหน้าต่างละ 1 วินาทีที่ซ้อนกัน
export function windows(samples) {
  const out = [];
  for (let i = 0; i + WINDOW <= samples.length; i += HOP) out.push(features(samples.slice(i, i + WINDOW)));
  return out;
}

// แบ่งข้อมูลเป็น "รอบ": รอบสุดท้ายของทุกท่าเก็บไว้สอบ AI ไม่เคยเห็น
// ห้ามสุ่มแบ่งทีละหน้าต่าง เพราะหน้าต่างติดกันซ้อนกัน 80% เท่ากับเอาข้อสอบมาสอน
export function split(classes) {
  const train = { X: [], y: [] }, test = { X: [], y: [] };
  classes.forEach((rounds, label) => {
    rounds.forEach((samples, i) => {
      const part = i === rounds.length - 1 ? test : train;
      for (const x of windows(samples)) { part.X.push(x); part.y.push(label); }
    });
  });
  return { train, test };
}

// ตัวสุ่มที่กำหนดค่าเริ่มได้ ผลจึงทำซ้ำได้
export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const matrix = (rows, cols, f) => Array.from({ length: rows }, () => Array.from({ length: cols }, f));

function forward(m, x) {
  const z = x.map((v, i) => (v - m.mean[i]) / m.std[i]);
  const h = m.W1.map((w, j) => Math.max(0, w.reduce((s, wi, i) => s + wi * z[i], m.b1[j])));
  const o = m.W2.map((w, k) => w.reduce((s, wj, j) => s + wj * h[j], m.b2[k]));
  const top = Math.max(...o);
  const e = o.map((v) => Math.exp(v - top));
  const sum = e.reduce((a, b) => a + b, 0);
  return { z, h, p: e.map((v) => v / sum) };
}

// คืนความมั่นใจ (0-1) ของทุกท่า รวมกันได้ 1
export const predict = (model, x) => forward(model, x).p;

// สอนเครือข่าย 24 -> 12 -> จำนวนท่า  เป็น generator เพื่อให้หน้าเว็บวาดกราฟระหว่างสอนได้
export function* train(X, y, classCount, { epochs = 60, rate = 0.05, seed = 1 } = {}) {
  const rnd = random(seed);
  const n = X.length;
  const mean = X[0].map((_, i) => X.reduce((s, x) => s + x[i], 0) / n);
  const std = mean.map((m, i) => Math.max(0.05, Math.sqrt(X.reduce((s, x) => s + (x[i] - m) ** 2, 0) / n)));
  const model = {
    mean, std,
    W1: matrix(HIDDEN, FEATURES, () => (rnd() - 0.5) * 0.4), b1: Array(HIDDEN).fill(0.01),
    W2: matrix(classCount, HIDDEN, () => (rnd() - 0.5) * 0.4), b2: Array(classCount).fill(0),
  };
  const counts = Array(classCount).fill(0);
  y.forEach((c) => counts[c]++);
  const order = X.map((_, i) => i);

  for (let epoch = 1; epoch <= epochs; epoch++) {
    for (let i = n - 1; i > 0; i--) {              // สลับลำดับตัวอย่างทุกรอบ
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let loss = 0;
    for (const i of order) {
      const { z, h, p } = forward(model, X[i]);
      loss -= Math.log(p[y[i]] + 1e-9) / n;
      const step = rate * n / (classCount * counts[y[i]]) * 0.2;  // ท่าที่มีข้อมูลน้อยมีน้ำหนักมากขึ้น
      const errO = p.map((v, k) => v - (k === y[i] ? 1 : 0));     // ทายผิดไปเท่าไร
      const errH = h.map((v, j) => (v > 0 ? errO.reduce((s, e, k) => s + e * model.W2[k][j], 0) : 0));
      errO.forEach((e, k) => {                                     // ปรับน้ำหนักให้ผิดน้อยลง
        for (let j = 0; j < HIDDEN; j++) model.W2[k][j] -= step * (e * h[j] + 0.001 * model.W2[k][j]);
        model.b2[k] -= step * e;
      });
      errH.forEach((e, j) => {
        if (e === 0) return;
        for (let f = 0; f < FEATURES; f++) model.W1[j][f] -= step * (e * z[f] + 0.001 * model.W1[j][f]);
        model.b1[j] -= step * e;
      });
    }
    yield { epoch, epochs, loss, model };
  }
}

// ตารางแถว = ท่าจริง, คอลัมน์ = AI ทาย
export function evaluate(model, X, y, classCount) {
  const table = matrix(classCount, classCount, () => 0);
  X.forEach((x, i) => {
    const p = predict(model, x);
    table[y[i]][p.indexOf(Math.max(...p))]++;
  });
  const right = table.reduce((s, row, k) => s + row[k], 0);
  return { table, right, total: X.length, accuracy: X.length ? right / X.length : 0 };
}

// กฎตัดสินใจ: AI แค่ "ทาย" ส่วนจะเปลี่ยนสีไฟหรือไม่ กฎนี้เป็นคนบอก
//   ต้องมั่นใจถึงเกณฑ์ และทายท่าเดิมติดกันครบ need ครั้ง
export class Decider {
  constructor(need = 3) { this.need = need; this.reset(); }
  reset() { this.candidate = -1; this.count = 0; this.current = -1; }
  update(p, threshold) {
    const best = p.indexOf(Math.max(...p));
    const sure = p[best] >= threshold;
    if (!sure) { this.candidate = -1; this.count = 0; }
    else if (best === this.candidate) this.count++;
    else { this.candidate = best; this.count = 1; }
    const changed = sure && this.count >= this.need && best !== this.current;
    if (changed) this.current = best;
    return { best, confidence: p[best], sure, changed, current: this.current };
  }
}
