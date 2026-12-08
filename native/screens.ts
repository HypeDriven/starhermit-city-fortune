import { bindings } from "starhermit:input";
import { localizedStyle as __l10nStyle } from "./l10n/font.ts";
// localization-runtime:attached
import { openLocalizedOptions as __l10nOptions } from "./l10n/menu.ts";
// The browser build's DOM shell (index.html + js/ui.js + css/style.css) as
// starhermit:ui, built every frame: the title over its key art, the mode
// select (Journey, Daily and Challenges, Practice and Learn), the round (the
// Album rail, the City news rail, the playfield the paper city is framed
// into, the selection line, the status row, the action tray, the board
// list and the lesson card), the results with their score breakdown, and
// the dialogs (setup, pause, settings, help, achievements, leaderboards,
// friends, and the Album and News drawers of the narrower layouts), the
// toast and the caption strip. The browser's media queries are layouts
// picked by the window's logical size: wide (≥ 1024 px: both rails
// docked), compact (the rails are drawers), phone portrait (≤ 720 px wide:
// the status row on top, the tray in rows of three) and short landscape
// (≤ 480 px tall: the Album rail docked narrow, News a drawer); the
// left-handed setting reverses the tray.
// The browser build's DOM shell (index.html + js/ui.js + css/style.css) as
// starhermit:ui, built every frame: the title over its key art, the mode
// select (Journey, Daily and Challenges, Practice and Learn), the round (the
// Album rail, the City news rail, the playfield the paper city is framed
// into, the selection line, the status row, the action tray, the board
// list and the lesson card), the results with their score breakdown, and
// the dialogs (setup, pause, settings, help, achievements, leaderboards,
// friends, and the Album and News drawers of the narrower layouts), the
// toast and the caption strip. The browser's media queries are layouts
// picked by the window's logical size: wide (≥ 1024 px: both rails
// docked), compact (the rails are drawers), phone portrait (≤ 720 px wide:
// the status row on top, the tray in rows of three) and short landscape
// (≤ 480 px tall: the Album rail docked narrow, News a drawer); the
// left-handed setting reverses the tray.
import { frame } from "starhermit:engine";
import { bindingLabel, requestRebind } from "starhermit:input";
import * as draw from "starhermit:draw";
import * as ui from "starhermit:ui";
import { TextureLoader, type Texture } from "starhermit:scene";
import { Content as C, Game as G, Rules as R, Store as S } from "./classic.ts";
import { tr, N } from "./i18n.ts";
import * as platform from "./platform.ts";
import * as render from "./render.ts";
import { drawOnlineLobby } from "./online.ts";
import {
  app, actorName, answerTrade, cancelTrade, achievementName, build, buildLegal, buy, cfgName, closeOverlay, configuredSetup, confirmPending, copyInvite, goOnline,
  describeRules, describeSelection, doHint, doUndo, elapsedMs, eventText, fmtCoins, fmtDeadline, fmtTime, leaveRound, lesson, lessonCompleted, log,
  nextJourney, openDaily, openOverlay, openSetup, openTrade, pageName, pauseGame, playerForBoard, presenting, progress, resumeGame, retry, roll, selectTile, sendTrade, stickerName,
  selectedTile, sess, settings, signIn, skip, taxi, startFromSetup, startGame, startLesson, tileKindLabel, tileLabel, toModes, toTitle,
  today, topOverlay, totalStars, toastUp, waitingForOnlineTurn,
} from "./main.ts";
import { PAPER } from "./style.ts";

// ------------------------------------------------------------------ layout
interface Layout { lw: number; lh: number; sc: number; ox: number; oy: number; wide: boolean; compact: boolean; phone: boolean; shortLand: boolean }
function layoutNow(): Layout {
  const v = ui.viewport!();
  const sc = v.scale, lw = Math.max(1, v.width), lh = Math.max(1, v.height);
  const shortLand = lw > lh && lh <= 480;
  const wide = !shortLand && lw >= 1024;
  const phone = !shortLand && lw <= 720 && lh >= lw;
  return { lw, lh, sc, ox: v.x, oy: v.y, wide, compact: !wide && !phone && !shortLand, phone, shortLand };
}
const lastHeight = new Map<string, number>();

function textWidth(text: string, style: string | readonly string[], kind?: "button"): number {
  return ui.measureText(text, { ...(kind ? { kind } : {}), style: typeof style === "string" ? style : [...style] }).width / ui.preferences().scale;
}
const buttonWidth = (text: string, style: readonly string[]): number => textWidth(text, style, "button") + 2;

interface Btn { id: string; text: string; style?: string[]; disabled?: boolean; selected?: boolean; act: () => void; content?: () => void; width?: number }
const PLAIN = ["btn"];
/** A button `width` wide (null: its text's); a label too long for it wraps inside. */
function button(b: Btn, width: number | null = null): void {
  const style = b.style ?? PLAIN;
  const opts: ui.ButtonOptions = {};
  if (b.disabled) opts.disabled = true;
  if (b.selected !== undefined) opts.selected = b.selected;
  const s: ui.Style = width != null ? { width } : {};
  if (b.content) opts.content = b.content;
  else if (width != null && buttonWidth(b.text, style) > width) {
    const inner = Math.max(20, width - 24);
    opts.content = () => { ui.style(__l10nStyle({ text: { align: "center" } })).paragraph(b.text, inner); };
  }
  if (ui.style(...__l10nStyle(style), __l10nStyle(s)).id(b.id).button(b.text, opts)) b.act();
}
/** Buttons at their own widths in an engine row that wraps at `width` (CSS flex-wrap). */
function flow(label: string, list: Btn[], width: number, gap = 8): void {
  ui.row(label, () => {
    for (const b of list) button(b, b.width ?? (buttonWidth(b.text, b.style ?? PLAIN) > width ? width : null));
  }, { wrap: true, width, gap, justify: "center", align: "center" });
}
/** The left-handed tray: lines packed here and mirrored one by one, so Roll stays first on the
 * top line's thumb side (an engine row only reverses whole, which moves Roll to the last line). */
function mirroredFlow(label: string, list: Btn[], width: number, gap = 8): void {
  const rows: Btn[][] = [[]];
  let used = 0;
  for (const b of list) {
    const bw = Math.min(width, b.width ?? buttonWidth(b.text, b.style ?? PLAIN));
    if (rows[rows.length - 1]!.length && used + gap + bw > width) { rows.push([]); used = 0; }
    used += (rows[rows.length - 1]!.length ? gap : 0) + bw;
    rows[rows.length - 1]!.push(b);
  }
  ui.column(label, () => {
    rows.forEach((row, ri) => ui.row(`${label}-r${ri}`, () => {
      for (const b of [...row].reverse()) button(b, b.width ?? (buttonWidth(b.text, b.style ?? PLAIN) > width ? width : null));
    }, { spacing: gap, align: "center" }));
  }, { spacing: gap, align: "center", width });
}
/** Text up to `width` wide: one label when it fits, else a paragraph. */
function para(text: string, width: number, cls: string | null = "body", id?: string, center = false): void {
  if (!text) return;
  const styles: (string | ui.Style)[] = cls ? [cls] : ["body"];
  if (center) styles.push({ text: { align: "center" } });
  let u = ui.style(...__l10nStyle(styles));
  if (id) u = u.id(id);
  if (ui.measureText(text, { style: styles }).width / ui.preferences().scale <= width) u.label(text);
  else u.paragraph(text, width);
}
function heading(cls: "h1" | "h1-small" | "h2" | "h3", text: string, width: number, id?: string, center = false): void {
  const styles: (string | ui.Style)[] = [cls];
  if (center) styles.push({ text: { align: "center" } });
  if (ui.measureText(text, { kind: "heading", style: styles }).width / ui.preferences().scale <= width) (id ? ui.id(id) : ui).style(...styles).heading(text);
  else ui.style(...__l10nStyle(styles)).paragraph(text, width);
}
function kbd(action: string): string { return bindingLabel(action, "keyboard"); }

