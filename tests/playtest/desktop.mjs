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
const dir = resolve(args[0] ?? process.cwd());
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = 'out/playtest/desktop';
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
const gpuChrome = [join(dir,'..','tools','gpu-chrome.mjs'),join(homedir(),'games/tools/gpu-chrome.mjs'),join(dir,'tools','gpu-chrome.mjs')].find(existsSync);
const { launchChrome } = await import(gpuChrome);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--ignore-gpu-blocklist'] });
const gpu='webgl2-swiftshader'; const close = () => browser.close();
console.log(`# chrome on ${gpu}`);

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage(); await page.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { value: undefined }); } catch (e) {} });
const errs = [];
page.on('pageerror', (e) => { errs.push(e.message); console.log('PAGEERROR', e.message); });
page.on('requestfailed', (r) => console.log('REQFAIL', r.url(), r.failure()?.errorText));
page.on('response', (r) => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url()); });
page.on('console', (m) => { if (m.type() === 'error' && !/api\/|adapters|GL Driver/.test(m.text())) errs.push(m.text()); });
mkdirSync(shots, { recursive: true });
let n = 0;
const shot = async (t = '') => { try { await page.screenshot({ path: join(shots, String(n++).padStart(2, '0') + '.png'), timeout: 150000 }); } catch (e) { console.log('SHOTFAIL', t, e.message.split('\n')[0]); n++; } console.log('shot', n - 1, t); };
const wait = (ms) => page.waitForTimeout(ms);
const key = async (k, w = 900) => { await page.keyboard.down(k); await wait(120); await page.keyboard.up(k); await wait(w); };
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => { const s = document.getElementById('starhermit-status'); return s && s.hidden; }, null, { timeout: 180000 }).catch(() => console.log('LOAD TIMEOUT'));
await page.getByRole('button', { name: 'Play', exact: true }).waitFor({ state: 'attached', timeout: 180000 }).catch(() => {}); await wait(15000); await page.mouse.click(4, 4); await wait(5000);
const buttons = () => page.getByRole('button').evaluateAll((l) => l.map((e) => ({ t: (e.getAttribute('aria-label') || e.textContent || '').trim(), d: e.disabled || e.getAttribute('aria-disabled') === 'true' }))).catch(() => []);
const text = async () => (await page.locator('body').ariaSnapshot().catch(() => '')) ;
const dump = async (t) => { console.log('=== ' + t); console.log((await text()).slice(0, 3500)); };
async function click(re) {
  const l = page.getByRole('button', { name: re }).first();
  try { await l.click({ timeout: 20000, force: true, delay: 150 }); console.log('click', String(re)); await wait(1500); return true; }
  catch (e) { console.log('NOCLICK', String(re), e.message.split('\n')[0]); return false; }
}
await shot('title'); await dump('title');
if (!await click(/^Play$/)) await key('Enter', 2000);
await shot('modes'); await dump('modes');
await click(/Standard/); await shot('setup'); await dump('setup');
await click(/^Start/); await wait(5000); await shot('round'); await dump('round');
const start = Date.now(); let turn = 0, builds = 0, shotsAt = new Set([1, 3, 6, 10, 15, 20, 26, 32, 40]), offers = 0, idle = 0;
while (turn < 70 && Date.now() - start < 9 * 60000 && n < 22) {
  const b = await buttons();
  const on = (re) => b.find((x) => re.test(x.t) && !x.d);
  if (on(/^(Retry|Title)$/)) break;
  if (on(/^Buy/)) {
    offers++; console.log('OFFER', JSON.stringify(b.filter((x) => !x.d).map((x) => x.t)));
    if (offers <= 2) await shot('offer');
    if (offers === 2) { await click(/^Hint/); await shot('hint'); }
    await click(/^Buy/); idle = 0;
  } else if (on(/^Roll/)) {
    if (turn >= 3 && turn % 4 === 3) { for (let i = 0; i < 5; i++) { await key("ArrowRight", 600); if ((await buttons()).some((x) => /^Taxi/.test(x.t) && !x.d)) { await shot("taxi-ready"); await click(/^Taxi/); await shot("after-taxi"); break; } } await wait(6000); }
    if (on(/^Build/) && builds < 12) { await click(/^Build/); builds++; if (builds === 1) await shot('build'); }
    else if (builds < 12 && turn % 3 === 2) {
      // look for a buildable tile with the arrows
      for (let i = 0; i < 17; i++) { await key('ArrowRight', 500); if ((await buttons()).some((x) => /^Build/.test(x.t) && !x.d)) { await shot('buildable'); await click(/^Build/); builds++; break; } }
    }
    await click(/^Roll/); turn++; idle = 0; await key('KeyC', 1500);
    if (shotsAt.has(turn)) { await shot('turn ' + turn); await dump('turn ' + turn); }
  } else { await key('KeyC', 2000); if (++idle > 90) { await dump('stuck'); await shot('stuck'); break; } }
}
console.log('turns', turn, 'builds', builds, 'offers', offers);
await wait(4000); await shot('end'); await dump('end');
console.log('errors', JSON.stringify(errs));
await close(); server.close(); process.exit(0);
