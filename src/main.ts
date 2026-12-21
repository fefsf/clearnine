import { BOARD_SIZE, REGION, findNearestPlacement, pieceFitsAnywhere, type ClearResult } from './game/board';
import {
  clearSavedRun,
  findContinueFor,
  findContinueGame,
  Game,
  puzzleResumeId,
  savedRunSummary,
  takeExpiredRuns,
  type SavedRun,
} from './game/game';
import { getWeeklyMandate, weekKey } from './game/expert';
import { evaluateGoals } from './game/goals';
import { cellCount, colorForPiece, pieceBounds, type PieceDef } from './game/pieces';
import { todayKey } from './game/rng';
import {
  describeObjective,
  formatObjectiveProgress,
  getPuzzle,
  nextPuzzleId,
} from './game/puzzles';
import {
  bankDailyGoal,
  getDailyBest,
  getWeeklyBest,
  loadProfile,
  nextDealDepth,
  recordGameFinished,
  recordPlacement,
  recordPuzzleSolved,
  reversePlacement,
  saveProfile,
  type GameMode,
  type Profile,
} from './game/stats';
import { applyTheme, getActiveSeason, isThemeUnlocked, THEMES } from './game/themes';
import { Sfx } from './audio/sfx';
import {
  hapticBad,
  hapticCheer,
  hapticClear,
  hapticPlace,
  hapticTap,
  hapticUndo,
  setHapticsEnabled,
} from './audio/feel';
import {
  askConfirm,
  askResume,
  askUpdateAvailable,
  homeDayLine,
  homeSeasonLine,
  renderGoals,
  renderHome,
  renderHowTo,
  renderPuzzles,
  renderRecords,
  renderSettings,
  renderThemes,
  showSplash,
  showToast,
  showHoldCoach,
  showTutorial,
  showUpdateDownloadProgress,
  handleOverlayBack,
  backDestination,
  renderBoard,
  transitionScreen,
  type ScreenHandlers,
} from './ui/screens';
import { setStorageFailHandler } from './app/storage';
import { ApkInstaller } from './app/apk-installer';
import {
  checkForUpdate,
  isNewerVersion,
  skipVersion,
  snoozeVersion,
  type UpdateInfo,
} from './app/update';
import { APP_VERSION } from './app/version';
import { CONFETTI_BURST, confettiBitsForCombo, sparkCountForClear } from './ui/fx-math';
import {
  BoardError,
  boardNameProblem,
  cleanBoardName,
  fetchBoard,
  markPosted,
  submitScore,
  syncLocalBests,
  type BoardRow,
  type BoardTab,
  type LocalBest,
} from './app/leaderboard';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import './styles.css';

const HINT_IDLE_MS = 12000;

const app = document.querySelector<HTMLDivElement>('#app')!;
const game = new Game();
const sfx = new Sfx();

let profile: Profile = loadProfile();
sfx.muted = profile.mute;
setHapticsEnabled(profile.haptics);

function applyCurrentLook(date = new Date()): void {
  applyTheme(profile.themeId, {
    seasonal: profile.seasonal,
    blockStyle: profile.blockStyle,
    date,
  });
}

applyCurrentLook();

let sessionClears = 0;
let hintTimer: ReturnType<typeof setTimeout> | null = null;
let hintSlot: number | null = null;
let cheeredBestThisGame = false;
let puzzleSolveSnapshot: { id: string; prev: { moves: number } | undefined } | null = null;
let displayedScore = 0;
let scoreAnim: number | null = null;
/** True after game-over stats have been written for the current overlay. */
let gameOverFinalized = false;
/** Bumped when leaving play so delayed clear/game-over callbacks no-op. */
let playSessionId = 0;
/**
 * False from the moment a play screen is requested until its game is loaded.
 * In that gap `game` still holds the previous run, so nothing may save or
 * finalize it under the new mode.
 */
let playReady = false;
let clearAnimTimer: ReturnType<typeof setTimeout> | null = null;

function modeTitle(mode: GameMode): string {
  if (mode === 'puzzle') {
    const name = getPuzzle(game.puzzleId ?? '')?.name;
    return name ? `Puzzle · ${name}` : 'Puzzle';
  }
  if (mode === 'daily') return game.expert ? 'Expert Daily' : 'Today’s Puzzle';
  if (mode === 'weekly') {
    const name = game.weeklyMandate()?.name ?? getWeeklyMandate(weekKey()).name;
    return `Weekly · ${name}`;
  }
  if (mode === 'blitz') return 'Endgame Sprint';
  return game.expert ? 'Expert Play' : 'Play';
}

function bestTarget(): number {
  // The run's own day or week, so a game played across midnight compares fairly.
  if (game.mode === 'daily') return getDailyBest(profile, game.periodKey, game.expert);
  if (game.mode === 'weekly') return getWeeklyBest(profile, game.periodKey);
  if (game.mode === 'blitz') return profile.bestBlitz;
  return game.expert ? profile.bestClassicExpert : profile.bestClassic;
}

const handlers: ScreenHandlers = {
  onClassic: () => void beginMode('classic'),
  onDaily: () => void beginMode('daily'),
  onWeekly: () => void beginMode('weekly'),
  onBlitz: () => void beginMode('blitz'),
  onPuzzles: () => showPuzzleList(),
  onPuzzle: (id) => startPuzzle(id),
  onContinue: () => {
    const info = findContinueGame(profile.expertMode);
    if (!info) {
      showHome();
      return;
    }
    startPlay(info.mode, true, info.expert);
  },
  onRecords: () => showRecords(),
  onGoals: () => showGoals(),
  onThemes: () => showThemes(),
  onHowTo: () => showHowTo(),
  onSettings: () => showSettings(),
  onBoard: () => showBoard(),
  onBackHome: () => showHome(),
  onSelectTheme: (id) => {
    if (!isThemeUnlocked(profile, id)) return;
    profile.themeId = id;
    profile.seasonal = 'off';
    saveProfile(profile);
    applyCurrentLook();
    hapticTap();
    sfx.tap();
    showThemes();
    showToast(`${THEMES.find((t) => t.id === id)?.name ?? id} colors are on`);
  },
  onSelectSeason: () => {
    profile.seasonal = 'auto';
    saveProfile(profile);
    applyCurrentLook();
    hapticTap();
    sfx.tap();
    showThemes();
    const season = getActiveSeason(new Date());
    showToast(season ? `${season.name} colors are on` : 'Seasonal colors are on');
  },
  onToggleSeasonal: () => {
    profile.seasonal = profile.seasonal === 'off' ? 'auto' : 'off';
    saveProfile(profile);
    applyCurrentLook();
    hapticTap();
    sfx.tap();
    showSettings();
  },
  onToggleBlockStyle: () => {
    profile.blockStyle = profile.blockStyle === 'varied' ? 'uniform' : 'varied';
    saveProfile(profile);
    applyCurrentLook();
    hapticTap();
    sfx.tap();
    showSettings();
  },
  onToggleMute: () => {
    sfx.toggleMute();
    profile.mute = sfx.muted;
    saveProfile(profile);
    hapticTap();
    showSettings();
  },
  onToggleHaptics: () => {
    profile.haptics = !profile.haptics;
    setHapticsEnabled(profile.haptics);
    saveProfile(profile);
    if (profile.haptics) hapticTap();
    showSettings();
  },
  onToggleExpert: () => {
    profile.expertMode = !profile.expertMode;
    saveProfile(profile);
    hapticTap();
    sfx.tap();
    showSettings();
    showToast(
      profile.expertMode
        ? 'Expert Mode on — harder options unlocked'
        : 'Expert Mode off — back to the calm game',
    );
  },
  onToggleHoldOption: () => {
    profile.holdOption = !profile.holdOption;
    saveProfile(profile);
    hapticTap();
    sfx.tap();
    showSettings();
    showToast(profile.holdOption ? 'Hold slot on for Play' : 'Hold slot off');
  },
  onCycleDealDepth: () => {
    profile.dealDepth = nextDealDepth(profile.dealDepth);
    saveProfile(profile);
    hapticTap();
    sfx.tap();
    showSettings();
    const name =
      profile.dealDepth === 'gentle' ? 'Gentle' : profile.dealDepth === 'deep' ? 'Deep' : 'Normal';
    showToast(`Piece difficulty: ${name}`);
  },
  onToggleLeaderboard: () => {
    if (!profile.leaderboardOn) {
      const problem = boardNameProblem(profile.leaderboardName);
      if (problem) {
        showToast(problem);
        return;
      }
    }
    profile.leaderboardOn = !profile.leaderboardOn;
    saveProfile(profile);
    hapticTap();
    sfx.tap();
    showToast(profile.leaderboardOn ? 'Leaderboard is on — scores can post' : 'Leaderboard is off');
    if (profile.leaderboardOn) void syncBoardBests();
  },
  onSaveLeaderboardName: (name) => {
    profile.leaderboardName = cleanBoardName(name);
    saveProfile(profile);
    // The server refuses other characters, so say so now instead of failing after a game.
    if (profile.leaderboardName && boardNameProblem(profile.leaderboardName)) {
      showToast('Use only letters, numbers, spaces, . _ and - in the name');
    }
  },
  onCheckUpdate: () => {
    void runUpdateCheck({ force: true, fromSettings: true });
  },
  onShowTips: () => {
    showTutorial(() => {
      if (!profile.seenTutorial) {
        profile.seenTutorial = true;
        saveProfile(profile);
      }
      hapticTap();
      sfx.nice();
    });
  },
};

function menuModeLabel(mode: GameMode, expert: boolean): string {
  if (mode === 'daily') return expert ? 'Expert Daily' : 'Today’s Puzzle';
  if (mode === 'weekly') return `Weekly · ${getWeeklyMandate(weekKey()).name}`;
  if (mode === 'blitz') return 'Endgame Sprint';
  return expert ? 'Expert Play' : 'Play';
}

/** Count a run that is being closed before the board filled up. */
function creditRun(run: SavedRun): void {
  if (run.mode === 'puzzle' || run.score <= 0) return;
  recordGameFinished(profile, {
    mode: run.mode,
    score: run.score,
    cleared: run.cleared,
    week: run.week,
    date: run.mode === 'daily' ? run.date : undefined,
    expert: run.expert,
    practice: run.practice,
    dailyGoalMet: run.dailyGoalMet,
  });
  checkAndToastGoals();
}

/** Daily and Weekly runs left unfinished when their day or week ended still count. */
function settleExpiredRuns(): void {
  for (const run of takeExpiredRuns()) creditRun(run);
}

let beginBusy = false;

async function beginMode(mode: GameMode): Promise<void> {
  if (beginBusy) return;
  beginBusy = true;
  try {
    const expert = profile.expertMode;
    const cont = findContinueFor(mode, expert);
    if (cont) {
      // Each mode keeps its own saved game, so its button must be able to reopen it.
      const choice = await askResume({ label: menuModeLabel(mode, expert), score: cont.score });
      if (choice === 'cancel') return;
      if (choice === 'continue') {
        startPlay(mode, true, expert);
        return;
      }
      const run = savedRunSummary(mode, expert);
      clearSavedRun(mode, expert);
      if (run) creditRun(run);
    }
    startPlay(mode, false);
  } finally {
    beginBusy = false;
  }
}