// ------------------------------------------------------------------ glyphs (no emoji or symbol fonts)
type Glyph = "star" | "starOutline" | "check" | "pause" | "smile" | "menu" | "clock" | "medal" | "note" | "close";
function starPts(cx: number, cy: number, r: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const rr = i % 2 ? r * 0.42 : r; pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
  return pts;
}
function circle(cx: number, cy: number, r: number, color: string, w: number): void {
  let px = cx + r, py = cy;
  for (let i = 1; i <= 24; i++) { const a = (i / 24) * Math.PI * 2; const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; draw.line(px, py, x, y, color, w); px = x; py = y; }
}
function drawGlyph(kind: Glyph, r: ui.Rect, color: string): void {
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2, s = Math.min(r.width, r.height) / 2;
  const w = Math.max(1.5, s * 0.2);
  switch (kind) {
    case "star": draw.polygon(starPts(cx, cy, s), color); break;
    case "starOutline": {
      const p = starPts(cx, cy, s);
      for (let i = 0; i < p.length; i++) { const a = p[i]!, b = p[(i + 1) % p.length]!; draw.line(a[0], a[1], b[0], b[1], color, Math.max(1, s * 0.12)); }
      break;
    }
    case "check": draw.line(cx - s * 0.7, cy, cx - s * 0.2, cy + s * 0.55, color, w); draw.line(cx - s * 0.2, cy + s * 0.55, cx + s * 0.75, cy - s * 0.6, color, w); break;
    case "pause": draw.rect(cx - s * 0.5, cy - s * 0.6, s * 0.32, s * 1.2, color); draw.rect(cx + s * 0.18, cy - s * 0.6, s * 0.32, s * 1.2, color); break;
    case "smile":
      circle(cx, cy, s * 0.85, color, w * 0.8);
      draw.roundRect(cx - s * 0.38, cy - s * 0.32, s * 0.18, s * 0.18, s * 0.09, color);
      draw.roundRect(cx + s * 0.2, cy - s * 0.32, s * 0.18, s * 0.18, s * 0.09, color);
      draw.line(cx - s * 0.42, cy + s * 0.2, cx, cy + s * 0.45, color, w * 0.8);
      draw.line(cx, cy + s * 0.45, cx + s * 0.42, cy + s * 0.2, color, w * 0.8);
      break;
    case "menu": for (const dy of [-0.55, 0, 0.55]) draw.line(cx - s * 0.75, cy + dy * s, cx + s * 0.75, cy + dy * s, color, w); break;
    case "clock":
      circle(cx, cy, s * 0.85, color, w * 0.8);
      draw.line(cx, cy, cx, cy - s * 0.55, color, w * 0.8);
      draw.line(cx, cy, cx + s * 0.4, cy, color, w * 0.8);
      break;
    case "medal":
      draw.polygon([[cx - s * 0.55, cy - s * 0.95], [cx - s * 0.15, cy - s * 0.95], [cx + s * 0.1, cy - s * 0.2], [cx - s * 0.3, cy - s * 0.2]], "#4a7fb8");
      draw.polygon([[cx + s * 0.55, cy - s * 0.95], [cx + s * 0.15, cy - s * 0.95], [cx - s * 0.1, cy - s * 0.2], [cx + s * 0.3, cy - s * 0.2]], "#b85450");
      draw.roundRect(cx - s * 0.5, cy - s * 0.25, s, s, s * 0.5, color);
      draw.polygon(starPts(cx, cy + s * 0.25, s * 0.3), "#fff3d6");
      break;
    case "note":
      draw.roundRect(cx - s * 0.65, cy + s * 0.2, s * 0.55, s * 0.45, s * 0.22, color);
      draw.line(cx - s * 0.12, cy + s * 0.4, cx - s * 0.12, cy - s * 0.7, color, w * 0.8);
      draw.line(cx - s * 0.12, cy - s * 0.7, cx + s * 0.5, cy - s * 0.4, color, w * 0.8);
      break;
    case "close": draw.line(cx - s * 0.6, cy - s * 0.6, cx + s * 0.6, cy + s * 0.6, color, w); draw.line(cx + s * 0.6, cy - s * 0.6, cx - s * 0.6, cy + s * 0.6, color, w); break;
  }
}
function glyph(kind: Glyph, size: number, color: string, label = ""): void {
  ui.widget(label, { role: label ? "image" : "none", size: { width: size, height: size }, draw: (r) => drawGlyph(kind, r, color) });
}
function stars(n: number, size: number, label: string): void {
  ui.row(`stars-${label}`, () => {
    for (let i = 0; i < 3; i++) glyph(i < n ? "star" : "starOutline", size, PAPER.accent, i === 0 ? label : "");
  }, { spacing: size * 0.15, align: "center" });
}
/** A button showing a glyph; `label` is its accessible name (and what play scripts click). */
function glyphButton(id: string, label: string, kind: Glyph, act: () => void, width: number | null = null, disabled = false): Btn {
  return { id, text: label, act, disabled, width: width ?? 56, content: () => glyph(kind, 18, PAPER.ink) };
}

// ------------------------------------------------------------------ art
let keyArt: Texture | null = null;
let resultsArt: Texture | null = null;
let artAsked = false;
function loadArt(): void {
  if (artAsked) return;
  artAsked = true;
  const loader = new TextureLoader();
  // Decorative: a missing file just leaves the art out.
  loader.loadAsync("assets/key-art.webp").then((t) => { keyArt = t; }, () => undefined);
  loader.loadAsync("assets/results-album.webp").then((t) => { resultsArt = t; }, () => undefined);
}
/** Art cover-fitted into w × h, its focus `fy` of the way down (CSS object-position). */
function art(id: string, tex: Texture | null, w: number, h: number, fy: number): void {
  if (!tex) return;
  const tw = tex.width || 1280, th = tex.height || 720;
  const k = Math.max(w / tw, h / th);
  const sw = w / k / tw, sh = h / k / th;
  const u0 = (1 - sw) / 2, v0 = (1 - sh) * fy;
  ui.column(`${id}-frame`, () => {
    ui.image("", tex, { width: w, height: h }, { min: [u0, v0], max: [u0 + sw, v0 + sh] });
  }, { style: "art-frame", clip: true, padding: 0 });
}

// ------------------------------------------------------------------ the frame
function drawScreensImmediate(): void {
  loadArt();
  const L = layoutNow();
  const f = frame();
  const playing = app.screen === "game" && !!sess;
  if (!playing) draw.rect(0, 0, f.width, f.height, PAPER.bg);
  switch (app.screen) {
    case "title": titleScreen(L); break;
    case "modes": modesScreen(L); break;
    case "game": if (sess) gameScreen(L); break;
    case "results": resultsScreen(L); break;
    case "online": screen("online", L, 530, (w) => drawOnlineLobby(w, toTitle), false); break;
  }
  overlays(L);
  captionStrip(L, playing);
  if (app.focusNext) {
    const age = f.frame - app.openedFrame;
    if (age >= 1) ui.setFocus(app.focusNext);
    if (age >= 3) app.focusNext = null;
  }
}

/** A screen: one paper panel, centred, scrolling when taller than the window; `top` draws full-bleed above its padding (key art). */
function screen(key: string, L: Layout, maxW: number, build: (w: number) => void, center = true, top?: (pw: number) => void): void {
  const avail = Math.max(80, L.lh);
  const pw = Math.max(200, Math.min(maxW, L.lw * 0.92));
  const narrow = L.lw <= 560;
  const padX = narrow ? 16 : 24, padY = narrow ? 14 : 20;
  const w = pw - 2 * padX - 2;
  const h = lastHeight.get(key) ?? 0;
  ui.place(`scr-${key}`, { anchor: "top-start", x: 0, y: 0 }, () => {
    const body = (): void => {
      const r = ui.column(`${key}-panel`, () => {
        if (top) top(pw - 2);
        ui.column(`${key}-inner`, () => build(w), { width: pw - 2, spacing: 10, align: center ? "center" : "start", padding: { top: top ? 4 : padY, bottom: padY, start: padX, end: padX } });
      }, { style: "panel", width: pw, padding: 0, spacing: 0 });
      lastHeight.set(key, r.height / L.sc + 24);
    };
    if (h > avail) {
      ui.scrollArea(`${key}-scroll`, { width: L.lw, height: avail }, () => {
        ui.column(`${key}-scroll-col`, body, { width: L.lw - 12, align: "center", padding: { top: 12, bottom: 12 } });
      });
    } else ui.column(`${key}-center`, body, { height: avail, width: L.lw, justify: "center", align: "center" });
  }, { width: L.lw, height: avail });
}

