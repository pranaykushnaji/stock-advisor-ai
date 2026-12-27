import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profitBars, profitScale } from '../desk/profit-chart.js';
import { investmentHistory, renderInvestments } from '../desk/investment-history.js';
import { money, escapeHTML } from '../desk/desk.js';

const format = { money, e: escapeHTML };

test('realized profit scale covers zero, gains, losses and flat sessions', () => {
  for (const series of [[0], [0.01], [-0.01], [-400,-20], [150,-170,0], [15,302000]]) {
    const rows = series.map(cumulativeNet => ({ cumulativeNet }));
    const { ticks, position } = profitScale(rows);
    assert.ok(ticks.includes(0));
    assert.equal(position(ticks.at(-1)), 0);
    assert.equal(position(ticks[0]), 100);
    for (const value of series) assert.ok(position(value)>=0 && position(value)<=100);
    assert.ok(position(-10)<position(0) && position(0)<position(10));
  }
});

test('date labels and keyboard order use cumulative net, including earlier realized gains', () => {
  const rows = [
    {date:'2026-11-24', net:40, cumulativeNet:40},
    {date:'2026-11-25', net:-10, cumulativeNet:30},
    {date:'2026-11-26', net:-45, cumulativeNet:-15},
  ];
  const html = profitBars(rows.slice(-2),format);
  assert.match(html,/25 Nov 2026 · ₹30.00/);
  assert.match(html,/26 Nov 2026 · -₹15.00/);
  assert.doesNotMatch(html,/24 Nov|NaN|Infinity/);
  assert.equal(html.match(/tabindex="0"/g).length,1);
  assert.equal(html.match(/class="session-bar"/g).length,2);
});

test('newest-first investment table preserves chart order and withholds missing history', () => {
  const sim = {days:{'2026-11-20':{},'2026-11-19':{}},positions:[],trades:[],contributions:0};
  const history = investmentHistory(sim);
  const table = renderInvestments(sim,format,history);
  assert.ok(table.indexOf('datetime="2026-11-20"') < table.indexOf('datetime="2026-11-19"'));
  assert.equal(history[0].date,'2026-11-19');
  assert.equal(history[1].date,'2026-11-20');
  for (const rows of [null,[]]) assert.doesNotMatch(profitBars(rows,format),/session-bar|₹0/);
});
