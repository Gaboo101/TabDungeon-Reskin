# TabDungeon Code and Algorithm Guide

This guide explains how the current extension is organized and how its main data
flows work. It describes the implementation in this repository; it is not a
claim that the algorithms have been validated as improving learning or memory.

## 1. Architecture at a glance

TabDungeon is a Chrome Manifest V3 extension with a vanilla JavaScript side panel
and service worker. Core algorithms are written as local JavaScript modules so
they can run in both the extension and Node-based tests.

```text
Chrome tabs
    |
    v
background/index.js ---- page metadata ----> core/relevance.js
    |                                            |
    | dwell + related deck                      | relevance score / label
    v                                            v
core/exposure.js --------------------------> studyState card credit
                                                 |
Side-panel review rating ------------------------+
    |
    v
core/scheduler.js --------------------------> per-card interval and due date
    |
    +--> game/controller.js --> separate gameState and visual effects
    |
    +--> core/live-trace.js --> background --> optional local trace listener
```

The extension's top-level declaration and permissions are in
[manifest.json](../manifest.json). Major code areas:

| Area | Responsibility |
| --- | --- |
| [background/](../background/index.js) | Tab events, page metadata, dwell tracking, relevance checks, Chrome message handling, and optional Guide API calls. |
| [core/](../core/relevance.js) | Pure relevance, exposure, scheduling, simulation, and showcase-state logic. |
| [state/](../state/study-state.js) | Study-state defaults, card initialization, migration, and deck helpers. |
| [sidepanel/](../sidepanel/sidepanel.html) | Stats/study view, deck list, Guide, settings, and practice/review interaction. |
| [deck-manager/](../deck-manager/deck-manager.js) | Full-size deck and card editing, archiving, and deletion. |
| [game/](../game/controller.js) | Separate XP/streak state and pixel-art presentation effects. |
| [simulation/](../simulation/simulation.html) | Developer-facing calculations using sample data and explicit simulation inputs. |
| [showcase/](../showcase/index.html) | User-triggered, backed-up preparation of temporary demo schedules. |
| [scripts/](../scripts/live-trace.js) | Node tools for live tracing, evaluation, reports, and benchmarks. |

## 2. Data model and persistence

The main study state is stored in Chrome local storage under `studyState`.
It contains `decks`, `cards`, and `history`.

- A deck holds its name, optional description and keywords, optional `examDate`,
  display color/icon, and optional archive timestamp.
- A card belongs to a deck and stores its prompt/answer plus `baseInterval`,
  final `interval`, successful `repetitions`, `easeFactor`, `dueAt`,
  `exposureCredit`, and `lapses`.
- A card without a due date is initialized with `dueAt: 0`, so it is due
  immediately. Due status is determined by comparing `dueAt` with the current
  time.
- Review history is appended when a real due-card review is submitted. Practice
  tests calculate a hypothetical schedule but do not append history or save
  changes to the card schedule.

[state/study-state.js](../state/study-state.js) creates default data and adds
missing card scheduling fields. Its legacy migration recognizes the original
`focus`/`web` seed and replaces it with current defaults; it does not normalize
all missing deck exam dates.
[state/deck-utils.js](../state/deck-utils.js) groups cards, filters archived
decks from active study, and restricts permanent deletion to archived decks.

Other stored data has separate purposes:

| Storage key | Purpose |
| --- | --- |
| `exposureVisits` | Per-day, per-deck, per-normalized-page dwell totals used to cap credit awards. |
| `studyStats` | Session start, accumulated exposure time, new tabs, and current due count. |
| `relevanceDeckModels` and signature | Cached relevance models; invalidated when study state changes. |
| `gameState` | Separate XP, streak, daily progress, and game statistics. |
| `tabDungeonActiveExposure` | Active-page timer state, normally in `chrome.storage.session`, with local-storage fallback. |
| `apiKey`, `aiEnabled`, and UI settings | Optional Guide configuration and display preferences in local storage. |

## 3. Page metadata, eligibility, and active-tab tracking

The background worker listens for tab activation, navigation/loading updates,
window focus changes, idle-state changes, and tab removal. It starts timing only
for an eligible HTTP(S) page in the active, focused window while the user is
active.

`getTabMetadata()` injects a small function into the active page and reads:

- `document.title`
- Description text from description, Open Graph, and Twitter metadata tags
- Keywords/title text from keywords, Open Graph, and Twitter metadata tags
- Text of up to ten `h1`, `h2`, and `h3` headings

