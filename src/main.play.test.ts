// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Boots the real app on seeded saves and plays the last moves of a run. */

/** Stands in for the Android side: the installed version, Back, and closing the app. */
const phone = vi.hoisted(() => ({ version: '', exits: 0, back: (): void => {} }));
vi.mock('@capacitor/app', () => ({
  App: {
    getInfo: async () => ({ version: phone.version }),
    exitApp: async () => void (phone.exits += 1),
    addListener: async (name: string, fn: () => void) => {
      if (name === 'backButton') phone.back = fn;
      return { remove: async () => {} };
    },
  },
}));

const dot = { id: 'dot', cells: [{ r: 0, c: 0 }], weight: 6 };
const square3 = {
  id: 'sq3',
  cells: [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => ({ r, c }))),
  weight: 2,
};

type Post = { mode: string; score: number };
let posts: Post[] = [];
let shown: string[] = [];

function grid(fill: (r: number, c: number) => number): number[][] {
  return Array.from({ length: 9 }, (_, r) => Array.from({ length: 9 }, (_, c) => fill(r, c)));
}

const EMPTY = grid(() => 0);
/** Single gaps only: a dot fits, a 3x3 never does. */
const CHECKERED = grid((r, c) => (r + c) % 2);

function save(over: Record<string, unknown>): Record<string, unknown> {
  return {
    mode: 'classic',
    board: EMPTY,
    tray: [dot, dot, dot],
    hold: null,
    score: 0,
    streak: 0,
    gameOver: false,
    undosLeft: 3,
    undoStack: [],
    rng: { seed: 7, counter: 0 },
    clearsThisGame: 0,
    expert: false,
    ...over,
  };
}

/** One dot away from game over. */
const lastMove = { board: CHECKERED, tray: [dot, square3, square3] };

function rect(l: number, t: number, w: number, h: number) {
  return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t };
}

const proto = Element.prototype as unknown as {
  setPointerCapture: (id: number) => void;
  getBoundingClientRect: () => ReturnType<typeof rect>;
};
const realRect = proto.getBoundingClientRect;
const realCapture = proto.setPointerCapture;

async function boot(
  profile: Record<string, unknown>,
  saves: Record<string, unknown>,
  wait = 2500,
): Promise<void> {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  localStorage.clear();
  localStorage.setItem(
    'clearnine-profile',
    JSON.stringify({
      schemaVersion: 1,
      seenTutorial: true,
      seenHoldCoach: true,
      mute: true,
      haptics: false,
      ...profile,
    }),
  );
  for (const [key, value] of Object.entries(saves)) localStorage.setItem(key, JSON.stringify(value));
  posts = [];
  shown = [];
  const screens = await import('./ui/screens');
  const real = screens.showToast;
  vi.spyOn(screens, 'showToast').mockImplementation((message) => {
    shown.push(message);
    real(message);
  });
  await import('./main');
  await vi.advanceTimersByTimeAsync(wait);
}

async function click(selector: string, wait = 600): Promise<void> {
  document.querySelector<HTMLElement>(selector)!.click();
  await vi.advanceTimersByTimeAsync(wait);
}

/** Drop tray piece `index` with its top-left cell on (r,c). */
async function drop(index: number, r: number, c: number, cells = dot.cells): Promise<void> {
  const cols = Math.max(...cells.map((k) => k.c)) + 1;
  const rows = Math.max(...cells.map((k) => k.r)) + 1;
  const x = 100 + c * 44 + (cols * 44 - 4) / 2;
  const y = 100 + r * 44 + (rows * 44 - 4) + 55;
  const slot = document.querySelector<HTMLElement>(`#tray .tray-slot[data-index="${index}"]`)!;
  const fire = (type: string, px: number, py: number) =>
    slot.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, clientX: px, clientY: py, bubbles: true, cancelable: true }),
    );
  fire('pointerdown', 10, 600);
  fire('pointermove', x, y);
  fire('pointerup', x, y);
  await vi.advanceTimersByTimeAsync(800);
}

