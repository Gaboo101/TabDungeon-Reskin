import assert from 'node:assert/strict';
import test from 'node:test';
import { setupCards } from '../sidepanel/flashcards.js';

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.dataset = {};
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this._textContent = '';
  }

  get textContent() {
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value);
    if (this._textContent === '') {
      this.children = [];
      if (this.tagName === 'SELECT') this.value = '';
    }
  }

  get options() {
    return this.children;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  appendChild(child) {
    this.children.push(child);
    if (this.tagName === 'SELECT' && this.children.length === 1) {
      this.value = child.value;
    }
    return child;
  }

  append(...children) {
    children.forEach(child => this.appendChild(child));
  }

  setAttribute() {}

  focus() {}

  async dispatch(type) {
    for (const listener of this.listeners.get(type) || []) {
      await listener({ target: this });
    }
  }
}

test('practice-test ratings leave card schedules, exposure, and review history unchanged', async t => {
  const originalCard = {
    id: 'card-1',
    deckId: 'deck-1',
    front: 'What is cohesion?',
    back: 'Related responsibilities',
    baseInterval: 6,
    interval: 6,
    repetitions: 2,
    easeFactor: 2.5,
    dueAt: Date.now() + 86400000,
    exposureCredit: 0.35,
    lapses: 0
  };
  const originalState = {
    decks: [{ id: 'deck-1', name: 'Software Design' }],
    cards: [originalCard],
    history: []
  };
  const stored = { studyState: originalState };
  const writes = [];
  const traceEvents = [];
  const storage = {
    async get(key) {
      return { [key]: stored[key] };
    },
    async set(values) {
      writes.push(values);
      Object.assign(stored, values);
    }
  };
  const chromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const elements = new Map();
  const qualityButton = new FakeElement('button');
  qualityButton.dataset.quality = '4';
  const fakeDocument = {
    createElement: tagName => new FakeElement(tagName),
    querySelectorAll: selector => selector === '.quality-button' ? [qualityButton] : []
  };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      storage: { local: storage },
      runtime: {
        async sendMessage(message) {
          if (message.action === 'liveTrace') traceEvents.push(message.event);
          return { success: true };
        }
      }
    }
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
  t.after(() => {
    if (chromeDescriptor) Object.defineProperty(globalThis, 'chrome', chromeDescriptor);
    else delete globalThis.chrome;
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
  });

  const getElement = id => {
    if (!elements.has(id)) {
      const tagName = id.endsWith('-select') ? 'select' : 'div';
      elements.set(id, new FakeElement(tagName));
    }
    return elements.get(id);
  };
  const cards = setupCards(getElement, {}, null);
  await cards.load();

  await getElement('show-test-options').dispatch('click');
  await getElement('start-deck-test').dispatch('click');
  getElement('card-response').value = 'Related responsibilities';
  await getElement('submit-card-answer').dispatch('click');
  await qualityButton.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(cards.getState(), originalState);
  assert.deepEqual(writes, []);
  assert.equal(traceEvents.some(event => event.type === 'review-scheduled'), false);
  const practiceEvent = traceEvents.find(event => event.type === 'practice-test-rated');
  assert.ok(practiceEvent, `Expected a practice rating trace event; received ${JSON.stringify(traceEvents)}`);
  assert.equal(practiceEvent.before.interval, originalCard.interval);
  assert.equal(practiceEvent.after.interval, 16.05);
  assert.equal(practiceEvent.steps.at(-1).result, 16.05);
});