It does not collect the page's full body text. If metadata injection fails, it
logs a warning and returns empty metadata. Internal Chrome pages, extension
pages, `about:` pages, `file:` URLs, and new-tab URLs are not scorable.
Normalized page keys use the HTTP(S) origin and path, remove the fragment, and
remove common tracking parameters (`utm_*`, `fbclid`, and `gclid`).

Tracking state records the active tab/window, normalized URL, collected
metadata, and timestamps. The worker has a 30-second alarm and also flushes
when switching away from a page. Each elapsed-time increment is capped at five
minutes to avoid counting a long suspended-worker gap as continuous reading.
The worker persists enough tracking state to rehydrate after a service-worker
restart; it checks that the tracked tab is still active and the window focused
before crediting time.

Main implementation: [background/index.js](../background/index.js) and
[core/exposure.js](../core/exposure.js).

## 4. Relevance algorithm: page versus deck

Runtime relevance is implemented in [core/relevance.js](../core/relevance.js).
It answers “How much does this page's metadata overlap this deck's topic?” It
does not decide whether a page is good or bad for studying.

### 4.1 Build the deck model

1. Treat each card's front and back text as one document.
2. If present, join the deck description and keywords as one additional
   document. This metadata document participates in the deck-vector average.
3. Tokenize documents, form a sorted deck vocabulary, and count document
   frequency (`df`) for each term.
4. Compute smoothed inverse document frequency:

   ```text
   IDF(term) = ln((N + 1) / (df(term) + 1)) + 1
   ```

   `N` is the number of card documents plus the optional metadata document.
5. For each card, count each vocabulary term, multiply by its IDF, and
   L2-normalize that card vector.
6. Average the normalized card vectors (and metadata vector, if present), then
   L2-normalize the mean to create the deck vector.

The model also stores each card vector and its card ID for optional
card-level scoring. Empty and one-card decks are handled without division by
zero.

### 4.2 Tokenize page text

The page text is title (counted twice), description, keywords, and headings.
Tokenization lowercases text, splits on non-alphanumeric characters, and drops
short tokens, pure numbers, and English/common Filipino stopwords. A small,
deterministic suffix rule can remove `ing`, `ed`, `sses`, or a final `s` while
preserving endings such as `ss`, `us`, and `is`.

If fewer than `MIN_PAGE_TOKENS` remain (currently 3), the result is score `0`
and label `uncertain`.

### 4.3 Score and label

For in-vocabulary page terms, page term counts are multiplied by the deck's IDF.
Out-of-vocabulary terms do not contribute to the dot product, but their weights
are included in the page-vector norm, which can lower the similarity score.
The cosine result is clamped to `[0, 1]`:

```text
cosine = dot(pageVector, deckVector) / (|pageVector| * |deckVector|)

related   if cosine >= T_HI
unrelated if cosine <= T_LO
uncertain otherwise
```

Current thresholds in [core/params.js](../core/params.js) are `T_HI = 0.15`
and `T_LO = 0.05`. They are explicitly marked provisional; they are not
learned weights or validated cutoffs.

`classifyAgainstDecks()` returns the highest-scoring deck, even if its label is
uncertain or unrelated. The side panel displays a deck name only when the best
match is labelled related. Exposure processing instead scores every active deck
independently, so a page can be related to more than one deck.

## 5. Dwell and exposure-credit algorithm

The background accumulates dwell only while the page is active, focused, and
the browser idle state is active. The per-flush increment must be at least
`MIN_DWELL` (currently 30 seconds) before relevance scoring and exposure
processing run.

For each page/deck/day visit, awardable dwell is capped at `T_FULL` (currently
120 seconds). The increment is proportional to the page's relevance score:

```text
newAwardableDwell =
  max(0, min(totalVisitDwell, T_FULL) - min(previousVisitDwell, T_FULL))

creditIncrement =
  LAMBDA * relevanceScore * newAwardableDwell / T_FULL
```

The current `LAMBDA` is `0.5`. Visit totals are keyed by UTC day, deck ID, and a
hash of the normalized page URL; old visit records are pruned after seven days.
When the increment is positive, it is added to every card in that related deck,
with each card clamped to `CREDIT_CAP` (currently `1.0`). This changes stored
credit, not a card interval. The interval is recalculated only when the card is
reviewed.

The background emits a relevance event for every active deck and an exposure
event for related decks. Unrelated or uncertain results do not earn credit.

## 6. Review scheduler (SM-2 plus optional exposure and exam cap)

