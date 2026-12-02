export function createStudySnapshot(state = {}, now = Date.now()) {
  const cardsByDeck = new Map();
  for (const card of Array.isArray(state.cards) ? state.cards : []) {
    const cards = cardsByDeck.get(card.deckId) || [];
    cards.push({
      cardId: card.id,
      front: String(card.front || '').slice(0, 100),
      baseInterval: Number(card.baseInterval) || 0,
      interval: Number(card.interval) || 0,
      repetitions: Number(card.repetitions) || 0,
      easeFactor: Number(card.easeFactor) || 2.5,
      exposureCredit: Number(card.exposureCredit) || 0,
      dueAt: Number(card.dueAt) || 0,
      due: (Number(card.dueAt) || 0) <= now
    });
    cardsByDeck.set(card.deckId, cards);
  }

  return {
    type: 'state-snapshot',
    timestamp: now,
    decks: (Array.isArray(state.decks) ? state.decks : []).map(deck => ({
      deckId: deck.id,
      name: deck.name,
      examDate: deck.examDate || null,
      archived: deck.archivedAt != null,
      cards: cardsByDeck.get(deck.id) || []
    }))
  };
}

export async function emitLiveTrace(event) {
  if (!event || typeof event.type !== 'string') return false;
  const runtime = globalThis.chrome?.runtime;
  if (!runtime?.sendMessage) return false;

  try {
    const response = await runtime.sendMessage({
      action: 'liveTrace',
      event: {
        ...event,
        timestamp: event.timestamp || Date.now()
      }
    });
    return response?.success === true;
  } catch (error) {
    console.warn('[TabDungeon] Could not send live trace event:', error.message);
    return false;
  }
}