type AppView = 'home' | 'play' | 'panel' | 'board' | 'puzzles';
let appView: AppView = 'home';

function showHome(): void {
  if (appView === 'play' && game.mode === 'puzzle' && game.puzzleWon) commitPuzzleSolve();
  if (appView === 'play' && playReady && !game.gameOver && !game.puzzleWon) {
    game.persist();
  }
  stopHintTimer();
  teardownPlayLayout();
  teardownHomeLayout();
  profile = loadProfile();
  settleExpiredRuns();
  void syncBoardBests();
  appView = 'home';
  applyCurrentLook();
  transitionScreen(app, () => {
    renderHome(app, profile, handlers, findContinueGame(profile.expertMode));
    setupHomeLayout();
  });
}

function showPuzzleList(): void {
  if (appView === 'play' && game.puzzleWon) commitPuzzleSolve();
  if (appView === 'play' && playReady && !game.gameOver && !game.puzzleWon) game.persist();
  puzzleSolveSnapshot = null;
  stopHintTimer();
  teardownPlayLayout();
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'puzzles';
  transitionScreen(app, () => {
    renderPuzzles(app, profile, handlers, puzzleResumeId());
  });
}

function startPuzzle(id: string): void {
  puzzleSolveSnapshot = null;
  teardownHomeLayout();
  cancelDrag();
  playReady = false;
  sessionClears = 0;
  cheeredBestThisGame = false;
  gameOverFinalized = false;
  sfx.resetPhrase();
  playSessionId += 1;
  const session = playSessionId;
  if (clearAnimTimer) {
    clearTimeout(clearAnimTimer);
    clearAnimTimer = null;
  }
  appView = 'play';
  transitionScreen(app, () => {
    if (session !== playSessionId) return;
    game.configurePuzzle(id);
    mountPlayUi('puzzle');
    // Same puzzle id resumes the local save. A different id, a win, or a fail starts fresh.
    game.loadOrNew();
    playReady = true;
    sessionClears = game.clearsThisGame;
    displayedScore = 0;
    paintBoard();
    paintTray(true);
    paintHold();
    updateHud(true);
    hideGameOver();
    requestAnimationFrame(() => {
      fitBoardToWrap();
      boardEl.classList.add('board-enter');
      setTimeout(() => boardEl.classList.remove('board-enter'), 420);
    });
    if (game.puzzleWon || game.gameOver) showPuzzleEnd();
    else resetHintTimer();
  });
}

function refreshSeasonalLook(date = new Date()): void {
  applyCurrentLook(date);
  if (appView !== 'home') return;
  const screen = app.querySelector('.home-screen');
  if (!screen) return;
  const day = homeDayLine(profile, date);
  const season = homeSeasonLine(profile, date);
  const shownDay = screen.querySelector('.home-dayline')?.textContent ?? '';
  const shownSeason = screen.querySelector('.home-season')?.textContent ?? '';
  if (shownDay !== day || shownSeason !== season) showHome();
}

function showRecords(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'panel';
  transitionScreen(app, () => renderRecords(app, profile, handlers));
}

function showGoals(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'panel';
  transitionScreen(app, () => renderGoals(app, profile, handlers));
}

function showThemes(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'panel';
  transitionScreen(app, () => renderThemes(app, profile, handlers));
}

function showSettings(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'panel';
  transitionScreen(app, () => renderSettings(app, profile, handlers));
}

function showHowTo(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'panel';
  transitionScreen(app, () => renderHowTo(app, handlers, profile.expertMode));
}

let boardTab: BoardTab = 'classic';
let boardFetchId = 0;

function showBoard(): void {
  teardownHomeLayout();
  profile = loadProfile();
  appView = 'board';
  const tab = boardTab;
  const fetchId = ++boardFetchId;
  const paint = (loading: boolean, error: string | null, rows: BoardRow[]) => {
    if (appView !== 'board' || fetchId !== boardFetchId) return;
    renderBoard(app, profile, handlers, {
      tab,
      loading,
      error,
      rows,
      onTab: (next) => {
        boardTab = next;
        showBoard();
      },
    });
  };
  paint(true, null, []);
  // Post anything still owed first, so the list that loads already includes it.
  // Only for a moment: a slow post must not keep the list from loading.
  const wait = new Promise<void>((resolve) => setTimeout(resolve, 3000));
  void Promise.race([syncBoardBests(), wait])
    .then(() => fetchBoard(tab, todayKey(), weekKey()))
    .then((rows) => paint(false, null, rows))
    .catch(() => paint(false, 'Can’t reach the leaderboard right now.', []));
}

function localBests(): LocalBest[] {
  const today = todayKey();
  const week = weekKey();
  return [
    { mode: 'classic', expert: false, periodKey: '', score: profile.bestClassic },
    { mode: 'classic', expert: true, periodKey: '', score: profile.bestClassicExpert },
    { mode: 'daily', expert: false, periodKey: today, score: getDailyBest(profile, today, false) },
    { mode: 'daily', expert: true, periodKey: today, score: getDailyBest(profile, today, true) },
    { mode: 'weekly', expert: true, periodKey: week, score: getWeeklyBest(profile, week) },
    { mode: 'blitz', expert: true, periodKey: '', score: profile.bestBlitz },
  ];
}

/** The post for the run that just ended. Never rejects. */
let scorePost: Promise<void> = Promise.resolve();
let boardSync: Promise<void> | null = null;

/** Post bests the leaderboard has not confirmed (ended offline, or credited later). Quiet on failure. */
function syncBoardBests(): Promise<void> {
  boardSync ??= postOwedBests().finally(() => {
    boardSync = null;
  });
  return boardSync;
}

async function postOwedBests(): Promise<void> {
  // Until this is answered its score still looks owed, and would be posted twice.
  await scorePost;
  if (!profile.leaderboardOn) return;
  const name = profile.leaderboardName.trim();
  if (boardNameProblem(name)) return;
  try {
    await syncLocalBests(name, localBests());
  } catch {
    /* offline or refused: the next visit tries again */
  }
}

function startPlay(mode: GameMode, resume: boolean, expert = profile.expertMode): void {
  teardownHomeLayout();
  cancelDrag();
  playReady = false;
  sessionClears = 0;
  cheeredBestThisGame = false;
  gameOverFinalized = false;
  sfx.resetPhrase();
  playSessionId += 1;
  const session = playSessionId;
  if (clearAnimTimer) {
    clearTimeout(clearAnimTimer);
    clearAnimTimer = null;
  }
  appView = 'play';
  transitionScreen(app, () => {
    if (session !== playSessionId) return;
    // Configure here, not before the transition: until now `game` is the previous run.
    game.configure(mode, {
      dailyDate: todayKey(),
      week: weekKey(),
      expert,
      holdOption: profile.holdOption,
      dealDepth: profile.dealDepth,
    });
    if (resume) {
      game.loadOrNew();
    } else {
      game.newGame();
    }
    // After loading: a resumed run keeps its own Hold setting, and that decides whether the slot is built.
    mountPlayUi(mode);
    playReady = true;
    // A run that was already past the best was celebrated before the player left it.
    cheeredBestThisGame = game.score > bestTarget();
    sessionClears = game.clearsThisGame;
    displayedScore = game.score;
    paintBoard();
    paintTray(true);
    paintHold();
    updateHud(true);
    hideGameOver();
    requestAnimationFrame(() => {
      fitBoardToWrap();
      const wrap = boardEl?.parentElement;
      const wrapH = wrap?.clientHeight ?? 0;
      const starved = wrapH > 0 && wrapH < 220;
      app.classList.toggle('play-compact', starved && (profile.expertMode || game.holdEnabled()));
      if (starved) {
        requestAnimationFrame(() => fitBoardToWrap());
      }
      boardEl.classList.add('board-enter');
      setTimeout(() => boardEl.classList.remove('board-enter'), 420);
      maybeShowHoldCoach();
    });
    resetHintTimer();
  });
}

function maybeShowHoldCoach(): void {
  if (!game.holdEnabled() || profile.seenHoldCoach) return;
  showHoldCoach(() => {
    profile.seenHoldCoach = true;
    saveProfile(profile);
  });
}

function mountPlayUi(mode: GameMode): void {
  const modeLabel = modeTitle(mode);
  const holdHtml = game.holdEnabled()
    ? `<div class="hold-wrap">
        <div class="hold-slot" id="hold-slot" role="button" tabindex="0" aria-label="Hold piece">
          <span class="hold-label">Hold</span>
          <div class="hold-preview" id="hold-preview"></div>
        </div>
        <p class="hold-hint">Tap a tray piece, then Hold to park it</p>
      </div>`
    : '';
  app.classList.add('play-layout');
  app.innerHTML = `
    <header class="play-top">
      <button type="button" class="text-btn menu-nav-btn" id="home-btn">${mode === 'puzzle' ? 'Puzzles' : 'Menu'}</button>
      <div class="play-mode" id="mode-badge">${modeLabel}</div>
    </header>

    <div class="score-bar">
      <div class="score-block">
        <span class="score-label" id="score-label">${mode === 'puzzle' ? 'Objective' : 'Your score'}</span>
        <span class="score-value" id="score">0</span>
      </div>
      <div class="score-block">
        <span class="score-label" id="best-label">Best ever</span>
        <span class="score-value" id="best">0</span>
      </div>
    </div>
    <p class="daily-rule" id="daily-rule" hidden></p>
    <p class="beat-target" id="beat-target" hidden></p>

    <div class="board-wrap">
      <div class="board" id="board" role="grid" aria-label="Puzzle board"></div>
      <div class="combo-banner" id="combo-banner"></div>
      <div class="streak-banner" id="streak-banner"></div>
      <div class="celebrate-banner" id="celebrate-banner"></div>
    </div>

    <p class="tray-label" id="hint">Your pieces — drag one onto the board</p>
    <div class="tray" id="tray" aria-label="Your pieces"></div>
    ${holdHtml}

    <div class="play-toolbar">
      <button type="button" class="tool-btn" id="undo-btn">
        <span class="tool-title">Undo</span>
        <span class="tool-meta" id="undo-meta">3 left</span>
      </button>
      <button type="button" class="tool-btn" id="mute-btn">
        <span class="tool-title" id="mute-title">Sound On</span>
        <span class="tool-meta">Tap to change</span>
      </button>
      <button type="button" class="tool-btn" id="new-btn">
        <span class="tool-title">${mode === 'puzzle' ? 'Retry' : 'New Game'}</span>
        <span class="tool-meta">${mode === 'puzzle' ? 'Same puzzle' : 'Start over'}</span>
      </button>
    </div>

    <div class="drag-ghost" id="drag-ghost"></div>

    <div class="overlay" id="overlay">
      <div class="dialog">
        <h2 id="over-title">Great game!</h2>
        <p id="over-sub">The board is too full for your remaining pieces.</p>
        <p class="final-label" id="final-label">Your score</p>
        <div class="final-score" id="final-score">0</div>
        <p id="best-note"></p>
        <button type="button" class="primary-btn" id="again-btn">Play again</button>
        <button type="button" class="secondary-btn" id="over-undo-btn" hidden>Undo last move</button>
        <button type="button" class="secondary-btn" id="share-btn" hidden>Share score</button>
        <button type="button" class="secondary-btn" id="over-home-btn" data-back>Back to menu</button>
      </div>
    </div>
  `;

  bindPlayDom();
  buildBoard();
  fitBoardToWrap();
  window.addEventListener('resize', fitBoardToWrap);
  window.visualViewport?.addEventListener('resize', fitBoardToWrap);
}