// ------------------------------------------------------------------ title
function titleScreen(L: Layout): void {
  const p = progress();
  screen("title", L, 640, (w) => {
    heading(L.lw <= 560 ? "h1-small" : "h1", "City Fortune", w, "title-h", true);
    para(tr("A pop-up paper city. Roll, collect, complete the album."), w, "tagline", "tagline", true);
    button({ id: "btn-play", text: tr("Play"), style: ["btn", "btn-primary", "btn-big"], act: toModes }, w);
    button({ id: "btn-title-daily", text: tr("Daily challenge"), style: ["btn", "btn-big"], act: openDaily }, w);
    const done = p.dailiesDone[today()];
    para(done ? tr("Daily done — score {score}", { score: done }) : tr("Daily challenge available"), w, "muted", "title-daily", true);
    para(tr("Journey: {done} / {total} stages · {stars} stars", { done: Object.keys(p.journeyStars).length, total: C.JOURNEY.length, stars: totalStars() }), w, "muted", "title-progress", true);
    para(platform.signedIn() ? tr("Playing as {name} — connected to the platform.", { name: platform.displayName() }) : tr("Offline — progress is stored on this device."), w, "muted", "account-line", true);
    if (app.signedOut && !platform.signedIn()) para(tr("starhermit.signedOut"), w, "small", "signed-out", true);
    const nav: Btn[] = [
      { id: "btn-title-online", text: tr("Online table"), act: goOnline },
      { id: "btn-title-boards", text: tr("Leaderboards"), act: () => openOverlay("boards") },
      { id: "btn-title-achievements", text: tr("Achievements"), act: () => openOverlay("achievements") },
      { id: "btn-title-settings", text: tr("Settings"), act: () => openOverlay("settings") },
      { id: "btn-title-help", text: tr("Help"), act: () => openOverlay("help") },
    ];
    if (platform.inviteLink()) nav.push({ id: "btn-title-invite", text: tr("starhermit.invite"), act: () => void copyInvite() });
    if (!platform.signedIn()) nav.push({ id: "btn-title-signin", text: tr("starhermit.signIn"), style: ["btn", "btn-primary"], act: signIn });
    flow("title-nav", nav, w);
  }, true, L.lh > 420 ? (pw) => {
    const ah = Math.min(L.lh * (L.lh <= 600 ? 0.24 : L.lw <= 560 ? 0.26 : 0.38), 300, pw * 9 / 16);
    if (keyArt) art("title-art", keyArt, pw, ah, 0.62);
    else ui.column("title-art-wait", () => undefined, { width: pw, height: ah, padding: 0 });
  } : undefined);
}

// ------------------------------------------------------------------ modes
function listButton(id: string, text: string, w: number, act: () => void, extra?: () => void, disabled = false): void {
  const opts: ui.ButtonOptions = { disabled };
  if (extra) opts.content = () => ui.row(`${id}-face`, () => { ui.label(text); extra(); }, { spacing: 6, align: "center" });
  if (ui.style(__l10nStyle("list-btn"), __l10nStyle({ width: w })).id(id).button(text, opts)) act();
}
function modesScreen(L: Layout): void {
  const p = progress();
  screen("modes", L, 900, (w) => {
    heading(L.lw <= 560 ? "h1-small" : "h1", tr("Choose a mode"), w, "modes-h");
    // The next unfinished journey stage: where to start, or carry on.
    const nextUp = C.JOURNEY.find((lv) => !(p.journeyStars[lv.id] || 0));
    if (nextUp) button({ id: "btn-modes-next", text: tr("Next: {name}", { name: tr(nextUp.name) }), style: ["btn", "btn-primary"], act: () => openSetup(nextUp, "journey") });
    const cols = Math.max(1, Math.min(3, Math.floor((w + 18) / (220 + 18))));
    const cw = (w - 18 * (cols - 1)) / cols;
    const journey = (): unknown => ui.column("journey-col", () => {
      heading("h2", tr("Journey"), cw);
      C.JOURNEY.forEach((lv, i) => {
        const st = p.journeyStars[lv.id] || 0;
        const unlocked = i === 0 || (p.journeyStars[C.JOURNEY[i - 1]!.id] || 0) > 0;
        listButton(`journey-${i}`, tr(lv.name), cw, () => openSetup(lv, "journey"), () => {
          stars(st, 13, tr(st === 1 ? "{n} star" : "{n} stars", { n: st }));
          if (lv.mastery) ui.style(__l10nStyle("tag")).label(tr("Mastery"));
        }, !unlocked);
      });
    }, { width: cw, spacing: 6 });
    const daily = (): unknown => ui.column("daily-col", () => {
      heading("h2", tr("Daily"), cw);
      para(tr("One shared seed per UTC day."), cw, "muted");
      button({ id: "btn-modes-daily", text: tr("Play today’s daily"), act: openDaily });
      heading("h2", tr("Challenges"), cw);
      C.CHALLENGES.forEach((c, i) => {
        const best = p.challengeBest[c.id];
        listButton(`challenge-${i}`, tr(c.name) + (best ? " — " + tr("best {score}", { score: best }) : ""), cw, () => openSetup(c, "challenge"));
      });
    }, { width: cw, spacing: 6 });
    const practice = (): unknown => ui.column("practice-col", () => {
      heading("h2", tr("City tables"), cw);
      listButton("mode-pass-play", tr("Pass and play"), cw, () => openSetup(C.PRACTICE[0]!, "practice", 3));
      listButton("mode-shared-album", tr("Shared album"), cw, () => openSetup(C.PRACTICE[0]!, "practice", 6));
      heading("h2", tr("Practice"), cw);
      C.PRACTICE.forEach((pr, i) => listButton(`practice-${i}`, tr(pr.name), cw, () => openSetup(pr, "practice")));
      heading("h2", tr("Learn"), cw);
      C.tutorialLessons().forEach((ls, i) => {
        const done = !!p.tutorialDone[ls.id];
        listButton(`lesson-${i}`, tr(ls.title), cw, () => startLesson(ls), done ? () => glyph("check", 14, PAPER.ink, tr("unlocked")) : undefined);
      });
    }, { width: cw, spacing: 6 });
    const parts = cols >= 3 ? [journey, daily, practice] : [practice, daily, journey];
    for (let i = 0; i < parts.length; i += cols) {
      ui.row(`modes-r${i}`, () => { for (const fn of parts.slice(i, i + cols)) fn(); }, { spacing: 18, align: "start", width: w });
    }
    button({ id: "btn-modes-back", text: tr("Back"), act: toTitle });
  }, false);
}

