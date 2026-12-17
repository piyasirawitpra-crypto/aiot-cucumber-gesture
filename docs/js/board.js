// วิธีคุยกับบอร์ด 3 แบบ ใช้หน้าตาเดียวกันหมด: USB, Wi-Fi (MQTT) และบอร์ดจำลอง
//   event "samples" = ข้อมูลใหม่ 10 แถว, "status" = สถานะบอร์ด, "closed" = หลุด
//   send({cmd:...}) = ส่งคำสั่งไปบอร์ด
import { MQTT_URL, TOPIC_BASE } from "./config.js";
import { random } from "./ai.js";

const PER_PACKET = 10;

// ตรวจข้อความจากบอร์ดก่อนใช้เสมอ (broker สาธารณะ ใครส่งอะไรเข้ามาก็ได้)
export function parseLine(text) {
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (m === null || typeof m !== "object") return null;
  if (m.t === "imu") {
    const ok = Array.isArray(m.d) && m.d.length === PER_PACKET * 6 && Number.isInteger(m.n) &&
      m.d.every((v) => Number.isFinite(v) && Math.abs(v) <= 32768);
    if (!ok) return null;
    const rows = [];
    for (let i = 0; i < PER_PACKET; i++) rows.push(m.d.slice(i * 6, i * 6 + 6));
    return { type: "samples", n: m.n, rows };
  }
  if (m.t === "status" && typeof m.room === "string") {
    return { type: "status", room: m.room, mpu: !!m.mpu, wifi: !!m.wifi, mqtt: !!m.mqtt,
             rssi: Number(m.rssi) || 0, ssid: typeof m.ssid === "string" ? m.ssid : "" };
  }
  return null;
}

class Board extends EventTarget {
  lost = 0;                 // จำนวนชุดข้อมูลที่หายระหว่างทาง
  #last = null;
  receive(text) {
    const m = parseLine(text);
    if (!m) return;
    if (m.type === "samples") {
      const gap = this.#last === null ? 0 : m.n - this.#last - 1;
      if (gap > 0 && gap < 1000) this.lost += gap;
      this.#last = m.n;
    }
    this.emit(m.type, m);
  }
  emit(name, detail = {}) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  keepWatching() {          // บอกบอร์ดทุก 10 วินาทีว่ายังดูอยู่ ไม่งั้นบอร์ดจะหยุดส่ง
    this.send({ cmd: "watch" });
    this.timer = setInterval(() => this.send({ cmd: "watch" }), 10000);
  }
}

export class UsbBoard extends Board {
  kind = "usb";
  static supported() { return "serial" in navigator; }
  #port; #writer; #reader;
  async connect() {
    this.#port = await navigator.serial.requestPort();
    await this.#port.open({ baudRate: 115200, bufferSize: 16384 });
    await this.#port.setSignals({ dataTerminalReady: true, requestToSend: true });
    this.#writer = this.#port.writable.getWriter();
    this.#read();
    this.keepWatching();
  }
  async #read() {
    const decoder = new TextDecoder();
    let buffer = "";
    this.#reader = this.#port.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop().slice(-4000);
        for (const line of lines) this.receive(line);
      }
    } catch { /* สายหลุด */ }
    clearInterval(this.timer);
    try { this.#reader.releaseLock(); this.#writer.releaseLock(); await this.#port.close(); } catch { /* ปิดไปแล้ว */ }
    this.emit("closed");
  }
  send(cmd) { this.#writer.write(new TextEncoder().encode(JSON.stringify(cmd) + "\n")).catch(() => {}); }
  close() { clearInterval(this.timer); this.#reader?.cancel().catch(() => {}); }
}

export class WifiBoard extends Board {
  kind = "wifi";
  #client;
  constructor(room, url = MQTT_URL) { super(); this.room = room; this.url = url; }
  async connect() {
    const { default: mqtt } = await import("../vendor/mqtt.esm.js");
    const base = `${TOPIC_BASE}/${this.room}`;
    this.#client = mqtt.connect(this.url, { connectTimeout: 8000, reconnectPeriod: 3000 });
    this.#client.on("message", (_, payload) => this.receive(new TextDecoder().decode(payload)));
    await new Promise((resolve, reject) => {
      const fail = setTimeout(() => { this.#client.end(true); reject(new Error("broker")); }, 10000);
      this.#client.once("connect", () => { clearTimeout(fail); resolve(); });
    });
    await this.#client.subscribeAsync([`${base}/imu`, `${base}/status`]);
    this.keepWatching();
  }
  send(cmd) { this.#client.publish(`${TOPIC_BASE}/${this.room}/cmd`, JSON.stringify(cmd)); }
  close() { clearInterval(this.timer); this.#client?.end(true); this.emit("closed"); }
}

// ---------- บอร์ดจำลอง: สร้างสัญญาณด้วยสูตร ไม่ใช่ข้อมูลจากเซ็นเซอร์จริง ----------
export const SIM_MOTIONS = ["วางนิ่ง", "เขย่า", "บิดข้อมือ", "เคาะโต๊ะ", "แกว่งเป็นวง"];

export function simulator(seed) {
  const rnd = random(seed);
  const noise = (a) => (rnd() + rnd() + rnd() - 1.5) * a;
  let motion = 0, t = 0, f = 1, amp = 1, tilt = [0, 0];
  return {
    set(m) {                // ทุกครั้งที่เริ่มท่าใหม่ ความเร็ว ความแรง และมุมถือจะต่างไปเล็กน้อย เหมือนคนจริง
      motion = m; t = 0;
      f = 0.85 + rnd() * 0.3; amp = 0.8 + rnd() * 0.4;
      tilt = [(rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.3];
    },
    next() {
      t += 1 / 50;
      const s = (hz, phase = 0) => Math.sin(2 * Math.PI * hz * f * t + phase);
      let a = [tilt[0], tilt[1], 1], g = [0, 0, 0];
      if (motion === 1) { a[0] += 1.4 * amp * s(4); a[1] += 0.3 * amp * s(4, 1); g[2] = 60 * amp * s(4, 0.5); }
      if (motion === 2) {
        const roll = 1.1 * amp * s(1.3);
        a = [tilt[0], Math.sin(roll), Math.cos(roll)]; g[0] = 260 * amp * s(1.3, Math.PI / 2);
      }
      if (motion === 3 && (t * 2.2 * f) % 1 < 0.08) a[2] += 1.2 * amp;
      if (motion === 4) { a[0] += 0.6 * amp * s(1); a[1] += 0.6 * amp * s(1, Math.PI / 2); g[2] = 90 * amp; }
      return [...a.map((v) => Math.round(v * 1000 + noise(25))), ...g.map((v) => Math.round(v + noise(4)))];
    },
  };
}

export class SimBoard extends Board {
  kind = "sim";
  room = "จำลอง";
  #sim = simulator(Math.floor(Math.random() * 1e9));
  async connect() {
    this.setMotion(0);
    this.emit("status", { room: this.room, mpu: true, wifi: false, mqtt: false, rssi: 0, ssid: "" });
    let n = 0;
    this.timer = setInterval(() => {
      const d = Array.from({ length: PER_PACKET }, () => this.#sim.next()).flat();
      this.receive(JSON.stringify({ t: "imu", n: n++, d }));   // ผ่านทางเดียวกับบอร์ดจริง
    }, 200);
  }
  setMotion(m) { this.motion = m; this.#sim.set(m); this.emit("motion", { motion: m }); }
  send() {}
  close() { clearInterval(this.timer); this.emit("closed"); }
}