function teardownPlayLayout(): void {
  cancelDrag();
  playReady = false;
  stopScoreAnim();
  if (clearAnimTimer) {
    clearTimeout(clearAnimTimer);
    clearAnimTimer = null;
  }
  playSessionId += 1;
  app.classList.remove('play-layout');
  app.classList.remove('play-compact');
  window.removeEventListener('resize', fitBoardToWrap);
  window.visualViewport?.removeEventListener('resize', fitBoardToWrap);
}

/** Keep the square board inside the free space between score and tray. */
function fitBoardToWrap(): void {
  if (!boardEl || !boardEl.isConnected) return;
  const wrap = boardEl.parentElement;
  if (!wrap) return;
  if (app.classList.contains('play-layout') && (profile.expertMode || game.holdEnabled())) {
    const starved = wrap.clientHeight > 0 && wrap.clientHeight < 220;
    const was = app.classList.contains('play-compact');
    app.classList.toggle('play-compact', starved);
    if (was !== starved) {
      // chrome size changed — remeasure after layout
      requestAnimationFrame(() => {
        if (!boardEl?.isConnected) return;
        const w2 = boardEl.parentElement;
        if (!w2) return;
        const w = w2.clientWidth;
        const h = w2.clientHeight;
        if (w < 40 || h < 40) return;
        const size = Math.floor(Math.min(w, h));
        boardEl.style.width = `${size}px`;
        boardEl.style.height = `${size}px`;
      });
    }
  }
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w < 40 || h < 40) return;
  const size = Math.floor(Math.min(w, h));
  boardEl.style.width = `${size}px`;
  boardEl.style.height = `${size}px`;
  boardEl.style.maxWidth = '100%';
  boardEl.style.maxHeight = '100%';
}

let homeLayoutActive = false;

function setupHomeLayout(): void {
  homeLayoutActive = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => fitHomeLayout());
  });
  window.addEventListener('resize', fitHomeLayout);
  window.visualViewport?.addEventListener('resize', fitHomeLayout);
  void document.fonts?.ready?.then(() => {
    if (!homeLayoutActive) return;
    fitHomeLayout();
  });
}

function teardownHomeLayout(): void {
  if (!homeLayoutActive) return;
  homeLayoutActive = false;
  window.removeEventListener('resize', fitHomeLayout);
  window.visualViewport?.removeEventListener('resize', fitHomeLayout);
}

/**
 * Scale home chrome via --home-d so the full menu fits without scrolling.
 * Standard starts roomier; Expert starts tighter; both clamp to viewport.
 */
function fitHomeLayout(): void {
  if (!homeLayoutActive) return;
  const screen = app.querySelector<HTMLElement>('.home-screen');
  const content = app.querySelector<HTMLElement>('.home-content');
  if (!screen || !content) return;

  const expert = screen.dataset.mode === 'expert';
  const base = expert ? 0.94 : 1.06;
  const minD = 0.62;
  const maxD = expert ? 1.02 : 1.12;
  const margin = 6;

  // One measure at scale 1. Fonts and gaps track --home-d, so height scales with it.
  screen.style.setProperty('--home-d', '1');
  const natural = content.scrollHeight;
  const avail = screen.clientHeight - margin;
  const fitted = natural > 0 ? avail / natural : base;
  const d = Math.min(maxD, Math.max(minD, fitted));
  screen.style.setProperty('--home-d', d.toFixed(3));

  const overflow = content.scrollHeight - (screen.clientHeight - margin);
  // Scroll fallback only when density floor still cannot fit.
  screen.classList.toggle('home-scroll', overflow > 4);
}

let boardEl: HTMLDivElement;
let trayEl: HTMLDivElement;
let scoreEl: HTMLSpanElement;
let scoreLabel: HTMLSpanElement;
let bestEl: HTMLSpanElement;
let bestLabel: HTMLSpanElement;
let beatTargetEl: HTMLParagraphElement;
let muteBtn: HTMLButtonElement;
let muteTitle: HTMLSpanElement;
let newBtn: HTMLButtonElement;
let undoBtn: HTMLButtonElement;
let undoMeta: HTMLSpanElement;
let homeBtn: HTMLButtonElement;
let overlay: HTMLDivElement;
let finalScore: HTMLDivElement;
let bestNote: HTMLParagraphElement;
let againBtn: HTMLButtonElement;
let shareBtn: HTMLButtonElement;
let overHomeBtn: HTMLButtonElement;
let overUndoBtn: HTMLButtonElement;
let dragGhost: HTMLDivElement;
let comboBanner: HTMLDivElement;
let streakBanner: HTMLDivElement;
let celebrateBanner: HTMLDivElement;
let hintEl: HTMLParagraphElement;
let overTitle: HTMLHeadingElement;
let overSub: HTMLParagraphElement;
let finalLabel: HTMLParagraphElement;
let dailyRuleEl: HTMLParagraphElement;
let holdSlotBtn: HTMLElement | null = null;
let holdPreview: HTMLDivElement | null = null;
let selectedTrayForHold: number | null = null;
const cells: HTMLDivElement[] = [];
/** Last value painted into each cell. -1 means the cell was rebuilt. */
let painted: number[] = [];

function bindPlayDom(): void {
  boardEl = app.querySelector('#board')!;
  trayEl = app.querySelector('#tray')!;
  scoreEl = app.querySelector('#score')!;
  scoreLabel = app.querySelector('#score-label')!;
  bestEl = app.querySelector('#best')!;
  bestLabel = app.querySelector('#best-label')!;
  beatTargetEl = app.querySelector('#beat-target')!;
  muteBtn = app.querySelector('#mute-btn')!;
  muteTitle = app.querySelector('#mute-title')!;
  newBtn = app.querySelector('#new-btn')!;
  undoBtn = app.querySelector('#undo-btn')!;
  undoMeta = app.querySelector('#undo-meta')!;
  homeBtn = app.querySelector('#home-btn')!;
  overlay = app.querySelector('#overlay')!;
  finalScore = app.querySelector('#final-score')!;
  bestNote = app.querySelector('#best-note')!;
  againBtn = app.querySelector('#again-btn')!;
  shareBtn = app.querySelector('#share-btn')!;
  overHomeBtn = app.querySelector('#over-home-btn')!;
  overUndoBtn = app.querySelector('#over-undo-btn')!;
  dragGhost = app.querySelector('#drag-ghost')!;
  comboBanner = app.querySelector('#combo-banner')!;
  streakBanner = app.querySelector('#streak-banner')!;
  celebrateBanner = app.querySelector('#celebrate-banner')!;
  hintEl = app.querySelector('#hint')!;
  overTitle = app.querySelector('#over-title')!;
  overSub = app.querySelector('#over-sub')!;
  finalLabel = app.querySelector('#final-label')!;
  dailyRuleEl = app.querySelector('#daily-rule')!;
  holdSlotBtn = app.querySelector('#hold-slot');
  holdPreview = app.querySelector('#hold-preview');

  muteBtn.addEventListener('click', () => {
    sfx.toggleMute();
    profile.mute = sfx.muted;
    saveProfile(profile);
    hapticTap();
    updateHud(true);
  });

  const performUndo = (): boolean => {
    // A piece in mid-drag belongs to the position being undone.
    cancelDrag();
    const result = game.undo();
    if (!result.ok) return false;
    // A pending clear animation must not pop the game-over overlay for a move we just undid.
    if (clearAnimTimer) {
      clearTimeout(clearAnimTimer);
      clearAnimTimer = null;
    }
    sessionClears = game.clearsThisGame;
    revertPuzzleSolveIfUndone();
    if (result.placement && game.mode !== 'puzzle') {
      reversePlacement(profile, {
        clearCount: result.placement.clearCount,
        cellsCleared: result.placement.cellsCleared,
        allClear: result.placement.allClear,
      });
      saveProfile(profile);
    }
    selectedTrayForHold = null;
    boardEl.classList.add('board-undo');
    sfx.undo();
    hapticUndo();
    paintBoard();
    paintTray(true);
    paintHold();
    updateHud(true);
    setTimeout(() => boardEl.classList.remove('board-undo'), 280);
    resetHintTimer();
    return true;
  };

  undoBtn.addEventListener('click', () => {
    performUndo();
  });

  newBtn.addEventListener('click', () => {
    void (async () => {
      if (game.mode === 'puzzle') {
        hideGameOver();
        startFresh();
        return;
      }
      const ok = await askConfirm(
        game.inProgress()
          ? `Start over? Your ${game.score} points will be saved and this board cleared.`
          : 'Start over? This board will be cleared.',
      );
      if (!ok) return;
      finalizeGameOverIfNeeded();
      creditRunInProgress();
      startFresh();
    })();
  });

  homeBtn.addEventListener('click', () => {
    if (game.mode === 'puzzle') {
      commitPuzzleSolve();
      showPuzzleList();
      return;
    }
    finalizeGameOverIfNeeded();
    showHome();
  });
  againBtn.addEventListener('click', () => {
    if (game.mode === 'puzzle') {
      if (game.puzzleWon) {
        commitPuzzleSolve();
        const next = game.puzzleId ? nextPuzzleId(game.puzzleId) : null;
        if (next) startPuzzle(next);
        else showPuzzleList();
      } else {
        hideGameOver();
        startFresh();
      }
      return;
    }
    finalizeGameOverIfNeeded();
    startFresh();
  });
  shareBtn.addEventListener('click', () => void shareRunScore());
  overHomeBtn.addEventListener('click', () => {
    if (game.mode === 'puzzle') {
      commitPuzzleSolve();
      showPuzzleList();
      return;
    }
    finalizeGameOverIfNeeded();
    showHome();
  });
  overUndoBtn.addEventListener('click', () => {
    if (!performUndo()) return;
    hideGameOver();
    gameOverFinalized = false;
  });

  if (holdSlotBtn) {
    bindHoldDrag(holdSlotBtn);
  }
}

function buildBoard(): void {
  boardEl.innerHTML = '';
  cells.length = 0;
  ghostCells = [];
  painted = new Array(BOARD_SIZE * BOARD_SIZE).fill(-1);
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.r = String(r);
      cell.dataset.c = String(c);
      cell.setAttribute('role', 'gridcell');
      const br = Math.floor(r / REGION);
      const bc = Math.floor(c / REGION);
      if ((br + bc) % 2 === 1) cell.classList.add('region-alt');
      if ((c + 1) % REGION === 0 && c < BOARD_SIZE - 1) cell.classList.add('region-r');
      if ((r + 1) % REGION === 0 && r < BOARD_SIZE - 1) cell.classList.add('region-b');
      boardEl.appendChild(cell);
      cells.push(cell);
    }
  }
}

