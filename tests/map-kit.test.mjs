import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Content = require('../js/content.js');
const Game = require('../js/game.js');
const Rules = require('../js/rules.js');

test('the featured map alternates on UTC month boundaries without changing older dailies', () => {
  const older = ['2026-12-01', '2026-12-31', '2026-01-01', '2024-07-14'];
  for (const date of older) {
    assert.equal(Content.featuredMap(date), 'city');
    assert.equal(Content.dailyConfig(date).map, undefined);
    assert.equal(Content.dailyConfig(date).tiles.some((tile) => tile.t === 'heist'), false);
  }
  const utcDay = (iso) => Content.utcDateString(Date.parse(iso));
  assert.equal(Content.featuredMap(utcDay('2027-01-31T23:59:59Z')), 'canals');
  assert.equal(Content.featuredMap(utcDay('2027-01-31T23:00:00-01:00')), 'city');
  assert.equal(Content.dailyConfig('2027-02-01').map, undefined);
  assert.equal(Content.dailyConfig('2027-03-01').map, 'canals');
  assert.deepEqual(Content.dailyConfig('2027-03-01'), Content.dailyConfig('2027-03-01'));
});

test('Canal Crossing changes the ring and includes the bank without mutating the known preset', () => {
  for (const preset of Content.PRACTICE) {
    const original = structuredClone(preset);
    const canals = Content.withMap(preset, 'canals');
    assert.deepEqual(preset, original);
    assert.equal(canals.map, 'canals');
    assert.equal(canals.seed, original.seed);
    assert.equal(canals.tiles[0].t, 'start');
    assert.equal(canals.tiles.length, original.tiles.length + 1);
    assert.notDeepEqual(canals.tiles.slice(1, -1), original.tiles.slice(1));
    assert.deepEqual(canals.album, original.album);
    assert.deepEqual(canals.tiles.filter((tile) => tile.t === 'prop').reverse(), original.tiles.filter((tile) => tile.t === 'prop'));
    assert.deepEqual(canals.cards.slice(-3), ['skip-turn', 'shutdown', 'heist']);
    assert.equal(canals.tiles.at(-1).t, 'heist');
    assert.equal(canals.dice, 6);
  }
});

test('tokens and die sets preserve the seeded roll and survive a recovered session', () => {
  const config = Content.withMap(Content.PRACTICE[0], 'canals');
  const roll = (cfg) => {
    const session = Game.createSession(cfg, null, 1000);
    const result = Game.applyToSession(session, { type: 'roll' }, 2500);
    assert.ok(result.ok);
    return { die: result.events.find((event) => event.type === 'roll').die, session };
  };
  const standard = roll(config);
  for (const pawnStyle of Content.TOKENS) for (const dieSet of Content.DIE_SETS) {
    const chosen = roll({ ...config, pawnStyle: pawnStyle.id, dieSet: dieSet.id });
    assert.equal(chosen.die, standard.die);
    assert.ok(chosen.die >= 1 && chosen.die <= 6);
    const saved = Rules.deserialize(Rules.serialize(chosen.session.state));
    assert.equal(saved.cfg.map, 'canals');
    assert.equal(saved.cfg.pawnStyle, pawnStyle.id);
    assert.equal(saved.cfg.dieSet, dieSet.id);
    assert.ok(Game.verifyReplay(chosen.session.replay).ok);
  }
});
