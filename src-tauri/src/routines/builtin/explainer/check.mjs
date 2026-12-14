import { chromium } from "playwright";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const file = process.argv[2];
if (!file) {
  console.error("usage: node check.mjs <explainer.html> [screenshots dir]");
  process.exit(2);
}
const out = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "explainer-"));
mkdirSync(out, { recursive: true });
const name = basename(file, ".html");
let failed = false;

const browser = await chromium.launch();
for (const scheme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("file://" + resolve(file));
  await page.waitForFunction(() => document.documentElement.dataset.mermaid === "done", null, { timeout: 20000 }).catch(() => errors.push("mermaid never finished (CDN unreachable?)"));
  const report = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".mermaid")];
    const broken = blocks.filter((b) => !b.querySelector("svg") || b.querySelector(".error-icon, [aria-roledescription='error']")).map((b) => (b.textContent || "").trim().slice(0, 60));
    const placeholders = (document.body.innerText.match(/\{\{[^}]+\}\}/g) || []).slice(0, 5);
    const overflow = [...document.querySelectorAll(".figure")].filter((f) => f.scrollWidth > f.clientWidth + 2).map((f) => f.querySelector("h3")?.textContent || f.id || "figure");
    const shrunk = blocks.flatMap((b) => {
      const svg = b.querySelector("svg");
      const vb = svg?.viewBox?.baseVal;
      if (!vb || !vb.width) return [];
      const scale = svg.getBoundingClientRect().width / vb.width;
      const fig = b.closest(".figure");
      const where = [fig?.querySelector("h3")?.textContent || fig?.closest("section")?.id, b.parentElement?.querySelector(".label")?.textContent].filter(Boolean).join(" / ");
      return scale < 0.5 ? [`${Math.round(scale * 100)}% in "${where}"`] : [];
    });
    const plain = blocks.filter((b) => {
      const label = b.parentElement?.querySelector(".label")?.textContent || "";
      if (/before/i.test(label)) return false;
      return !b.querySelector(".node.new, .node.changed, .node.removed, .cluster.new, .cluster.changed, .flowchart-link.edge-thickness-thick, rect.rect");
    }).map((b) => {
      const fig = b.closest(".figure");
      return [fig?.querySelector("h3")?.textContent || fig?.closest("section")?.id, b.parentElement?.querySelector(".label")?.textContent].filter(Boolean).join(" / ");
    });
    return { diagrams: blocks.length, broken, placeholders, overflow, shrunk, plain, steppers: document.querySelectorAll(".stepper").length };
  });
  const png = join(out, `${name}-${scheme}.png`);
  await page.screenshot({ path: png, fullPage: true });
  await page.addStyleTag({ content: "nav.toc { position: static !important; }" });
  const figs = await page.locator(".figure").all();
  for (const [n, f] of figs.entries()) await f.screenshot({ path: join(out, `${name}-${scheme}-fig${n + 1}.png`) });
  const bad = errors.length || report.broken.length || report.placeholders.length || report.shrunk.length;
  if (bad) failed = true;
  console.log(`[${scheme}] ${bad ? "FAIL" : "ok"} diagrams=${report.diagrams} steppers=${report.steppers} screenshot=${png} figures=${figs.length} in ${out}`);
  for (const e of errors) console.log(`  console: ${e}`);
  for (const b of report.broken) console.log(`  broken mermaid: ${b}`);
  for (const p of report.placeholders) console.log(`  unfilled placeholder: ${p}`);
  for (const s of report.shrunk) console.log(`  diagram scaled down to ${s}: shorten labels or give it the full width`);
  for (const o of report.overflow) console.log(`  overflows horizontally: ${o}`);
  for (const h of report.plain) console.log(`  no highlight in "${h}": mark new/changed/removed parts`);
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