function text(selector: string): string {
  return document.querySelector(selector)!.textContent ?? '';
}

function stored<T>(key: string): T {
  return JSON.parse(localStorage.getItem(key)!) as T;
}

function overlayOpen(): boolean {
  return document.querySelector('#overlay')!.classList.contains('show');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 7, 28, 12));
  proto.setPointerCapture = () => {};
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList?.contains('cell')) {
      return rect(100 + Number(this.dataset.c) * 44, 100 + Number(this.dataset.r) * 44, 40, 40);
    }
    if (this.id === 'board') return rect(96, 96, 400, 400);
    return rect(0, 0, 0, 0);
  };
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return { ok: true, json: async () => ({ ok: true, rows: [] }) };
    posts.push(JSON.parse(String(init.body)) as Post);
    return { ok: true, json: async () => ({ ok: true, improved: true, rank: 1 }) };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  proto.getBoundingClientRect = realRect;
  proto.setPointerCapture = realCapture;
});

describe('continuing a run after the Hold setting changed', () => {
  it('keeps the slot, so a piece parked in it can still be played', async () => {
    await boot(
      { holdOption: false },
      {
        'clearnine-save-classic': save({
          holdOption: true,
          hold: dot,
          board: CHECKERED,
          tray: [square3, square3, null],
          score: 300,
        }),
      },
    );
    await click('#btn-continue');
    expect(document.querySelector('#hold-slot')).not.toBeNull();
    expect(overlayOpen()).toBe(false);
  });

  it('shows no slot on a run that started without Hold', async () => {
    await boot({ holdOption: true }, { 'clearnine-save-classic': save({ score: 300 }) });
    await click('#btn-continue');
    expect(document.querySelector('#hold-slot')).toBeNull();
  });

  it('gives a new game the slot when the setting is on', async () => {
    await boot({ holdOption: true }, {});
    await click('#btn-classic');
    expect(document.querySelector('#hold-slot')).not.toBeNull();
  });
});

describe('opening the app', () => {
  it('shows the menu within a second', async () => {
    await boot({}, {}, 800);
    expect(document.querySelector('.splash')).toBeNull();
    expect(document.querySelector('#btn-classic')).not.toBeNull();
  });
});

describe('the play screen', () => {
  it('forgets a selected tray piece when the player leaves', async () => {
    await boot({ holdOption: true }, { 'clearnine-save-classic': save({ holdOption: true, score: 50 }) });
    await click('#btn-continue');
    const first = document.querySelector<HTMLElement>('#tray .tray-slot[data-index="0"]')!;
    for (const type of ['pointerdown', 'pointerup']) {
      first.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 10, clientY: 600, bubbles: true }));
    }
    expect(document.querySelectorAll('.hold-selected')).toHaveLength(1);
    await click('#home-btn');
    await click('#btn-continue');
    expect(document.querySelectorAll('.hold-selected')).toHaveLength(0);
    expect(text('.hold-label')).toBe('Hold');
  });

  it('keeps the compact layout on a short screen however often it is resized', async () => {
    const app = () => document.querySelector('#app')!;
    // The compact layout frees 30px, which on its own would look roomy enough to undo it.
    const height = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => (app().classList.contains('play-compact') ? 230 : 200));
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(340);
    await boot({ holdOption: true }, {});
    await click('#btn-classic');
    for (let i = 0; i < 3; i++) {
      expect(app().classList.contains('play-compact')).toBe(true);
      expect(document.querySelector<HTMLElement>('#board')!.style.width).toBe('230px');
      window.dispatchEvent(new Event('resize'));
      await vi.advanceTimersByTimeAsync(50);
    }
    height.mockRestore();
    width.mockRestore();
  });
});

