import assert from 'node:assert/strict';
import test from 'node:test';
import { createShowcaseState } from '../core/showcase-state.js';

const now = Date.UTC(2026, 10, 29);
const original = {
  decks: [
    { id: 'my-deck', name: 'Software Design', examDate: null },
    { id: 'other-deck', name: 'Other topic', examDate: now + 30 * 86400000 }
  ],
  cards: [
    {
      id: 'card-a',
      deckId: 'my-deck',
      front: 'What is cohesion?',
      back: 'Related responsibilities',
      baseInterval: 3,
      interval: 3,
      repetitions: 2,
      easeFactor: 2.4,
      dueAt: now + 86400000,
      exposureCredit: 0.1
    },
    {
      id: 'card-b',
      deckId: 'my-deck',
      front: 'What is coupling?',
      back: 'Dependencies between modules',
      baseInterval: 1,
      interval: 1,
      repetitions: 1,
      easeFactor: 2.5,
      dueAt: now + 2 * 86400000,
      exposureCredit: 0
    },
    {
      id: 'other-card',
      deckId: 'other-deck',
      front: 'Unchanged card',
      back: 'Unchanged answer',
      dueAt: now + 4 * 86400000
    }
  ],
  history: [{ cardId: 'card-a', quality: 4 }]
};

test('showcase makes two existing cards due and leaves other decks and content unchanged', t => {
  const prepared = createShowcaseState(original, 'my-deck', { now });
  const deck = prepared.state.decks.find(item => item.id === 'my-deck');
  const dueCards = prepared.state.cards.filter(card =>
    card.deckId === 'my-deck' && card.dueAt <= now
  );
  const firstDue = dueCards[0];
  const upcoming = prepared.state.cards.filter(card =>
    card.deckId === 'my-deck' && card.dueAt > now
  );

  assert.equal(dueCards.length, 2);
  assert.equal(upcoming.length, 0);
  assert.equal(deck.examDate, now + 10 * 86400000);
  assert.equal(firstDue.exposureCredit, 0.35);
  assert.equal(firstDue.baseInterval, 6);
  assert.deepEqual(prepared.state.cards.find(card => card.id === 'other-card'), original.cards[2]);
  assert.deepEqual(original.decks[0], { id: 'my-deck', name: 'Software Design', examDate: null });
  assert.equal(prepared.state.history, original.history);

  t.diagnostic(`Prepared ${deck.name}: ${dueCards.length} due; ${upcoming.length} upcoming; card exposure ${firstDue.exposureCredit}; exam in 10 days.`);
});

test('showcase adds clearly marked temporary cards only when needed', () => {
  const oneCardState = {
    decks: [{ id: 'single', name: 'Single-card topic' }],
    cards: [{ id: 'one', deckId: 'single', front: 'Existing question', back: 'Existing answer' }]
  };
  const prepared = createShowcaseState(oneCardState, 'single', { now });
  const cards = prepared.state.cards.filter(card => card.deckId === 'single');

  assert.equal(cards.length, 2);
  assert.equal(cards.filter(card => card.showcaseDemoOnly).length, 1);
  assert.ok(cards.find(card => card.showcaseDemoOnly).front.startsWith('SHOWCASE ONLY:'));
  assert.equal(oneCardState.cards.length, 1);
});

test('showcase refuses archived or unknown decks and invalid timestamps', () => {
  assert.throws(
    () => createShowcaseState({ decks: [{ id: 'archived', archivedAt: 1 }], cards: [] }, 'archived', { now }),
    /active deck/
  );
  assert.throws(() => createShowcaseState({ decks: [{ id: 'd' }], cards: [] }, 'd'), /timestamp/);
});