// ------------------------------------------------------------------ the round
let logLen = 0;
function albumRail(w: number): void {
  const s = sess!.state;
  const current = playerForBoard(s);
  heading("h2", s.cfg.sharedAlbum ? tr("Shared album") : tr("Album"), w, "hud-objective");
  for (const pg of s.cfg.album) {
    const prog = G.pageProgress(s, pg, current);
    const text = pageName(pg) + ": " + Math.min(prog.have, prog.need) + "/" + prog.need + " (+" + pg.bonus + ")";
    const cls = prog.done ? (settings.colorPalette === "high-visibility" ? "page-done-hc" : "page-done") : "page";
    ui.row(`page-${pg.id}`, () => {
      if (prog.done) glyph("check", 13, settings.colorPalette === "high-visibility" ? "#0077b6" : "#2e7d32", tr("unlocked"));
      para(text, w - (prog.done ? 20 : 0), cls + "-text");
    }, { spacing: 6, align: "center", width: w, style: cls });
  }
  if (s.seats) {
    for (const id of s.seats) {
      para(tr("{name}: {coins}, {n} deeds", { name: actorName(s, id), coins: fmtCoins(s[id]!.coins), n: Object.keys(s[id]!.props).length }), w, "muted", `seat-coins-${id}`);
    }
    const counts = s[current]!.collection;
    const items = R.STICKER_IDS.filter((key) => counts?.[key]).map((key) => `${stickerName(key)} ×${counts![key]}`);
    if (items.length) para(items.join(" · "), w, "body", "seat-stickers");
  } else if (s.rival) {
    const nProps = Object.keys(s.rival.props).length;
    para(tr(nProps === 1 ? "{name}: {coins}, {n} property" : "{name}: {coins}, {n} properties", { name: s.rival.name, coins: fmtCoins(s.rival.coins), n: nProps }), w, "muted", "hud-rival");
    if (R.rivalGoal(s.cfg)) para(`${s.rival.name} — ${tr("Property portfolio")}: ${nProps}/${R.rivalGoal(s.cfg)}`, w, "muted", "hud-rival-goal");
  }
}
function newsRail(w: number, h: number): void {
  heading("h2", tr("City news"), w);
  const scroll = log.length !== logLen;
  logLen = log.length;
  ui.scrollArea("event-log", { width: w + 10, height: Math.max(60, h) }, () => {
    ui.column("event-log-col", () => {
      log.forEach((l, i) => ui.column(`log-${i}`, () => para(l.text(), w - 4, l.warn ? "warn-text" : "log-text"), { width: w - 4, style: l.warn ? "log-warn" : "log-item" }));
    }, { width: w, spacing: 0 });
  }, scroll ? { scrollTo: { top: Infinity } } : undefined);
}
function statusItems(): { id: string; text: string; clock?: boolean }[] {
  const s = sess!.state, cfg = s.cfg;
  const current = playerForBoard(s);
  const phase = s.terminal ? tr("Round over") : s.phase === "buy" ? tr("Decide: buy or skip") : s[current]!.skipRoll ? tr("Your next roll is skipped.") : tr("Your turn — roll");
  const items: { id: string; text: string; clock?: boolean }[] = [
    { id: "hud-phase", text: s.seats && !s.terminal ? tr("{name}’s turn", { name: actorName(s, R.activeActor(s)) }) : phase },
    { id: "hud-turn", text: cfg.turnLimit ? tr("Turn {n} / {limit}", { n: s.turn + 1, limit: cfg.turnLimit }) : tr("Turn {n}", { n: s.turn + 1 }) },
  ];
  if (app.onlineSeat && app.onlineDeadline) items.push({ id: "hud-timer", text: fmtDeadline(app.onlineDeadline - platform.nowMs()), clock: true });
  else if (cfg.timeLimitSec) items.push({ id: "hud-timer", text: fmtTime(cfg.timeLimitSec * 1000 - elapsedMs()), clock: true });
  if (cfg.map === "canals") items.push({ id: "hud-map", text: tr(C.MAPS[1]!.name) });
  if (app.lastRoll !== null) items.push({ id: "hud-die", text: tr("Last roll: {n}", { n: app.lastRoll }) });
  items.push({ id: "hud-coins", text: fmtCoins(s[current]!.coins) });
  if (s.seats) items.push({ id: "hud-pages", text: tr("Album pages: {n}/{total}", { n: Object.keys(R.completedPages(s, current)).length, total: cfg.album.length }) });
  else items.push({ id: "hud-score", text: tr("Score {n}", { n: R.currentScore(s) }) });
  return items;
}
function statusRow(w: number): void {
  const items = statusItems();
  const inner = w - 26;
  const rows: typeof items[] = [[]];
  let used = 0;
  for (const it of items) {
    const iw = textWidth(it.text, "status-item") + (it.clock || it.id === "hud-phase" && sess?.state.seats ? 20 : 0);
    if (rows[rows.length - 1]!.length && used + 14 + iw > inner) { rows.push([]); used = 0; }
    used += (rows[rows.length - 1]!.length ? 14 : 0) + iw;
    rows[rows.length - 1]!.push(it);
  }
  ui.column("status-row", () => {
    rows.forEach((row, ri) => ui.row(`status-r${ri}`, () => {
      for (const it of row) {
        if (it.clock) ui.row(`${it.id}-row`, () => { glyph("clock", 15, PAPER.ink, tr("Time left")); ui.style(__l10nStyle("status-item")).id(it.id).label(it.text); }, { spacing: 4, align: "center" });
        else if (it.id === "hud-phase" && sess?.state.seats && !sess.state.terminal) {
          ui.row("active-seat-marker", () => {
            const color = `#${render.actorColor(R.activeActor(sess!.state)).toString(16).padStart(6, "0")}`;
            ui.style(__l10nStyle({ text: { color } })).label("●");
            ui.style(__l10nStyle("status-item")).id(it.id).label(it.text);
          }, { spacing: 4, align: "center" });
        } else ui.style(__l10nStyle("status-item")).id(it.id).label(it.text);
      }
    }, { spacing: 14, align: "center" }));
  }, { style: "status-row", width: w, spacing: 2 });
}
function trayButtons(L: Layout): Btn[] {
  const s = sess!.state;
  const over = !!s.terminal;
  const lock = presenting || over || !!app.overlays.length || !!s.trade || waitingForOnlineTurn(s);
  const list: Btn[] = [
    { id: "btn-roll", text: s[playerForBoard(s)]!.skipRoll ? tr("Skip turn") : tr("Roll"), style: ["btn", "btn-primary"], disabled: lock || s.phase !== "roll", act: roll },
    { id: "btn-buy", text: confirmPending === "buy" ? tr("Confirm buy") : tr("Buy"), disabled: lock || s.phase !== "buy", act: buy },
    { id: "btn-skip", text: tr("Skip"), disabled: lock || s.phase !== "buy", act: skip },
    { id: "btn-build", text: confirmPending && confirmPending.startsWith("build") ? tr("Confirm build") : tr("Build"), disabled: lock || s.phase !== "roll" || !buildLegal(selectedTile), act: build },
    ...(s.cfg.taxi && !s.seats ? [{ id: "btn-taxi", text: `${tr("Taxi")} ${R.taxiFare(s)}`, disabled: lock || !R.canTaxi(s, selectedTile), act: taxi }] : []),
    { id: "btn-undo", text: tr("Undo"), disabled: lock || !s.cfg.mechanics.undo || !sess!.undoStack.length, act: doUndo },
    { id: "btn-hint", text: tr("Hint"), disabled: lock || !s.cfg.mechanics.hint, act: doHint },
    glyphButton("btn-pause", tr("Pause"), "pause", pauseGame),
    glyphButton("btn-friends", tr("Friends"), "smile", () => openOverlay("friends", "btn-friends-close")),
    glyphButton("btn-mirror-toggle", tr("Toggle board list"), "menu", () => platform.setSetting("boardMirror", !settings.boardMirror)),
  ];
  if (s.seats && s.seats.filter((id) => !s[id]!.bot).length > 1) list.push({ id: "btn-trade", text: tr("Trade stickers"), disabled: lock || s.phase !== "roll", act: openTrade });
  if (!L.wide && !L.shortLand) list.push({ id: "btn-album-toggle", text: tr("Album"), act: () => openOverlay("album", "btn-album-close") });
  if (!L.wide) list.push({ id: "btn-news-toggle", text: tr("News"), act: () => openOverlay("news", "btn-news-close") });
  return list;
}
function tray(L: Layout, w: number): void {
  const list = trayButtons(L);
  if (L.phone) {
    // thumb tray: rows of three equal buttons (the last row's leftovers share it)
    const gap = 6;
    const rowsOf: Btn[][] = [];
    for (let i = 0; i < list.length; i += 3) rowsOf.push(list.slice(i, i + 3));
    ui.column("tray", () => {
      rowsOf.forEach((row, ri) => ui.row(`tray-r${ri}`, () => {
        const bw = (w - gap * (row.length - 1)) / row.length;
        for (const b of settings.leftHanded ? [...row].reverse() : row) button({ ...b, width: bw }, bw);
      }, { spacing: gap }));
    }, { spacing: gap, width: w });
  } else if (settings.leftHanded) mirroredFlow("tray", list, w);
  else flow("tray", list, w);
}
function mirrorText(i: number): string {
  const s = sess!.state;
  const t = s.cfg.tiles[i]!;
  const parts = [i === 0 ? tr("Start") : tileLabel(t, i), tileKindLabel(t)];
  if (parts[0] === parts[1]) parts.pop();
  if (t.t === "prop") {
    const owner = R.ownerOf(s, i);
    if (owner === playerForBoard(s)) parts.push(tr("owned by you, level {n}", { n: s[owner]!.props[i]! }));
    else if (owner) parts.push(tr("owned by {name}, level {n}", { name: actorName(s, owner), n: s[owner]!.props[i]! }));
    else parts.push(tr("unowned, {coins}", { coins: fmtCoins(t.price) }));
  }
  for (const id of R.actorIds(s)) if (s[id]!.pos === i) parts.push(id === playerForBoard(s) ? tr("you are here") : tr("{name} is here", { name: actorName(s, id) }));
  return parts.join(", ");
}
function boardMirror(w: number, h: number): void {
  const s = sess!.state;
  ui.scrollArea("board-mirror", { width: w, height: h }, () => {
    ui.column("board-mirror-col", () => {
      s.cfg.tiles.forEach((_t, i) => {
        const text = mirrorText(i);
        const here = s[playerForBoard(s)]!.pos === i;
        if (ui.style(__l10nStyle("mirror-tile"), __l10nStyle({ width: w - 24 }), __l10nStyle(here ? { text: { color: PAPER.accent, weight: "700" } } : null)).id(`tile-${i}`).button(text, {
          selected: selectedTile === i,
          content: () => ui.style(__l10nStyle(here ? "mirror-here" : "body"), __l10nStyle({ text: { size: 13.6 } })).paragraph(text, w - 44),
        }) && !presenting) selectTile(i);
      });
    }, { width: w - 16, spacing: 2 });
  }, { style: "mirror" });
}
function lessonCard(w: number): void {
  if (!lesson) return;
  const text = progress().tutorialDone[lesson.id] && lessonCompleted
    ? tr("Lesson complete! You can keep playing this board or leave via Pause.") : tr(lesson.text);
  const inner = w - 36;
  ui.column("lesson-card", () => {
    heading("h3", tr(lesson!.title), inner, "lesson-title");
    para(text, inner, "body", "lesson-text");
    button({ id: "btn-lesson-close", text: tr("Got it"), act: () => { app.lessonCardHidden = true; } });
  }, { style: "lesson-card", width: w, spacing: 6 });
}

