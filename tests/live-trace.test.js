import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { PARAMS } from '../core/params.js';
import { calculateReview } from '../core/scheduler.js';
import { createStudySnapshot } from '../core/live-trace.js';
import {
  createLiveTraceServer,
  formatAlgorithmGuide,
  formatTraceEvent
} from '../scripts/live-trace.js';

test('study snapshot includes per-card schedule and exposure but not card answers', () => {
  const now = Date.UTC(2026, 10, 29);
  const snapshot = createStudySnapshot({
    decks: [{ id: 'biology', name: 'Biology', examDate: now + 86400000 }],
    cards: [{
      id: 'card-1',
      deckId: 'biology',
      front: 'What is mitosis?',
      back: 'Cell division',
      baseInterval: 3,
      interval: 3.5,
      repetitions: 2,
      easeFactor: 2.4,
      exposureCredit: 0.25,
      dueAt: now + 86400000
    }]
  }, now);

  assert.equal(snapshot.type, 'state-snapshot');
  assert.deepEqual(snapshot.decks[0].cards[0], {
    cardId: 'card-1',
    front: 'What is mitosis?',
    baseInterval: 3,
    interval: 3.5,
    repetitions: 2,
    easeFactor: 2.4,
    exposureCredit: 0.25,
    dueAt: now + 86400000,
    due: false
  });
  assert.equal('back' in snapshot.decks[0].cards[0], false);
});

test('trace formatter explains exposure accumulation and the later review application', () => {
  const exposure = formatTraceEvent({
    type: 'exposure-credit',
    timestamp: Date.UTC(2026, 10, 29),
    deckName: 'Biology',
    creditIncrement: 0.1,
    score: 0.8,
    visitDwellMs: 60000,
    previousVisitDwellMs: 0,
    creditFormula: 'LAMBDA * score * dwell / T_FULL',
    formulaInputs: {
      lambda: 0.5,
      score: 0.8,
      minimumDwellMs: 30000,
      fullDwellMs: 120000,
      previousVisitDwellMs: 0,
      totalVisitDwellMs: 60000
    },
    cards: [{
      cardId: 'card-1',
      front: 'What is mitosis?',
      creditBefore: 0.2,
      creditAfter: 0.3,
      creditAdded: 0.1,
      cap: 1
    }]
  });
  const review = formatTraceEvent({
    type: 'review-scheduled',
    timestamp: Date.UTC(2026, 10, 29),
    deckName: 'Biology',
    quality: 4,
    exposureCredit: 0.3,
    card: { cardId: 'card-1', front: 'What is mitosis?' },
    before: { baseInterval: 1, interval: 1, dueAt: 0 },
    after: {
      baseInterval: 3,
      interval: 3.06,
      dueAt: Date.UTC(2026, 11, 2),
      schedule: { deadlineCap: null }
    },
    steps: [{
      id: 'final-interval',
      label: 'Final interval',
      formula: 'finalInterval = min(intervalBeforeCap, deadlineCap)',
      inputs: { intervalBeforeCap: 3.06, deadlineCap: null },
      result: 3.06
    }]
  });

  assert.match(exposure, /0\.2000 -> 0\.3000 \/ 1\.0000/);
  assert.match(exposure, /LAMBDA/);
  assert.match(exposure, /does not change a review interval until that card is reviewed/);
  assert.match(review, /Final interval: 1\.00d -> 3\.06d/);
  assert.match(review, /deadline cap: none/);
  assert.match(review, /Final interval: 3\.06d \(no deadline cap\)/);
});

