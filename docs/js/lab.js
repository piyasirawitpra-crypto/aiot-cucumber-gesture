// หน้าห้องทดลอง: เชื่อมบอร์ด -> เก็บข้อมูล -> สอน AI -> ใช้งาน
import { WINDOW, HOP, RATE, features, split, train, evaluate, predict, Decider } from "./ai.js";
import { UsbBoard, WifiBoard, SimBoard, SIM_MOTIONS } from "./board.js";
import { Slice } from "./slice.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ROUND_SECONDS = 8, MAX_GESTURES = 5;
// สีบนจอ และสีที่ส่งไปไฟ RGB (ไฟบนบอร์ดสว่างมาก จึงส่งค่าน้อย)
const COLORS = [
  { name: "ดับ", css: "#8a9a8f", led: [0, 0, 0] }, { name: "แดง", css: "#e5484d", led: [70, 0, 0] },
  { name: "น้ำเงิน", css: "#3b7de0", led: [0, 0, 80] }, { name: "เหลือง", css: "#d9a400", led: [60, 35, 0] },
  { name: "ม่วง", css: "#9b51c9", led: [45, 0, 60] },
];

const slice = new Slice($("#slice"));
const decider = new Decider(3);
let board = null, gestures = [], model = null, recording = null, training = false, lastStatus = null;
let recent = [];            // 1 วินาทีล่าสุดสำหรับ AI
let history = [];           // 5 วินาทีล่าสุดสำหรับวาดกราฟ

// ---------- เก็บงานไว้ในเบราว์เซอร์ แยกข้อมูลจำลองออกจากข้อมูลจริง ----------
const storeKey = () => `cucumber-gesture-v1-${board?.kind === "sim" ? "sim" : "real"}`;
const fresh = () => SIM_MOTIONS.slice(0, 3).map((name) => ({ name, rounds: [] }));
function save() { try { localStorage.setItem(storeKey(), JSON.stringify({ gestures, model })); } catch { /* เต็มหรือปิดไว้ */ } }
function load() {
  gestures = fresh(); model = null;
  try {
    const d = JSON.parse(localStorage.getItem(storeKey()));
    if (Array.isArray(d?.gestures) && d.gestures.length) { gestures = d.gestures; model = d.model ?? null; }
  } catch { /* ไม่มีของเดิม */ }
}
function dataChanged() { model = null; $("#result").hidden = true; decider.reset(); save(); render(); }

// ---------- 1) เชื่อมบอร์ด ----------
async function connect(next) {
  board?.close(); board = null; message("");
  const b = next;
  b.addEventListener("samples", (e) => { if (board === b) onSamples(e.detail); });
  b.addEventListener("status", (e) => { if (board === b) onStatus(e.detail); });
  b.addEventListener("closed", () => { if (board === b) { board = null; recording = null; $("#rec").hidden = true; render(); message("หลุดจากบอร์ดแล้ว กดเชื่อมใหม่ได้เลย"); } });
  b.addEventListener("motion", () => { if (board === b) renderSim(); });
  lastStatus = null; recent = []; history = [];
  board = b;                // ต้องตั้งก่อน เพราะสถานะแรกอาจมาทันที
  try { await b.connect(); }
  catch (err) {
    board = null; render();
    if (err.name === "NotFoundError") message("ยังไม่ได้เลือกพอร์ต ถ้าในรายการว่าง ให้ดูหัวข้อ “ไม่เห็นพอร์ต” ในหน้าเตรียมบอร์ด");
    else if (b.kind === "usb") message("เปิดพอร์ตไม่ได้ ปิด Serial Monitor ของ Arduino IDE หรือแท็บอื่นที่ใช้บอร์ดอยู่ แล้วลองใหม่");
    else message("ต่อ broker ไม่ได้ เน็ตวงนี้อาจปิดพอร์ต 8084 ลองใช้เน็ตมือถือ หรือเชื่อมทาง USB แทน");
    return;
  }
  load(); decider.reset(); render();
  setTimeout(() => {
    if (board === b && !lastStatus) message(b.kind === "usb"
      ? "เปิดพอร์ตได้ แต่บอร์ดไม่ตอบ: ลงเฟิร์มแวร์แล้วหรือยัง หรือกดปุ่ม EN บนบอร์ดหนึ่งครั้ง"
      : `ไม่มีบอร์ดชื่อ ${b.room} ออนไลน์อยู่: ตรวจรหัสห้อง และดูว่าบอร์ดต่อ Wi-Fi แล้ว`);
  }, 6000);
}
function message(text) { $("#message").textContent = text; $("#message").hidden = !text; }