function gameScreen(L: Layout): void {
  const f = frame();
  const pad = L.phone ? 6 : 10, gap = L.phone ? 6 : 10;
  const leftW = L.wide ? Math.max(170, Math.min(240, L.lw * 0.18)) : L.shortLand ? 150 : 0;
  const rightW = L.wide ? leftW : 0;
  const cx = pad + (leftW ? leftW + gap : 0);
  const cw = L.lw - cx - pad - (rightW ? rightW + gap : 0);
  const railH = L.lh - 2 * pad;
  if (leftW) {
    ui.place("rail-left", { anchor: "top-start", x: pad, y: pad }, () => {
      ui.scrollArea("rail-left-scroll", { width: leftW - 24, height: railH - 22 }, () => ui.column("album-col", () => albumRail(leftW - 36), { width: leftW - 34, spacing: 2 }));
    }, { style: "rail", width: leftW, height: railH });
  }
  if (rightW) {
    ui.place("rail-right", { anchor: "top-start", x: L.lw - pad - rightW, y: pad }, () => {
      newsRail(rightW - 34, railH - 70);
    }, { style: "rail", width: rightW, height: railH, spacing: 6 });
  }
  // top of the centre column: the status row (phone portrait) and the lesson card
  let topH = 0;
  const showLesson = !!lesson && !app.lessonCardHidden;
  const notice = app.cityNotice;
  if (L.phone || showLesson || notice) {
    const r = ui.place("center-top", { anchor: "top-start", x: cx, y: pad }, () => {
      if (L.phone) statusRow(cw);
      // Phones have no album rail: page progress stays on screen.
      if (L.phone && sess) ui.column("phone-album", () => {
        para(sess!.state.cfg.album.map((pg) => {
          const prog = G.pageProgress(sess!.state, pg, playerForBoard(sess!.state));
          return `${prog.done ? "✓ " : ""}${pageName(pg)} ${Math.min(prog.have, prog.need)}/${prog.need}`;
        }).concat(R.rivalGoal(sess!.state.cfg) ? [`${sess!.state.rival!.name} ${Object.keys(sess!.state.rival!.props).length}/${R.rivalGoal(sess!.state.cfg)}`] : []).join(" · "), cw - 22, "status-item", "phone-album-text", true);
      }, { style: "status-row", width: cw });
      if (notice) ui.column("city-notice", () => {
        para(eventText(notice.event), Math.min(cw, 540) - 22, "status-item", "city-notice-text", true);
      }, { style: "status-row", width: Math.min(cw, 540) });
      if (showLesson) ui.column("lesson-wrap", () => lessonCard(Math.min(cw, 620)), { width: cw, align: "center" });
    }, { width: cw, spacing: gap });
    topH = r.height / L.sc + gap;
  }
  // bottom: selection line, board list, status row, tray
  const mirrorOn = !!settings.boardMirror;
  // The board list takes what the playfield can spare (it keeps at least 40 % of the height).
  const rest = lastHeight.get("game-rest") ?? 200;
  const mirrorH = Math.max(72, Math.min(240, L.lh * 0.3, L.lh * 0.6 - rest));
  const desc = describeSelection();
  const b = ui.place("center-bottom", { anchor: "bottom-start", x: cx, y: pad }, () => {
    para(desc || " ", cw, "selection-desc", "selection-desc");
    if (mirrorOn) boardMirror(cw, L.shortLand ? Math.min(mirrorH, L.lh * 0.3) : mirrorH);
    if (!L.phone) statusRow(cw);
    tray(L, cw);
  }, { width: cw, spacing: L.phone ? 6 : 6 });
  const bottomH = b.height / L.sc + gap;
  lastHeight.set("game-rest", topH + bottomH + 2 * pad - (mirrorOn ? mirrorH + 6 : 0));
  // the playfield between them
  const py = pad + topH;
  const fieldH = Math.max(40, L.lh - py - pad - bottomH);
  const X = (L.ox + cx) * L.sc, Y = (L.oy + py) * L.sc, Wd = cw * L.sc, Hd = fieldH * L.sc;
  render.setPlayfield(X, Y, Wd, Hd, f.width, f.height);
  // the page around the playfield (the 3D view fills the window behind the UI)
  const bg = PAPER.bg;
  draw.rect(0, 0, f.width, Y, bg);
  draw.rect(0, Y + Hd, f.width, f.height - Y - Hd, bg);
  draw.rect(0, Y, X, Hd, bg);
  draw.rect(X + Wd, Y, f.width - X - Wd, Hd, bg);
  draw.strokeRoundRect(X, Y, Wd, Hd, 10 * L.sc, PAPER.line, Math.max(1, L.sc));
  tileTags(L, X, Y, Wd, Hd);
}

/** A tag on every tile: its name, and price or owner; ★ marks a deed the album still needs. */
function tileTags(L: Layout, X: number, Y: number, w: number, h: number): void {
  if (!sess || app.overlays.length) return;
  const st = sess.state;
  const me = playerForBoard(st);
  const size = (L.phone ? 9 : 12) * L.sc;
  const needed = new Set(st.cfg.album.filter((pg) => pg.type === "district" && !G.pageProgress(st, pg, me).done).map((pg) => pg.d));
  for (const a of render.tileAnchors()) {
    const t = st.cfg.tiles[a.idx];
    if (!t || t.t === "start") continue;
    const owner = t.t === "prop" ? R.ownerOf(st, a.idx) : null;
    const lines = [t.t === "prop" ? (!owner && needed.has(t.d) || owner && owner !== me && needed.has(t.d) ? "★ " : "") + tileLabel(t, a.idx) : tileKindLabel(t)];
    if (t.t === "prop") lines.push(owner ? (owner === me ? "✓ " + tr("You") : actorName(st, owner)) : String(t.price));
    const bw = Math.max(...lines.map((s) => draw.measureText(s, { size }).width)) + 6 * L.sc;
    const bh = lines.length * size * 1.25 + 3 * L.sc;
    const x = Math.min(X + w - bw, Math.max(X, a.x - bw / 2));
    const y = Math.min(Y + h - bh, Math.max(Y, a.y));
    draw.roundRect(x, y, bw, bh, 4 * L.sc, PAPER.bg);
    if (owner) draw.strokeRoundRect(x, y, bw, bh, 4 * L.sc, `#${render.actorColor(owner).toString(16).padStart(6, "0")}`, 2 * L.sc);
    lines.forEach((s, i) => draw.text(s, x + bw / 2, y + 2 * L.sc + i * size * 1.25, { size, color: PAPER.ink, align: "center" }));
  }
}