function cellAt(r: number, c: number): HTMLDivElement {
  return cells[r * BOARD_SIZE + c]!;
}

const FILL_CLASSES = [
  'filled-1',
  'filled-2',
  'filled-3',
  'filled-4',
  'filled-5',
  'filled-6',
  'filled-7',
  'filled-8',
];

function paintBoard(): void {
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const i = r * BOARD_SIZE + c;
      const cell = cells[i]!;
      const v = game.board[r]![c]!;
      const clearing =
        cell.classList.contains('clearing') || cell.classList.contains('flash-clear');
      if (painted[i] === v && !clearing) continue;
      if ((painted[i] ?? 0) > 0 && v === 0) {
        cell.classList.add('chalk');
        const el = cell;
        window.setTimeout(() => el.classList.remove('chalk'), 720);
      }
      cell.classList.remove('flash-clear', 'clearing', ...FILL_CLASSES);
      cell.style.animationDelay = '';
      if (v > 0) cell.classList.add(FILL_CLASSES[v - 1]!);
      painted[i] = v;
    }
  }
}

function piecePreviewHtml(piece: PieceDef, cellPx: number, gapPx = 3): string {
  const { rows, cols } = pieceBounds(piece.cells);
  const color = colorForPiece(piece);
  const occupied = new Set(piece.cells.map(({ r, c }) => `${r},${c}`));
  let html = `<div class="piece-preview" style="grid-template-columns:repeat(${cols}, ${cellPx}px); gap:${gapPx}px; --pc-size:${cellPx}px">`;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (occupied.has(`${r},${c}`)) {
        html += `<div class="pc c${color}"></div>`;
      } else {
        html += `<div class="pc" style="visibility:hidden"></div>`;
      }
    }
  }
  html += '</div>';
  return html;
}

function previewCellPx(
  host: HTMLElement,
  cols: number,
  rows: number,
  fallback: number,
  minPx = 10,
): number {
  const w = host.clientWidth;
  const h = host.clientHeight;
  if (w < 16 || h < 16) return Math.min(fallback, minPx);
  const gap = 2;
  const pad = 4;
  const byW = Math.floor((w - pad - gap * Math.max(0, cols - 1)) / Math.max(1, cols));
  const byH = Math.floor((h - pad - gap * Math.max(0, rows - 1)) / Math.max(1, rows));
  return Math.max(minPx, Math.min(fallback, byW, byH));
}

function paintTray(animateIn = false): void {
  trayEl.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const slot = document.createElement('div');
    slot.className = 'tray-slot';
    slot.dataset.index = String(i);
    const piece = game.tray[i];
    if (!piece) {
      slot.classList.add('empty');
      trayEl.appendChild(slot);
      continue;
    }
    trayEl.appendChild(slot);
    const { rows, cols } = pieceBounds(piece.cells);
    const fallback = cols >= 5 ? 16 : cols >= 4 ? 20 : 24;
    const cellPx = previewCellPx(slot, cols, rows, fallback);
    slot.innerHTML = piecePreviewHtml(piece, cellPx);
    bindDrag(slot, i);
    if (hintSlot === i) slot.classList.add('hint-pulse');
    if (selectedTrayForHold === i) slot.classList.add('hold-selected');
    if (animateIn) {
      slot.classList.add('tray-in');
      slot.style.animationDelay = `${i * 70}ms`;
    }
    if (!pieceFitsAnywhere(game.board, piece)) slot.classList.add('no-fit');
  }
}

function paintHold(): void {
  if (!holdPreview || !holdSlotBtn) return;
  holdSlotBtn.classList.toggle('has-piece', !!game.hold);
  holdSlotBtn.classList.toggle('awaiting', selectedTrayForHold !== null);
  const holdLabel = holdSlotBtn.querySelector('.hold-label');
  if (holdLabel) {
    if (selectedTrayForHold !== null) {
      holdLabel.textContent = game.hold ? 'Swap' : 'Park';
    } else if (game.hold) {
      holdLabel.textContent = 'Drag';
    } else {
      holdLabel.textContent = 'Hold';
    }
  }
  if (selectedTrayForHold !== null) {
    holdSlotBtn.setAttribute(
      'aria-label',
      game.hold ? 'Swap with parked piece' : 'Park selected piece',
    );
  } else if (game.hold) {
    holdSlotBtn.setAttribute('aria-label', 'Drag parked piece onto the board');
  } else {
    holdSlotBtn.setAttribute('aria-label', 'Hold piece');
  }
  const holdHint = app.querySelector('.hold-hint');
  if (holdHint) {
    if (selectedTrayForHold !== null) {
      holdHint.textContent = game.hold
        ? 'Tap Hold to swap with the parked piece'
        : 'Tap Hold to park it';
    } else if (game.hold) {
      holdHint.textContent = 'Drag this piece onto the board — or tap a tray piece to swap';
    } else {
      holdHint.textContent = 'Tap a tray piece, then Hold to park it';
    }
  }
  if (!game.hold) {
    holdSlotBtn.classList.remove('no-fit');
    holdPreview.innerHTML = '<span class="hold-empty">+</span>';
    return;
  }
  const { rows, cols } = pieceBounds(game.hold.cells);
  const fallback = cols >= 5 || rows >= 4 ? 10 : cols >= 4 || rows >= 3 ? 12 : 14;
  const cellPx = previewCellPx(holdPreview, cols, rows, fallback, 6);
  holdPreview.innerHTML = piecePreviewHtml(game.hold, cellPx, 2);
  holdSlotBtn.classList.toggle('no-fit', !pieceFitsAnywhere(game.board, game.hold));
}

/** Bumped on every cancel so a stale frame callback can never write an old total. */
let scoreAnimGen = 0;
let scoreAnimFallback: ReturnType<typeof setTimeout> | null = null;

function stopScoreAnim(): void {
  scoreAnimGen += 1;
  if (scoreAnim) cancelAnimationFrame(scoreAnim);
  scoreAnim = null;
  if (scoreAnimFallback) clearTimeout(scoreAnimFallback);
  scoreAnimFallback = null;
}

function snapScore(): void {
  stopScoreAnim();
  if (game.mode === 'puzzle' || !scoreEl) return;
  displayedScore = game.score;
  scoreEl.textContent = String(game.score);
}

function animateScoreTo(target: number): void {
  stopScoreAnim();
  const gen = scoreAnimGen;
  const start = displayedScore;
  const delta = target - start;
  if (delta === 0) {
    scoreEl.textContent = String(target);
    return;
  }
  const t0 = performance.now();
  const dur = Math.min(520, 180 + Math.abs(delta) * 2);
  const finish = () => {
    if (gen !== scoreAnimGen) return;
    stopScoreAnim();
    displayedScore = target;
    scoreEl.textContent = String(target);
    scoreEl.classList.remove('score-pulse');
    void scoreEl.offsetWidth;
    scoreEl.classList.add('score-pulse');
  };
  const step = (now: number) => {
    if (gen !== scoreAnimGen) return;
    const t = Math.min(1, Math.max(0, (now - t0) / dur));
    if (t >= 1) {
      finish();
      return;
    }
    const eased = 1 - (1 - t) * (1 - t);
    displayedScore = Math.round(start + delta * eased);
    scoreEl.textContent = String(displayedScore);
    scoreAnim = requestAnimationFrame(step);
  };
  scoreAnim = requestAnimationFrame(step);
  // Android WebViews can stall or drop animation frames; the total must still land.
  scoreAnimFallback = setTimeout(finish, dur + 150);
}

function updateHud(snap = false): void {
  const puzzleMode = game.mode === 'puzzle';
  if (puzzleMode) {
    stopScoreAnim();
    const puzzle = getPuzzle(game.puzzleId ?? '');
    scoreLabel.textContent = 'Objective';
    scoreEl.classList.add('score-objective');
    scoreEl.textContent = puzzle ? describeObjective(puzzle.objective) : 'Puzzle';
    bestLabel.textContent = 'Progress';
    bestEl.textContent = puzzle
      ? formatObjectiveProgress(
          puzzle.objective,
          game.puzzleLines,
          game.puzzleRegions,
          game.boardIsClear(),
        )
      : '';
    displayedScore = 0;
    beatTargetEl.hidden = true;
  } else if (snap) {
    scoreEl.classList.remove('score-objective');
    scoreLabel.textContent = 'Your score';
    snapScore();
  } else {
    scoreEl.classList.remove('score-objective');
    scoreLabel.textContent = 'Your score';
    animateScoreTo(game.score);
  }
  if (!puzzleMode) {
    const target = bestTarget();
    if (game.mode === 'daily') {
      bestLabel.textContent = game.expert ? 'Expert best' : 'Best today';
    } else if (game.mode === 'weekly') {
      bestLabel.textContent = 'Week best';
    } else if (game.mode === 'blitz') {
      bestLabel.textContent = 'Sprint best';
    } else {
      bestLabel.textContent = game.expert ? 'Expert best' : 'Best ever';
    }
    // A practice run never becomes a best, so the box must not climb with the score.
    const practice = game.practiceRun();
    bestEl.classList.toggle('score-objective', practice);
    if (practice) {
      bestLabel.textContent = 'Practice';
      bestEl.textContent = 'Not ranked';
    } else {
      bestEl.textContent = String(Math.max(target, game.score));
    }

    if (game.expert && target > 0) {
      beatTargetEl.hidden = false;
      const remain = Math.max(0, target + 1 - game.score);
      beatTargetEl.textContent =
        remain === 0 ? 'You’re at your best — keep going!' : `Beat your best: ${target} · ${remain} to go`;
    } else {
      beatTargetEl.hidden = true;
    }
  }

  const dailyHud = game.dailyHudText();
  if (dailyHud) {
    dailyRuleEl.hidden = false;
    dailyRuleEl.textContent = dailyHud;
    dailyRuleEl.title = dailyHud;
  } else {
    dailyRuleEl.hidden = true;
    dailyRuleEl.textContent = '';
    dailyRuleEl.removeAttribute('title');
  }

  muteTitle.textContent = sfx.muted ? 'Sound Off' : 'Sound On';
  undoBtn.disabled = !game.canUndo();
  undoBtn.classList.toggle('disabled', !game.canUndo());
  undoMeta.textContent = game.mode === 'puzzle'
    ? (game.canUndo() ? 'Ready' : '—')
    : `${game.undosLeft} left`;
  if (hintSlot === null) {
    hintEl.textContent = game.mode === 'puzzle'
      ? puzzleHint()
      : game.holdEnabled()
        ? 'Drag a piece — or tap one, then Hold to park it'
        : 'Your pieces — drag one onto the board';
    hintEl.classList.remove('hint-active');
  }
}

function puzzleHint(): string {
  const par = getPuzzle(game.puzzleId ?? '')?.parMoves;
  return par ? `Drag a piece onto the board · Par ${par}` : 'Drag a piece onto the board';
}