function onStatus(s) {
  lastStatus = s;
  if (!s.mpu) message("บอร์ดตอบแล้ว แต่ไม่พบเซ็นเซอร์ MPU-6050 ใช้รุ่นที่มีตัว S (เช่น Cucumber RS) หรือถอดสายแล้วเสียบใหม่");
  else if ($("#message").textContent.includes("บอร์ด")) message("");
  renderStatus();
}
function renderStatus() {
  const on = !!board, sim = board?.kind === "sim";
  $("#dot").className = "dot" + (sim ? " sim" : on && lastStatus ? " on" : "");
  $("#status").textContent = !on ? "ยังไม่ได้เชื่อมบอร์ด" : sim ? "บอร์ดจำลอง (ไม่ใช่ข้อมูลจริง)"
    : !lastStatus ? "กำลังรอบอร์ดตอบ…" : `${board.kind === "usb" ? "USB" : "Wi-Fi"} · ${lastStatus.room}` + (board.lost ? ` · หาย ${board.lost} ชุด` : "");
  $("#wifi").hidden = board?.kind !== "usb" || !lastStatus;
  if (lastStatus && board?.kind === "usb") {
    $("#wifi-state").textContent = lastStatus.mqtt ? `ต่อ ${lastStatus.ssid} แล้ว (${lastStatus.rssi} dBm) ใช้งานแบบไร้สายได้`
      : lastStatus.wifi ? "ต่อ Wi-Fi ได้แล้ว กำลังต่อ broker…" : lastStatus.ssid ? `กำลังต่อ ${lastStatus.ssid}… ถ้านานเกิน 20 วินาที ให้ตรวจรหัส และใช้คลื่น 2.4 GHz` : "ยังไม่ได้ตั้ง Wi-Fi";
    const link = `${location.origin}${location.pathname}#room=${lastStatus.room}`;
    $("#phone").hidden = !lastStatus.mqtt;
    $("#phone-link").href = link; $("#phone-link").textContent = link;
  }
}

// ---------- ข้อมูลเข้ามาทุก 0.2 วินาที ----------
function onSamples({ rows }) {
  history.push(...rows); history = history.slice(-5 * RATE);
  recent.push(...rows); recent = recent.slice(-WINDOW);
  slice.tilt(rows.at(-1));
  drawLive();
  if (recording) { recording.samples.push(...rows); recordProgress(); }
  else if (model && !training && recent.length === WINDOW) infer();
  else if (!model) { slice.show("", "ยังไม่ได้สอน", 0); slice.light(null); }
}