// ------------------------------------------------------------------ results
function resultsScreen(L: Layout): void {
  const r = app.results;
  if (!r) { toTitle(); return; }
  const s = r.s;
  if (s.seats) {
    const winners = s.terminal?.winners ?? [];
    const names = winners.map((id) => actorName(s, id)).join(" & ");
    screen("table-results", L, 580, (w) => {
      heading("h1-small", winners.length ? tr("Album complete!") : tr("Round over"), w, "results-headline", true);
      if (names) para(tr("Winner: {name}", { name: names }), w, "body", "table-winner", true);
      for (const id of s.seats!) {
        if (s.cfg.sharedAlbum && s[id]!.bot) continue;
        const count = Object.keys(R.completedPages(s, id)).length;
        para(tr("{name}: {n}/{total} album pages", { name: actorName(s, id), n: count, total: s.cfg.album.length }), w, "body", `table-result-${id}`, true);
      }
      flow("table-results-actions", [
        { id: "btn-results-retry", text: tr("Retry"), act: retry },
        { id: "btn-results-menu", text: tr("Modes"), act: toModes },
        { id: "btn-results-title", text: tr("Title"), act: toTitle },
      ], w);
    }, true);
    return;
  }
  const won = !!s.terminal?.won;
  screen("results", L, 640, (w) => {
    heading(L.lw <= 560 ? "h1-small" : "h1", won ? tr("Album complete!") : tr("Round over"), w, "results-headline", true);
    const spare = Math.max(0, s.cfg.turnLimit - s.turn);
    const reasons: Record<string, string> = {
      "album-complete": tr(spare === 1 ? "Every album page finished with {n} turn to spare." : "Every album page finished with {n} turns to spare.", { n: spare }),
      "turn-limit": tr("The turn limit ran out."),
      "time-up": tr("The clock ran out."),
      resigned: tr("You resigned."),
      "rival-album": tr("Winner: {name}", { name: s.rival?.name ?? "" }),
    };
    para(reasons[s.terminal?.reason ?? ""] ?? "", w, "body", "results-reason", true);
    const bw = Math.min(w, 360);
    const rows: [string, number][] = [
      [tr("Rent collected"), s.score.rent], [tr("Salary"), s.score.salary], [tr("Album bonuses"), s.score.album],
      [tr("Property value"), s.score.property], [tr("Coins in hand"), s.score.coins], [tr("Turn bonus"), s.score.turnsBonus], [tr("Time bonus"), s.score.timeBonus],
    ];
    ui.column("results-breakdown", () => {
      rows.forEach(([k, v], i) => ui.row(`bd-${i}`, () => { para(k, bw - 90, "bd-label"); ui.spacer(); ui.style(__l10nStyle("bd-value")).label(String(v)); }, { style: "breakdown-row", width: bw, align: "center" }));
      ui.row("bd-total", () => { ui.style(__l10nStyle("bd-strong")).label(tr("Total")); ui.spacer(); ui.style(__l10nStyle("bd-strong")).id("results-total").label(String(s.score.total)); }, { style: "breakdown-total", width: bw, align: "center" });
    }, { width: bw, spacing: 0 });
    if (r.unlocked.length) {
      ui.column("results-ach", () => {
        for (const k of r.unlocked) ui.row(`ach-${k}`, () => { glyph("medal", 16, PAPER.accent); ui.label(achievementName(k)); }, { style: "ach-chip", spacing: 6, align: "center" });
      }, { spacing: 6, align: "center", width: w });
    }
    const next = nextJourney();
    para(next ? tr("Next: {name}", { name: tr(next.name) }) : won ? tr("Well played.") : tr("Try a different approach — undo and hints are available in practice."), w, "muted", "results-progress", true);
    if (app.lb) para(tr(`starhermit.${app.lb.state}`, app.lb.state === "leaderboardRank" ? { rank: app.lb.rank ?? "" } : null), w, "muted", "results-server", true);
    const btns: Btn[] = [];
    if (next) btns.push({ id: "btn-results-next", text: tr("Next: {name}", { name: tr(next.name) }), style: ["btn", "btn-primary"], act: () => startGame(next, "journey") });
    btns.push({ id: "btn-results-retry", text: tr("Retry"), act: retry });
    btns.push({ id: "btn-results-menu", text: tr("Modes"), act: toModes });
    btns.push({ id: "btn-results-title", text: tr("Title"), act: toTitle });
    flow("results-buttons", btns, w);
  }, true, resultsArt && L.lh > 560 ? (pw) => art("results-art", resultsArt, pw, Math.min(L.lh * (L.lw <= 560 ? 0.16 : 0.24), 180, pw / 3), 0.45) : undefined);
}

// ------------------------------------------------------------------ dialogs
function dialogFrame(label: string, L: Layout, maxW: number, build: (w: number) => void, onClose: () => void = () => closeOverlay()): void {
  const w = Math.min(maxW, L.lw - 24) - 48;
  const avail = L.lh - 24 - 48;
  const h = lastHeight.get(`dlg-${label}`) ?? 0;
  const body = (): void => {
    const r = ui.column(`${label}-body`, () => build(w), { spacing: 10, width: w });
    lastHeight.set(`dlg-${label}`, r.height / L.sc);
  };
  // A dialog opens at its top (heading visible), whatever it focuses.
  const fresh = frame().frame - app.openedFrame <= 4;
  const open = ui.dialog(label, "", true, () => {
    if (h > avail) ui.scrollArea(`${label}-scroll`, { width: w + 14, height: avail }, body, fresh ? { scrollTo: { top: 0 } } : undefined);
    else body();
  });
  // The Escape (or East) that opened it must not close it the same frame.
  if (!open && frame().frame !== app.openedFrame) onClose();
}
function overlays(L: Layout): void {
  // Each open dialog is drawn, innermost last (Settings over Pause).
  for (const o of app.overlays) {
    const top = o === topOverlay();
    if (!top) continue; // input reaches only the innermost; the outer one reopens when it closes
    switch (o) {
      case "setup": setupDialog(L); break;
      case "pause": pauseDialog(L); break;
      case "settings": settingsDialog(L); break;
      case "help": helpDialog(L); break;
      case "achievements": achievementsDialog(L); break;
      case "boards": boardsDialog(L); break;
      case "friends": friendsDialog(L); break;
      case "handoff":
        if (sess) dialogFrame("overlay-handoff", L, 420, (w) => {
          heading("h2", tr("Pass the device to {name}", { name: actorName(sess!.state, R.activeActor(sess!.state)) }), w);
          button({ id: "btn-next-seat", text: tr("Ready"), style: ["btn", "btn-primary"], act: () => closeOverlay("handoff") }, w);
        });
        break;
      case "trade": tradeDialog(L); break;
      case "album":
        if (!sess) { closeOverlay(); break; }
        dialogFrame("drawer-album", L, 320, (w) => {
          albumRail(w);
          button({ id: "btn-album-close", text: tr("Close album"), act: () => closeOverlay() }, w);
        });
        break;
      case "news":
        if (!sess) { closeOverlay(); break; }
        dialogFrame("drawer-news", L, 340, (w) => {
          newsRail(w - 10, Math.min(360, L.lh * 0.5));
          button({ id: "btn-news-close", text: tr("Close news"), act: () => closeOverlay() }, w);
        });
        break;
    }
  }
}