function stopHintTimer(): void {
  if (hintTimer) {
    clearTimeout(hintTimer);
    hintTimer = null;
  }
}

function clearHintHighlight(): void {
  hintSlot = null;
  if (trayEl) {
    trayEl.querySelectorAll('.hint-pulse').forEach((el) => el.classList.remove('hint-pulse'));
  }
  holdSlotBtn?.classList.remove('hint-pulse');
  if (hintEl) {
    hintEl.textContent = game.mode === 'puzzle'
      ? puzzleHint()
      : game.holdEnabled()
        ? 'Your pieces — drag one, or tap then Hold to park'
        : 'Your pieces — drag one onto the board';
    hintEl.classList.remove('hint-active');
  }
}

function resetHintTimer(): void {
  stopHintTimer();
  clearHintHighlight();
  if (game.gameOver || game.puzzleWon) return;
  hintTimer = setTimeout(() => showStuckHint(), HINT_IDLE_MS);
}

function findHintSlot(): number | null {
  let best: { index: number; size: number } | null = null;
  for (let i = 0; i < game.tray.length; i++) {
    const piece = game.tray[i];
    if (!piece) continue;
    if (!pieceFitsAnywhere(game.board, piece)) continue;
    const size = cellCount(piece.cells);
    if (!best || size < best.size) best = { index: i, size };
  }
  return best?.index ?? null;
}

function holdFitsAnywhere(): boolean {
  return !!game.hold && pieceFitsAnywhere(game.board, game.hold);
}

function showStuckHint(): void {
  if (game.gameOver || drag) return;
  const index = findHintSlot();
  if (index !== null) {
    hintSlot = index;
    paintTray();
    hintEl.textContent = 'Try the glowing piece — drag it onto the board';
    hintEl.classList.add('hint-active');
    return;
  }
  if (game.holdEnabled() && holdFitsAnywhere()) {
    hintSlot = null;
    paintTray();
    paintHold();
    holdSlotBtn?.classList.add('hint-pulse');
    hintEl.textContent = 'Your Hold piece still fits — drag it onto the board';
    hintEl.classList.add('hint-active');
  }
}

function maybeCheerNewBest(): void {
  if (cheeredBestThisGame || game.practiceRun()) return;
  const target = bestTarget();
  // With no earlier score (each day's first Daily, say) there is nothing to beat yet.
  if (target <= 0 || game.score <= target) return;
  cheeredBestThisGame = true;
  flashCelebrate('New personal best!');
  sfx.cheer();
  hapticCheer();
  spawnConfetti();
  showToast('You beat your best score!');
}

function flashCelebrate(text: string): void {
  celebrateBanner.textContent = text;
  celebrateBanner.classList.remove('show');
  void celebrateBanner.offsetWidth;
  celebrateBanner.classList.add('show');
}

/** Calm one-time note when a Daily bonus goal is first met. The run keeps going. */
function celebrateDailyGoal(justMet: boolean): void {
  if (!justMet) return;
  flashCelebrate('Goal complete!');
  showToast('Goal complete!');
}

function checkAndToastGoals(): void {
  const newly = evaluateGoals(profile);
  if (newly.length) {
    saveProfile(profile);
    for (const g of newly) {
      showToast(`Trophy: ${g.title}`);
      if (g.unlocksTheme) {
        showToast(`Theme unlocked: ${g.unlocksTheme}`);
      }
    }
  }
}

function onGameOver(): void {
  stopHintTimer();
  clearHintHighlight();
  selectedTrayForHold = null;

  const canUndoLast = game.canUndo();
  overUndoBtn.hidden = !canUndoLast;
  if (canUndoLast) {
    overUndoBtn.textContent = `Undo last move (${game.undosLeft} left)`;
  }

  // Compared with the stored best, which does not include this run until it is recorded.
  const best = bestTarget();
  const practice = game.practiceRun();
  const beatBest = !practice && best > 0 && game.score > best;
  overTitle.textContent = beatBest ? 'New personal best!' : 'Great game!';
  overSub.textContent = game.dailyOverText() || 'The board is too full for your remaining pieces.';
  finalScore.textContent = String(game.score);
  if (practice) bestNote.textContent = 'Practice run - not counted';
  else if (beatBest) bestNote.textContent = 'That’s a new personal best — amazing!';
  else bestNote.textContent = `${bestLabel.textContent}: ${Math.max(best, game.score)}`;
  shareBtn.hidden = !game.expert;
  overlay.classList.add('show', 'overlay-pop');
  if (beatBest) {
    sfx.cheer();
    hapticCheer();
  } else {
    sfx.gameOver();
  }
  if (game.mode === 'daily') showToast('Daily puzzle finished');

  // If no undo left, lock in stats now. Otherwise wait until they leave or play again.
  if (!canUndoLast) finalizeGameOverIfNeeded();
}

/** Close out the run on screen before it is replaced (New Game). No-op once it has ended. */
function creditRunInProgress(): void {
  if (!playReady || !game.inProgress()) return;
  const run = game.runSummary();
  game.clearPersist();
  creditRun(run);
  if (!run.practice) void syncBoardBests();
}

/** Record the ended run. The game-over screen has already announced it. */
function finalizeGameOverIfNeeded(): void {
  if (gameOverFinalized || !playReady || !game.gameOver) return;
  gameOverFinalized = true;
  const practice = game.practiceRun();
  recordGameFinished(profile, {
    mode: game.mode,
    score: game.score,
    cleared: sessionClears,
    week: game.mode === 'weekly' ? game.periodKey : undefined,
    date: game.mode === 'daily' ? game.periodKey : undefined,
    expert: game.expert,
    practice,
    dailyGoalMet: game.mode === 'daily' && game.dailyProgress()?.met === true,
  });
  saveProfile(profile);
  checkAndToastGoals();
  if (!practice) scorePost = maybeSubmitBoardScore();
}

async function maybeSubmitBoardScore(): Promise<void> {
  // Hold and Gentle/Deep calm runs are practice. They never post.
  if (game.practiceRun() || !profile.leaderboardOn) return;
  const name = profile.leaderboardName.trim();
  if (!name || game.score < 1) return;
  const problem = boardNameProblem(name);
  if (problem) {
    showToast(`Leaderboard: ${problem}`);
    return;
  }
  const mode = game.mode;
  const expert = game.expert;
  const score = game.score;
  const periodKey = mode === 'daily' || mode === 'weekly' ? game.periodKey : '';
  try {
    const result = await submitScore({
      name,
      mode,
      expert,
      score,
      cleared: sessionClears,
      periodKey,
    });
    if (result.ok) markPosted(name, mode, expert, periodKey, score);
    if (result.improved && result.rank) {
      showToast(`Leaderboard rank #${result.rank}`);
    } else if (result.ok) {
      showToast('Leaderboard already has this best');
    }
  } catch (err) {
    if (err instanceof BoardError && err.status === 400) {
      showToast('The leaderboard did not accept that score');
    } else {
      // Bests are posted again from the menu and the Leaderboard screen.
      showToast('Leaderboard not reachable — your best will post later');
    }
  }
}

function startFresh(): void {
  cancelDrag();
  hideGameOver();
  sessionClears = 0;
  cheeredBestThisGame = false;
  gameOverFinalized = false;
  sfx.resetPhrase();
  selectedTrayForHold = null;
  if (clearAnimTimer) {
    clearTimeout(clearAnimTimer);
    clearAnimTimer = null;
  }
  game.newGame();
  displayedScore = 0;
  paintBoard();
  paintTray(true);
  paintHold();
  updateHud(true);
  fitBoardToWrap();
  boardEl.classList.add('board-enter');
  setTimeout(() => boardEl.classList.remove('board-enter'), 420);
  resetHintTimer();
}

function showGameOver(): void {
  if (game.mode === 'puzzle') {
    showPuzzleEnd();
    return;
  }
  onGameOver();
}

function commitPuzzleSolve(): void {
  if (!playReady || game.mode !== 'puzzle' || !game.puzzleWon || !game.puzzleId) return;
  // Remember the entry from before this win so Undo of the winning move can take it back.
  if (!puzzleSolveSnapshot || puzzleSolveSnapshot.id !== game.puzzleId) {
    const prev = profile.puzzlesSolved[game.puzzleId];
    puzzleSolveSnapshot = { id: game.puzzleId, prev: prev ? { ...prev } : undefined };
  }
  recordPuzzleSolved(profile, game.puzzleId, game.puzzleMoves);
  checkAndToastGoals();
}

function revertPuzzleSolveIfUndone(): void {
  const snap = puzzleSolveSnapshot;
  if (!snap || game.mode !== 'puzzle' || game.puzzleWon) return;
  if (snap.prev) profile.puzzlesSolved[snap.id] = snap.prev;
  else delete profile.puzzlesSolved[snap.id];
  puzzleSolveSnapshot = null;
  saveProfile(profile);
}

function showPuzzleEnd(): void {
  stopHintTimer();
  clearHintHighlight();
  selectedTrayForHold = null;
  const puzzle = getPuzzle(game.puzzleId ?? '');
  const won = game.puzzleWon;
  if (won) commitPuzzleSolve();
  overTitle.textContent = won ? 'Puzzle complete' : 'No moves left';
  overSub.textContent = won
    ? (puzzle?.name ?? 'Nice and tidy.')
    : 'Nothing else fits. Retry whenever you like.';
  finalLabel.textContent = 'Moves';
  finalScore.textContent = String(game.puzzleMoves);
  const par = puzzle?.parMoves;
  bestNote.textContent = won && par != null
    ? (game.puzzleMoves <= par ? `Par ${par}` : `Par was ${par}`)
    : '';
  const next = won && game.puzzleId ? nextPuzzleId(game.puzzleId) : null;
  againBtn.textContent = won ? (next ? 'Next puzzle' : 'Back to puzzles') : 'Retry';
  overHomeBtn.textContent = 'Back';
  shareBtn.hidden = true;
  const canUndoLast = game.canUndo();
  overUndoBtn.hidden = !canUndoLast;
  if (canUndoLast) overUndoBtn.textContent = 'Undo last move';
  overlay.classList.add('show', 'overlay-pop');
  if (won) {
    sfx.nice();
    hapticCheer();
  } else {
    sfx.bad();
  }
}

function hideGameOver(): void {
  overlay.classList.remove('show', 'overlay-pop');
}

