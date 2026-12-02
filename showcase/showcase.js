import { createShowcaseState } from '../core/showcase-state.js';
import { createStudySnapshot, emitLiveTrace } from '../core/live-trace.js';
import { getActiveDecks } from '../state/deck-utils.js';

const BACKUP_KEY = 'tabDungeonShowcaseBackup';
const STORAGE_KEYS = [
  'studyState',
  'exposureVisits',
  'studyStats',
  'relevanceDeckModels',
  'relevanceDeckModelsSignature'
];

const deckSelect = document.getElementById('showcase-deck');
const preview = document.getElementById('showcase-preview');
const status = document.getElementById('showcase-status');
const prepareButton = document.getElementById('prepare-showcase');
const restoreButton = document.getElementById('restore-showcase');

function setStatus(message, isError = false) {
  status.textContent = message;
  status.dataset.error = String(isError);
}

function getSelectedDeck(state) {
  return getActiveDecks(state).find(deck => deck.id === deckSelect.value) || null;
}

function renderPreview(state) {
  const deck = getSelectedDeck(state);
  if (!deck) {
    preview.textContent = 'Create an active deck before preparing showcase data.';
    prepareButton.disabled = true;
    return;
  }
  const cards = (state.cards || []).filter(card => card.deckId === deck.id);
  const demoCardsNeeded = Math.max(0, 2 - cards.length);
  preview.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = `Deck: ${deck.name}`;
  const details = document.createElement('ul');
  [
    `${Math.max(2, cards.length)} cards visible after setup`,
    `2 cards due now; remaining cards scheduled in the future`,
    '0.35 and 0.20 exposure credit on the first two due cards',
    'Exam deadline set 10 days from setup to make the review cap visible',
    demoCardsNeeded
      ? `${demoCardsNeeded} clearly marked placeholder card(s) added temporarily`
      : 'Uses your existing card content; no placeholder cards needed'
  ].forEach(text => {
    const item = document.createElement('li');
    item.textContent = text;
    details.appendChild(item);
  });
  preview.append(title, details);
  prepareButton.disabled = false;
}

function showBackupState(backup) {
  const hasBackup = Boolean(backup);
  prepareButton.disabled = hasBackup || deckSelect.options.length === 0;
  restoreButton.disabled = false;
  restoreButton.hidden = !hasBackup;
  if (hasBackup) {
    setStatus(`A showcase backup already exists from ${new Date(backup.createdAt).toLocaleString()}. Restore it before creating another.`);
  }
}

async function load() {
  try {
    const stored = await chrome.storage.local.get([...STORAGE_KEYS, BACKUP_KEY]);
    deckSelect.replaceChildren();
    for (const deck of getActiveDecks(stored.studyState)) {
      const option = document.createElement('option');
      option.value = deck.id;
      option.textContent = deck.name;
      deckSelect.appendChild(option);
    }
    renderPreview(stored.studyState || {});
    showBackupState(stored[BACKUP_KEY]);
  } catch (error) {
    setStatus(`Could not load local study data: ${error.message}`, true);
  }
}

async function restoreBackup(backup) {
  await chrome.storage.local.set(backup.values);
  if (backup.missingKeys.length) await chrome.storage.local.remove(backup.missingKeys);
  await chrome.storage.local.remove(BACKUP_KEY);
}

async function notifyStudyStateChanged() {
  try {
    await chrome.runtime.sendMessage({ action: 'studyStateChanged' });
  } catch (error) {
    console.warn('Could not notify the side panel about showcase data changes:', error.message);
  }
}

prepareButton.addEventListener('click', async () => {
  const selectedDeck = deckSelect.options[deckSelect.selectedIndex]?.textContent || 'selected deck';
  if (!confirm(`Back up your current data and temporarily adjust "${selectedDeck}" for the showcase? Restore after recording to recover the original study data.`)) {
    return;
  }

  prepareButton.disabled = true;
  try {
    const stored = await chrome.storage.local.get([...STORAGE_KEYS, BACKUP_KEY]);
    if (stored[BACKUP_KEY]) throw new Error('A showcase backup already exists. Restore it first.');
    const now = Date.now();
    const originalValues = Object.fromEntries(
      STORAGE_KEYS.filter(key => Object.hasOwn(stored, key)).map(key => [key, stored[key]])
    );
    const backup = {
      version: 1,
      createdAt: now,
      values: originalValues,
      missingKeys: STORAGE_KEYS.filter(key => !Object.hasOwn(stored, key))
    };
    const prepared = createShowcaseState(stored.studyState, deckSelect.value, { now });
    await chrome.storage.local.set({ [BACKUP_KEY]: backup });
    try {
      await chrome.storage.local.set({
        studyState: prepared.state,
        exposureVisits: {},
        relevanceDeckModels: [],
        relevanceDeckModelsSignature: ''
      });
    } catch (error) {
      await restoreBackup(backup);
      throw error;
    }

    await notifyStudyStateChanged();
    void emitLiveTrace(createStudySnapshot(prepared.state, now));
    const demoCount = prepared.demoCardIds.length;
    setStatus(`Showcase ready for "${selectedDeck}". ${prepared.dueCardIds.length} cards are due; ${demoCount} temporary placeholder card(s) were added. Your original data is backed up on this device. Restore it here after recording.`);
    restoreButton.hidden = false;
    restoreButton.disabled = false;
    prepareButton.textContent = 'Showcase prepared';
  } catch (error) {
    setStatus(`Could not prepare showcase data: ${error.message}`, true);
    prepareButton.disabled = false;
  }
});

restoreButton.addEventListener('click', async () => {
  if (!confirm('Restore the exact study data saved before showcase setup? This will discard changes made during the demo.')) return;
  restoreButton.disabled = true;
  try {
    const stored = await chrome.storage.local.get(BACKUP_KEY);
    const backup = stored[BACKUP_KEY];
    if (!backup || backup.version !== 1 || !backup.values || !Array.isArray(backup.missingKeys)) {
      throw new Error('The saved showcase backup is missing or invalid; current data was not changed.');
    }
    await restoreBackup(backup);
    await notifyStudyStateChanged();
    const restored = await chrome.storage.local.get('studyState');
    void emitLiveTrace(createStudySnapshot(restored.studyState, Date.now()));
    setStatus('Original study data restored. The showcase backup has been removed.');
    restoreButton.hidden = true;
    prepareButton.hidden = false;
    prepareButton.textContent = 'Back up and prepare showcase';
    await load();
  } catch (error) {
    setStatus(`Could not restore the showcase backup: ${error.message}`, true);
    restoreButton.disabled = false;
  }
});

deckSelect.addEventListener('change', async () => {
  const stored = await chrome.storage.local.get(['studyState', BACKUP_KEY]);
  renderPreview(stored.studyState || {});
  showBackupState(stored[BACKUP_KEY]);
});

document.getElementById('back-to-manager').addEventListener('click', () => {
  window.location.href = chrome.runtime.getURL('deck-manager/deck-manager.html');
});

load();