function tradeDialog(L: Layout): void {
  const s = sess?.state;
  if (!s?.seats) { closeOverlay("trade"); return; }
  dialogFrame("overlay-trade", L, 480, (w) => {
    heading("h2", tr("Trade stickers"), w);
    const offer = s.trade;
    if (offer) {
      para(tr("{from} offers {give} to {to} for {want}.", {
        from: actorName(s, offer.from), to: actorName(s, offer.to), give: stickerName(offer.give), want: stickerName(offer.want),
      }), w, "body");
      const buttons: Btn[] = [];
      if (app.onlineSeat === null || app.onlineSeat === offer.to) {
        buttons.push({ id: "btn-trade-accept", text: tr("Accept trade"), style: ["btn", "btn-primary"], act: () => answerTrade(true) });
        buttons.push({ id: "btn-trade-decline", text: tr("Decline trade"), act: () => answerTrade(false) });
      }
      if (app.onlineSeat === null || app.onlineSeat === offer.from) buttons.push({ id: "btn-trade-cancel", text: tr("Cancel"), act: cancelTrade });
      flow("trade-answer", buttons, w);
      return;
    }
    const from = R.activeActor(s);
    const targets = s.seats!.filter((id) => id !== from && !s[id]!.bot);
    if (!app.tradeTo || !targets.includes(app.tradeTo)) app.tradeTo = targets[0] ?? null;
    const target = app.tradeTo;
    if (targets.length && target) {
      selectRow("trade-to", tr("Trade with"), w, targets.indexOf(target), targets.map((id) => actorName(s, id)), (i) => { app.tradeTo = targets[i] ?? null; });
      const holdings = s[target]!.collection;
      const duplicates = R.STICKER_IDS.filter((key) => (s[from]!.collection?.[key] ?? 0) > 1
        && R.STICKER_IDS.some((other) => other !== key && (holdings?.[other] ?? 0) > 0));
      if (!app.tradeGive || !duplicates.includes(app.tradeGive)) app.tradeGive = duplicates[0] ?? null;
      const requests = R.STICKER_IDS.filter((key) => (holdings?.[key] ?? 0) > 0 && key !== app.tradeGive);
      if (!app.tradeWant || !requests.includes(app.tradeWant)) app.tradeWant = requests[0] ?? null;
      if (app.tradeGive && app.tradeWant) {
        selectRow("trade-give", tr("Give a duplicate"), w, duplicates.indexOf(app.tradeGive), duplicates.map(stickerName), (i) => { app.tradeGive = duplicates[i] ?? null; });
        selectRow("trade-want", tr("Ask for"), w, requests.indexOf(app.tradeWant), requests.map(stickerName), (i) => { app.tradeWant = requests[i] ?? null; });
      } else para(tr("Collect a duplicate and choose a different sticker the other player holds."), w, "muted");
    }
    flow("trade-compose", [
      { id: "btn-trade-offer", text: tr("Offer trade"), style: ["btn", "btn-primary"], disabled: !app.tradeGive || !app.tradeWant || !app.tradeTo, act: sendTrade },
      { id: "btn-trade-close", text: tr("Close"), act: () => closeOverlay("trade") },
    ], w);
  }, cancelTrade);
}

