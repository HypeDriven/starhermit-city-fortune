/* StarHermit authority for City Fortune. The bundled rules are also used by
 * offline matches. The platform supplies the roster, clock and random seed. */
(function (root) {
  'use strict';

  var R = root.CFRules;
  var C = root.CFContent;
  var SCORE_GAME = root.game;
  var HOUR = 60 * 60 * 1000;
  var TURN_MS = 24 * HOUR;
  var TYPES = ['roll', 'buy', 'skip', 'build', 'offer-trade', 'answer-trade', 'cancel-trade', 'resign'];

  function onlineMode(ctx) {
    if (ctx.room) return ctx.room.metadata && ctx.room.metadata.cityTable === true ? 'friends' : null;
    if (ctx.matchmaking) return ctx.matchmaking.queue === 'duel' ? 'open' : null;
    if ((ctx.players || []).length === 2 && ctx.players.every(function (p) { return !p.ai; })) return 'friends';
    return null;
  }

  function dateForMatch(now) {
    // Only the UTC month is needed. Use the trusted numeric clock in both
    // the native referee and the hosted script environment.
    var days = Math.max(0, Math.floor(now / TURN_MS));
    var year = 1970;
    function leap(y) { return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0); }
    var yearLength = leap(year) ? 366 : 365;
    while (days >= yearLength) {
      days -= yearLength;
      year++;
      yearLength = leap(year) ? 366 : 365;
    }
    var months = [31, leap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    var month = 0;
    while (days >= months[month]) days -= months[month++];
    return year + '-' + String(month + 1).padStart(2, '0') + '-01';
  }

  function configure(ctx, entries) {
    var source = C.PRACTICE[1];
    var options = ctx.room && ctx.room.metadata || {};
    var preset = options.map === 'city' || options.map === 'canals' ? options.map : C.featuredMap(dateForMatch(ctx.now));
    var shared = entries.length === 2 && options.sharedAlbum === true;
    var config = C.tableConfig(C.withMap(source, preset), entries.map(function (entry) { return { name: entry.name }; }), shared);
    return Object.assign({}, config, {
      id: 'online-city', kind: 'online', name: shared ? config.name : 'Online table',
      seed: Math.floor(ctx.random * 4294967296) >>> 0, par: null,
    });
  }

  function tableRoster(ctx) {
    var entries = (ctx.players || []).filter(function (entry) { return !entry.ai && typeof entry.id === 'string' && entry.id.length > 0; });
    if (!ctx.room || !Array.isArray(ctx.room.roster)) return entries;
    return ctx.room.roster.filter(function (seat) { return !!seat.userId && !seat.ai; })
      .sort(function (a, b) { return a.team - b.team || a.slot - b.slot; })
      .map(function (seat) { return entries.find(function (entry) { return entry.id === seat.userId; }); })
      .filter(Boolean);
  }

  function boardSummary(table) {
    var active = table.seats.find(function (seat) { return seat.actor === table.state.activeSide; });
    table.summary = {
      status: table.state.terminal ? 'finished' : 'active',
      turnPlayerId: table.state.terminal || !active ? null : active.id,
      deadline: table.state.terminal ? null : table.deadline,
      moveCount: table.revision,
    };
  }

  function visibleState(state) {
    // Match clients render and submit inputs. They never get enough data to
    // preview the next roll or card from the referee's random stream.
    var view = Object.assign({}, state, { cfg: Object.assign({}, state.cfg, { seed: 0 }) });
    delete view.seed;
    delete view.deck;
    delete view.discard;
    delete view.rngState;
    delete view.events;
    return view;
  }

  function tableMessage(table, to, events) {
    return { to: to, data: {
      type: 'city-table', mode: table.mode, state: visibleState(table.state),
      seats: table.seats, revision: table.revision, deadline: table.deadline, events: events || [],
    } };
  }

  function resultFor(table) {
    var terminal = table.state.terminal;
    if (!terminal) return null;
    var winners = terminal.winners || [];
    return { kind: winners.length ? 'album-match' : 'draw', reason: terminal.reason,
      winners: table.seats.filter(function (seat) { return winners.indexOf(seat.actor) >= 0; })
        .map(function (seat) { return seat.id; }) };
  }

  function applied(table, events) {
    boardSummary(table);
    var out = { ok: true, sessionState: table, broadcast: [tableMessage(table, 'all', events)] };
    var result = resultFor(table);
    if (result) out.result = result;
    return out;
  }

  function createOnline(ctx, mode) {
    var raw = tableRoster(ctx);
    if (raw.length < 2 || raw.length > 4 || (mode === 'open' && raw.length !== 2)
      || raw.some(function (seat, index) { return raw.findIndex(function (other) { return other.id === seat.id; }) !== index; })) {
      return { ok: false, error: 'Two to four people are needed to start the table.' };
    }
    var actors = ['you', 'rival', 'seat3', 'seat4'];
    var seats = raw.map(function (entry, index) {
      return { id: entry.id, actor: actors[index], name: String(entry.displayName || entry.name || 'Player').slice(0, 48) };
    });
    var table = {
      kind: 'city-table', mode: mode, seats: seats, state: R.createGame(configure(ctx, seats)),
      revision: 0, startedAt: ctx.now, deadline: ctx.now + TURN_MS,
    };
    return applied(table, []);
  }

  function apply(table, cmd, now) {
    var prev = table.state.activeSide;
    cmd.atMs = Math.max(table.state.elapsedMs, Math.max(0, now - table.startedAt));
    var result = R.applyCommand(table.state, cmd);
    if (!result.ok) return result;
    table.state = result.state;
    table.revision++;
    if (prev !== table.state.activeSide) table.deadline = now + TURN_MS;
    return result;
  }

  function clockMove(table, now) {
    if (table.state.terminal || now < table.deadline) return null;
    var offer = table.state.trade;
    var cmd = offer ? { actor: offer.from, type: 'cancel-trade' }
      : { actor: table.state.activeSide, type: table.state.phase === 'buy' ? 'skip' : 'roll' };
    var result = apply(table, cmd, now);
    if (!result.ok) return null;
    if (!offer) table.deadline = now + TURN_MS;
    return applied(table, result.events);
  }

  function cleanCommand(raw, actor) {
    if (!raw || typeof raw !== 'object' || TYPES.indexOf(raw.type) < 0) return null;
    var cmd = { type: raw.type, actor: actor };
    if (raw.type === 'build') {
      if (!Number.isInteger(raw.tile)) return null;
      cmd.tile = raw.tile;
    } else if (raw.type === 'offer-trade') {
      if (typeof raw.to !== 'string' || typeof raw.give !== 'string' || typeof raw.want !== 'string'
        || raw.to.length > 12 || raw.give.length > 40 || raw.want.length > 40) return null;
      cmd.to = raw.to;
      cmd.give = raw.give;
      cmd.want = raw.want;
    } else if (raw.type === 'answer-trade') {
      if (typeof raw.accept !== 'boolean') return null;
      cmd.accept = raw.accept;
    }
    return cmd;
  }

  function playOnline(ctx, table) {
    var msg = ctx.message || {};
    var seat = table.seats.find(function (entry) { return entry.id === msg.from; });
    if (!seat) return { ok: false, error: 'You are not seated at this table.' };
    var data = msg.data || {};
    var advanced = clockMove(table, ctx.now);
    if (advanced) return advanced;
    if (data.type === 'city-sync') return { ok: true, broadcast: [tableMessage(table, [msg.from])] };
    if (data.type !== 'city-command') return { ok: false, error: 'Unknown command' };
    if (data.revision !== table.revision) {
      return { ok: true, broadcast: [tableMessage(table, [msg.from])] };
    }
    var cmd = cleanCommand(data.command, seat.actor);
    if (!cmd) return { ok: false, error: 'Invalid table move.' };
    var result = apply(table, cmd, ctx.now);
    return result.ok ? applied(table, result.events) : { ok: false, error: result.reason || 'Invalid table move.' };
  }

  root.game = {
    persistent: true,
    tickRateHz: 0.25,
    queues: [{ key: 'duel', teams: 2, teamSize: 1 }],
    createSession: function (ctx) {
      var mode = onlineMode(ctx);
      if (mode) return createOnline(ctx, mode);
      if (ctx.room || ctx.matchmaking) return { ok: false, error: 'Unknown City Fortune table.' };
      return SCORE_GAME.createSession(ctx);
    },
    onPlayerMessage: function (ctx) {
      if (ctx.sessionState && ctx.sessionState.kind === 'city-table') return playOnline(ctx, ctx.sessionState);
      return SCORE_GAME.onPlayerMessage(ctx);
    },
    onTick: function (ctx) {
      var table = ctx.sessionState;
      return table && table.kind === 'city-table' ? clockMove(table, ctx.now) || { ok: true } : SCORE_GAME.onTick(ctx);
    },
  };
})(globalThis);