async function shareRunScore(): Promise<void> {
  const text = `ClearNine ${modeTitle(game.mode)}: ${game.score} points${game.expert ? ' · Expert' : ''} · v${APP_VERSION}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'ClearNine', text });
      return;
    }
  } catch {
    /* fall through */
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('Score copied');
  } catch {
    showToast(text);
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function spawnClearSparks(
  cellsList: { r: number; c: number }[],
  linesCleared: number,
  comboMultiplier: number,
): void {
  if (prefersReducedMotion()) return;
  const count = sparkCountForClear(cellsList.length, linesCleared, comboMultiplier);
  if (count <= 0 || cellsList.length === 0) return;
  const layer = document.createElement('div');
  layer.className = 'spark-layer';
  boardEl.appendChild(layer);
  const boardRect = boardEl.getBoundingClientRect();
  for (let n = 0; n < count; n++) {
    const { r, c } = cellsList[n % cellsList.length]!;
    const cell = cellAt(r, c);
    const rect = cell.getBoundingClientRect();
    const spark = document.createElement('span');
    spark.className = 'spark';
    const x = rect.left - boardRect.left + rect.width / 2;
    const y = rect.top - boardRect.top + rect.height / 2;
    const dup = n >= cellsList.length ? ((n % 7) - 3) * 3 : 0;
    spark.style.left = `${x + dup}px`;
    spark.style.top = `${y}px`;
    spark.style.setProperty('--sx', `${(Math.random() - 0.5) * 36}px`);
    spark.style.setProperty('--sy', `${-12 - Math.random() * 28}px`);
    layer.appendChild(spark);
  }
  setTimeout(() => layer.remove(), 500);
}

function playClearSweeps(clears: ClearResult): void {
  const layer = document.createElement('div');
  layer.className = 'sweep-layer';
  boardEl.appendChild(layer);
  const boardRect = boardEl.getBoundingClientRect();
  let bandIndex = 0;

  const addBand = (
    className: string,
    left: number,
    top: number,
    width: number,
    height: number,
  ): void => {
    const band = document.createElement('div');
    band.className = `sweep-band ${className}`;
    band.style.left = `${left}px`;
    band.style.top = `${top}px`;
    band.style.width = `${width}px`;
    band.style.height = `${height}px`;
    band.style.animationDelay = `${bandIndex * 45}ms`;
    layer.appendChild(band);
    bandIndex += 1;
  };

  for (const r of clears.rows) {
    const a = cellAt(r, 0).getBoundingClientRect();
    const b = cellAt(r, BOARD_SIZE - 1).getBoundingClientRect();
    addBand(
      'sweep-row',
      a.left - boardRect.left,
      a.top - boardRect.top,
      b.right - a.left,
      a.height,
    );
  }

  for (const c of clears.cols) {
    const a = cellAt(0, c).getBoundingClientRect();
    const b = cellAt(BOARD_SIZE - 1, c).getBoundingClientRect();
    addBand(
      'sweep-col',
      a.left - boardRect.left,
      a.top - boardRect.top,
      a.width,
      b.bottom - a.top,
    );
  }

  for (const { br, bc } of clears.regions) {
    const a = cellAt(br * REGION, bc * REGION).getBoundingClientRect();
    const b = cellAt(
      br * REGION + REGION - 1,
      bc * REGION + REGION - 1,
    ).getBoundingClientRect();
    addBand(
      'region-seal',
      a.left - boardRect.left,
      a.top - boardRect.top,
      b.right - a.left,
      b.bottom - a.top,
    );
  }

  setTimeout(() => layer.remove(), 560 + bandIndex * 45);
}

/** Cascade clear cells from centroid outward (ms delay per cell). */
function clearCascadeDelays(
  cellsList: { r: number; c: number }[],
): Map<string, number> {
  const delays = new Map<string, number>();
  if (cellsList.length === 0) return delays;
  const cr =
    cellsList.reduce((s, x) => s + x.r, 0) / cellsList.length;
  const cc =
    cellsList.reduce((s, x) => s + x.c, 0) / cellsList.length;
  let maxDist = 0.001;
  const dists = cellsList.map(({ r, c }) => {
    const d = Math.hypot(r - cr, c - cc);
    maxDist = Math.max(maxDist, d);
    return d;
  });
  cellsList.forEach(({ r, c }, i) => {
    delays.set(`${r},${c}`, Math.round((dists[i]! / maxDist) * 240));
  });
  return delays;
}

function spawnConfetti(bits: number = CONFETTI_BURST): void {
  if (prefersReducedMotion()) return;
  const total = Math.min(CONFETTI_BURST, Math.max(0, Math.floor(bits)));
  if (total === 0) return;
  const layer = document.createElement('div');
  layer.className = 'confetti-layer';
  document.body.appendChild(layer);
  const colors = ['var(--accent)', 'var(--accent-warm)', 'var(--c1)', '#fff'];
  for (let i = 0; i < total; i++) {
    const bit = document.createElement('span');
    bit.className = 'confetti-bit';
    bit.style.left = `${10 + Math.random() * 80}%`;
    bit.style.setProperty('--fall', `${55 + Math.random() * 40}vh`);
    bit.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
    bit.style.setProperty('--delay', `${Math.random() * 0.25}s`);
    bit.style.background = colors[i % colors.length]!;
    layer.appendChild(bit);
  }
  setTimeout(() => layer.remove(), 1600);
}

function shakeBoard(): void {
  boardEl.classList.remove('board-shake');
  void boardEl.offsetWidth;
  boardEl.classList.add('board-shake');
  setTimeout(() => boardEl.classList.remove('board-shake'), 360);
}

function landPiece(piece: PieceDef, row: number, col: number): void {
  const n = cellCount(piece.cells);
  const weight = n <= 1 ? 'land-light' : n >= 5 ? 'land-heavy' : 'land-mid';
  for (const { r, c } of piece.cells) {
    const cell = cellAt(row + r, col + c);
    cell.classList.remove('land-pop', 'land-light', 'land-mid', 'land-heavy');
    void cell.offsetWidth;
    cell.classList.add('land-pop', weight);
  }
}

let weatherFadeTimer: ReturnType<typeof setTimeout> | null = null;

function syncBoardWeather(combo: number, streak: number, cleared: boolean): void {
  if (weatherFadeTimer) {
    clearTimeout(weatherFadeTimer);
    weatherFadeTimer = null;
  }
  boardEl.classList.remove(
    'weather-combo-2',
    'weather-combo-3',
    'weather-streak',
    'board-combo-flash',
    'board-streak-ring',
  );
  if (!cleared) return;

  if (combo >= 3) boardEl.classList.add('weather-combo-3');
  else if (combo >= 2) boardEl.classList.add('weather-combo-2');
  if (streak >= 2) boardEl.classList.add('weather-streak');

  // Flash vignette / ring briefly; keep ambient weather while streak lives
  void boardEl.offsetWidth;
  if (combo >= 2) boardEl.classList.add('board-combo-flash');
  if (streak >= 2) boardEl.classList.add('board-streak-ring');
  setTimeout(() => {
    boardEl.classList.remove('board-combo-flash', 'board-streak-ring');
  }, 700);

  if (streak < 2) {
    weatherFadeTimer = setTimeout(() => {
      boardEl.classList.remove('weather-combo-2', 'weather-combo-3');
      weatherFadeTimer = null;
    }, 1200);
  }
}

function flashBanners(combo: number, streak: number, cleared: boolean, allClear = false): void {
  if (!cleared) {
    syncBoardWeather(0, 0, false);
    return;
  }

  syncBoardWeather(combo, streak, true);

  if (combo >= 2) {
    comboBanner.textContent = `Combo ×${combo}!`;
    comboBanner.classList.remove('show', 'combo-big');
    void comboBanner.offsetWidth;
    comboBanner.classList.add('show');
    if (combo >= 3) comboBanner.classList.add('combo-big');
    flashCelebrate(allClear ? 'All clear!' : combo >= 3 ? 'Amazing!' : 'Nice!');
  } else {
    flashCelebrate(allClear ? 'All clear!' : 'Nice!');
  }

  if (streak >= 2) {
    streakBanner.textContent = `Streak ×${streak}`;
    streakBanner.classList.remove('show');
    void streakBanner.offsetWidth;
    streakBanner.classList.add('show');
  }
}

function showScorePop(points: number, clientX: number, clientY: number): void {
  if (game.mode === 'puzzle' || points <= 0) return;
  const el = document.createElement('div');
  el.className = 'score-pop';
  el.textContent = `+${points}`;
  el.style.left = `${clientX}px`;
  el.style.top = `${clientY}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 800);
}

/** Cells carrying a placement preview, so a pointer move only touches those. */
let ghostCells: HTMLDivElement[] = [];

function clearGhostHighlight(): void {
  for (const cell of ghostCells) {
    cell.classList.remove('ghost-ok', 'ghost-bad', 'ghost-snap');
  }
  ghostCells = [];
  dragGhost.classList.remove('ghost-valid', 'ghost-invalid');
}

function highlightGhost(
  piece: PieceDef,
  row: number,
  col: number,
  valid: boolean,
): void {
  clearGhostHighlight();
  dragGhost.classList.add(valid ? 'ghost-valid' : 'ghost-invalid');
  for (const { r, c } of piece.cells) {
    const br = row + r;
    const bc = col + c;
    if (br < 0 || br >= BOARD_SIZE || bc < 0 || bc >= BOARD_SIZE) continue;
    const cell = cellAt(br, bc);
    cell.classList.add(valid ? 'ghost-ok' : 'ghost-bad');
    if (valid) cell.classList.add('ghost-snap');
    ghostCells.push(cell);
  }
}

type DragState = {
  /** -1 means placing from Hold. */
  trayIndex: number;
  piece: PieceDef;
  pointerId: number;
  cellPx: number;
  gapPx: number;
  liftPx: number;
  moved: boolean;
  startX: number;
  startY: number;
  /** Board geometry measured once at pick-up; reused for every pointer move. */
  metrics: GridMetrics;
};

/** Finger must travel this far before a gesture counts as a drag-to-place. */
const DRAG_THRESHOLD_PX = 18;

let drag: DragState | null = null;
let lastTrailAt = 0;

/**
 * Drop the drag in progress without placing anything. Used when the touch is
 * cancelled, its tray slot goes away, or the position changes under it.
 */
function cancelDrag(): void {
  if (!drag) return;
  drag = null;
  lastTrailAt = 0;
  dragGhost.classList.remove('active', 'ghost-lift');
  clearGhostHighlight();
  trayEl.querySelectorAll<HTMLElement>('.tray-slot').forEach((el) => {
    el.style.opacity = '';
    el.classList.remove('dragging');
  });
  if (holdSlotBtn) {
    holdSlotBtn.style.opacity = '';
    holdSlotBtn.classList.remove('dragging');
  }
}

/** Put the tray back the way it should look after a drag ended without a move. */
function settleAfterCancelledDrag(): void {
  if (appView !== 'play' || !playReady) return;
  paintTray();
  paintHold();
  resetHintTimer();
}

function capturePointer(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* the pointer is already gone; the window listeners clean up */
  }
}

function spawnDragTrail(left: number, top: number, width: number, height: number): void {
  const now = performance.now();
  if (now - lastTrailAt < 42) return;
  lastTrailAt = now;
  const crumb = document.createElement('div');
  crumb.className = 'drag-trail';
  crumb.style.left = `${left + width / 2}px`;
  crumb.style.top = `${top + height / 2}px`;
  crumb.style.width = `${Math.max(10, width * 0.22)}px`;
  crumb.style.height = `${Math.max(10, height * 0.22)}px`;
  document.body.appendChild(crumb);
  setTimeout(() => crumb.remove(), 320);
}

function pointerPos(e: PointerEvent): { x: number; y: number } {
  return { x: e.clientX, y: e.clientY };
}