function setupDialog(L: Layout): void {
  const cfg = configuredSetup();
  if (!cfg) { closeOverlay(); return; }
  const mode = app.setupMode;
  dialogFrame("overlay-setup", L, 560, (w) => {
    heading("h2", cfgName(cfg), w, "setup-title");
    const mapName = tr(C.MAPS.find((map) => map.id === app.setupMap)!.name);
    if (mode === "practice") {
      const formats = [tr("One rival"), tr("Two rivals"), tr("Three rivals"), tr("2 players · pass and play"), tr("3 players · pass and play"), tr("4 players · pass and play"), tr("2 players · shared album")];
      if (L.phone) {
        para(tr("Table format"), w, "field-label");
        app.setupTable = ui.id("setup-table").select(tr("Table format"), app.setupTable, formats);
      } else selectRow("setup-table", tr("Table format"), w, app.setupTable, formats, (i) => { app.setupTable = i; });
      const feature = C.featuredMap(today());
      selectRow("setup-map", tr("City map"), w, C.MAPS.findIndex((map) => map.id === app.setupMap), C.MAPS.map((map) => tr(map.name)), (i) => {
        const map = C.MAPS[i];
        if (map) app.setupMap = map.id;
      });
      if (app.setupMap === feature) para(tr("Featured this month"), w, "muted");
    } else if (mode === "daily") {
      para(tr("City map: {map}", { map: mapName }), w, "muted");
    }
    selectRow("setup-token", tr("Token"), w, C.TOKENS.findIndex((token) => token.id === app.setupPawn), C.TOKENS.map((token) => tr(token.name)), (i) => {
      const token = C.TOKENS[i];
      if (token) app.setupPawn = token.id;
    });
    selectRow("setup-die", tr("Die set"), w, C.DIE_SETS.findIndex((die) => die.id === app.setupDie), C.DIE_SETS.map((die) => tr(die.name)), (i) => {
      const die = C.DIE_SETS[i];
      if (die) app.setupDie = die.id;
    });
    const assists: string[] = [];
    if (cfg.mechanics.undo) assists.push(tr("Undo"));
    if (cfg.mechanics.hint) assists.push(tr("Hint"));
    const rows: [string, string][] = [
      [tr("Rules"), describeRules(cfg)],
      [tr("Expected duration"), cfg.par ? tr("~{n} min", { n: Math.ceil((cfg.par.timeSec || 420) / 60) }) : "—"],
      [tr("Players"), cfg.seats ? tr("{n} seats", { n: cfg.seats.length }) : cfg.rival ? tr("You vs {name} (local deterministic rival)", { name: cfg.rival.name }) : tr("Solo")],
      [tr("Assists"), assists.join(" ") || tr("None")],
      [tr("Ranked"), mode === "daily" || mode === "challenge" ? tr("Yes") : tr("No (progress only)")],
    ];
    if (cfg.intro) rows.push([tr("Briefing"), tr(cfg.intro)]);
    for (const [k, v] of rows) {
      ui.column(`setup-${k}`, () => { para(k, w, "dt"); para(v, w, "dd"); }, { spacing: 2, width: w });
    }
    flow("setup-buttons", [
      { id: "btn-setup-start", text: tr("Start"), style: ["btn", "btn-primary"], act: startFromSetup },
      { id: "btn-setup-cancel", text: tr("Cancel"), act: () => closeOverlay() },
    ], w);
  });
}
function pauseDialog(L: Layout): void {
  dialogFrame("overlay-pause", L, 380, (w) => {
    heading("h2", tr("Paused"), w, "pause-h");
    button({ id: "btn-resume", text: tr("Resume"), style: ["btn", "btn-primary"], act: resumeGame }, w);
    button({ id: "btn-pause-settings", text: tr("Settings"), act: () => openOverlay("settings") }, w);
    button({ id: "btn-pause-help", text: tr("Help"), act: () => openOverlay("help") }, w);
    button({ id: "btn-leave", text: tr("Leave round"), act: leaveRound }, w);
  }, resumeGame);
}
function check(key: "captions" | "leftHanded" | "haptics" | "boardMirror" | "confirmMoves", label: string): void {
  const cur = !!settings[key];
  const next = ui.id(`set-${key}`).checkbox(label, cur);
  if (next !== cur) platform.setSetting(key, next);
}
function fieldset(id: string, legend: string, w: number, build: (inner: number) => void): void {
  ui.column(id, () => { ui.style(__l10nStyle("legend")).label(legend); build(w - 30); }, { style: "fieldset", width: w, spacing: 6 });
}
function selectRow(id: string, label: string, w: number, index: number, options: (string | ui.SelectOption)[], set: (i: number) => void): void {
  ui.row(`${id}-row`, () => {
    para(label, Math.max(80, w * 0.42), "field-label");
    ui.spacer();
    const next = ui.id(id).select(label, index, options);
    if (next !== index) set(next);
  }, { width: w, align: "center", spacing: 10 });
}
function settingsDialog(L: Layout): void {
  dialogFrame("overlay-settings", L, 560, (w) => {
    heading("h2", tr("Settings"), w, "settings-h");
    fieldset("fs-audio", tr("Audio"), w, (inner) => {
      para(tr("Music, effects and voice volumes and mute are set in the StarHermit Options (F1)."), inner, "muted");
      button({ id: "btn-options-audio", text: tr("Open Options"), act: () => __l10nOptions() });
      check("captions", tr("Captions for sounds"));
    });
    fieldset("fs-graphics", tr("Graphics"), w, (inner) => {
      para(tr("Graphics quality, render scale and the frame rate are set in the StarHermit Options (F1)."), inner, "muted");
      const st = totalStars();
      const ids = C.THEMES.map((t) => t.id);
      const opts = C.THEMES.map((t) => {
        const locked = st < (t.unlockStars || 0);
        return { text: tr(t.name) + (t.unlockStars > 0 ? ` (${t.unlockStars}★${locked ? " — " + tr("locked") : ""})` : ""), disabled: locked };
      });
      selectRow("set-theme", tr("Theme"), inner, Math.max(0, ids.indexOf(settings.theme)), opts, (i) => { if (!opts[i]!.disabled) platform.setSetting("theme", ids[i]!); });
      const pal = ["standard", "high-visibility"];
      selectRow("set-palette", tr("Color palette"), inner, Math.max(0, pal.indexOf(settings.colorPalette)), [tr("Standard"), tr("High visibility")], (i) => platform.setSetting("colorPalette", pal[i]!));
    });
    fieldset("fs-a11y", tr("Accessibility & controls"), w, (inner) => {
      check("leftHanded", tr("Left-handed controls"));
      check("haptics", tr("Haptics"));
      check("boardMirror", tr("Always show board list"));
      check("confirmMoves", tr("Confirm buys and builds"));
      para(tr("Reduced motion, high contrast and text size are set in the StarHermit Options (F1)."), inner, "muted");
      button({ id: "btn-rebind", text: tr("Change keys and buttons"), act: () => requestRebind() });
    });
    button({ id: "btn-settings-close", text: tr("Done"), style: ["btn", "btn-primary"], act: () => closeOverlay("settings") });
  });
}
function card(id: string, title: string, text: string, w: number): void {
  ui.column(id, () => { para(title, w - 26, "rule-title"); para(text, w - 26, "rule-text"); }, { style: "rule-card", width: w, spacing: 4 });
}
function helpDialog(L: Layout): void {
  dialogFrame("overlay-help", L, 720, (w) => {
    heading("h2", tr("How to play"), w, "help-h");
    const cols = w >= 440 ? 2 : 1;
    const cw = (w - 10 * (cols - 1)) / cols;
    const k = kbd;
    const cards: [string, string][] = [
      [tr("Goal"), tr("Roll to move around the city circuit. Buy properties, collect bonuses and stickers, build upgrades, and complete every album page before the limits.")],
      [tr("Tiles"), tr("Colored stripe = property district (icon + label in the album). Green = bonus, red = toll, blue = chance card, purple = sticker, park = safe rest.")],
      [tr("Rival"), tr("Your rival alternates turns with you. They pay rent on your buildings but can never buy property in album districts — your set progress is protected.")],
      [k("confirm"), tr("Confirm: roll the die, or buy when a deed is offered")],
      [k("prev") + " · " + k("next"), tr("Move the selection around the board")],
      [k("buy"), tr("Buy the offered property")],
      [k("skip"), tr("Skip the offered property")],
      [k("undo"), tr("Undo (where allowed)")],
      [k("hint"), tr("Hint")],
      [k("cancel") + " · " + k("pause"), tr("Pause / close panel")],
      [k("settle"), tr("Skip animations (settle the board)")],
    ];
    if (sess) {
      const acts = G.legalActions(sess.state);
      const names: Record<string, string> = { roll: N("roll"), buy: N("buy"), skip: N("skip"), build: N("build"), resign: N("resign"), timeout: N("timeout") };
      const list = acts.map((a) => a.type === "build" ? tr("build on {tile} ({cost})", { tile: tileLabel(sess!.state.cfg.tiles[a.tile!], a.tile!), cost: a.cost ?? 0 }) : names[a.type] ? tr(names[a.type]!) : a.type).join(", ") || tr("none");
      cards.push([tr("Right now"), tr("Legal actions: {list}", { list })]);
    }
    for (let i = 0; i < cards.length; i += cols) {
      ui.row(`help-r${i}`, () => { cards.slice(i, i + cols).forEach(([t, x], j) => card(`help-${i + j}`, t, x, cw)); }, { spacing: 10, align: "stretch" });
    }
    button({ id: "btn-help-close", text: tr("Close"), style: ["btn", "btn-primary"], act: () => closeOverlay("help") });
  });
}
function achievementsDialog(L: Layout): void {
  const p = progress();
  dialogFrame("overlay-achievements", L, 560, (w) => {
    heading("h2", tr("Achievements"), w, "ach-h");
    for (const a of C.ACHIEVEMENTS) {
      const got = !!p.achievements[a.key];
      ui.row(`ach-${a.key}`, () => {
        para(tr(a.name) + " — " + tr(a.desc), w - 30, "body");
        if (got) glyph("check", 16, PAPER.ink, tr("unlocked"));
      }, { style: got ? "ach-got" : "ach", width: w, spacing: 8, align: "center" });
    }
    button({ id: "btn-achievements-close", text: tr("Close"), style: ["btn", "btn-primary"], act: () => closeOverlay("achievements") });
  });
}
function boardsDialog(L: Layout): void {
  dialogFrame("overlay-boards", L, 560, (w) => {
    heading("h2", tr("Leaderboards"), w, "boards-h");
    const rows = app.boardRows;
    if (rows && rows.length) {
      heading("h3", tr("Platform board"), w);
      rows.forEach((e, i) => para(`#${i + 1} ${e.score} — ${e.name}`, w, "body", `board-${i}`));
      para(tr("— local results below —"), w, "muted");
    }
    const sorted = S.sortEntries(S.loadBoards().entries).slice(0, 20);
    if (!sorted.length) { if (!rows || !rows.length) para(tr("No results yet — play a round!"), w, "body", "boards-empty"); }
    else sorted.forEach((e, i) => para(`#${i + 1} ${tr("{n} pts", { n: e.score })} — ${e.configId}${e.won ? " (" + tr("won") + ")" : ""} · ${fmtTime(e.durationMs)}`, w, "body", `local-${i}`));
    button({ id: "btn-boards-close", text: tr("Close"), style: ["btn", "btn-primary"], act: () => closeOverlay("boards") });
  });
}
function friendsDialog(L: Layout): void {
  const p = progress();
  dialogFrame("overlay-friends", L, 480, (w) => {
    heading("h2", tr("Friends"), w, "friends-h");
    if (sess && sess.state.rival) para(sess.state.rival.name + " " + tr("(rival on this board): {coins}", { coins: fmtCoins(sess.state.rival.coins) }), w, "body");
    para(tr("You") + ": " + tr("{wins} wins, {stages} stages cleared", { wins: p.stats.wins, stages: Object.keys(p.journeyStars).length }), w, "body");
    for (const e of S.loadBoards().entries.slice(-5).reverse()) para(tr("Session {id}: {n} pts on {config}", { id: e.sessionId, n: e.score, config: e.configId }), w, "body");
    button({ id: "btn-friends-close", text: tr("Close"), style: ["btn", "btn-primary"], act: () => closeOverlay("friends") });
  });
}

// ------------------------------------------------------------------ captions
function captionStrip(L: Layout, playing: boolean): void {
  const bottom = playing ? (L.phone ? 230 : 130) : 20;
  if (app.caption) {
    const text = tr(app.caption.text);
    ui.place("captions", { anchor: "bottom", y: bottom + (toastUp() ? 56 : 0) + 4 }, () => {
      ui.row("caption-row", () => { glyph("note", 12, "#ffffff"); ui.style(__l10nStyle({ text: { color: "#ffffff", size: 14.4 } })).id("caption-text").label(text); }, { spacing: 4, align: "center" });
    }, { style: "captions" });
  }
}

export function drawScreens(): void {
  if (!(topOverlay() === "help")) { drawScreensImmediate(); return; }
  const actions = ["prev","next","confirm","buy","skip","undo","hint","settle","pause","cancel"];
  const version = JSON.stringify([(app as any).settings ?? (app as any).options ?? {}, (platform as any).options ?? {}, actions.map((action) => bindings(action))]);
  ui.retain!("help-screen", version, drawScreensImmediate);
}
