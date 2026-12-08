// Casual 2-minute player, phone 390x844 touch. Real UI only.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
const dir = resolve('.');
const out = resolve('out/playtest/casual'); mkdirSync(out, { recursive: true });
function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) { const p = join(r, 'node_modules', 'playwright-core'); if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core'); }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.glb': 'model/gltf-binary' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--ignore-gpu-blocklist'] });
const close = () => browser.close();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { value: undefined }); } catch (e) {} });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/api\/|adapters|GL Driver/.test(m.text() + (m.location()?.url ?? ''))) errs.push(m.text()); });
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => { const s = document.getElementById('starhermit-status'); return s && s.hidden; }, null, { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(5000);
let n = 0;
const shot = async (tag) => { try { await page.screenshot({ path: join(out, `${String(n).padStart(2, '0')}.png`), timeout: 150000 }); } catch (e) { console.log('SHOTFAIL', e.message.split('\n')[0]); } console.log('shot', n++, tag); };
const names = async () => (await page.getByRole('button').evaluateAll(els => els.filter(e=>!e.disabled && e.getAttribute('aria-disabled')!=='true').map(e => (e.getAttribute('aria-label')||e.textContent||'').trim()))).slice(0,30);
const click = async (re, w = 2500) => { const l = page.getByRole('button', { name: re }).first(); try { await l.tap({ timeout: 15000 }); await page.waitForTimeout(w); console.log('tap', String(re)); return true; } catch (e) { console.log('NOCLICK', String(re), e.message.split('\n')[0]); return false; } };
await page.waitForTimeout(6000);
await page.getByRole('button',{name:/^play/i}).first().waitFor({timeout:120000}).catch(()=>{});
await shot('title');
console.log('btns', JSON.stringify(await names()));
for (let k = 0; k < 4 && !(await page.getByRole('button',{name:/^Next: /}).count()); k++) await click(/^play$/i, 8000); await shot('modes');
console.log('btns', JSON.stringify(await names()));
await page.getByRole('button',{name:/^Next: /}).first().waitFor({timeout:120000}).catch(e=>console.log('NONEXT'));
await click(/^Next: /, 8000); await shot('setup');
await page.getByRole('button',{name:/^start$/i}).waitFor({timeout:120000}).catch(e=>console.log('NOSTART'));
await click(/^start$/i, 15000); await shot('round');
await click(/^got it/i, 1000);
console.log('btns', JSON.stringify(await names()));
const t0 = Date.now(); let turns = 0, idle = 0;
for (let i = 0; i < 80 && turns < 12 && Date.now() - t0 < 7 * 60000 - 60000; i++) {
  const bs = await names(); console.log(i, Math.round((Date.now()-t0)/1000)+'s', JSON.stringify(bs));
  const re = [/^(Got it|Continue|OK|Close|Done)$/i, /^Buy$/, /^Build$/, /^Roll$/, /^(Skip|Pass|End turn)$/i].find((r) => bs.some((x) => r.test(x)));
  if (re) { idle = 0; if (re.source !== '^Roll$' && re.source.includes('Buy') && n < 9) await shot('buy offer'); if (await click(re, 3000) && re.source === '^Roll$') { turns++; if (turns % 2 === 1 && n < 9) await shot('turn ' + turns); } }
  else { await page.waitForTimeout(3000); if (++idle === 5 && n < 9) await shot('stuck ' + i); }
}
console.log('turns', turns);
console.log((await page.locator('body').ariaSnapshot()).slice(0, 3000));
await shot('end');
console.log('errors', JSON.stringify(errs));
await close(); server.close(); process.exit(0);
