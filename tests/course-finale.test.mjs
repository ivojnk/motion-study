import test from 'node:test';
import assert from 'node:assert/strict';
import curriculum from '../src/data/curriculum.json' with { type: 'json' };
import { finaleWords, finaleRows, finaleMarkup, waveWeight } from '../src/course-finale.js';

test('finale words come from the quiz muscles without loose fragments', () => {
  const words = finaleWords(curriculum.cards);
  assert.ok(words.includes('Deltoideus') && words.includes('Gastrocnemius') && words.includes('Oorsprong'));
  for (const fragment of ['Externe', 'Interne', 'Tensor', 'Rectus']) assert.ok(!words.includes(fragment));
  assert.equal(new Set(words).size, words.length);
});

test('the wall hides from screen readers and the title stays readable', () => {
  const html = finaleMarkup(finaleRows(['A<b>', 'Soleus']));
  assert.match(html, /class="finale-wall" aria-hidden="true"/);
  assert.match(html, /<span class="visually-hidden">Je bent er klaar voor!!<\/span>/);
  assert.match(html, /Bekijk je resultaat/);
  assert.ok(!html.includes('A<b>') && html.includes('&lt;'));
});

test('rows always hold words and weights stay in the font range', () => {
  assert.deepEqual(finaleRows([]), []);
  assert.ok(finaleRows(['Soleus']).every(row => row.length >= 2));
  for (let t = 0; t < 10; t += 0.7) for (let x = 0; x <= 1; x += 0.1) {
    const weight = waveWeight(x, 3, t);
    assert.ok(weight >= 120 && weight <= 1000);
  }
});
