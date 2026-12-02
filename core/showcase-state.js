const DAY_MS = 86400000;
const MIN_SHOWCASE_CARDS = 2;

function createDemoCard(deck, now, index) {
  return {
    id: `showcase-${deck.id}-${now}-${index}`,
    deckId: deck.id,
    front: `SHOWCASE ONLY: ${deck.name} review example ${index + 1}`,
    back: 'Temporary placeholder for demonstrating review scheduling; not study content.',
    interval: 0,
    baseInterval: 0,
    repetitions: 0,
    easeFactor: 2.5,
    dueAt: 0,
    exposureCredit: 0,
    lapses: 0,
    showcaseDemoOnly: true
  };
}

export function createShowcaseState(studyState, deckId, { now, daysUntilExam = 10 } = {}) {
  if (!Number.isFinite(now)) throw new TypeError('A finite timestamp is required.');
  if (!Number.isFinite(daysUntilExam) || daysUntilExam < 1) {
    throw new RangeError('The exam date must be at least one day away.');
  }

  const source = studyState && typeof studyState === 'object' ? studyState : {};
  const decks = Array.isArray(source.decks) ? source.decks : [];
  const targetDeck = decks.find(deck => deck.id === deckId && deck.archivedAt == null);
  if (!targetDeck) throw new RangeError('Choose an active deck for the showcase.');

  const state = {
    ...source,
    decks: decks.map(deck => deck.id === deckId
      ? { ...deck, examDate: now + daysUntilExam * DAY_MS }
      : { ...deck }),
    cards: (Array.isArray(source.cards) ? source.cards : []).map(card => ({ ...card }))
  };
  const selectedCards = state.cards.filter(card => card.deckId === deckId);
  const usedIds = new Set(state.cards.map(card => card.id));
  let suffix = 0;
  while (selectedCards.length < MIN_SHOWCASE_CARDS) {
    let demoCard;
    do {
      demoCard = createDemoCard(targetDeck, now, suffix);
      suffix += 1;
    } while (usedIds.has(demoCard.id));
    usedIds.add(demoCard.id);
    state.cards.push(demoCard);
    selectedCards.push(demoCard);
  }

  selectedCards.forEach((card, index) => {
    if (index < 2) {
      card.baseInterval = 6;
      card.interval = 6;
      card.repetitions = 2;
      card.easeFactor = 2.5;
      card.dueAt = now - DAY_MS;
      card.exposureCredit = index === 0 ? 0.35 : 0.2;
      return;
    }
    card.dueAt = now + (index + 1) * DAY_MS;
  });

  return {
    state,
    deckId,
    dueCardIds: selectedCards.slice(0, 2).map(card => card.id),
    upcomingCardIds: selectedCards.slice(2).map(card => card.id),
    demoCardIds: selectedCards.filter(card => card.showcaseDemoOnly).map(card => card.id),
    examDate: now + daysUntilExam * DAY_MS
  };
}
