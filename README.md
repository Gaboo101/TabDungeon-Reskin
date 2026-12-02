# TabDungeon

TabDungeon is a Chrome MV3 flashcard study helper for topic-based decks and spaced review. It tracks active-page relevance locally and gives capped exposure credit toward the next successful SM-2 review. The review interface includes a lightweight pixel-art presentation, but it is not a blocking game or productivity judge.

## Load the unpacked extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select this repository folder.
5. Open the Chrome side panel and select TabDungeon.

## Commands

Run these from the repository root:

- `npm test` - run the Node test suite.
- `npm run evaluate` - evaluate the relevance classifier against the sample dataset.
- `npm run batch-sim` - run 500 learners across simulation variants and write `docs/simulation-results.csv`.
- `npm run calc-sheet` - generate `docs/CALCULATION_SHEET.md` from real relevance and scheduler functions.
- `npm run benchmark:decks` - benchmark synthetic deck-model building, classification, due counts, and list preparation.
- `npm run trace` - print real deck, TF-IDF, dwell/exposure-credit, and SM-2 schedule events in the terminal.
- `npm run batch-sim -- 20` - run a small batch with a custom learner count.
- `npm run benchmark:decks -- 50 2` - benchmark with 50 cards per deck and twice the sample text.

## Live algorithm trace

For a recording, open a terminal in the repository root and run `npm run trace` before reloading the unpacked extension. The listener binds only to `127.0.0.1`; it accepts events from a Chrome extension origin and prints them to the terminal without saving a log file. Reopen the Deck Manager or the side panel's Cards view to print a current deck/card schedule snapshot, then use the extension normally.

On startup, the terminal prints a short guide to the TF-IDF, dwell-credit, and SM-2 algorithms. Each event then explains the real inputs, intermediate calculations, and result in plain language. Dwell is flushed about every 30 seconds and when you switch away from a page. Exposure credit accumulates during related-page dwell but changes a card interval only at its next review; a failed-quality review currently clears stored credit without applying its multiplier. Setting an exam date stores the deadline; the scheduler applies its cap during review and does not immediately recalculate existing intervals. Stop the listener with Ctrl+C.

## Preparing a showcase

Open the full Deck Manager and choose **Prepare showcase data**. Select the existing active deck you want to present, then confirm. The setup backs up the affected local study data, makes two cards due, seeds visible exposure credit, and sets a near exam date so the deadline cap can be demonstrated. Existing card text and other decks are preserved; if the selected deck has fewer than two cards, clearly marked temporary placeholders are added. Use **Restore original study data** after recording to undo the setup and any demo changes.

The `npm test` command runs tests grouped by file and prints selected data-flow diagnostics for relevance, exposure, scheduling, and showcase preparation.

The Deck Manager displays current Chrome local-storage usage and paginates large deck/card lists. The deck benchmark reports local Node timings and serialized study-state size for increasing deck counts. It is a repeatable comparison tool, not a universal capacity guarantee; Chrome side-panel rendering and real-device responsiveness still need to be measured separately.

Decks support editable descriptions, keywords, exam dates, color presets, and icons. Active decks can be searched and sorted; archived decks retain their cards and schedules for restoration. Permanent deletion is only available from the archived view.

Open `simulation/simulation.html` through the Chrome extension or as a local file. The page uses sample/in-memory data and does not read or write the real study state.

## What is algorithmic vs machine learning

- **SM-2 scheduling** is a deterministic scheduling algorithm.
- **TF-IDF cosine relevance** is an information-retrieval similarity method.
- **Naive Bayes (`core/relevance-model.js`)** is a small offline classifier for evaluation. It is not used by the Chrome extension at runtime.
- **Threshold values** are currently marked as provisional and tuned with the available labeled sample. They are not a claim of validated memory or learning benefit.

The simulation is feasibility evidence only. It encodes assumptions and should not be interpreted as proof that exposure improves retention. The `BOOST` parameter is a hypothesis to test.

## Algorithm overview

- Page text is tokenized and compared with a TF-IDF deck model using cosine similarity.
- Exposure credit accumulates over a continuous related-page stay and is capped per card and by the configured credit parameters.
- Exam dates can cap the final review interval.
- `card.baseInterval` preserves the plain SM-2 chain; `card.interval` stores the final adjusted interval.

## Reports

- `docs/CODEBASE_GUIDE.md` - code map, runtime data flows, and algorithm details.
- `docs/CALCULATION_SHEET.md` - generated worked examples.
- `docs/simulation-results.csv` - batch simulation output.
- `docs/ALGORITHM_CHANGELOG.md` - before/after algorithm changes.

## Gemini Guide

The optional Gemini Guide uses a locally stored API key. The key is sent with the `x-goog-api-key` header and is not included in the request URL. Core study and simulation functions remain local and do not require the API.