describe('personal best messages', () => {
  it('says so at game over while an undo is still left', async () => {
    await boot({ bestClassic: 5000 }, { 'clearnine-save-classic': save({ ...lastMove, score: 6000 }) });
    await click('#btn-continue');
    await drop(0, 0, 0);
    expect(overlayOpen()).toBe(true);
    expect(document.querySelector<HTMLElement>('#over-undo-btn')!.hidden).toBe(false);
    expect(text('#over-title')).toBe('New personal best!');
    expect(text('#best-note')).not.toContain('5000');
  });

  it('shows the standing best after a lower score', async () => {
    await boot({ bestClassic: 5000 }, { 'clearnine-save-classic': save({ ...lastMove, score: 100 }) });
    await click('#btn-continue');
    await drop(0, 0, 0);
    expect(text('#over-title')).toBe('Great game!');
    expect(text('#best-note')).toContain('5000');
  });

  it('shows a first score as the best, with nothing beaten', async () => {
    await boot({}, { 'clearnine-save-classic': save({ ...lastMove, score: 100 }) });
    await click('#btn-continue');
    await drop(0, 0, 0);
    expect(text('#over-title')).toBe('Great game!');
    expect(text('#best-note')).toContain('101');
  });

  it('does not count a practice run', async () => {
    await boot(
      { bestClassic: 50, holdOption: true },
      { 'clearnine-save-classic': save({ ...lastMove, score: 100, holdOption: true, hold: square3 }) },
    );
    await click('#btn-continue');
    await drop(0, 0, 0);
    expect(overlayOpen()).toBe(true);
    expect(text('#over-title')).toBe('Great game!');
    expect(text('#best-note')).toBe('Practice run - not counted');
  });

  it('does not cheer the first piece of a new Daily', async () => {
    await boot({}, {});
    await click('#btn-daily');
    const { tray } = stored<{ tray: { cells: { r: number; c: number }[] }[] }>('clearnine-save-daily');
    await drop(0, 3, 3, tray[0]!.cells);
    expect(stored<{ score: number }>('clearnine-save-daily').score).toBeGreaterThan(0);
    expect(shown).not.toContain('You beat your best score!');
  });

  it('cheers once when the best is passed, and not again after Continue', async () => {
    await boot({ bestClassic: 100 }, { 'clearnine-save-classic': save({ score: 100 }) });
    await click('#btn-continue');
    await drop(0, 4, 4);
    await drop(1, 6, 6);
    expect(shown.filter((m) => m === 'You beat your best score!')).toHaveLength(1);

    await boot({ bestClassic: 100 }, { 'clearnine-save-classic': save({ score: 500 }) });
    await click('#btn-continue');
    await drop(0, 4, 4);
    expect(stored<{ score: number }>('clearnine-save-classic').score).toBe(501);
    expect(shown).not.toContain('You beat your best score!');
  });
});

describe('puzzles', () => {
  type Solved = { puzzlesSolved: Record<string, { moves: number }> };
  const solved = () => stored<Solved>('clearnine-profile').puzzlesSolved.w1;

  /** First Spark: one dot at the end of the top row clears it. */
  async function openFirstPuzzle(profile: Record<string, unknown> = {}): Promise<void> {
    await boot(profile, {});
    await click('#btn-puzzles');
    await click('[data-puzzle="w1"]');
  }

  it('records a win, and Undo takes it back', async () => {
    await openFirstPuzzle();
    await drop(0, 0, 8);
    expect(text('#over-title')).toBe('Puzzle complete');
    expect(solved()).toEqual({ moves: 1 });
    await click('#over-undo-btn');
    expect(overlayOpen()).toBe(false);
    expect(solved()).toBeUndefined();
    await drop(0, 0, 8);
    expect(solved()).toEqual({ moves: 1 });
  });

  it('Undo puts back an earlier solve instead of erasing it', async () => {
    await openFirstPuzzle({ puzzlesSolved: { w1: { moves: 3 } } });
    await drop(0, 0, 8);
    expect(solved()).toEqual({ moves: 1 });
    await click('#over-undo-btn');
    expect(solved()).toEqual({ moves: 3 });
  });

  it('Back returns to the list, and the puzzle is kept in progress', async () => {
    await openFirstPuzzle();
    await drop(0, 4, 4);
    phone.back();
    await vi.advanceTimersByTimeAsync(600);
    expect(text('.panel-title')).toBe('Puzzles');
    expect(text('[data-puzzle="w1"]')).toContain('In progress');
    phone.back();
    await vi.advanceTimersByTimeAsync(600);
    expect(document.querySelector('#btn-classic')).not.toBeNull();
  });

  it('goes on to the next puzzle after a win', async () => {
    await openFirstPuzzle();
    await drop(0, 0, 8);
    await click('#again-btn');
    expect(overlayOpen()).toBe(false);
    expect(text('#mode-badge')).toContain('Little Domino');
  });
});