type GridMetrics = {
  left: number;
  top: number;
  pitch: number;
  cellPx: number;
  gapPx: number;
};

/** Inner grid metrics matching the board's CSS grid (padding + gap). */
function boardGridMetrics(): GridMetrics {
  const rect = boardEl.getBoundingClientRect();
  const style = getComputedStyle(boardEl);
  const padL = parseFloat(style.paddingLeft) || 0;
  const padT = parseFloat(style.paddingTop) || 0;
  const gapPx = parseFloat(style.gap) || 4;

  const sample = cells[0]?.getBoundingClientRect();
  if (sample && sample.width > 0) {
    const cellPx = sample.width;
    const pitch = cellPx + gapPx;
    return {
      left: sample.left,
      top: sample.top,
      pitch,
      cellPx,
      gapPx,
    };
  }

  const padR = parseFloat(style.paddingRight) || 0;
  const innerW = rect.width - padL - padR;
  const pitch = (innerW + gapPx) / BOARD_SIZE;
  const cellPx = pitch - gapPx;
  return {
    left: rect.left + padL,
    top: rect.top + padT,
    pitch,
    cellPx: Math.max(8, cellPx),
    gapPx,
  };
}

/**
 * Map floating ghost top-left (screen) → piece origin on the board.
 * Clamps past edges so bottom/corner aims still resolve (finger sits below the piece).
 */
function originFromGhostOverlay(
  piece: PieceDef,
  ghostLeft: number,
  ghostTop: number,
  m: GridMetrics = boardGridMetrics(),
): { row: number; col: number } | null {
  const { rows, cols } = pieceBounds(piece.cells);
  const col = Math.round((ghostLeft - m.left) / m.pitch);
  const row = Math.round((ghostTop - m.top) / m.pitch);
  // Extra slack past the board — especially below — for fingertip near edges.
  if (row < -3 || col < -3 || row > BOARD_SIZE + 3 || col > BOARD_SIZE + 3) {
    return null;
  }
  const maxRow = Math.max(0, BOARD_SIZE - rows);
  const maxCol = Math.max(0, BOARD_SIZE - cols);
  return {
    row: Math.max(0, Math.min(maxRow, row)),
    col: Math.max(0, Math.min(maxCol, col)),
  };
}

/** Prefer exact overlay; snap only 1 cell if slightly invalid (corners / bottom). */
function resolvePlacement(
  trayIndex: number,
  piece: PieceDef,
  naive: { row: number; col: number },
): { row: number; col: number; valid: boolean } {
  const can =
    trayIndex < 0
      ? game.canPlaceHoldAt(naive.row, naive.col)
      : game.canPlaceAt(trayIndex, naive.row, naive.col);
  if (can) {
    return { row: naive.row, col: naive.col, valid: true };
  }
  const snapped = findNearestPlacement(game.board, piece, naive.row, naive.col, 1);
  if (snapped) {
    const ok =
      trayIndex < 0
        ? game.canPlaceHoldAt(snapped.row, snapped.col)
        : game.canPlaceAt(trayIndex, snapped.row, snapped.col);
    if (ok) {
      return { row: snapped.row, col: snapped.col, valid: true };
    }
  }
  return { row: naive.row, col: naive.col, valid: false };
}

function ghostScreenRect(
  x: number,
  y: number,
  piece: PieceDef,
  cellPx: number,
  gapPx: number,
  liftPx: number,
): { left: number; top: number; width: number; height: number } {
  const { rows, cols } = pieceBounds(piece.cells);
  const width = cols * cellPx + Math.max(0, cols - 1) * gapPx;
  const height = rows * cellPx + Math.max(0, rows - 1) * gapPx;
  // Finger grips bottom-center; piece floats above so board stays visible.
  return {
    left: x - width / 2,
    top: y - height - liftPx,
    width,
    height,
  };
}

function bindDrag(slot: HTMLDivElement, trayIndex: number): void {
  slot.addEventListener('pointerdown', (e) => {
    // One drag at a time: a second finger must not take over the piece in hand.
    if (drag) return;
    const piece = game.tray[trayIndex];
    if (!piece || game.gameOver) return;
    e.preventDefault();
    stopHintTimer();
    clearHintHighlight();
    capturePointer(slot, e.pointerId);

    const { x, y } = pointerPos(e);
    const m = boardGridMetrics();
    const liftPx = m.pitch * 1.25;
    drag = {
      trayIndex,
      piece,
      pointerId: e.pointerId,
      cellPx: m.cellPx,
      gapPx: m.gapPx,
      liftPx,
      moved: false,
      startX: x,
      startY: y,
      metrics: m,
    };
    // Don't dim / show board ghost until the finger actually drags
    slot.classList.add('dragging');
  });

  slot.addEventListener('pointermove', (e) => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    const { x, y } = pointerPos(e);
    const dist = Math.hypot(x - drag.startX, y - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD_PX) return;
    if (!drag.moved) {
      drag.moved = true;
      slot.style.opacity = '0.25';
      dragGhost.innerHTML = piecePreviewHtml(drag.piece, drag.cellPx, drag.gapPx);
      dragGhost.classList.add('active', 'ghost-lift');
    }
    moveDragGhost(e);
    updatePlacementGhost(e);
  });

  slot.addEventListener('pointerup', (e) => onPointerEnd(e, slot));
  slot.addEventListener('pointercancel', (e) => onPointerCancel(e));
  // Only the slot losing capture counts. Touch input is first captured by the
  // child under the finger; moving capture to the slot makes that child report a
  // loss too, and that event bubbles up here.
  slot.addEventListener('lostpointercapture', (e) => {
    if (e.target === slot) onPointerCancel(e);
  });
}

function bindHoldDrag(slot: HTMLElement): void {
  slot.addEventListener('pointerdown', (e) => {
    if (drag) return;
    if (game.gameOver || !game.holdEnabled()) return;

    // Tap Hold with a selected tray piece → park / swap
    if (selectedTrayForHold !== null) {
      e.preventDefault();
      const swapped = game.swapHold(selectedTrayForHold);
      if (swapped.ok) {
        selectedTrayForHold = null;
        sfx.tap();
        hapticTap();
        paintTray(swapped.dealt);
        paintHold();
        updateHud(true);
        fitBoardToWrap();
        if (swapped.dealt) sfx.refill();
        if (swapped.dealt && game.hold) {
          showToast('New pieces dealt — drag Hold onto the board anytime');
        } else if (game.hold) {
          showToast('Parked — drag it onto the board when you’re ready');
        }
        if (game.gameOver) showGameOver();
        else resetHintTimer();
      }
      return;
    }

    if (!game.hold) {
      e.preventDefault();
      showToast('Tap a tray piece, then Hold');
      return;
    }

    e.preventDefault();
    stopHintTimer();
    clearHintHighlight();
    capturePointer(slot, e.pointerId);
    const piece = game.hold;
    const { x, y } = pointerPos(e);
    const m = boardGridMetrics();
    const liftPx = m.pitch * 1.25;
    drag = {
      trayIndex: -1,
      piece,
      pointerId: e.pointerId,
      cellPx: m.cellPx,
      gapPx: m.gapPx,
      liftPx,
      moved: false,
      startX: x,
      startY: y,
      metrics: m,
    };
    slot.classList.add('dragging');
  });
  slot.addEventListener('pointermove', (e) => {
    if (!drag || drag.pointerId !== e.pointerId || drag.trayIndex !== -1) return;
    const { x, y } = pointerPos(e);
    const dist = Math.hypot(x - drag.startX, y - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD_PX) return;
    if (!drag.moved) {
      drag.moved = true;
      slot.style.opacity = '0.35';
      dragGhost.innerHTML = piecePreviewHtml(drag.piece, drag.cellPx, drag.gapPx);
      dragGhost.classList.add('active', 'ghost-lift');
    }
    moveDragGhost(e);
    updatePlacementGhost(e);
  });
  slot.addEventListener('pointerup', (e) => onPointerEnd(e, slot));
  slot.addEventListener('pointercancel', (e) => onPointerCancel(e));
  // Only the slot losing capture counts. Touch input is first captured by the
  // child under the finger; moving capture to the slot makes that child report a
  // loss too, and that event bubbles up here.
  slot.addEventListener('lostpointercapture', (e) => {
    if (e.target === slot) onPointerCancel(e);
  });
}

/**
 * The touch ended without a release on its slot: the system took the gesture,
 * the slot was removed, or the finger came up somewhere else. Never a move.
 */
function onPointerCancel(e: PointerEvent): void {
  if (!drag || drag.pointerId !== e.pointerId) return;
  cancelDrag();
  settleAfterCancelledDrag();
}

function ghostOverlapsBoard(
  left: number,
  top: number,
  width: number,
  height: number,
): boolean {
  const rect = boardEl.getBoundingClientRect();
  // Generous pad: finger sits below the piece, so bottom-row aims often sit outside the board.
  const pad = 28;
  return !(
    left + width < rect.left - pad ||
    left > rect.right + pad ||
    top + height < rect.top - pad ||
    top > rect.bottom + pad
  );
}

function moveDragGhost(e: PointerEvent): void {
  if (!drag || !drag.moved) return;
  const { x, y } = pointerPos(e);
  const rect = ghostScreenRect(x, y, drag.piece, drag.cellPx, drag.gapPx, drag.liftPx);
  dragGhost.style.left = `${rect.left}px`;
  dragGhost.style.top = `${rect.top}px`;
  spawnDragTrail(rect.left, rect.top, rect.width, rect.height);
}

function updatePlacementGhost(e: PointerEvent): void {
  if (!drag || !drag.moved) return;
  const { x, y } = pointerPos(e);
  const rect = ghostScreenRect(x, y, drag.piece, drag.cellPx, drag.gapPx, drag.liftPx);
  const naive = originFromGhostOverlay(drag.piece, rect.left, rect.top, drag.metrics);
  if (!naive) {
    clearGhostHighlight();
    return;
  }
  const place = resolvePlacement(drag.trayIndex, drag.piece, naive);
  highlightGhost(drag.piece, place.row, place.col, place.valid);
}

