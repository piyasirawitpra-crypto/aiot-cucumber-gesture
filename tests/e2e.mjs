// ทดสอบหน้าเว็บทั้งเส้นทางในเบราว์เซอร์จริง กับบอร์ดปลอมที่พูดข้อความแบบเดียวกับเฟิร์มแวร์
//   npm install --no-save playwright-core aedes@0.51 ws mqtt@5
//   CHROME=/path/to/chrome node tests/e2e.mjs
import { createServer } from "node:http";
import { createServer as tcp } from "node:net";
import { readFile, mkdir } from "node:fs/promises";
import { extname } from "node:path";
import assert from "node:assert/strict";
import aedes from "aedes"; import { WebSocketServer, createWebSocketStream } from "ws"; import mqtt from "mqtt";
import { chromium } from "playwright-core";
import { simulator } from "../docs/js/board.js";

const shots = process.env.SHOTS; if (shots) await mkdir(shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".json": "application/json" };
const web = createServer(async (q, r) => {
  try { const f = decodeURI(q.url.split(/[?#]/)[0]); const b = await readFile("docs" + (f === "/" ? "/index.html" : f)); r.setHeader("content-type", types[extname(f)] ?? "text/html"); r.end(b); }
  catch { r.statusCode = 404; r.end(); }
}).listen(8123);
const broker = aedes(); const t = tcp(broker.handle).listen(1883);
const ws = new WebSocketServer({ port: 8124 }); ws.on("connection", (c, q) => broker.handle(createWebSocketStream(c), q));

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const open = async (path, size = { width: 1280, height: 900 }, init) => {
  const page = await (await browser.newContext({ viewport: size })).newPage();
  page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message)); page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
  page.on("response", (r) => r.status() >= 400 && page.errors.push(r.status() + " " + r.url()));
  await page.route("**/js/config.js", async (r) => r.fulfill({ contentType: "text/javascript", body: (await readFile("docs/js/config.js", "utf8")).replace(/wss:[^"]+/, "ws://127.0.0.1:8124") }));
  if (init) await page.addInitScript(init);
  await page.goto("http://127.0.0.1:8123/" + path); await page.waitForTimeout(300); return page;
};
const shot = (page, name, full = true) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: full });
async function collect(page, pose) {
  for (let round = 0; round < 2; round++) for (let i = 0; i < 3; i++) {
    await pose?.(i);
    await page.locator(".gesture button", { hasText: "เก็บ 8" }).nth(i).click();
    await page.locator("#rec").waitFor({ state: "visible" }); await page.locator("#rec").waitFor({ state: "hidden", timeout: 20000 });
  }
  await page.click("#teach"); await page.locator("#outcome").waitFor({ timeout: 30000 });
}
const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

// 1) ทุกหน้า: ไม่มี error ลิงก์ภายในไม่ตาย ไม่ล้นจอ
for (const p of ["index.html", "setup.html", "lab.html", "learn.html", "ai-log.html"]) for (const [n, w] of [["pc", 1280], ["phone", 375]]) {
  const page = await open(p, { width: w, height: 800 });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(over <= 0, `${p} ${n} ล้นจอ ${over}px`); assert.deepEqual(page.errors, [], p);
  for (const h of await page.$$eval("a[href]", (a) => a.map((x) => x.href).filter((x) => x.startsWith(location.origin)))) assert.ok((await fetch(h)).ok, h);
  await shot(page, `${p}-${n}`); await page.context().close();
}
console.log("ok หน้าเว็บ 5 หน้า x 2 ขนาดจอ");

// 2) บอร์ดจำลอง ครบทุกขั้น + รีเฟรชแล้วงานไม่หาย
{
  const page = await open("lab.html"); await page.click("#sim"); await collect(page);
  console.log("   จำลอง:", await page.textContent("#score"));
  for (const i of [1, 2, 0]) {
    await page.locator("#simbtns button").nth(i).click();
    assert.ok(await until(async () => (await page.textContent("#log li:first-child").catch(() => "")).includes(["วางนิ่ง", "เขย่า", "บิดข้อมือ"][i])), "ทายท่า " + i);
    if (i === 2) await shot(page, "lab-done");
  }
  await page.reload(); await page.click("#sim"); assert.ok(await page.locator("#use").isVisible()); assert.deepEqual(page.errors, []);
  console.log("ok บอร์ดจำลอง"); await page.context().close();
}

// บอร์ดปลอมที่ทำตัวเหมือนเฟิร์มแวร์: ส่งเมื่อมีคำสั่ง watch, จำคำสั่ง led
const packet = (n, sim) => JSON.stringify({ t: "imu", n, d: Array.from({ length: 10 }, () => sim.next()).flat() });

// 3) Wi-Fi ผ่าน broker จริง (ในเครื่อง) บนจอขนาดมือถือ
{
  const sim = simulator(5), leds = []; sim.set(0); let watched = 0, n = 0;
  const b = await mqtt.connectAsync("mqtt://127.0.0.1:1883"); await b.subscribeAsync("aiot-cucumber/ck-test01/cmd");
  b.on("message", (_, m) => { const c = JSON.parse(m); if (c.cmd === "watch") { watched = Date.now(); b.publish("aiot-cucumber/ck-test01/status", JSON.stringify({ t: "status", room: "ck-test01", mpu: true, wifi: true, rssi: -50, mqtt: true })); } if (c.cmd === "led") leds.push([c.r, c.g, c.b].join()); });
  const timer = setInterval(() => Date.now() - watched < 30000 && b.publish("aiot-cucumber/ck-test01/imu", packet(n++, sim)), 200);
  b.publish("aiot-cucumber/ck-test01/imu", "ขยะ");
  const page = await open("lab.html#room=ck-test01", { width: 375, height: 800 });
  await page.click("#wifi-join button"); await until(async () => (await page.textContent("#status")).includes("ck-test01"));
  await collect(page, (i) => sim.set(i)); console.log("   Wi-Fi:", await page.textContent("#score"));
  sim.set(1); assert.ok(await until(() => leds.at(-1) === "70,0,0"), "ไฟแดง"); sim.set(2); assert.ok(await until(() => leds.at(-1) === "0,0,80"), "ไฟน้ำเงิน");
  await shot(page, "lab-phone-done"); assert.deepEqual(page.errors, []);
  clearInterval(timer); await b.endAsync(); console.log("ok Wi-Fi/MQTT"); await page.context().close();
}

// 4) USB: จำลอง navigator.serial ที่ส่งข้อความขาดครึ่งบรรทัดและมีข้อความบูตปน
{
  const page = await open("lab.html", undefined, () => {
    window.sent = []; let out;
    const enc = new TextEncoder();
    const port = {
      async open() {}, async setSignals(s) { window.signals = s; }, async close() { window.closed = true; },
      readable: new ReadableStream({ start(c) { out = c; } }),
      writable: new WritableStream({ write(b) { for (const l of new TextDecoder().decode(b).trim().split("\n")) { const m = JSON.parse(l); window.sent.push(m);
        if (m.cmd === "watch") { window.say('ESP-ROM:esp32s2\r\n{"t":"sta'); window.say('tus","room":"ck-usb1","mpu":true,"wifi":true,"rssi":-40,"mqtt":true,"ssid":"Home"}\r\n'); } } } }),
    };
    window.say = (s) => out.enqueue(enc.encode(s));
    Object.defineProperty(navigator, "serial", { value: { requestPort: async () => port, getPorts: async () => [], addEventListener() {} } });
  });
  const sim = simulator(8); sim.set(1); let n = 0; await page.click("#usb");
  for (; n < 5; n++) { const l = packet(n, sim) + "\r\n"; await page.evaluate(([a, b]) => { say(a); say(b); }, [l.slice(0, 50), l.slice(50)]); }
  assert.ok((await page.textContent("#status")).includes("USB · ck-usb1")); assert.ok(!(await page.textContent("#status")).includes("หาย"));
  await page.click("#wifi summary"); await page.fill("#ssid", "Home"); await page.fill("#pass", "secret-รหัส"); await page.click("#wifi-form button");
  await page.waitForTimeout(200); await shot(page, "lab-usb");
  const sent = await page.evaluate(() => window.sent); assert.deepEqual(sent.find((m) => m.cmd === "wifi"), { cmd: "wifi", ssid: "Home", pass: "secret-รหัส" });
  assert.equal(await page.inputValue("#pass"), ""); assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes("secret"));
  assert.deepEqual(page.errors, []); console.log("ok USB"); await page.context().close();
}
await browser.close(); ws.close(); web.close(); t.close(); broker.close(); console.log("ผ่านทั้งหมด"); process.exit(0);
