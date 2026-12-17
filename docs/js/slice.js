// แตงกวาฝาน: เมล็ดที่สว่างบอกความมั่นใจของ AI วงแหวนคือสีไฟบนบอร์ด และเอียงตามบอร์ด
const NS = "http://www.w3.org/2000/svg";
const make = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.append(e);
  return e;
};
export class Slice {
  constructor(holder) {
    const svg = make("svg", { viewBox: "-110 -110 220 220", class: "slice", role: "img", "aria-label": "แตงกวาฝานแสดงท่าที่ AI ทาย" });
    this.body = make("g", {}, svg);
    make("circle", { r: 103, fill: "#2c7d43" }, this.body);
    make("circle", { r: 97, fill: "#a9d685" }, this.body);
    this.flesh = make("circle", { r: 91, fill: "#e9f5d6" }, this.body);
    this.ring = make("circle", { r: 91, fill: "none", "stroke-width": 11 }, this.body);
    this.seeds = Array.from({ length: 12 }, (_, i) =>
      make("path", { d: "M0-78C7-69 7-59 0-55C-7-59-7-69 0-78Z", transform: `rotate(${i * 30})` }, this.body));
    this.label = make("text", { "text-anchor": "middle", y: 4, "font-size": 19, "font-weight": 700, fill: "#14281f" }, svg);
    this.sub = make("text", { "text-anchor": "middle", y: 26, "font-size": 13, fill: "#3d5447" }, svg);
    holder.append(svg);
    this.show("", "", 0); this.light(null);
  }
  show(label, sub, confidence) {
    this.label.textContent = label.length > 13 ? label.slice(0, 12) + "…" : label;
    this.sub.textContent = sub;
    const lit = Math.round(confidence * 12);
    this.seeds.forEach((s, i) => { s.setAttribute("fill", i < lit ? "#f0b91f" : "#f7fbea"); s.setAttribute("stroke", i < lit ? "#b98500" : "#b5d096"); });
  }
  light(color) { this.ring.setAttribute("stroke", color ?? "none"); }
  tilt(row) {                       // ax ay เป็น mg
    const c = (v) => Math.max(-1, Math.min(1, v / 1000));
    this.body.setAttribute("transform", `translate(${c(row[1]) * 6} ${c(row[0]) * 6}) rotate(${c(row[1]) * 25})`);
  }
}