The scheduler is a pure function in [core/scheduler.js](../core/scheduler.js).
It receives a card, a recall quality, the review timestamp, its deck, and
parameters. The current side-panel choices are Again (`1`), Hard (`3`), Good
(`4`), and Easy (`5`); the scheduler itself clamps numeric input to `0–5`.

### 6.1 Update ease and base interval

Ease is updated using the SM-2-style quality adjustment and has a lower bound
of `1.3`:

```text
d = 5 - quality
newEase = max(1.3, oldEase + (0.1 - d * (0.08 + d * 0.02)))
```

For quality below `3`, repetitions reset to zero and the base interval resets
to one day. For successful quality (`3` or greater), repetitions increase:

- First successful repetition: 1 day
- Second successful repetition: 6 days
- Later successful repetitions: `max(1, round(previousBaseInterval * newEase))`

`baseInterval` stores this plain scheduling chain separately from `interval`.
That prevents exposure-adjusted intervals from compounding into later base
intervals.

### 6.2 Apply exposure and deadline

On successful quality, stored exposure is clamped to `CREDIT_CAP` and used to
calculate the multiplier. Failed quality uses zero credit. The default is
one-sided:

```text
multiplier = clamp(1 + GAMMA * credit, 1, MAX_MULT)
```

Current `GAMMA` is `0.2`, `MAX_MULT` is `1.25`, and `CREDIT_CAP` is `1.0`.
An optional two-sided mode exists in the scheduler for experiments, but it is
not the default runtime mode.

The pre-deadline interval is at least one day:

```text
intervalBeforeCap = max(1, baseInterval * multiplier)
```

For a future exam date, the scheduler calculates a cap from the remaining days
and `K_REVIEWS` (currently 3):

```text
deadlineCap = max(1, daysUntilExam / K_REVIEWS)
finalInterval = min(intervalBeforeCap, deadlineCap)
```

Without a future exam date, there is no deadline cap and the pre-cap interval
is used. `dueAt` is the review time plus the final interval in milliseconds.
After a real review, stored exposure is cleared whether the quality succeeds or
fails; failed reviews do not use it as a multiplier.

### 6.3 Real reviews versus practice tests

An actual due-card rating saves the updated card and appends review history. A
practice test calls the same scheduler to calculate a preview, but does not
save the hypothetical interval, due date, exposure consumption, or review
history. Its trace event is labelled `PRACTICE TEST - SM-2 PREVIEW`.

Practice ratings are also passed to the separate game layer, so game XP or
streak state may change even though the card schedule does not. This game state
is stored under `gameState`, separately from `studyState`.

## 7. Extension interface parts

### Side panel

The side panel is defined in [sidepanel/sidepanel.html](../sidepanel/sidepanel.html)
and wired by [sidepanel/main.js](../sidepanel/main.js).

- **Stats / study view:** Displays active-tab context, due-card controls, session
  statistics, and the pixel-art review scene. Active-tab context shows a deck
  only for a related best match.
- **Cards view:** Lists active decks and their card counts/due counts. It
  supports a quick deck-creation form, search, optional exam-date editing, and
  opening the full Deck Manager.
- **Due review:** Selects the earliest-due card in the chosen due deck. After
  typing an answer and revealing the back, the user selects a recall rating.
- **Practice test:** When there are no due cards, the user can choose a deck
  and step through its cards. Ratings create hypothetical scheduler previews
  but do not change study schedules.
- **Guide:** Sends the user's prompt to the optional Gemini service.
- **Settings:** Controls scale, AI enablement, animation/reduced-motion options,
  API key, and developer mode. Developer mode exposes the Simulation page.

When enabled and configured, the Guide sends the user's prompt, its system
prompt, and current session statistics to the Gemini `gemini-3.5-flash-lite`
endpoint. The API key is sent in the `x-goog-api-key` header rather than in the
URL. Card contents and page metadata are not automatically included in that
request. The rest of the study, relevance, and scheduling flow runs locally;
the optional trace sends events only to the loopback listener.

### Deck Manager

[deck-manager/deck-manager.js](../deck-manager/deck-manager.js) provides a
larger editing surface. It creates decks, edits descriptions/keywords/exam
dates/colors/icons, adds or edits cards, searches and sorts decks, and separates
active from archived decks. Archiving preserves cards and schedules; restoring
returns the deck to active study. Permanent deletion is offered only for
archived decks and removes their cards and associated review history. Lists are
paginated.

### Pixel-art presentation and game progression

