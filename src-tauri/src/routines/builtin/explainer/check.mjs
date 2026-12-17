import { chromium } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const staticOnly = args.includes("--static-only");
const [file, shotsDir] = args.filter((a) => a !== "--static-only");
if (!file) {
  console.error("usage: node check.mjs [--static-only] <explainer.html> [screenshots dir]");
  process.exit(2);
}
const out = staticOnly ? null : shotsDir ? resolve(shotsDir) : mkdtempSync(join(tmpdir(), "explainer-"));
if (out) mkdirSync(out, { recursive: true });
const name = basename(file, ".html");
let failed = false;
const drawn = {};

const MERMAID_BLOCK = /<pre class="mermaid"[^>]*>[\s\S]*?<\/pre>/g;
const MERMAID_SCRIPT = /<script type="module">\s*import mermaid[\s\S]*?<\/script>\s*/;
const STATIC_CSS = "<style>.mermaid-static>.mm-light,.mermaid-static>.mm-dark{display:flex;justify-content:center;width:100%}.mermaid-static>.mm-dark{display:none}@media (prefers-color-scheme: dark){.mermaid-static>.mm-light{display:none}.mermaid-static>.mm-dark{display:flex}}</style>";

function writeStatic() {
  const src = readFileSync(file, "utf8");
  const blocks = src.match(MERMAID_BLOCK) || [];
  const { light = [], dark = [] } = drawn;
  if (light.length !== blocks.length || dark.length !== blocks.length || [...light, ...dark].some((s) => !s)) {
    console.log(`static copy not written: ${blocks.length} diagrams in the page, ${light.filter(Boolean).length} light / ${dark.filter(Boolean).length} dark drawn`);
    return false;
  }
  let i = 0;
  let html = src.replace(MERMAID_BLOCK, () => {
    const n = i++;
    return `<div class="mermaid mermaid-static"><div class="mm-light">${light[n]}</div><div class="mm-dark">${dark[n]}</div></div>`;
  });
  html = html.replace(MERMAID_SCRIPT, "");
  html = html.includes("</head>") ? html.replace("</head>", STATIC_CSS + "</head>") : STATIC_CSS + html;
  const target = join(dirname(resolve(file)), `${name}.static.html`);
  writeFileSync(target, html);
  console.log(`static copy: ${target}`);
  return true;
}

const browser = await chromium.launch();
for (const scheme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("file://" + resolve(file));
  await page.waitForFunction(() => document.documentElement.dataset.mermaid === "done", null, { timeout: 20000 }).catch(() => errors.push("mermaid never finished (CDN unreachable?)"));
  drawn[scheme] = await page.evaluate((suffix) => [...document.querySelectorAll("pre.mermaid")].map((b) => {
    const svg = b.querySelector("svg");
    if (!svg || b.querySelector(".error-icon, [aria-roledescription='error']")) return null;
    const id = svg.id;
    return id ? svg.outerHTML.replaceAll(id, `${id}-${suffix}`) : svg.outerHTML;
  }), scheme);
  if (staticOnly) {
    for (const e of errors) console.log(`  console: ${e}`);
    await page.close();
    continue;
  }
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
const written = writeStatic();
process.exit(failed || (staticOnly && !written) ? 1 : 0);
