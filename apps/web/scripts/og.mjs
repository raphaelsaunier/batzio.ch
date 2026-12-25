#!/usr/bin/env node
/**
 * Renders the open-graph images (1200×630) into public/og/<kind>-<locale>.jpg, and the README banner into docs/banner.jpg.
 *
 *   pnpm --filter @batzio/web og
 *
 * Each image is an HTML page screenshotted by the local Chrome (playwright-core,
 * channel "chrome"). The copy comes from the i18n catalog, so the images speak
 * the same words as the pages; fonts are loaded from Google Fonts, so this needs
 * a connection.
 */
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Bot, Code, HeartHandshake, Plug, Smartphone, Truck, Wallet, WifiOff, Zap } from "lucide-react";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, "..", "public");
const out = join(pub, "og");
const tokens = JSON.parse(readFileSync(join(here, "../../../packages/tokens/generated/tokens.resolved.json"), "utf8")).color;
const C = Object.fromEntries(Object.entries(tokens).map(([name, c]) => [name, c.light.hex]));
const LOCALES = ["en", "de", "fr", "it"];

// ------------------------------------------------------------------ copy

const messages = join(here, "../../../packages/i18n/src/messages");
const rows = [];
for (const file of readdirSync(messages).filter((f) => /^catalog-[a-z]\.ts$/.test(f))) {
  rows.push(...(await import(pathToFileURL(join(messages, file)).href)).ROWS);
}
const byKey = new Map(rows.map((r) => [r[0], r]));
const tr = (locale) => (key) => {
  const row = byKey.get(key);
  if (!row) throw new Error(`Missing catalog row: ${key}`);
  return row[LOCALES.indexOf(locale)];
};

// ------------------------------------------------------------------ assets

const dataUri = (file, type) => `data:${type};base64,${readFileSync(join(pub, file)).toString("base64")}`;
const COIN = dataUri("brand/coin-front-720.png", "image/png");
const MAC = dataUri("marketing/mac-insights.webp", "image/webp");
const PHONE = dataUri("marketing/iphone-today.webp", "image/webp");
const icon = (Icon) => renderToStaticMarkup(createElement(Icon, { size: 20, strokeWidth: 2.2, "aria-hidden": true }));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// ------------------------------------------------------------------ templates

const CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
.card { position: relative; width: 1200px; height: 630px; overflow: hidden; padding: 64px 72px; display: flex; flex-direction: column; }
.light { background: ${C.background}; color: ${C.foreground}; }
.dark { background: ${C.hero}; color: ${C["hero-foreground"]}; }
.brand { display: flex; align-items: center; gap: 14px; }
.brand img { width: 46px; height: 46px; }
.brand span { font-family: "Bricolage Grotesque", sans-serif; font-weight: 700; font-size: 34px; letter-spacing: -.02em; }
.brand small { margin-left: 6px; padding-left: 20px; border-left: 2px solid ${C.border}; font-size: 21px; font-weight: 500; color: ${C["muted-foreground"]}; }
.dark .brand small { color: ${C["hero-muted"]}; border-color: ${C["hero-fill"]}; }
.text { position: relative; max-width: 640px; margin-top: 44px; }
h1 { font-family: "Bricolage Grotesque", sans-serif; font-weight: 700; font-size: 60px; line-height: 1.04; letter-spacing: -.025em; text-wrap: balance; }
p.sub { margin-top: 22px; font-size: 24px; line-height: 1.4; color: ${C["muted-foreground"]}; text-wrap: pretty; }
.dark p.sub { color: ${C["hero-muted"]}; }
/* README banner */
.banner { width: 1376px; height: 520px; background: ${C.hero}; color: ${C["hero-foreground"]}; display: flex; align-items: center; justify-content: center; gap: 72px; }
.banner img { width: 380px; height: 380px; }
.banner strong { display: block; font-family: "Bricolage Grotesque", sans-serif; font-weight: 700; font-size: 124px; line-height: 1; letter-spacing: -.03em; }
.banner span { display: block; margin-top: 18px; font-size: 32px; color: ${C["hero-muted"]}; }
.chips { position: relative; display: flex; flex-wrap: wrap; gap: 12px; margin-top: 32px; max-width: 700px; list-style: none; }
.light .chips { max-width: 600px; }
.chips li { display: inline-flex; align-items: center; gap: 10px; padding: 10px 18px 10px 14px; border-radius: 12px; font-size: 18px; font-weight: 600; background: ${C.card}; }
.chips li i { display: inline-flex; color: ${C.primary}; }
.cta { display: inline-flex; align-items: center; gap: 10px; margin-top: 34px; padding: 15px 26px; border-radius: 12px; font-size: 21px; font-weight: 600; color: ${C.primary}; background: ${C.card}; }
.dark .chips li { background: ${C["hero-fill"]}; } .dark .chips li i { color: ${C["hero-line"]}; }
/* home: the coin on a deep blue field */
.field { position: absolute; inset: 0 0 0 auto; width: 330px; background: ${C.hero}; }
.coin { position: absolute; right: 72px; top: 85px; width: 460px; height: 460px; }
/* demo: Mac + iPhone */
.mac { position: absolute; left: 700px; top: 118px; width: 640px; border-radius: 14px; }
.phone { position: absolute; left: 880px; top: 236px; width: 190px; padding: 6px; border-radius: 34px; background: #27272a; }
.phone img { display: block; width: 100%; border-radius: 29px; }
/* api: endpoints */
.code { position: absolute; left: 742px; top: 150px; width: 520px; border-radius: 20px; background: #0f141a; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 17px; }
.code ol { list-style: none; padding: 26px 24px 28px; display: grid; gap: 14px; }
.code li { display: flex; gap: 12px; align-items: center; color: #cfdae8; white-space: nowrap; }
.code em { font-style: normal; font-weight: 700; font-size: 13px; padding: 3px 8px; border-radius: 6px; min-width: 52px; text-align: center; }
.code .get { background: rgb(52 211 153 / .16); color: #6ee7b7; } .code .post { background: rgb(96 165 250 / .18); color: #93c5fd; }
.code .note { color: #8595aa; padding-left: 64px; font-size: 15px; margin-top: -6px; }
`;

const html = (body, lang) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@700&family=Inter:wght@500;600;700&display=block">
    <style>${CSS}</style></head><body>${body}</body></html>`;

function page(kind, locale) {
  const t = tr(locale);
  const brand = `<div class="brand"><img src="${COIN}" alt=""><span>Batzio</span><small>batzio.ch</small></div>`;
  const chips = (items) => `<ul class="chips">${items.map(([I, label]) => `<li><i>${icon(I)}</i>${esc(label)}</li>`).join("")}</ul>`;
  let body;
  if (kind === "home") {
    body = `<div class="card light"><div class="field"></div><img class="coin" src="${COIN}" alt="">
      ${brand}
      <div class="text"><h1>${esc(t("Swiss accounting that keeps up with you"))}</h1>
      <p class="sub">${esc(t("Instant on every device, ready for your AI assistant, compatible with the tools you already use."))}</p></div>
      ${chips([[Zap, t("Instant")], [Smartphone, t("Native apps")], [Bot, t("AI agents")], [Truck, t("Switch in one click")]])}</div>`;
  } else if (kind === "vs") {
    body = `<div class="card light"><div class="field"></div><img class="coin" src="${COIN}" alt="">
      ${brand}
      <div class="text"><h1>${esc(t("Compared with bexio, row by row"))}</h1>
      <p class="sub">${esc(t("From CHF 5.– a month instead of 35.–, open source, works offline and free for non-profits."))}</p></div>
      ${chips([[Wallet, "CHF 5.– vs 35.–"], [Code, t("Open source")], [WifiOff, t("Works offline")], [HeartHandshake, t("Free for non-profits")]])}</div>`;
  } else if (kind === "demo") {
    body = `<div class="card dark"><img class="mac" src="${MAC}" alt=""><div class="phone"><img src="${PHONE}" alt=""></div>
      ${brand}
      <div class="text" style="max-width:600px"><h1>${esc(t("A year of Swiss books, ready to explore"))}</h1>
      <p class="sub">${esc(t("Invoices, bills, payroll and bank statements of a demo agency — one click, nothing to set up."))}</p>
      <span class="cta">${esc(t("Open the demo"))} →</span></div></div>`;
  } else {
    const line = (m, path) => `<li><em class="${m.toLowerCase()}">${m}</em>${esc(path)}</li>`;
    body = `<div class="card dark">
      <div class="code"><ol>
        ${line("GET", "/api/v1/invoices?status=open")}
        ${line("POST", "/api/v1/invoices/42/issue")}
        ${line("GET", "/api/v1/reports/vat")}
        ${line("POST", "/api/mcp")}<li class="note">tools/call → create_invoice</li>
        ${line("POST", "/api/compat/2.0/kb_invoice/search")}
      </ol></div>
      ${brand}
      <div class="text" style="max-width:600px"><h1>${esc(t("One API for all your books"))}</h1>
      <p class="sub">${esc(t("REST with OpenAPI, an MCP server for AI agents, and drop-in compatibility with your current accounting software."))}</p></div>
      ${chips([[Code, "REST + OpenAPI"], [Bot, t("MCP server")], [Plug, t("Compatibility API")]])}</div>`;
  }
  return html(body, locale);
}

// ------------------------------------------------------------------ render

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const tab = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
for (const kind of ["home", "demo", "api", "vs"]) {
  for (const locale of LOCALES) {
    await tab.setContent(page(kind, locale), { waitUntil: "networkidle" });
    await tab.evaluate(() => document.fonts.ready);
    const file = join(out, `${kind}-${locale}.jpg`);
    await tab.screenshot({ path: file, type: "jpeg", quality: 90 });
    console.log(`  ${file.slice(pub.length + 1)}`);
  }
}
await tab.setViewportSize({ width: 1376, height: 520 });
await tab.setContent(html(`<div class="banner"><img src="${COIN}" alt=""><div><strong>Batzio</strong><span>Agent-first Swiss accounting</span></div></div>`, "en"), { waitUntil: "networkidle" });
await tab.evaluate(() => document.fonts.ready);
await tab.screenshot({ path: join(here, "../../../docs/banner.jpg"), type: "jpeg", quality: 90 });
await browser.close();