function onPointerEnd(e: PointerEvent, slot: HTMLElement): void {
  if (!drag || drag.pointerId !== e.pointerId) return;
  const { x, y } = pointerPos(e);
  const piece = drag.piece;
  const trayIndex = drag.trayIndex;
  const moved = drag.moved;
  drag = null;
  dragGhost.classList.remove('active', 'ghost-lift', 'ghost-valid', 'ghost-invalid');
  clearGhostHighlight();
  lastTrailAt = 0;
  slot.style.opacity = '';
  slot.classList.remove('dragging');

  // Tap (or tiny jitter): select for Hold — never auto-place
  if (!moved) {
    if (trayIndex >= 0 && game.holdEnabled()) {
      selectedTrayForHold = selectedTrayForHold === trayIndex ? null : trayIndex;
      hapticTap();
      paintTray();
      paintHold();
      if (selectedTrayForHold !== null) {
        showToast('Selected — tap Hold to park it');
      }
      resetHintTimer();
      return;
    }
    if (trayIndex < 0 && game.hold) {
      showToast('Drag this piece onto the board — no need to swap');
    }
    paintTray();
    paintHold();
    resetHintTimer();
    return;
  }

  // Use the floating piece (not the finger) — finger is below the piece for bottom/corner aims.
  const m = boardGridMetrics();
  const liftPx = m.pitch * 1.25;
  const rect = ghostScreenRect(x, y, piece, m.cellPx, m.gapPx, liftPx);
  const naive = originFromGhostOverlay(piece, rect.left, rect.top);

  if (!naive || !ghostOverlapsBoard(rect.left, rect.top, rect.width, rect.height)) {
    // Released nowhere near the board — cancel quietly (not a failed place shake)
    paintTray();
    paintHold();
    resetHintTimer();
    return;
  }

  const place = resolvePlacement(trayIndex, piece, naive);
  if (!place.valid) {
    sfx.bad();
    hapticBad();
    shakeBoard();
    paintTray();
    paintHold();
    resetHintTimer();
    return;
  }

  const result =
    trayIndex < 0
      ? game.tryPlaceHold(place.row, place.col)
      : game.tryPlace(trayIndex, place.row, place.col);
  if (!result.ok) {
    sfx.bad();
    hapticBad();
    shakeBoard();
    paintTray();
    paintHold();
    resetHintTimer();
    return;
  }

  selectedTrayForHold = null;
  // The previous move's clear timer would repaint its stale tray and game-over state.
  if (clearAnimTimer) {
    clearTimeout(clearAnimTimer);
    clearAnimTimer = null;
    for (const cell of cells) cell.style.animationDelay = '';
  }
  if (game.mode !== 'puzzle') {
    recordPlacement(profile, {
      combo: result.score.comboMultiplier,
      streak: result.score.streak,
      clearCount: result.clears.clearCount,
      cellsCleared: result.clears.cells.length,
      allClear: result.score.allClear,
    });
    // Count the goal and the day now; the run may be left before the board fills.
    if (result.goalJustMet && game.mode === 'daily') bankDailyGoal(profile, game.periodKey);
    saveProfile(profile);
  }
  sessionClears = game.clearsThisGame;

  // The board, tray and score are painted first and unconditionally. The tray is
  // rebuilt here, while no drag can be active, and never again from the clear
  // timer: a rebuild mid-drag would remove the slot the finger is holding.
  paintBoard();
  landPiece(piece, place.row, place.col);
  paintTray(result.dealt);
  paintHold();
  updateHud();

  try {
    sfx.place(cellCount(piece.cells));
    hapticPlace();
    if (result.dealt) sfx.refill();
    if (game.mode !== 'puzzle') {
      maybeCheerNewBest();
      checkAndToastGoals();
    }
  } catch {
    /* sound and celebration are cosmetic */
  }

  if (result.clears.clearCount > 0) {
    const delays = clearCascadeDelays(result.clears.cells);
    let maxDelay = 0;
    for (const { r, c } of result.clears.cells) {
      const cell = cellAt(r, c);
      const delay = delays.get(`${r},${c}`) ?? 0;
      maxDelay = Math.max(maxDelay, delay);
      cell.classList.add('flash-clear', 'clearing');
      cell.style.animationDelay = `${delay}ms`;
    }

    // Scheduled before the effects so a failing effect cannot skip the repaint,
    // the final score, or the game-over check.
    const sessionAtClear = playSessionId;
    clearAnimTimer = setTimeout(() => {
      clearAnimTimer = null;
      if (sessionAtClear !== playSessionId) return;
      for (const cell of cells) {
        cell.style.animationDelay = '';
      }
      paintBoard();
      updateHud();
      if (game.mode === 'puzzle' && (game.puzzleWon || game.gameOver)) showPuzzleEnd();
      else if (result.gameOver && game.gameOver) showGameOver();
      else resetHintTimer();
    }, 420 + maxDelay);

    try {
      playClearSweeps(result.clears);
      spawnClearSparks(
        result.clears.cells,
        result.clears.clearCount,
        result.score.comboMultiplier,
      );
      const comboBits = confettiBitsForCombo(result.score.comboMultiplier);
      if (comboBits > 0) spawnConfetti(comboBits);
      sfx.clear(result.score.comboMultiplier, result.score.streak);
      hapticClear(result.score.comboMultiplier);
      if (result.score.comboMultiplier >= 2) sfx.whoosh();
      flashBanners(result.score.comboMultiplier, result.score.streak, true, result.score.allClear);
      celebrateDailyGoal(result.goalJustMet);
      showScorePop(result.score.total, x, y);
    } catch {
      /* effects are cosmetic */
    }
  } else {
    try {
      syncBoardWeather(0, 0, false);
      celebrateDailyGoal(result.goalJustMet);
      showScorePop(result.score.total, x, y);
    } catch {
      /* effects are cosmetic */
    }
    if (game.mode === 'puzzle' && (game.puzzleWon || game.gameOver)) showPuzzleEnd();
    else if (result.gameOver) showGameOver();
    else resetHintTimer();
  }
}

async function openGithubRelease(url: string): Promise<void> {
  try {
    await ApkInstaller.openUrl({ url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

async function openUpdateDownload(info: UpdateInfo): Promise<void> {
  if (!info.apkUrl) {
    await openGithubRelease(info.releaseUrl);
    return;
  }

  let openedGithub = false;
  const ui = showUpdateDownloadProgress({
    onOpenGithub: () => {
      openedGithub = true;
      void ApkInstaller.cancelDownload().finally(() => {
        void openGithubRelease(info.releaseUrl);
      });
      ui.close();
    },
    onBack: () => {
      void ApkInstaller.cancelDownload();
      ui.close();
    },
  });

  let progressHandle: { remove: () => Promise<void> } | null = null;
  try {
    progressHandle = await ApkInstaller.addListener('downloadProgress', (p) => {
      ui.setProgress(p.received, p.total);
    });
    const result = await ApkInstaller.downloadAndInstall({ url: info.apkUrl });
    if (openedGithub || result.status === 'cancelled') {
      return;
    }
    if (result.status === 'need-permission') {
      showToast('Allow ClearNine to install apps, then tap Download again');
    } else if (result.status === 'ok') {
      snoozeVersion(info.version);
      showToast('Tap Install, then open ClearNine again');
    } else {
      showToast(result.message || 'Download failed — opening GitHub');
      await openGithubRelease(info.releaseUrl);
    }
  } catch {
    if (!openedGithub) {
      showToast('Could not download — opening GitHub');
      await openGithubRelease(info.releaseUrl);
    }
  } finally {
    ui.close();
    try {
      await progressHandle?.remove();
    } catch {
      /* plugin may already be gone */
    }
  }
}

async function promptUpdate(info: UpdateInfo): Promise<void> {
  const choice = await askUpdateAvailable({
    version: info.version,
    notes: info.notes,
  });
  if (choice === 'download') {
    await openUpdateDownload(info);
  } else if (choice === 'github') {
    await openGithubRelease(info.releaseUrl);
  } else if (choice === 'skip') {
    skipVersion(info.version);
    showToast(`Won't ask about ${info.version} again`);
  } else if (choice === 'later') {
    snoozeVersion(info.version);
  }
}

/** Last version string reported by Capacitor App.getInfo(). */
let nativeAppVersion: string | null = null;

async function installedAppVersion(): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    try {
      const info = await App.getInfo();
      const native = info.version?.trim();
      if (native) {
        nativeAppVersion = native;
        return isNewerVersion(native, APP_VERSION) ? native : APP_VERSION;
      }
    } catch {
      /* web bundle version is enough */
    }
  }
  return APP_VERSION;
}

/** Old process can survive an in-app APK install; only a fresh process loads new assets. */
async function restartIfApkNewerThanBundle(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const info = await App.getInfo();
    const native = info.version?.trim();
    if (native) nativeAppVersion = native;
    if (!native || !isNewerVersion(native, APP_VERSION)) return false;
    // Once per installed version. If the bundle is still older after that restart
    // (a release whose version numbers disagree), keep running instead of closing
    // the app every time it opens.
    const RESTART_KEY = 'clearnine-restarted-for';
    try {
      if (localStorage.getItem(RESTART_KEY) === native) return false;
      localStorage.setItem(RESTART_KEY, native);
    } catch {
      return false;
    }
    showToast('Update installed — reopening');
    window.setTimeout(() => {
      void App.exitApp();
    }, 350);
    return true;
  } catch {
    return false;
  }
}

async function runUpdateCheck(opts: {
  force?: boolean;
  fromSettings?: boolean;
}): Promise<void> {
  const fromSettings = opts.fromSettings ?? false;
  if (fromSettings) showToast('Checking for updates…');

  const result = await checkForUpdate({
    force: opts.force ?? false,
    respectSkip: !fromSettings,
    installedVersion: await installedAppVersion(),
  });

  if (result.status === 'update') {
    await promptUpdate(result.info);
    return;
  }

  if (!fromSettings) return;

  if (result.status === 'up-to-date' || result.status === 'skipped') {
    showToast(`You're on the latest version (${nativeAppVersion ?? APP_VERSION})`);
  } else if (result.status === 'offline') {
    showToast('No connection — try again later');
  } else if (result.status === 'error') {
    showToast('Could not check for updates');
  }
}

function handleHardwareBack(): void {
  if (handleOverlayBack()) return;
  const dest = backDestination(appView, appView === 'play' && game.mode === 'puzzle');
  if (dest === 'puzzles') {
    commitPuzzleSolve();
    showPuzzleList();
    return;
  }
  if (dest === 'home') {
    if (appView === 'play') finalizeGameOverIfNeeded();
    showHome();
    return;
  }
  if (Capacitor.isNativePlatform()) {
    void App.exitApp();
  }
}

function bindHardwareBack(): void {
  void App.addListener('backButton', () => {
    handleHardwareBack();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const t = e.target as HTMLElement | null;
    if (t && t.closest('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    handleHardwareBack();
  });
}

function boot(): void {
  applyCurrentLook();
  setStorageFailHandler((message) => showToast(message));
  bindHardwareBack();
  if (Capacitor.isNativePlatform()) {
    void App.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      if (appView === 'play') snapScore();
      refreshSeasonalLook();
      void restartIfApkNewerThanBundle();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && appView === 'play') snapScore();
    if (document.visibilityState === 'hidden' && drag) {
      cancelDrag();
      settleAfterCancelledDrag();
    }
  });
  // Safety net. A slot handles its own release first and clears `drag`; if a
  // release reaches the window with the drag still set, the slot never saw it.
  window.addEventListener('pointerup', onPointerCancel);
  window.addEventListener('pointercancel', onPointerCancel);
  settleExpiredRuns();
  showSplash(() => {
    showHome();
    void (async () => {
      if (await restartIfApkNewerThanBundle()) return;
      if (!profile.seenTutorial) {
        showTutorial(() => {
          profile.seenTutorial = true;
          saveProfile(profile);
          hapticTap();
          sfx.nice();
          void runUpdateCheck({ force: false });
        });
        return;
      }
      void runUpdateCheck({ force: false });
    })();
  });
}

boot();