const LINES = ["#ff8a80", "#9be88f", "#7fc4ff"];
function drawLines(canvas, first, limit) {
  const r = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, c = canvas.getContext("2d");
  if (canvas.width !== Math.round(w * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
  c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, w, h);
  c.strokeStyle = "#2b5a48"; c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
  for (let a = 0; a < 3; a++) {
    c.strokeStyle = LINES[a]; c.lineWidth = 1.5; c.beginPath();
    history.forEach((row, i) => {
      const x = (i / (5 * RATE - 1)) * w, y = h / 2 - Math.max(-1, Math.min(1, row[first + a] / limit)) * (h / 2 - 3);
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    });
    c.stroke();
  }
}
function drawLive() { drawLines($("#acc"), 0, 2500); drawLines($("#gyro"), 3, 400); }

// ---------- 2) เก็บข้อมูล ----------
async function record(i) {
  if (board.kind === "sim") board.setMotion(i);
  const job = { i, samples: [] }, b = board;
  for (let s = 3; s > 0; s--) {
    recording = { ...job, samples: [] };             // ช่วงนับถอยหลัง ไม่เก็บของจริง
    $("#rec").hidden = false; $("#rec-text").textContent = `เตรียมทำท่า “${gestures[i].name}” ใน ${s}…`;
    render();
    await wait(1000);
    if (board !== b) { $("#rec").hidden = true; return; }
  }
  const lostBefore = b.lost;
  recording = job;
  job.done = () => {
    recording = null; $("#rec").hidden = true;
    gestures[i].rounds.push(job.samples.slice(0, ROUND_SECONDS * RATE));
    if (b.lost - lostBefore > 2) message("รอบที่เพิ่งเก็บ สัญญาณหายไปบางช่วง แนะนำให้ลบรอบนั้นแล้วเก็บใหม่");
    if (b.kind === "sim") b.setMotion(0);
    dataChanged();
  };
}
function recordProgress() {
  if (!recording.done) return;
  const p = recording.samples.length / (ROUND_SECONDS * RATE);
  $("#rec-text").textContent = `กำลังเก็บ “${gestures[recording.i].name}” ทำท่าต่อเนื่องไปเรื่อย ๆ`;
  $("#rec-bar").style.width = `${Math.min(100, p * 100)}%`;
  if (p >= 1) { $("#rec-bar").style.width = 0; recording.done(); }
}

// ---------- 3) สอน AI ----------
async function teach() {
  training = true; render();
  const classes = gestures.map((g) => g.rounds);
  const { train: tr, test: te } = split(classes);
  const losses = [];
  let state;
  $("#result").hidden = false; $("#outcome").hidden = true;
  for (state of train(tr.X, tr.y, classes.length)) {
    losses.push(state.loss);
    { drawLoss(losses, state); await new Promise(requestAnimationFrame); }
  }
  model = state.model; model.result = evaluate(model, te.X, te.y, classes.length); model.losses = losses; model.seen = tr.X.length;
  training = false; decider.reset(); save(); render();
}
function drawLoss(losses, { epoch, epochs }) {
  const cv = $("#loss"), r = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight, c = cv.getContext("2d");
  cv.width = w * r; cv.height = h * r; c.scale(r, r);
  const top = Math.max(...losses, 0.1);
  c.strokeStyle = "#3c9a52"; c.lineWidth = 2.5; c.beginPath();
  losses.forEach((v, i) => { const x = 8 + (i / (epochs - 1)) * (w - 16), y = 8 + (1 - v / top) * (h - 16); i ? c.lineTo(x, y) : c.moveTo(x, y); });
  c.stroke();
  $("#epoch").textContent = `ฝึกรอบที่ ${epoch}/${epochs} · ความผิดพลาด (loss) ${losses.at(-1).toFixed(3)}`;
}
function renderResult() {
  $("#result").hidden = !model && !training;
  if (!model) return;
  drawLoss(model.losses, { epoch: model.losses.length, epochs: model.losses.length });
  const { table, right, total, accuracy } = model.result;
  $("#outcome").hidden = false;
  $("#score").textContent = `ทายข้อสอบถูก ${right} จาก ${total} ข้อ (${(accuracy * 100).toFixed(0)}%)`;
  $("#score-note").textContent = `สอนด้วย ${model.seen} ตัวอย่าง แล้วสอบด้วยรอบสุดท้ายของทุกท่า ซึ่ง AI ไม่เคยเห็น` + (board?.kind === "sim" ? " ผลนี้มาจากข้อมูลจำลอง ใช้แทนผลบนบอร์ดจริงไม่ได้" : "");
  const t = $("#matrix"); t.replaceChildren();
  t.append(el("tr", {}, el("th", { textContent: "ท่าจริง \\ AI ทาย" }), ...gestures.map((g) => el("th", { textContent: g.name }))));
  table.forEach((row, i) => t.append(el("tr", {}, el("th", { textContent: gestures[i].name }),
    ...row.map((v, j) => el("td", { textContent: v, className: i === j ? "ok" : v ? "bad" : "" })))));
}

// ---------- 4) ใช้งาน ----------
function infer() {
  const p = predict(model, features(recent));
  const d = decider.update(p, Number($("#threshold").value) / 100);
  p.forEach((v, i) => {
    const row = $("#bars").children[i];
    if (row) { row.querySelector("i").style.width = `${v * 100}%`; row.querySelector(".num").textContent = `${Math.round(v * 100)}%`; }
  });
  slice.show(d.sure ? gestures[d.best].name : "ไม่แน่ใจ", `มั่นใจ ${Math.round(d.confidence * 100)}%`, d.confidence);
  if (d.changed) {
    const [r, g, b] = COLORS[d.current].led;
    board.send({ cmd: "led", r, g, b });
    const li = el("li", {}, el("i"), `${new Date().toLocaleTimeString("th-TH")}  ${gestures[d.current].name} → ไฟ${COLORS[d.current].name}`);
    li.style.setProperty("--c", COLORS[d.current].css);
    $("#log").prepend(li);
    while ($("#log").children.length > 30) $("#log").lastChild.remove();
  }
  slice.light(d.current > 0 ? COLORS[d.current].css : null);
}

// ---------- วาดหน้าจอ ----------
function render() {
  const busy = !!recording || training, ready = !!board;
  renderStatus(); renderSim();
  const list = $("#gestures"); list.replaceChildren();
  gestures.forEach((g, i) => {
    const name = el("input", { value: g.name, maxLength: 24, ariaLabel: `ชื่อท่าที่ ${i + 1}`, disabled: busy });
    name.onchange = () => { g.name = name.value.trim() || `ท่าที่ ${i + 1}`; save(); render(); };
    const go = el("button", { textContent: `เก็บ ${ROUND_SECONDS} วินาที`, disabled: !ready || busy, onclick: () => record(i) });
    const card = el("div", { className: "gesture" }, el("div", { className: "row" }, name, el("span", { textContent: `ไฟ${COLORS[i].name}` }), go));
    card.style.setProperty("--c", COLORS[i].css);
    const rounds = el("div", { className: "rounds" });
    g.rounds.forEach((_, r) => rounds.append(el("button", {
      textContent: `รอบ ${r + 1}${g.rounds.length > 1 && r === g.rounds.length - 1 ? " (ข้อสอบ)" : ""} ✕`, ariaLabel: `ลบรอบ ${r + 1} ของ ${g.name}`, disabled: busy,
      onclick: () => { g.rounds.splice(r, 1); dataChanged(); },
    })));
    if (g.rounds.length < 2) rounds.append(`ต้องเก็บอีก ${2 - g.rounds.length} รอบ`);
    if (i > 1 && i === gestures.length - 1) rounds.append(el("button", { textContent: "ลบท่านี้", disabled: busy, onclick: () => { gestures.pop(); dataChanged(); } }));
    card.append(rounds); list.append(card);
  });
  $("#add").disabled = busy || !ready || gestures.length >= MAX_GESTURES;
  $("#csv").disabled = $("#clear").disabled = busy || !gestures.some((g) => g.rounds.length);
  const enough = gestures.length > 1 && gestures.every((g) => g.rounds.length >= 2);
  $("#teach").disabled = busy || !ready || !enough;
  $("#teach-hint").textContent = enough ? "" : "เก็บให้ครบทุกท่า ท่าละอย่างน้อย 2 รอบก่อน (รอบสุดท้ายใช้เป็นข้อสอบ)";
  renderResult();
  $("#use").hidden = !model || !ready; $("#use-wait").hidden = !!model && ready;
  const bars = $("#bars"); bars.replaceChildren();
  gestures.forEach((g, i) => {
    const row = el("div", { className: "bar" }, el("span", { className: "name", textContent: g.name }), el("span", { className: "track" }, el("i")), el("span", { className: "num", textContent: "–" }));
    row.style.setProperty("--c", COLORS[i].css); bars.append(row);
  });
  if (!ready) { slice.show("", "รอบอร์ด", 0); slice.light(null); }
}
function renderSim() {
  const sim = board?.kind === "sim"; $("#simbar").hidden = !sim; if (!sim) return;
  $("#simbtns").replaceChildren(...SIM_MOTIONS.map((m, i) => el("button", {
    className: "small" + (board.motion === i ? " btn seed" : ""), textContent: m, ariaPressed: board.motion === i, disabled: !!recording, onclick: () => board.setMotion(i) })));
}

// ---------- ปุ่ม ----------
$("#usb").onclick = () => connect(new UsbBoard());
$("#sim").onclick = () => connect(new SimBoard());
$("#wifi-join").onsubmit = (e) => { e.preventDefault(); connect(new WifiBoard($("#room").value.trim().toLowerCase())); };
$("#wifi-form").onsubmit = (e) => {
  e.preventDefault();
  board.send({ cmd: "wifi", ssid: $("#ssid").value, pass: $("#pass").value });   // ไปทางสาย USB เท่านั้น ไม่ผ่านเน็ต
  $("#pass").value = "";
  for (const s of [4, 8, 12, 20]) setTimeout(() => board?.kind === "usb" && board.send({ cmd: "watch" }), s * 1000);
};
$("#add").onclick = () => { gestures.push({ name: SIM_MOTIONS[gestures.length], rounds: [] }); dataChanged(); };
$("#clear").onclick = () => { if (confirm("ลบข้อมูลทุกรอบและ AI ที่สอนไว้?")) { gestures = fresh(); dataChanged(); } };
$("#csv").onclick = () => {
  const lines = ["gesture,round,time_s,ax_mg,ay_mg,az_mg,gx_dps,gy_dps,gz_dps"];
  gestures.forEach((g) => g.rounds.forEach((s, r) => s.forEach((row, i) => lines.push([`"${g.name.replaceAll('"', '""')}"`, r + 1, (i / RATE).toFixed(2), ...row].join(",")))));
  const a = el("a", { href: URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv" })), download: board?.kind === "sim" ? "gesture-SIMULATED.csv" : "gesture.csv" });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("#teach").onclick = teach;
$("#threshold").oninput = () => { $("#threshold-value").textContent = `${$("#threshold").value}%`; };
if (!UsbBoard.supported()) { $("#usb").disabled = true; $("#usb-note").textContent = "เบราว์เซอร์นี้ไม่รองรับ USB ใช้ Chrome หรือ Edge บนคอมพิวเตอร์ หรือเชื่อมทาง Wi-Fi"; }
const room = new URLSearchParams(location.hash.slice(1)).get("room");
if (room && /^[a-z0-9-]{4,20}$/.test(room)) $("#room").value = room;
gestures = fresh(); render(); drawLive();