test('algorithm guide prints live TF-IDF, exposure and scheduler rules', () => {
  const guide = formatAlgorithmGuide(PARAMS);

  assert.match(guide, /IDF = ln\(\(N \+ 1\) \/ \(document frequency \+ 1\)\) \+ 1/);
  assert.match(guide, /Cosine = dot \/ \(page norm x deck norm\)/);
  assert.match(guide, /related >= 0\.15, unrelated <= 0\.05/);
  assert.match(guide, /Credit increment = max\(0,/);
  assert.match(guide, /Successful reviews: repetition 1 -> 1 day/);
  assert.match(guide, /future exam date caps interval/);
});

test('relevance trace explains its TF-IDF inputs and classification thresholds', () => {
  const output = formatTraceEvent({
    type: 'page-relevance',
    timestamp: Date.UTC(2026, 10, 29),
    deckName: 'Biology',
    score: 0.6,
    label: 'related',
    matchedTerms: ['cell', 'division'],
    thresholds: { T_HI: 0.15, T_LO: 0.05 },
    deckVocabularySize: 24,
    pageTokenCount: 5,
    minimumPageTokens: 3,
    titleWeight: 2,
    dot: 0.72,
    pageNorm: 1.2,
    deckNorm: 1,
    offTopicTerms: ['unrelated'],
    tokens: [{ raw: 'cells', kept: true, stemmed: 'cell' }],
    termWeights: [{
      term: 'cell',
      pageTf: 2,
      idf: 1.5,
      pageWeight: 3,
      deckWeight: 0.4,
      contribution: 1.2
    }]
  });

  assert.match(output, /tokenize title x2/);
  assert.match(output, /Token check: 5 kept \/ 3 required/);
  assert.match(output, /Score: dot 0\.720 \/ \(page norm 1\.200 x deck norm 1\.000\) = 0\.600/);
  assert.match(output, /outside-vocabulary terms/);
  assert.match(output, /cell: tf=2, idf=1\.500/);
});

test('review trace explains each SM-2 step with the actual computed values', () => {
  const now = Date.UTC(2026, 0, 1);
  const card = {
    id: 'card-1',
    front: 'What is mitosis?',
    baseInterval: 10,
    interval: 10,
    repetitions: 3,
    easeFactor: 2.5,
    exposureCredit: 0.5,
    dueAt: now,
    lapses: 0
  };
  const result = calculateReview(card, 4, {
    now,
    deck: { examDate: now + 10 * 86400000 },
    params: PARAMS
  });
  const output = formatTraceEvent({
    type: 'review-scheduled',
    timestamp: now,
    deckName: 'Biology',
    quality: 4,
    exposureCredit: card.exposureCredit,
    card: { cardId: card.id, front: card.front },
    before: card,
    after: {
      ...result,
      schedule: result.schedule
    },
    steps: result.trace
  });

  assert.match(output, /Later successful repetition: round\(10\.00d x ease 2\.50\) = 25d/);
  assert.match(output, /Exposure multiplier \(one-sided\): clamp\(1\.100, 1\.00, 1\.25\) = 1\.100/);
  assert.match(output, /Deadline cap: \(10\.00 days until exam \/ 3 planned reviews\) = 3\.33 days maximum/);
  assert.match(output, /Final interval: min\(27\.50d, 3\.33d cap\) = 3\.33d/);
});

test('practice-test trace makes clear that rating does not schedule the card', () => {
  const now = Date.UTC(2026, 10, 29);
  const card = {
    id: 'card-1',
    front: 'What is mitosis?',
    baseInterval: 6,
    interval: 6,
    repetitions: 2,
    easeFactor: 2.5,
    exposureCredit: 0.35,
    dueAt: now,
    lapses: 0
  };
  const preview = calculateReview(card, 4, { now, deck: {}, params: PARAMS });
  const output = formatTraceEvent({
    type: 'practice-test-rated',
    timestamp: now,
    deckName: 'Biology',
    quality: 4,
    exposureCredit: card.exposureCredit,
    card: { cardId: card.id, front: card.front },
    before: card,
    after: {
      ...preview,
      schedule: preview.schedule
    },
    steps: preview.trace
  });

  assert.match(output, /PRACTICE TEST - SM-2 PREVIEW - Biology/);
  assert.match(output, /calculation below is hypothetical; the card schedule, exposure credit, and review history were not changed/);
  assert.match(output, /Base interval: 6\.00d -> 15\.00d/);
  assert.match(output, /Final interval: 6\.00d -> 16\.05d/);
  assert.match(output, /Exposure multiplier \(one-sided\): clamp\(1\.070, 1\.00, 1\.25\) = 1\.070/);
});

test('local listener accepts extension events and rejects non-extension origins', async t => {
  let output = '';
  const server = createLiveTraceServer({
    host: '127.0.0.1',
    port: 0,
    write: text => { output += text; }
  });
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const address = server.address();
  const endpoint = `http://127.0.0.1:${address.port}/event`;
  const denied = await fetch(endpoint, {
    method: 'POST',
    headers: { Origin: 'https://example.com', 'Content-Type': 'text/plain' },
    body: JSON.stringify({ type: 'state-snapshot' })
  });
  assert.equal(denied.status, 403);

  const accepted = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Origin: `chrome-extension://${'a'.repeat(32)}`,
      'Content-Type': 'text/plain'
    },
    body: JSON.stringify({ type: 'deck-created', name: 'Biology', examDate: null, cardCount: 0 })
  });
  assert.equal(accepted.status, 204);
  assert.match(output, /DECK CREATED - Biology/);
});