[game/controller.js](../game/controller.js) connects review events to
[game/game-rules.js](../game/game-rules.js) and [game/arena.js](../game/arena.js).
This layer updates a separate `gameState` and controls sprite/animation
effects; it does not calculate flashcard intervals.

Game rules derive an enemy tier from card ease/lapses, grant XP based on tier
and rating, track daily progress and streaks, and may award a floor-cleared
bonus. Visual effects can be disabled or reduced in Settings. These are
presentation/gamification features, not part of the relevance or SM-2
calculation.

## 8. Developer Simulation page

The Simulation page uses fixed sample decks and in-memory inputs; it does not
read or update saved study schedules.

1. **Relevance:** Calculates a sample page against a selected sample deck and
   displays token processing, TF-IDF contributions, cosine score, label, and
   hypothetical dwell credit. Optionally, metadata from open tabs can be copied
   into the inputs; this still does not turn the simulation into live tracking.
2. **Scheduler:** Calls the real `calculateReview()` function and compares its
   result with `compareToStandard()`, which disables exposure and deadline
   adjustments for the baseline.
3. **Compare:** Calls `runSimulation()` for standard, one-sided exposure, and
   two-sided exposure variants, with and without a deadline cap.

The comparison model uses a seeded pseudo-random generator, assumed daily
related-page visit probabilities/dwell ranges, and a modeled recall function.
Its `BOOST` parameter is an assumption, not a measured learning effect. Results
are feasibility/model output, not a user study or proof of memory benefit.

Implementation: [simulation/simulation.js](../simulation/simulation.js) and
[core/simulation-model.js](../core/simulation-model.js).

## 9. Evaluation and algorithm status

The runtime extension uses TF-IDF/cosine relevance. It does not load or train
the Naive Bayes model. [core/relevance-model.js](../core/relevance-model.js)
implements a separate small Naive Bayes classifier used by the evaluation
script.

`npm run evaluate` compares the old task-blind classifier, thresholded TF-IDF,
and Naive Bayes. It reports confusion matrices, per-class precision/recall/F1,
macro-F1, and inference timing. Naive Bayes is evaluated with five folds; the
script also prints Cohen's or Fleiss' kappa when the input CSV contains the
corresponding rater columns. The TF-IDF threshold grid is selected using the
provided rows, so those threshold-tuning results should not be presented as an
independent held-out evaluation.

Current thresholds are provisional. Evaluation output depends on the supplied
labelled CSV/deck data; the current parameter comment records threshold tuning
on the six-row sample. Threshold tuning is not model training, and simulation
results are not human-subject evidence.

## 10. Showcase preparation

The Showcase page backs up selected local-storage keys before changing one
active deck. It sets two cards due with visible exposure credit, schedules any
additional cards in the future, and moves the selected deck's exam date to ten
days after setup. If there are fewer than two cards, it adds clearly marked
temporary examples. It clears exposure-visit/model caches so the demo starts
cleanly.

Restore replaces the backed-up study state, exposure visits, study statistics,
and relevance-model cache values (including removing keys that did not exist
before setup). It is a demo-state restore, not a general full-profile backup;
for example, `gameState` is not among the backed-up keys.

Implementation: [showcase/showcase.js](../showcase/showcase.js) and
[core/showcase-state.js](../core/showcase-state.js).

## 11. Live trace companion

The live trace is an optional local Node process, started with `npm run trace`.
The extension sends allowlisted events through its background worker to
`http://127.0.0.1:39147/event`. The listener binds to loopback, accepts Chrome
extension origins, prints events to the terminal, and does not write a log
file.

The startup guide and event formatter are in [scripts/live-trace.js](../scripts/live-trace.js).
Trace events include:

- `STATE SNAPSHOT`: saved per-deck/card schedules, not recalculated values
- `PAGE ACTIVE` and `DWELL`: timer starts and eligible elapsed increments
- `TF-IDF`: page-to-deck scores, labels, matched terms, and calculation details
- `EXPOSURE`: credit increment and per-card before/after values
- `SM-2 REVIEW`: actual review scheduling steps
- `PRACTICE TEST - SM-2 PREVIEW`: hypothetical scheduling steps that are not
  saved
- Deck/card creation, editing, archival, deletion, and date-reset events

The trace observes real extension events; it is not itself a scheduler or a
second simulation engine.

## 12. Useful commands and tests

Run these from the repository root:

