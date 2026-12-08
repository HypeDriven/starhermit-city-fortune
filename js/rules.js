/* City Fortune — pure deterministic rules engine.
 * No rendering, no DOM, no Date.now(): every transition derives from
 * (state, command) only. Usable from browser (window.CFRules) and Node.
 *
 * Core loop: roll the die, move around the city circuit, resolve the
 * landing tile (buy property, pay rent, draw a card, collect bonuses),
 * spend coins on building upgrades between rolls, and complete the album
 * pages before the turn limit. A deterministic rival ("friend board")
 * takes alternating turns on the same circuit; it can contest unprotected
 * property and pays you rent, but it can never buy property that belongs
 * to an album district page (protected progress).
 */
(function (root, factory) {
  var RNG = (typeof module === 'object' && module.exports) ? require('./rng.js') : root.CFRNG;
  var api = factory(RNG);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CFRules = api;
})(typeof self !== 'undefined' ? self : this, function (RNG) {
  'use strict';

  var STATE_VERSION = 1;
  var MAX_LEVEL = 3;          // 1 = owned, 2 and 3 = building upgrades
  var CARD_DEPTH_CAP = 4;     // bound on card → move → card chains
  var TURN_BONUS_PT = 10;     // win bonus per unused turn
  var TIME_PT_PER_SEC = 5;    // win bonus per second under par time

  var TERMINAL = {
    ALBUM: 'album-complete',
    TURNS: 'turn-limit',
    TIME: 'time-up',
    RESIGN: 'resigned'
  };

  var INVALID = {
    ENDED: 'game-ended',
    PHASE: 'wrong-phase',
    BAD_CMD: 'unknown-command',
    BAD_SHAPE: 'malformed-command',
    BAD_TILE: 'bad-tile',
    UNAFFORDABLE: 'unaffordable',
    NOT_OWNED: 'not-owned',
    MAX_LEVEL: 'max-level'
  };

  // ---------- chance cards (fixed definitions; decks are authored in content) ----------
  var CARD_DEFS = {
    grant:    { id: 'grant',    name: 'City Grant',   text: 'Collect 120 coins.' },
    fine:     { id: 'fine',     name: 'Parking Fine', text: 'Pay 80 coins.' },
    advance:  { id: 'advance',  name: 'Tailwind',     text: 'Move forward 3 tiles and resolve it.' },
    setback:  { id: 'setback',  name: 'Detour',       text: 'Move back 2 tiles and resolve it.' },
    dividend: { id: 'dividend', name: 'Dividends',    text: 'Collect 30 coins per property you own.' },
    repair:   { id: 'repair',   name: 'Repairs',      text: 'Pay 25 coins per building level you own.' },
    tram:     { id: 'tram',     name: 'Express Tram', text: 'Ride to Start and collect your salary.' },
    'skip-turn': { id: 'skip-turn', name: 'Road Closure', text: 'Skip your next roll.' },
    shutdown: { id: 'shutdown', name: 'Building Inspection', text: 'Remove one level from a rival’s building.' },
    heist:    { id: 'heist', name: 'Bank Heist', text: 'Take 20% of a rival’s coins, up to 40.' }
  };

  // ---------- helpers ----------

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // Stable stringify: object keys sorted recursively → canonical hashing.
  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) {
      var out = '[';
      for (var i = 0; i < v.length; i++) out += (i ? ',' : '') + stableStringify(v[i]);
      return out + ']';
    }
    var keys = Object.keys(v).sort(), s = '{';
    for (var k = 0; k < keys.length; k++) {
      s += (k ? ',' : '') + JSON.stringify(keys[k]) + ':' + stableStringify(v[keys[k]]);
    }
    return s + '}';
  }

  function hashState(state) {
    var copy = clone(state);
    delete copy.events;
    return RNG.hashString(stableStringify(copy));
  }

  function otherSide(who) { return who === 'you' ? 'rival' : 'you'; }

  function actorIds(state) {
    return (state.seats || ['you', 'rival']).filter(function (id) { return !!state[id]; });
  }

  var TABLE_SEATS = ['you', 'rival', 'seat3', 'seat4'];
  var STICKER_IDS = ['harbor', 'garden', 'market', 'lantern'];

  function activeActor(state) { return state.activeSide || 'you'; }
  function isBot(state, id) { return state.seats ? state[id].bot === true : id !== 'you'; }
  function albumTeam(state, id) {
    return state.cfg.sharedAlbum && !isBot(state, id)
      ? state.seats.filter(function (seat) { return !isBot(state, seat); }) : [id];
  }
  function completedPages(state, id) {
    return state.seats ? state[albumTeam(state, id)[0]].albumDone : state.albumDone;
  }

  function ownerOf(state, tileIdx) {
    return actorIds(state).find(function (id) { return state[id].props[tileIdx] != null; }) || null;
  }

  function buildCost(price, fromLevel) {
    if (fromLevel === 1) return Math.ceil(price * 0.6);
    if (fromLevel === 2) return Math.ceil(price * 0.8);
    return 0;
  }

  function investedValue(tile, level) { // price + all build costs paid
    var v = tile.price;
    for (var l = 1; l < level; l++) v += buildCost(tile.price, l);
    return v;
  }

  function netWorth(state, who) {
    var side = state[who];
    if (!side) return 0;
    var w = side.coins;
    for (var idx in side.props) w += investedValue(state.cfg.tiles[idx], side.props[idx]);
    return w;
  }

  // Districts referenced by album district pages: the rival may never buy
  // these, so friend-board interaction cannot destroy protected progress.
  function protectedDistricts(cfg) {
    var set = {};
    (cfg.album || []).forEach(function (p) { if (p.type === 'district') set[p.d] = true; });
    return set;
  }

  function districtTileIndexes(cfg, d) {
    var out = [];
    cfg.tiles.forEach(function (t, i) { if (t.t === 'prop' && t.d === d) out.push(i); });
    return out;
  }

  // ---------- album pages ----------

  function pageProgress(state, page, id) {
    id = id || activeActor(state);
    var have = 0, need = page.count || 0;
    var team = albumTeam(state, id);
    if (page.type === 'district') {
      var idxs = districtTileIndexes(state.cfg, page.d);
      need = idxs.length;
      idxs.forEach(function (i) { if (team.indexOf(ownerOf(state, i)) >= 0) have++; });
    } else if (page.type === 'deeds') {
      team.forEach(function (seat) { have += Object.keys(state[seat].props).length; });
    } else if (page.type === 'upgrades') {
      team.forEach(function (seat) { for (var idx in state[seat].props) have += state[seat].props[idx] - 1; });
    } else if (page.type === 'laps') {
      team.forEach(function (seat) { have += state[seat].laps; });
    } else if (page.type === 'stickers') {
      if (state.seats) {
        have = STICKER_IDS.filter(function (style) { return team.some(function (seat) { return state[seat].collection[style] > 0; }); }).length;
      } else have = state.you.stickers;
    } else if (page.type === 'rent') {
      have = state.seats ? team.reduce(function (sum, seat) { return sum + state[seat].rentCollected; }, 0) : state.stats.rentCollected;
    }
    return { have: have, need: need, done: have >= need };
  }

  // Marks newly completed pages; returns true when every page is done.
  function checkAlbum(state, events) {
    var all = true;
    (state.cfg.album || []).forEach(function (p) {
      if (state.albumDone[p.id]) return;
      var prog = pageProgress(state, p);
      if (prog.done) {
        state.albumDone[p.id] = true;
        state.albumBonus += p.bonus;
        events.push({ type: 'page-complete', page: p.id, name: p.name, bonus: p.bonus });
      }
    });
    (state.cfg.album || []).forEach(function (p) { if (!state.albumDone[p.id]) all = false; });
    return all && (state.cfg.album || []).length > 0;
  }

  // Contested boards: the rival wins by holding all properties (all but one in practice).
  function rivalGoal(cfg) {
    if (!cfg.contest) return 0;
    var n = cfg.tiles.filter(function (t) { return t.t === 'prop'; }).length;
    return Math.max(3, cfg.kind === 'practice' ? n - 1 : n);
  }

  // ---------- game creation ----------

  // cfg: { id, version, kind, seed, name, tiles:[], album:[], cards:[],
  //        dice, turnLimit, timeLimitSec, startCoins, salary,
  //        rival:{name} | null, rivalReserve, par:{turns,timeSec},
  //        mechanics:{undo,hint} }
  function createGame(cfg) {
    var seed = cfg.seed >>> 0;
    var rng = RNG.derive(seed, RNG.STREAM_RULES);
    var state = {
      v: STATE_VERSION,
      cfg: clone(cfg),
      seed: seed,
      rngState: 0,
      tick: 0,
      turn: 0,
      phase: 'roll', // 'roll' | 'buy'
      you: { pos: 0, coins: cfg.startCoins, laps: 0, stickers: 0, props: {} },
      rival: cfg.rival ? { name: cfg.rival.name, pos: 0, coins: cfg.startCoins, laps: 0, props: {} } : null,
      deck: rng.shuffle((cfg.cards || []).slice()),
      discard: [],
      pending: null,
      albumDone: {},
      albumBonus: 0,
      stats: { rentCollected: 0, rentPaid: 0, salary: 0, bonuses: 0, tolls: 0, builds: 0 },
      score: { rent: 0, salary: 0, album: 0, property: 0, coins: 0, turnsBonus: 0, timeBonus: 0, total: 0 },
      elapsedMs: 0,
      terminal: null,
      events: []
    };
    state.rngState = rng.state;
    if (Array.isArray(cfg.seats) && cfg.seats.length >= 2 && cfg.seats.length <= TABLE_SEATS.length) {
      state.seats = TABLE_SEATS.slice(0, cfg.seats.length);
      state.activeSide = state.seats[0];
      state.stickerDraws = 0;
      state.trade = null;
      state.seats.forEach(function (id, index) {
        var seat = cfg.seats[index];
        state[id] = { name: seat.name, bot: index > 0 && seat.bot === true, pos: 0, coins: cfg.startCoins, laps: 0,
          stickers: 0, props: {}, collection: {}, rentCollected: 0, albumDone: {}, albumBonus: 0 };
      });
    }
    return state;
  }

  // ---------- movement & tile resolution ----------

  function moveActor(state, who, n, events) {
    var side = state[who];
    var len = state.cfg.tiles.length;
    var from = side.pos;
    var to = ((from + n) % len + len) % len;
    if (n > 0 && from + n >= len) {
      side.laps++;
      side.coins += state.cfg.salary;
      if (who === 'you') state.stats.salary += state.cfg.salary;
      events.push({ type: 'lap', who: who, laps: side.laps, salary: state.cfg.salary });
    }
    side.pos = to;
    return to;
  }

  function markSkipRoll(state, who, events) {
    if (state[who].skipRoll) return;
    state[who].skipRoll = true;
    events.push({ type: 'skip-scheduled', who: who });
  }

  function rollActor(state, who, events, rng) {
    if (state[who].skipRoll) {
      delete state[who].skipRoll;
      events.push({ type: 'turn-skipped', who: who });
      return false;
    }
    var die = rng.range(1, state.cfg.dice || 6);
    events.push({ type: 'roll', who: who, die: die, from: state[who].pos });
    moveActor(state, who, die, events);
    resolveLanding(state, who, 0, events, rng);
    return true;
  }

  function applyShutdown(state, who, owner, idx, events) {
    if (albumTeam(state, who).indexOf(owner) >= 0) return;
    var level = state[owner].props[idx];
    if (level <= 1) return;
    // Only buildings lose a level. Deeds and previously completed pages remain.
    state[owner].props[idx] = level - 1;
    events.push({ type: 'shutdown', who: who, to: owner, tile: idx, level: level - 1 });
  }

  function inspectBuilding(state, who, events) {
    var target = null;
    var team = albumTeam(state, who);
    actorIds(state).forEach(function (id) {
      if (team.indexOf(id) >= 0) return;
      Object.keys(state[id].props).map(Number).forEach(function (idx) {
        var level = state[id].props[idx];
        if (level > 1 && (!target || level > target.level)) target = { owner: id, idx: idx, level: level };
      });
    });
    if (target) applyShutdown(state, who, target.owner, target.idx, events);
    else events.push({ type: 'shutdown-empty', who: who });
  }

  function applyHeist(state, who, ratio, cap, events) {
    var victim = null;
    var team = albumTeam(state, who);
    actorIds(state).forEach(function (id) {
      if (team.indexOf(id) < 0 && (!victim || state[id].coins > state[victim].coins)) victim = id;
    });
    var balance = victim ? state[victim].coins : 0;
    var share = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.2));
    var limit = Math.max(0, Math.floor(Number.isFinite(cap) ? cap : 40));
    var amount = Math.min(limit, Math.floor(balance * share));
    if (amount <= 0) { events.push({ type: 'heist-empty', who: who }); return; }
    state[victim].coins -= amount;
    state[who].coins += amount;
    events.push({ type: 'heist', who: who, from: victim, to: who, amount: amount });
  }

  function drawCard(state, who, depth, events, rng) {
    if (!state.deck.length) {
      if (!state.discard.length) { events.push({ type: 'card-skip', who: who }); return; }
      state.deck = rng.shuffle(state.discard);
      state.discard = [];
      events.push({ type: 'deck-reshuffle', who: who });
    }
    var id = state.deck.shift();
    var card = CARD_DEFS[id];
    state.discard.push(id);
    events.push({ type: 'card', who: who, card: id, name: card.name, text: card.text });
    var side = state[who];
    if (id === 'grant') {
      side.coins += 120; if (who === 'you') state.stats.bonuses += 120;
    } else if (id === 'fine') {
      var p = Math.min(side.coins, 80); side.coins -= p; if (who === 'you') state.stats.tolls += p;
    } else if (id === 'dividend') {
      var n = Object.keys(side.props).length;
      var g = 30 * n; side.coins += g; if (who === 'you') state.stats.bonuses += g;
    } else if (id === 'repair') {
      var lv = 0;
      for (var idx in side.props) lv += side.props[idx];
      var c = Math.min(side.coins, 25 * lv); side.coins -= c; if (who === 'you') state.stats.tolls += c;
    } else if (id === 'advance' || id === 'setback') {
      var delta = id === 'advance' ? 3 : -2;
      events.push({ type: 'card-move', who: who, delta: delta, from: side.pos });
      moveActor(state, who, delta, events);
      resolveLanding(state, who, depth + 1, events, rng);
    } else if (id === 'skip-turn') {
      markSkipRoll(state, who, events);
    } else if (id === 'shutdown') {
      inspectBuilding(state, who, events);
    } else if (id === 'heist') {
      applyHeist(state, who, 0.2, 40, events);
    } else if (id === 'tram') {
      if (side.pos !== 0) {
        side.pos = 0;
        side.laps++;
        side.coins += state.cfg.salary;
        if (who === 'you') state.stats.salary += state.cfg.salary;
        events.push({ type: 'lap', who: who, laps: side.laps, salary: state.cfg.salary, tram: true });
      }
    }
  }

  function resolveLanding(state, who, depth, events, rng) {
    var side = state[who];
    var idx = side.pos;
    var tile = state.cfg.tiles[idx];
    switch (tile.t) {
      case 'prop': {
        var owner = ownerOf(state, idx);
        if (!owner) {
          if (!isBot(state, who)) {
            if (side.coins >= tile.price) {
              state.phase = 'buy';
              state.pending = { tile: idx, price: tile.price };
              events.push({ type: 'offer', tile: idx, price: tile.price });
            } else {
              events.push({ type: 'cannot-afford', tile: idx, price: tile.price });
            }
          } else {
            var prot = protectedDistricts(state.cfg);
            var reserve = state.cfg.rivalReserve == null ? 40 : state.cfg.rivalReserve;
            if ((state.cfg.contest || !prot[tile.d] || state.seats && !state.cfg.sharedAlbum) && side.coins >= tile.price + reserve) {
              side.coins -= tile.price;
              side.props[idx] = 1;
              events.push({ type: 'buy', who: who, tile: idx, price: tile.price });
            } else {
              events.push({ type: 'rival-pass', tile: idx });
            }
          }
        } else if (owner === who) {
          events.push({ type: 'own-visit', who: who, tile: idx });
        } else {
          var lvl = state[owner].props[idx];
          var due = tile.rent[lvl - 1];
          var paid = Math.min(side.coins, due);
          side.coins -= paid;
          state[owner].coins += paid;
          if (who === 'you') state.stats.rentPaid += paid;
          if (owner === 'you') state.stats.rentCollected += paid;
          if (state.seats) state[owner].rentCollected += paid;
          events.push({ type: 'rent', from: who, to: owner, tile: idx, amount: paid, due: due, level: lvl });
          if (state.cfg.mechanics && state.cfg.mechanics.shutdown && lvl > 1) applyShutdown(state, who, owner, idx, events);
          // Contested boards: landing on a rival deed lets you buy it back at double price.
          if (state.cfg.contest && who === 'you' && owner === 'rival' && side.coins >= tile.price * 2) {
            state.phase = 'buy';
            state.pending = { tile: idx, price: tile.price * 2, from: owner };
            events.push({ type: 'offer', tile: idx, price: tile.price * 2 });
          }
        }
        break;
      }
      case 'bonus':
        side.coins += tile.amt;
        if (who === 'you') state.stats.bonuses += tile.amt;
        events.push({ type: 'bonus', who: who, amount: tile.amt });
        break;
      case 'toll': {
        var p = Math.min(side.coins, tile.amt);
        side.coins -= p;
        if (who === 'you') state.stats.tolls += p;
        events.push({ type: 'toll', who: who, amount: p, due: tile.amt });
        break;
      }
      case 'card':
        if (depth < CARD_DEPTH_CAP) drawCard(state, who, depth, events, rng);
        else events.push({ type: 'card-skip', who: who });
        break;
      case 'skip-turn':
        markSkipRoll(state, who, events);
        break;
      case 'heist':
        applyHeist(state, who, tile.ratio, tile.cap, events);
        break;
      case 'sticker':
        if (state.seats) {
          var sticker = STICKER_IDS[state.stickerDraws++ % STICKER_IDS.length];
          side.stickers++;
          side.collection[sticker] = (side.collection[sticker] || 0) + 1;
          events.push({ type: 'sticker', who: who, sticker: sticker, count: side.stickers });
        } else if (who === 'you') {
          side.stickers++;
          events.push({ type: 'sticker', count: side.stickers });
        } else {
          events.push({ type: 'rival-idle', tile: idx });
        }
        break;
      case 'park':
        events.push({ type: 'park', who: who });
        break;
      default: // 'start'
        events.push({ type: 'start-visit', who: who });
        break;
    }
  }

  function rivalTurn(state, events, rng) {
    if (rollActor(state, 'rival', events, rng) && state.cfg.mechanics && state.cfg.mechanics.shutdown && state.turn % 2 === 1) {
      buildRival(state, 'rival', events);
    }
  }

  // An opted-in rival can invest in one affordable deed every other round.
  // Keep a salary-sized buffer so their rent and heists remain in the game.
  function buildRival(state, who, events) {
    var side = state[who];
    var idx = Object.keys(side.props).map(Number).find(function (i) {
      return side.props[i] < MAX_LEVEL && side.coins >= buildCost(state.cfg.tiles[i].price, side.props[i]) + state.cfg.salary;
    });
    if (idx === undefined) return;
    var cost = buildCost(state.cfg.tiles[idx].price, side.props[idx]);
    side.coins -= cost;
    side.props[idx]++;
    events.push({ type: 'build', who: who, tile: idx, level: side.props[idx], cost: cost });
  }

  // Wraps up a player turn: album victory, clock, rival turn, turn limit.
  function endTurn(state, events, rng) {
    if (state.seats) { advanceTable(state, events, rng); return; }
    if (checkAlbum(state, events)) {
      state.terminal = { reason: TERMINAL.ALBUM, won: true };
      events.push({ type: 'win', reason: TERMINAL.ALBUM });
      return;
    }
    if (state.cfg.timeLimitSec && state.elapsedMs >= state.cfg.timeLimitSec * 1000) {
      state.terminal = { reason: TERMINAL.TIME, won: false };
      events.push({ type: 'lose', reason: TERMINAL.TIME });
      return;
    }
    if (state.rival) {
      rivalTurn(state, events, rng);
      // Rival rent income may complete a 'rent' album page.
      if (checkAlbum(state, events)) {
        state.terminal = { reason: TERMINAL.ALBUM, won: true };
        events.push({ type: 'win', reason: TERMINAL.ALBUM });
        return;
      }
      if (rivalGoal(state.cfg) && Object.keys(state.rival.props).length >= rivalGoal(state.cfg)) {
        state.terminal = { reason: 'rival-album', won: false };
        events.push({ type: 'lose', reason: 'rival-album' });
        return;
      }
    }
    state.turn++;
    if (state.cfg.turnLimit && state.turn >= state.cfg.turnLimit) {
      state.terminal = { reason: TERMINAL.TURNS, won: false };
      events.push({ type: 'lose', reason: TERMINAL.TURNS });
    }
  }

  function checkTableAlbum(state, events, id) {
    if (state.cfg.sharedAlbum && isBot(state, id)) return false;
    var team = albumTeam(state, id);
    var done = completedPages(state, id);
    var pages = state.cfg.album || [];
    pages.forEach(function (page) {
      if (done[page.id] || !pageProgress(state, page, id).done) return;
      done[page.id] = true;
      state[team[0]].albumBonus += page.bonus;
      events.push({ type: 'page-complete', who: id, page: page.id, name: page.name, bonus: page.bonus });
    });
    if (!pages.length || !pages.every(function (page) { return done[page.id]; })) return false;
    state.terminal = { reason: TERMINAL.ALBUM, won: team.indexOf('you') >= 0, winners: team };
    events.push({ type: 'win', who: id, reason: TERMINAL.ALBUM });
    return true;
  }

  function checkTableEnd(state, events) {
    var ids = [activeActor(state)].concat(state.seats.filter(function (id) { return id !== activeActor(state); }));
    return ids.some(function (id) { return checkTableAlbum(state, events, id); });
  }

  function advanceTable(state, events, rng) {
    if (checkTableEnd(state, events)) return;
    var seats = state.seats;
    state.trade = null;
    for (var index = seats.indexOf(state.activeSide) + 1;; index++) {
      if (index === seats.length) {
        index = 0;
        state.turn++;
        if (state.cfg.turnLimit && state.turn >= state.cfg.turnLimit) {
          state.terminal = { reason: TERMINAL.TURNS, won: false, winners: [] };
          events.push({ type: 'lose', reason: TERMINAL.TURNS });
          return;
        }
      }
      var id = state.activeSide = seats[index];
      if (!isBot(state, id)) return;
      if (rollActor(state, id, events, rng)) buildRival(state, id, events);
      if (checkTableEnd(state, events)) return;
    }
  }

  // ---------- taxi ----------

  // Journey and Practice: instead of rolling, pay to ride to a tile 1-6 ahead.
  // Each ride costs 50 more than the one before.
  function taxiFare(state) { return 50 * ((state.taxiUses || 0) + 1); }
  function canTaxi(state, tile) {
    if (!state.cfg.taxi || state.seats || state.terminal || state.phase !== 'roll' || state.you.skipRoll) return false;
    var len = state.cfg.tiles.length;
    if (!Number.isInteger(tile) || tile < 0 || tile >= len) return false;
    var d = (tile - state.you.pos + len) % len;
    return d >= 1 && d <= 6 && state.you.coins >= taxiFare(state);
  }

  // ---------- legality ----------

  function legalActions(state) {
    if (state.terminal) return [];
    if (state.trade) return [{ type: 'answer-trade' }, { type: 'cancel-trade' }];
    if (state.phase === 'buy') {
      return [
        { type: 'buy', tile: state.pending.tile, price: state.pending.price },
        { type: 'skip' }
      ];
    }
    var acts = [{ type: 'roll' }];
    var side = state[activeActor(state)];
    if (side.skipRoll) return acts;
    for (var idx in side.props) {
      var lvl = side.props[idx];
      if (lvl < MAX_LEVEL) {
        var cost = buildCost(state.cfg.tiles[idx].price, lvl);
        if (side.coins >= cost) acts.push({ type: 'build', tile: +idx, cost: cost, level: lvl + 1 });
      }
    }
    return acts;
  }

  function checkCommand(state, cmd) {
    if (state.terminal) return INVALID.ENDED;
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return INVALID.BAD_SHAPE;
    var active = activeActor(state), id = cmd.actor || active;
    if (state.seats) {
      if (cmd.type === 'answer-trade' || cmd.type === 'cancel-trade') {
        if (cmd.type === 'answer-trade' && typeof cmd.accept !== 'boolean') return INVALID.BAD_SHAPE;
        var offer = state.trade;
        var allowed = offer && id === (cmd.type === 'answer-trade' ? offer.to : offer.from);
        return allowed ? null : 'trade-unavailable';
      }
      if (state.trade && cmd.type !== 'resign' && cmd.type !== 'timeout') return 'trade-pending';
      if (id !== active) return 'wrong-seat';
      if (cmd.type === 'offer-trade') {
        var target = state.seats.indexOf(cmd.to) >= 0 && cmd.to !== id && !isBot(state, cmd.to);
        var distinct = cmd.give !== cmd.want && STICKER_IDS.indexOf(cmd.give) >= 0 && STICKER_IDS.indexOf(cmd.want) >= 0;
        return target && distinct && state.phase === 'roll' && state[id].collection[cmd.give] >= 2 && state[cmd.to].collection[cmd.want] >= 1
          ? null : 'trade-unavailable';
      }
    }
    if (cmd.type === 'roll') return state.phase === 'roll' ? null : INVALID.PHASE;
    if (cmd.type === 'buy' || cmd.type === 'skip') return state.phase === 'buy' ? null : INVALID.PHASE;
    if (cmd.type === 'resign') return null;
    if (cmd.type === 'timeout') {
      if (!state.cfg.timeLimitSec) return INVALID.PHASE;
      var at = typeof cmd.atMs === 'number' ? cmd.atMs : state.elapsedMs;
      return at >= state.cfg.timeLimitSec * 1000 ? null : INVALID.PHASE;
    }
    if (cmd.type === 'taxi') return canTaxi(state, cmd.tile) ? null : INVALID.PHASE;
    if (cmd.type === 'build') {
      if (state.phase !== 'roll' || state[state.activeSide || 'you'].skipRoll) return INVALID.PHASE;
      var i = cmd.tile;
      var tile = state.cfg.tiles[i];
      if (!Number.isInteger(i) || !tile || tile.t !== 'prop') return INVALID.BAD_TILE;
      var lvl = state[active].props[i];
      if (lvl == null) return INVALID.NOT_OWNED;
      if (lvl >= MAX_LEVEL) return INVALID.MAX_LEVEL;
      if (state[active].coins < buildCost(tile.price, lvl)) return INVALID.UNAFFORDABLE;
      return null;
    }
    return INVALID.BAD_CMD;
  }

  // ---------- resolution ----------

  function applyCommand(state, cmd) {
    var reason = checkCommand(state, cmd);
    if (reason) return { ok: false, reason: reason, state: state, events: [] };

    var s = clone(state);
    s.events = [];
    s.tick++;
    if (typeof cmd.atMs === 'number' && isFinite(cmd.atMs) && cmd.atMs >= 0) {
      s.elapsedMs = Math.floor(cmd.atMs / 100) * 100; // quantized, replay-safe
    }
    var rng = RNG.create(s.rngState);
    var events = s.events;
    var id = activeActor(s);
    var side = s[id];

    if (cmd.type === 'resign') {
      s.terminal = { reason: TERMINAL.RESIGN, won: false };
      if (s.seats) {
        var losing = albumTeam(s, id);
        s.terminal.winners = s.cfg.sharedAlbum ? [] : s.seats.filter(function (seat) { return losing.indexOf(seat) < 0 && !isBot(s, seat); });
        s.terminal.won = s.terminal.winners.indexOf('you') >= 0;
      }
      events.push({ type: 'lose', reason: TERMINAL.RESIGN });
    } else if (cmd.type === 'timeout') {
      s.terminal = { reason: TERMINAL.TIME, won: false };
      events.push({ type: 'lose', reason: TERMINAL.TIME });
    } else if (cmd.type === 'roll') {
      rollActor(s, id, events, rng);
      if (s.phase === 'roll') endTurn(s, events, rng); // no pending offer
    } else if (cmd.type === 'taxi') {
      var fare = taxiFare(s), len = s.cfg.tiles.length;
      var ride = (cmd.tile - side.pos + len) % len;
      side.coins -= fare;
      s.taxiUses = (s.taxiUses || 0) + 1;
      events.push({ type: 'taxi', who: id, tile: cmd.tile, price: fare, from: side.pos });
      moveActor(s, id, ride, events);
      resolveLanding(s, id, 0, events, rng);
      if (s.phase === 'roll') endTurn(s, events, rng);
    } else if (cmd.type === 'buy') {
      var p = s.pending;
      side.coins -= p.price;
      side.props[p.tile] = 1;
      if (p.from) { // buyout: the buildings come with the deed
        side.props[p.tile] = s[p.from].props[p.tile];
        delete s[p.from].props[p.tile];
        s[p.from].coins += p.price;
      }
      events.push({ type: 'buy', who: id, tile: p.tile, price: p.price });
      s.pending = null;
      s.phase = 'roll';
      endTurn(s, events, rng);
    } else if (cmd.type === 'skip') {
      events.push({ type: 'skip', tile: s.pending.tile });
      s.pending = null;
      s.phase = 'roll';
      endTurn(s, events, rng);
    } else if (cmd.type === 'build') {
      var t = s.cfg.tiles[cmd.tile];
      var lvl = side.props[cmd.tile];
      var cost = buildCost(t.price, lvl);
      side.coins -= cost;
      side.props[cmd.tile] = lvl + 1;
      if (id === 'you') s.stats.builds++;
      var event = { type: 'build', tile: cmd.tile, level: lvl + 1, cost: cost };
      if (s.seats) event.who = id;
      events.push(event);
      if (s.seats) checkTableEnd(s, events);
      else if (checkAlbum(s, events)) {
        s.terminal = { reason: TERMINAL.ALBUM, won: true };
        events.push({ type: 'win', reason: TERMINAL.ALBUM });
      }
    } else if (cmd.type === 'offer-trade') {
      s.trade = { from: id, to: cmd.to, give: cmd.give, want: cmd.want };
      events.push({ type: 'trade-offered', from: id, to: cmd.to });
    } else if (cmd.type === 'answer-trade' || cmd.type === 'cancel-trade') {
      var offer = s.trade;
      s.trade = null;
      if (cmd.type === 'answer-trade' && cmd.accept === true) {
        transferSticker(s, offer.from, offer.to, offer.give);
        transferSticker(s, offer.to, offer.from, offer.want);
        events.push({ type: 'trade-complete', from: offer.from, to: offer.to });
        checkTableEnd(s, events);
      } else events.push({ type: 'trade-declined', from: offer.from, to: offer.to });
    }

    s.rngState = rng.state;
    if (s.terminal) finalizeScore(s);
    return { ok: true, state: s, events: events };
  }

  function transferSticker(state, from, to, sticker) {
    state[from].collection[sticker]--;
    state[to].collection[sticker] = (state[to].collection[sticker] || 0) + 1;
  }

  function finalizeScore(s) {
    var sc = s.score;
    sc.rent = s.stats.rentCollected;
    sc.salary = s.stats.salary;
    sc.album = s.albumBonus;
    sc.property = 0;
    for (var idx in s.you.props) sc.property += investedValue(s.cfg.tiles[idx], s.you.props[idx]);
    sc.coins = s.you.coins;
    sc.turnsBonus = 0;
    if (s.terminal.won && s.cfg.turnLimit) {
      sc.turnsBonus = Math.max(0, s.cfg.turnLimit - s.turn) * TURN_BONUS_PT;
    }
    sc.timeBonus = 0;
    if (s.terminal.won && s.cfg.par && s.cfg.par.timeSec && s.elapsedMs > 0 &&
        s.elapsedMs < s.cfg.par.timeSec * 1000) {
      sc.timeBonus = Math.floor((s.cfg.par.timeSec * 1000 - s.elapsedMs) / 1000) * TIME_PT_PER_SEC;
    }
    sc.total = sc.rent + sc.salary + sc.album + sc.property + sc.coins + sc.turnsBonus + sc.timeBonus;
  }

  // Running total for the HUD before the game ends.
  function currentScore(s) {
    var property = 0;
    for (var idx in s.you.props) property += investedValue(s.cfg.tiles[idx], s.you.props[idx]);
    return s.stats.rentCollected + s.stats.salary + s.albumBonus + property + s.you.coins;
  }

  // ---------- hints (same legality surface as play) ----------

  function hint(state) {
    var acts = legalActions(state);
    if (!acts.length) return null;
    if (state.phase === 'buy') {
      var p = state.pending;
      var tile = state.cfg.tiles[p.tile];
      var needed = protectedDistricts(state.cfg)[tile.d];
      if (needed) return { type: 'buy', tile: p.tile, why: 'buy-district' };
      if (p.price <= state.you.coins * 0.6) return { type: 'buy', tile: p.tile, why: 'buy-cheap' };
      return { type: 'skip', why: 'skip-expensive' };
    }
    if (state[state.activeSide || 'you'].skipRoll) return { type: 'roll', why: 'skip-turn' };
    // Prefer a build that works toward an incomplete upgrades page.
    var upgradePage = (state.cfg.album || []).find(function (pg) {
      return pg.type === 'upgrades' && !state.albumDone[pg.id];
    });
    var builds = acts.filter(function (a) { return a.type === 'build'; });
    if (builds.length && upgradePage) return { type: 'build', tile: builds[0].tile, why: 'build-page' };
    if (builds.length && state.you.coins > 2 * builds[0].cost) {
      return { type: 'build', tile: builds[0].tile, why: 'build-rent' };
    }
    return { type: 'roll', why: 'roll' };
  }

  // ---------- validation (network / replay boundary) ----------

  function validateCommandShape(cmd, maxLen) {
    if (!cmd || typeof cmd !== 'object') return INVALID.BAD_SHAPE;
    if (JSON.stringify(cmd).length > (maxLen || 512)) return INVALID.BAD_SHAPE;
    var types = { taxi: 1, roll: 1, buy: 1, skip: 1, build: 1, resign: 1, timeout: 1, 'offer-trade': 1, 'answer-trade': 1, 'cancel-trade': 1 };
    if (!Object.prototype.hasOwnProperty.call(types, cmd.type)) return INVALID.BAD_CMD;
    if (cmd.id != null && (typeof cmd.id !== 'string' || cmd.id.length > 64)) return INVALID.BAD_SHAPE;
    if (cmd.type === 'build' && !Number.isInteger(cmd.tile)) return INVALID.BAD_SHAPE;
    if (cmd.type === 'answer-trade' && typeof cmd.accept !== 'boolean') return INVALID.BAD_SHAPE;
    return null;
  }

  // ---------- serialization ----------

  function serialize(state) { return JSON.stringify(state); }
  function deserialize(json) {
    var s = JSON.parse(json);
    if (s.v !== STATE_VERSION) throw new Error('unsupported state version ' + s.v);
    return s;
  }

  return {
    STATE_VERSION: STATE_VERSION,
    MAX_LEVEL: MAX_LEVEL,
    TERMINAL: TERMINAL,
    INVALID: INVALID,
    CARD_DEFS: CARD_DEFS,
    createGame: createGame,
    applyCommand: applyCommand,
    checkCommand: checkCommand,
    legalActions: legalActions,
    hint: hint,
    pageProgress: pageProgress,
    protectedDistricts: protectedDistricts,
    rivalGoal: rivalGoal,
    canTaxi: canTaxi,
    taxiFare: taxiFare,
    districtTileIndexes: districtTileIndexes,
    actorIds: actorIds,
    activeActor: activeActor,
    completedPages: completedPages,
    STICKER_IDS: STICKER_IDS,
    ownerOf: ownerOf,
    buildCost: buildCost,
    investedValue: investedValue,
    netWorth: netWorth,
    currentScore: currentScore,
    finalizeScore: finalizeScore,
    hashState: hashState,
    stableStringify: stableStringify,
    serialize: serialize,
    deserialize: deserialize,
    clone: clone,
    validateCommandShape: validateCommandShape
  };
});
