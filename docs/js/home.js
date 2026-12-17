import { SimBoard, SIM_MOTIONS } from "./board.js";
import { Slice } from "./slice.js";
const holder = document.querySelector("#hero-slice");
const slice = new Slice(holder);
const colors = [null, "#e5484d", "#3b7de0"];
const lights = ["ไฟดับ", "ไฟแดง", "ไฟน้ำเงิน"];
const names = SIM_MOTIONS.slice(0, 3);
let k = 1;
const pose = () => { slice.show(names[k], lights[k], 1); slice.light(colors[k]); };
pose();
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const board = new SimBoard();
  let rows = [];
  board.addEventListener("samples", (e) => { rows = e.detail.rows; });
  board.connect(); board.setMotion(k);
  setInterval(() => { const r = rows.shift(); if (r) slice.tilt(r); }, 40);
  setInterval(() => { k = (k + 1) % 3; board.setMotion(k); pose(); }, 4000);
}