| Command | What it does |
| --- | --- |
| `npm test` | Runs the Node test suite grouped by test file. |
| `npm run test-report` | Regenerates `docs/UNIT_TEST_REPORT.md` from the test suite. |
| `npm run trace` | Starts the local terminal trace listener. |
| `npm run evaluate` | Evaluates classifier approaches against supplied sample data. |
| `npm run calc-sheet` | Generates worked examples from the real relevance and scheduler functions. |
| `npm run batch-sim` | Runs the seeded multi-scenario simulation and writes a CSV report. |
| `npm run benchmark:decks` | Measures synthetic Node model-building, classification, due-count, and list-preparation work. |

Tests for core behavior are in [tests/](../tests/). Background tests exercise
the real worker with mocked Chrome APIs; source-contract tests inspect selected
UI requirements. Passing automated tests does not mean that live Chrome system
testing or user acceptance testing has been performed.

## 13. Presentation Script: Relevance Scoring and Scheduling

This script explains the two slides on relevance scoring and adaptive scheduling. The spoken lines avoid reading out the formula constants; point to them on the slides when useful.

### Slide 1: Relevance Scoring and Model Approach

**[Show the relevance-scoring flow.]**

“This slide shows how TabDungeon estimates whether the active page is related to a study deck. It does not judge a page as productive or distracting. It compares page metadata with the deck’s flashcard content.”

“The extension collects the active page’s title, description, keywords, and headings. It does not read the full page body. The deck side of the comparison comes from each card’s front and back, with the deck description and keywords included when they are available.”

“The title receives extra weight in the page text, so it contributes more to the comparison than the other metadata fields.”

“Before comparing the text, the scorer lowercases it, splits it into tokens, and removes short words, numbers, and common stopwords. It also applies a few simple suffix rules. These steps reduce superficial differences between page text and card text, but they are not a full linguistic stemmer.”

“The system then builds TF-IDF vectors. In simple terms, terms that help distinguish one deck from its other terms receive more weight. Cosine similarity measures how closely the page vector points in the same direction as the deck vector. A higher score means more overlap with that deck’s vocabulary; it does not prove that the page is useful or that the learner has learned the topic.”

“The thresholds map the score to related, uncertain, or unrelated. Uncertain is not treated as unrelated. Only a related result can earn exposure credit, and that credit is capped and used later by the scheduler.”

**[Point to the dashed Naive Bayes box.]**

“The Naive Bayes model is separate from runtime scoring. It is an offline comparison in the evaluation script, using similarity, dwell-time, and domain features. It is not downloaded, trained, or consulted while the extension classifies a live page.”

### Slide 2: Adaptive Scheduling and Game Layer

**[Show the scheduler and game-layer slide.]**

“When a learner rates a card, the scheduler updates the card’s ease and repetition history. A low-recall rating resets the repetition sequence and brings the card back sooner. Successful ratings move the card along its base review schedule.”

“Exposure credit can adjust the interval after a successful review. It comes from time spent on a page that is related to the deck, and the credit is capped. Browsing does not immediately rewrite the card’s due date; the credit is considered at the next review and then cleared.”

“If a future exam date is set, the scheduler also applies a deadline cap. It compares the normal adjusted interval with a cap based on the time remaining before the exam, then uses the shorter interval. Without an exam date, there is no deadline cap, so the deck uses Retention Mode.”

“The game layer responds to review events with separate XP, streak, level, and arena effects. It is presentation and motivation logic, not part of the interval calculation. The optional AI Guide is also separate: neither the relevance scorer nor the scheduler depends on the Guide.”

“Together, these parts let the extension explain both why a page received a relevance label and how a review interval was calculated. The simulation can explore outcomes under stated assumptions, but it does not demonstrate that the system improves memory.”

### Presenter Notes

- The spoken script intentionally does not read numerical constants aloud. The formulas and values can remain visible on the slides.
- Do not describe the `0.018 ms` figure on the relevance slide as a pilot result unless there is a separate, documented pilot measurement. The evaluation script times individual scorer calls on the sample rows; it does not measure the full browser workflow or establish a pilot result.
- The scheduler accepts a bounded recall-quality value, but the side-panel buttons are Again, Hard, Good, and Easy; they do not expose every possible value in the scheduler’s internal range.
- The exam-date cap applies only when the exam date is in the future, and it is applied when a review is calculated. Merely adding a date does not immediately rewrite existing due dates.
- The Naive Bayes evaluation uses the bundled six-row sample, so its five-fold results are exploratory. The sample has no dwell-time column, so the evaluator supplies the same default dwell value for every row.
- The current side-panel markup does not display an `adventure-log` element. Refer to the arena and XP/streak display; mention an adventure log only if the version being presented visibly includes one.
