import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { platformSource } from '../tools/build-platform.mjs';

const context = {};
runInNewContext(platformSource(), context);
const game = context.game;
const plain = value => JSON.parse(JSON.stringify(value));
const players = ['alice', 'bob', 'cara', 'dev'].map(name => ({ id: name, name }));
const now = 1_800_000_000_000;

function make(options = { matchmaking: { queue: 'duel' } }, roster = players.slice(0, 2)) {
  const ctx = { sessionId: 'city-table', now, random: 0.42, players: roster, ...options };
  const opened = game.createSession(ctx);
  assert.equal(opened.ok, true);
  let table = plain(opened.sessionState);
  function apply(result) {
    if (result.ok && result.sessionState) table = plain(result.sessionState);
    return result;
  }
  const command = (id, move, rev = table.revision) => send(id, { type: 'city-command', revision: rev, command: move });
  const send = (from, data) => apply(game.onPlayerMessage({ ...ctx, sessionState: table, message: { from, data } }));
  return { opened, state: () => table, send, command, tick: tickAt => apply(game.onTick({ ...ctx, now: tickAt, sessionState: table })) };
}

test('open queue seats two, masks future randomness and authenticates each turn', () => {
  const match = make();
  const initial = match.opened.broadcast[0].data;
  assert.equal(initial.mode, 'open');
  assert.deepEqual(plain(initial.seats.map(seat => seat.actor)), ['you', 'rival']);
  assert.equal(initial.state.activeSide, 'you');
  for (const key of ['seed', 'rngState', 'deck', 'discard']) assert.equal(Object.hasOwn(initial.state, key), false);
  assert.equal(initial.state.cfg.seed, 0);
  assert.equal(match.send('outsider', { type: 'city-sync' }).ok, false);
  assert.equal(match.command('bob', { type: 'roll', actor: 'you', atMs: 999_999_999 }).ok, false);
  const valid = match.command('alice', { type: 'roll', actor: 'rival', atMs: 999_999_999 });
  assert.equal(valid.ok, true);
  assert.equal(valid.broadcast[0].data.events.find(event => event.type === 'roll').who, 'you');
  assert.equal(match.state().state.elapsedMs, 0);
});

test('a stale duplicate command sends a fresh view without moving twice', () => {
  const match = make();
  const rolled = match.command('alice', { type: 'roll' }, 0);
  assert.equal(rolled.ok, true);
  const replay = match.command('alice', { type: 'roll' }, 0);
  assert.equal(replay.ok, true);
  assert.equal(replay.sessionState, undefined);
  assert.deepEqual(plain(replay.broadcast[0].to), ['alice']);
  assert.equal(replay.broadcast[0].data.revision, 1);
  assert.equal(replay.broadcast[0].data.events.length, 0);
});

test('private rooms use the platform’s frozen roster and keep optional shared albums to pairs', () => {
  const seats = players.map(({ id }, slot) => ({ userId: id, slot, team: 0, ai: false })).reverse();
  const room = { roomId: 'friend-room', metadata: { cityTable: true, map: 'canals', sharedAlbum: true }, roster: seats };
  const match = make({ room }, players.slice().reverse());
  assert.equal(match.state().mode, 'friends');
  assert.deepEqual(match.state().seats.map(seat => seat.id), players.map(seat => seat.id));
  assert.deepEqual(match.state().state.seats, ['you', 'rival', 'seat3', 'seat4']);
  assert.equal(match.state().state.cfg.map, 'canals');
  assert.equal(match.state().state.cfg.sharedAlbum, false);
  const pair = make({ room }, players.slice(0, 2));
  assert.equal(pair.state().state.cfg.sharedAlbum, true);
});

test('the authority advances exactly one expired move and restarts the deadline', () => {
  const match = make();
  assert.equal(match.tick(match.state().deadline - 1).sessionState, undefined);
  const at = match.state().deadline;
  const result = match.tick(at);
  assert.equal(result.ok, true);
  assert.equal(result.broadcast[0].data.revision, 1);
  assert.equal(match.state().state.elapsedMs, 86_400_000);
  assert.equal(match.state().deadline, at + 86_400_000);
  assert.equal(match.tick(at).sessionState, undefined);
});

test('practice score submissions still work, and an online player cannot submit a score', () => {
  const match = make();
  const message = { type: 'result', scores: { 'high-score': 1000 } };
  assert.equal(match.send('alice', message).ok, false);
  const ctx = { now, players: [players[0], { id: 'house', ai: true }], message: { from: 'alice', data: message } };
  const opened = game.createSession(ctx);
  const score = game.onPlayerMessage({ ...ctx, sessionState: opened.sessionState });
  assert.equal(score.ok, true);
  assert.equal(score.scores['high-score'].alice, 1000);
});

test('a real open table can be played from empty seats to a verified album win', () => {
  const match = make();
  let outcome;
  for (let i = 0; i < 400 && !outcome; i++) {
    const table = match.state();
    const actor = table.seats.find(seat => seat.actor === table.state.activeSide);
    const move = table.state.phase === 'buy' ? 'buy' : 'roll';
    const result = match.command(actor.id, { type: move });
    assert.equal(result.ok, true);
    outcome = result.result;
  }
  assert.equal(outcome?.kind, 'album-match');
  assert.equal(outcome.winners.length, 1);
  const winningSeat = match.state().seats.find(seat => seat.id === outcome.winners[0]);
  assert.ok(match.state().state.cfg.album.every(page => match.state().state[winningSeat.actor].albumDone[page.id]));
});

test('only the intended recipient can accept a sticker offer and idle offers cannot stall the table', () => {
  const offered = () => {
    const match = make();
    match.state().state.you.collection.harbor = 2;
    match.state().state.rival.collection.market = 1;
    assert.equal(match.command('alice', { type: 'offer-trade', to: 'rival', give: 'harbor', want: 'market' }).ok, true);
    return match;
  };
  const match = offered();
  assert.equal(match.command('alice', { type: 'answer-trade', actor: 'rival', accept: true }).ok, false);
  assert.equal(match.command('bob', { type: 'answer-trade', accept: true }).ok, true);
  assert.equal(match.state().state.you.collection.market, 1);
  assert.equal(match.state().state.rival.collection.harbor, 1);
  assert.equal(match.state().state.activeSide, 'you');

  const idle = offered();
  const deadline = idle.state().deadline;
  idle.tick(deadline);
  assert.equal(idle.state().state.trade, null);
  assert.equal(idle.state().deadline, deadline);
  const advanced = idle.tick(deadline);
  assert.equal(advanced.broadcast[0].data.events.some(event => event.type === 'roll'), true);
  assert.equal(idle.state().deadline, deadline + 86_400_000);
});
