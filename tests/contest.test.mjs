import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../js/rules.js');
const C = require('../js/content.js');

test('contested boards: the rival buys deeds and the player can buy them back', () => {
  let rivalBought = 0, buyouts = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const cfg = Object.assign({}, C.PRACTICE.find((p) => p.id === 'standard'), { seed });
    let s = R.createGame(cfg);
    for (let i = 0; i < 100 && !s.terminal; i++) {
      const pending = s.pending;
      const r = R.applyCommand(s, { type: s.phase === 'buy' ? 'buy' : 'roll' });
      assert.ok(r.ok, r.reason);
      s = r.state;
      rivalBought += r.events.filter((e) => e.type === 'buy' && e.who === 'rival').length;
      if (pending?.from) {
        buyouts++;
        assert.ok(s.you.props[pending.tile] >= 1);
        assert.equal(s.rival.props[pending.tile], undefined);
      }
    }
  }
  assert.ok(rivalBought > 0 && buyouts > 0, `${rivalBought} ${buyouts}`);
});

test('taxi rides to a chosen tile for a rising fare, only where enabled', () => {
  const cfg = C.PRACTICE.find((p) => p.id === 'standard');
  const s = R.createGame(cfg);
  assert.equal(R.canTaxi(s, 7), false);
  const r = R.applyCommand(s, { type: 'taxi', tile: 4 });
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.you.pos, 4);
  assert.equal(r.events[0].price, 50);
  assert.equal(R.taxiFare(r.state), 100);
  assert.equal(R.applyCommand(R.createGame(C.CHALLENGES[0]), { type: 'taxi', tile: 2 }).ok, false);
});
