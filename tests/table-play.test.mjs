import assert from 'node:assert/strict';
import test from 'node:test';
import Rules from '../js/rules.js';
import Content from '../js/content.js';

const human = name => ({ name });
const bot = name => ({ name, bot: true });
const property = () => ({ t: 'prop', d: 'market', price: 100, rent: [10, 20, 35] });
const lapGoal = { id: 'laps', type: 'laps', name: 'Circuit', count: 10, bonus: 50 };

function table(seats, overrides = {}) {
  return Rules.createGame({
    id: 'table-test', seed: 502, startCoins: 500, salary: 100, dice: 1,
    tiles: [{ t: 'start' }, property(), property(), property(), { t: 'sticker' }],
    album: [lapGoal], cards: [], mechanics: {}, seats, ...overrides,
  });
}

function play(state, cmd) {
  const result = Rules.applyCommand(state, cmd);
  assert.equal(result.ok, true, result.reason);
  return result;
}

test('a pass-and-play property offer belongs to the current seat, and buying passes control', () => {
  const started = table([human('Ari'), human('Bo'), human('Cy')]);
  assert.deepEqual(started.seats, ['you', 'rival', 'seat3']);

  const firstRoll = play(started, { type: 'roll' }).state;
  assert.equal(firstRoll.phase, 'buy');
  assert.equal(firstRoll.activeSide, 'you');
  assert.equal(Rules.applyCommand(firstRoll, { type: 'buy', actor: 'rival' }).reason, 'wrong-seat');

  const secondTurn = play(firstRoll, { type: 'buy' }).state;
  assert.equal(secondTurn.you.props[1], 1);
  assert.equal(secondTurn.you.coins, 400);
  assert.equal(secondTurn.activeSide, 'rival');
  const thirdTurn = play(secondTurn, { type: 'roll', actor: 'rival' }).state;
  assert.equal(thirdTurn.activeSide, 'seat3');
  assert.equal(thirdTurn.rival.coins, 490);
  assert.equal(thirdTurn.you.coins, 410);
  assert.equal(thirdTurn.you.rentCollected, 10);

  const nextRound = play(thirdTurn, { type: 'roll', actor: 'seat3' }).state;
  assert.equal(nextRound.turn, 1);
  assert.equal(nextRound.activeSide, 'you');
});

test('a four-seat practice round advances all three rivals and each can buy and build', () => {
  const started = table([human('Ari'), bot('Moss'), bot('Vela'), bot('Penny')]);
  started.rival.pos = 0;
  started.seat3.pos = 1;
  started.seat4.pos = 2;
  const offer = play(started, { type: 'roll' }).state;
  const { state, events } = play(offer, { type: 'skip' });

  assert.deepEqual(events.filter(e => e.type === 'roll').map(e => e.who), ['rival', 'seat3', 'seat4']);
  assert.deepEqual(events.filter(e => e.type === 'buy').map(e => [e.who, e.tile]), [['rival', 1], ['seat3', 2], ['seat4', 3]]);
  assert.deepEqual(events.filter(e => e.type === 'build').map(e => [e.who, e.tile]), [['rival', 1], ['seat3', 2], ['seat4', 3]]);
  assert.deepEqual([state.rival.props[1], state.seat3.props[2], state.seat4.props[3]], [2, 2, 2]);
  assert.equal(state.activeSide, 'you');
  assert.equal(state.turn, 1);
});

test('a sticker offer moves nothing until its recipient accepts the available duplicate', () => {
  const started = table([human('Ari'), human('Bo'), human('Cy')]);
  started.you.collection = { harbor: 2 };
  started.rival.collection = { market: 1 };
  started.seat3.collection = { garden: 3 };
  const unavailable = { type: 'offer-trade', to: 'rival', give: 'harbor', want: 'garden' };
  assert.equal(Rules.applyCommand(started, unavailable).reason, 'trade-unavailable');

  const offered = play(started, { type: 'offer-trade', to: 'rival', give: 'harbor', want: 'market' }).state;
  assert.deepEqual(offered.trade, { from: 'you', to: 'rival', give: 'harbor', want: 'market' });
  assert.deepEqual(offered.you.collection, started.you.collection);
  assert.deepEqual(offered.rival.collection, started.rival.collection);
  assert.equal(Rules.applyCommand(offered, { type: 'answer-trade', actor: 'seat3', accept: true }).reason, 'trade-unavailable');
  assert.equal(Rules.applyCommand(offered, { type: 'roll' }).reason, 'trade-pending');

  const declined = play(offered, { type: 'answer-trade', actor: 'rival', accept: false }).state;
  assert.equal(declined.trade, null);
  assert.deepEqual(declined.rival.collection, started.rival.collection);
  const { state, events } = play(offered, { type: 'answer-trade', actor: 'rival', accept: true });
  assert.equal(state.trade, null);
  assert.deepEqual(state.you.collection, { harbor: 1, market: 1 });
  assert.equal(state.rival.collection.market, 0);
  assert.equal(state.rival.collection.harbor, 1);
  assert.deepEqual(state.seat3.collection, { garden: 3 });
  assert.equal(state.activeSide, 'you');
  assert.equal(state.rngState, started.rngState);
  assert.ok(events.some(event => event.type === 'trade-complete'));
  assert.equal(Rules.applyCommand(state, { type: 'answer-trade', actor: 'rival', accept: true }).ok, false);
});

