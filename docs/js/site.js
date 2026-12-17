// ใช้ทุกหน้า: เติมชื่อผู้จัดทำ และลิงก์ไป GitHub ของเจ้าของเว็บโดยดูจากที่อยู่หน้าเว็บเอง
import { AUTHOR } from "./config.js";

const owner = location.hostname.endsWith(".github.io") ? location.hostname.split(".")[0] : "";
const repo = location.pathname.split("/")[1];
for (const a of document.querySelectorAll("a[data-repo]")) {
  if (owner && repo) a.href = `https://github.com/${owner}/${repo}${a.dataset.repo}`;
  else a.removeAttribute("href");
}
const by = document.querySelector("#author");
if (by) by.textContent = AUTHOR ? `จัดทำโดย ${AUTHOR}` : "";
