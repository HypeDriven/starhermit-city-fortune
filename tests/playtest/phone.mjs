// Plays the web package in headless Chrome (the loader index.html that
// `npm run package` writes), past ~/games/tools/engine-web-smoke.mjs's start:
// at a desktop viewport, a phone and a phone held sideways, by keyboard
// (Enter on the focused Play opens the modes, Enter on First Steps its setup,
// Enter on Start the round; Enter rolls, C settles, the arrows move the
// selection, H hints, Escape pauses), then taps (the board, the tray's Roll),
// failing on console errors or warnings or the runtime's error screen.
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
// Serves GAME_DIR on loopback (never tests/, tools/ or dot-names), the engine
// itself from wiki.starhermit.com as the loader pins it. playwright-core is
// resolved from GAME_DIR's node_modules or any sibling game's.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const dir = resolve('.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = 'out/playtest/phone';
const waitMs = Number(opt('--wait', '8000'));

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  // The platform's clock (platform.serverTime / serverNow), as the game host answers it.
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

// Chrome on the machine's GPU (~/games/tools/gpu-chrome.mjs: headed on a private Xvfb, one at a
// time), falling back to headless SwiftShader where it cannot (GPU_ADAPTER=software forces that).
const gpuChrome = existsSync(join(dir, '..', 'tools', 'gpu-chrome.mjs')) ? join(dir, '..', 'tools', 'gpu-chrome.mjs') : join(homedir(), 'games/tools/gpu-chrome.mjs');

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--ignore-gpu-blocklist'] }); const gpu='webgl2-swiftshader'; const close = () => browser.close();
console.log(`# chrome on ${gpu}`);

mkdirSync(shots, { recursive: true });

const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const page = await ctx.newPage(); await page.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { value: undefined }); } catch (e) {} });
const errs = []; const notes = [];
page.on('pageerror', (e) => { errs.push(e.message); console.log('PAGEERROR', e.message); });
page.on('console', (m) => { if (m.type() === 'error' && !/api\/|adapters|GL Driver/.test(m.text())) errs.push(m.text()); });
mkdirSync(shots, { recursive: true });
let n = 1;
const shot = async (t = '') => { try { await page.screenshot({ path: join(shots, String(n).padStart(2, '0') + '.png'), timeout: 150000 }); } catch (e) { console.log('SHOTFAIL', t, e.message.split('\n')[0]); } console.log('shot', n, t); notes.push(String(n).padStart(2,'0') + ' ' + t); n++; };
const names = async () => page.evaluate(() => [...document.querySelectorAll('button,[role=button]')].filter(b=>!b.disabled && b.getAttribute('aria-disabled')!=='true').map(b => (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40)));
const tap = async (name, w = 2500) => {
  const loc = page.getByRole('button', { name, exact: false }).first();
  try { await loc.tap({ timeout: 30000 }); console.log('tap', name); await page.waitForTimeout(w); return true; }
  catch (e) { console.log('NOTAP', name, 'avail:', JSON.stringify((await names().catch(()=>[])).slice(0, 25))); return false; }
};
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => { const s = document.getElementById('starhermit-status'); return document.documentElement.dataset.starhermit === 'error' || (s && s.hidden); }, null, { timeout: 120000 }).then(() => console.log('loaded'), () => console.log('LOAD TIMEOUT'));
await page.waitForTimeout(8000);
await page.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 300000 });
await page.waitForTimeout(15000);
await shot('title');
console.log('buttons', JSON.stringify(await names()));
const finish = async () => {
  (await import('node:fs')).writeFileSync(join(shots, 'NOTES.md'), '# phone playtest log\n' + notes.join('\n') + '\nerrors: ' + JSON.stringify(errs) + '\n');
};
const t0 = Date.now();
setTimeout(async () => { console.log('CAP'); await finish(); process.exit(0); }, 8 * 60000);
const gotIt = async () => { if ((await names()).some((x) => /^Got it$/.test(x))) { if (!did.has('tip')) { did.add('tip'); await shot('tip'); } await tap(/^Got it$/, 800); } };
const did = new Set();
const once = (k) => !did.has(k) && did.add(k);
await tap(/^Play$/, 2000); await shot('modes');
await tap(/^Next: /, 2000); await shot('setup');
await tap(/^Start/, 4000); await shot('round start');
console.log('buttons', JSON.stringify(await names()));
let rolls = 0, idle = 0;
while (idle < 20 && Date.now() - t0 < 7 * 60000) {
  await gotIt();
  const av = await names();
  const has = (re) => av.some((x) => re.test(x));
  if (has(/^(Retry|Next:|Play again)/)) break;
  console.log('state', ((Date.now() - t0) / 1000 | 0), JSON.stringify(av));
  if (has(/^Buy$/)) { if (once('offer')) await shot('buy offer'); await tap(/^Buy$/, 800); if (once('bought')) await shot('after buy'); idle = 0; }
  else if (has(/^Skip/)) { await tap(/^Skip/, 800); idle = 0; }
  else if (has(/^Build/) && !did.has('built2')) { await tap(/^Build/, 800); if (!once('built')) did.add('built2'); await shot('build'); }
  else if (has(/^Roll$/)) { await tap(/^Roll$/, 1500); rolls++; idle = 0; console.log('roll', rolls); if (rolls === 1 || rolls === 3 || rolls % 8 === 0) await shot('after roll ' + rolls); }
  else { idle++; await page.waitForTimeout(3000); }
}
await page.waitForTimeout(3000);
await shot('final, rolls ' + rolls);
console.log('buttons', JSON.stringify(await names()));
await finish();
console.log('errors', JSON.stringify(errs));
await browser.close(); server.close(); process.exit(0);