test('shared album sums team deeds and distinct stickers, excludes the bot, and awards both humans', () => {
  const deeds = { id: 'deeds', type: 'deeds', name: 'Team deeds', count: 2, bonus: 30 };
  const stickers = { id: 'stickers', type: 'stickers', name: 'Team stickers', count: 2, bonus: 40 };
  const started = table([human('Ari'), human('Bo'), bot('Moss')], { album: [deeds, stickers], sharedAlbum: true });
  started.you.props[1] = 1;
  started.seat3.props[2] = 1;
  started.you.collection = { harbor: 2 };
  started.rival.collection = { harbor: 1 };
  started.seat3.collection = { market: 3 };

  assert.equal(Rules.pageProgress(started, deeds, 'rival').have, 1);
  assert.equal(Rules.pageProgress(started, stickers, 'rival').have, 1);
  started.rival.props[3] = 1;
  started.rival.collection.garden = 1;
  const { state, events } = play(started, { type: 'build', tile: 1 });
  assert.deepEqual(state.terminal.winners, ['you', 'rival']);
  assert.equal(state.terminal.won, true);
  assert.deepEqual(Rules.completedPages(state, 'rival'), { deeds: true, stickers: true });
  assert.deepEqual(Rules.completedPages(state, 'seat3'), {});
  assert.equal(events.filter(event => event.type === 'page-complete').length, 2);
});

test('a non-opening human can finish their own album and win the race', () => {
  const deeds = { id: 'deeds', type: 'deeds', name: 'Deeds', count: 1, bonus: 30 };
  const started = table([human('Ari'), human('Bo')], { album: [deeds] });
  const firstRoll = play(started, { type: 'roll' }).state;
  const secondTurn = play(firstRoll, { type: 'skip' }).state;
  const secondRoll = play(secondTurn, { type: 'roll', actor: 'rival' }).state;
  const { state, events } = play(secondRoll, { type: 'buy', actor: 'rival' });

  assert.deepEqual(state.terminal.winners, ['rival']);
  assert.equal(state.terminal.won, false);
  assert.deepEqual(Rules.completedPages(state, 'you'), {});
  assert.ok(events.some(event => event.type === 'win' && event.who === 'rival'));
});

test('stock maps give every racer deed supply and reserve a small district for teammates', () => {
  const racers = [human('Ari'), human('Bo'), human('Cy'), human('Dara')];
  const teammates = [human('Ari'), human('Bo'), bot('Cy'), bot('Dara')];
  for (const { id } of Content.MAPS) {
    for (const preset of Content.PRACTICE) {
      const map = Content.withMap(preset, id);
      const race = Content.tableConfig(map, racers, false);
      const deedTarget = race.album.find(page => page.type === 'deeds').count;
      assert.ok(race.tiles.filter(tile => tile.t === 'prop').length >= racers.length * deedTarget, `${id} ${preset.id}`);

      const shared = Content.tableConfig(map, teammates, true);
      const district = shared.album.find(page => page.type === 'district');
      assert.ok(district, `${id} ${preset.id}`);
      const plots = Rules.districtTileIndexes(shared, district.d);
      assert.equal(plots.length, 2, `${id} ${preset.id}`);

      const state = Rules.createGame({ ...shared, dice: 1 });
      const plot = plots[0];
      state.activeSide = 'rival';
      state.rival.pos = 0;
      state.seat3.pos = plot - 1;
      const rolled = play(state, { type: 'roll', actor: 'rival' }).state;
      const throughBots = rolled.phase === 'buy' ? play(rolled, { type: 'skip', actor: 'rival' }).state : rolled;
      assert.equal(throughBots.seat3.pos, plot);
      assert.equal(throughBots.seat3.props[plot], undefined, `${id} ${preset.id}`);
    }
  }
});