describe('Android', () => {
  it('Back from play keeps the run, and Back from the menu closes the app', async () => {
    await boot({}, { 'clearnine-save-classic': save({ score: 50 }) });
    await click('#btn-continue');
    await drop(0, 4, 4);
    phone.back();
    await vi.advanceTimersByTimeAsync(600);
    expect(text('#btn-continue')).toContain('51 points');
    const { Capacitor } = await import('@capacitor/core');
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    phone.exits = 0;
    phone.back();
    expect(phone.exits).toBe(1);
  });

  it('restarts once when a newer APK was installed under it', async () => {
    const start = async (): Promise<void> => {
      vi.resetModules();
      const { Capacitor } = await import('@capacitor/core');
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      document.body.innerHTML = '<div id="app"></div>';
      await import('./main');
      await vi.advanceTimersByTimeAsync(2500);
    };
    localStorage.clear();
    localStorage.setItem('clearnine-profile', JSON.stringify({ schemaVersion: 1, seenTutorial: true }));
    phone.exits = 0;
    phone.version = '0.0.1';
    await start();
    expect(phone.exits).toBe(0);
    phone.version = '99.0.0';
    await start();
    expect(phone.exits).toBe(1);
    await start();
    expect(phone.exits).toBe(1);
  });
});

describe('leaving a finished game', () => {
  it('posts the score once', async () => {
    await boot(
      { leaderboardOn: true, leaderboardName: 'Ada' },
      { 'clearnine-save-classic': save({ ...lastMove, score: 6000 }) },
    );
    await click('#btn-continue');
    await drop(0, 0, 0);
    expect(posts).toHaveLength(0);
    await click('#over-home-btn', 1500);
    expect(posts.map((p) => [p.mode, p.score])).toEqual([['classic', 6001]]);
  });

  it('says the Daily is finished once', async () => {
    await boot(
      {},
      {
        'clearnine-save-daily': save({
          ...lastMove,
          mode: 'daily',
          dailyDate: '2026-08-28',
          undosLeft: 1,
          score: 60,
        }),
      },
    );
    await click('#btn-continue');
    await drop(0, 0, 0);
    await click('#over-home-btn', 1500);
    expect(shown.filter((m) => m === 'Daily puzzle finished')).toHaveLength(1);
  });
});

describe('leaderboard screen', () => {
  it('does not replace the screen the player went to next', async () => {
    await boot({}, {});
    let answer = (_: unknown): void => {};
    vi.stubGlobal('fetch', () => new Promise((resolve) => (answer = resolve)));
    await click('#btn-board');
    await click('#btn-back');
    await click('#btn-settings');
    const settings = text('.panel-title');
    answer({ ok: true, json: async () => ({ ok: true, rows: [{ rank: 1, name: 'Grace', score: 777 }] }) });
    await vi.advanceTimersByTimeAsync(100);
    expect(text('.panel-title')).toBe(settings);
    expect(document.body.textContent).not.toContain('Grace');
  });

  it('still loads the list when posting a score hangs', async () => {
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise(() => {})
        : Promise.resolve({
            ok: true,
            json: async () => ({ ok: true, rows: [{ rank: 1, name: 'Grace', score: 777 }] }),
          }),
    );
    await boot({ bestClassic: 900, leaderboardOn: true, leaderboardName: 'Ada' }, {});
    await click('#btn-board', 4000);
    expect(document.body.textContent).toContain('Grace');
  });
});
