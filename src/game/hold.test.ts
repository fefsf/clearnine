import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyBoard } from './board';
import { findContinueGame, Game } from './game';
import type { PieceDef } from './pieces';

const dot: PieceDef = { id: 'dot', cells: [{ r: 0, c: 0 }], weight: 6 };
const square3: PieceDef = {
  id: 'sq3',
  cells: [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => ({ r, c }))),
  weight: 2,
};

/** Calm Play with the Hold slot on, an empty board, dots in the tray and a dot in Hold. */
function holdGame(over: Partial<Game> = {}): Game {
  const game = new Game();
  game.configure('classic', { holdOption: true });
  game.newGame();
  return Object.assign(game, { board: createEmptyBoard(), tray: [dot, dot, dot], hold: dot }, over);
}

/** Row 0 is full except its last cell. One far block keeps a clear from emptying the board. */
function rowGapBoard() {
  const board = createEmptyBoard();
  for (let c = 0; c < 8; c++) board[0]![c] = 1;
  board[8]![0] = 1;
  return board;
}

/** Single gaps only: a dot fits, a 3x3 never does. */
function checkeredBoard() {
  return createEmptyBoard().map((row, r) => row.map((_, c) => (r + c) % 2));
}

describe('placing the Hold piece', () => {
  beforeEach(() => localStorage.clear());

  it('puts it on the board, scores it and leaves the tray alone', () => {
    const game = holdGame();
    const result = game.tryPlaceHold(4, 4);
    expect(result).toMatchObject({ ok: true, dealt: false, gameOver: false });
    expect(game.board[4]![4]).toBeGreaterThan(0);
    expect(game.hold).toBeNull();
    expect(game.tray).toEqual([dot, dot, dot]);
    expect(game.score).toBe(1);
  });

  it('clears a line and carries the streak, exactly like a tray piece', () => {
    const fromHold = holdGame({ board: rowGapBoard(), streak: 1 });
    const fromTray = holdGame({ board: rowGapBoard(), streak: 1 });
    const held = fromHold.tryPlaceHold(0, 8);
    expect(held).toEqual(fromTray.tryPlace(0, 0, 8));
    expect(held.ok && held.clears.rows).toEqual([0]);
    expect(fromHold.board).toEqual(fromTray.board);
    expect(fromHold.board[0]!.every((v) => v === 0)).toBe(true);
    expect(fromHold.streak).toBe(2);
    expect(fromHold.clearsThisGame).toBe(1);
    expect(fromHold.score).toBe(fromTray.score);
  });

  it('refuses a taken cell, an empty slot and a finished game, and changes nothing', () => {
    const taken = holdGame({ board: rowGapBoard() });
    expect(taken.tryPlaceHold(0, 0).ok).toBe(false);
    expect(taken.tryPlaceHold(9, 0).ok).toBe(false);
    expect(taken.hold).toEqual(dot);
    expect(taken.score).toBe(0);
    expect(taken.canUndo()).toBe(false);

    expect(holdGame({ hold: null }).tryPlaceHold(4, 4).ok).toBe(false);
    expect(holdGame({ gameOver: true }).tryPlaceHold(4, 4).ok).toBe(false);
  });

  it('deals a new tray when it was already used up', () => {
    const game = holdGame({ tray: [null, null, null] });
    expect(game.tryPlaceHold(4, 4)).toMatchObject({ ok: true, dealt: true });
    expect(game.tray.every((piece) => piece !== null)).toBe(true);
  });

  it('ends the game when nothing left in the tray fits', () => {
    const game = holdGame({ board: checkeredBoard(), tray: [square3, null, square3] });
    game.persist();
    expect(findContinueGame()).not.toBeNull();
    expect(game.tryPlaceHold(0, 0)).toMatchObject({ ok: true, gameOver: true });
    expect(game.gameOver).toBe(true);
    // A finished run cannot be continued.
    expect(findContinueGame()).toBeNull();
  });

  it('keeps the game going while only the Hold piece still fits', () => {
    const game = holdGame({ board: checkeredBoard(), tray: [dot, square3, square3] });
    expect(game.tryPlace(0, 0, 0)).toMatchObject({ ok: true, gameOver: false });
    expect(game.tryPlaceHold(0, 2)).toMatchObject({ ok: true, gameOver: true });
  });

  it('undo puts the piece back in Hold and reports what to take off the stats', () => {
    const game = holdGame({ board: rowGapBoard() });
    game.tryPlaceHold(0, 8);
    const undone = game.undo();
    expect(undone).toMatchObject({ ok: true, placement: { clearCount: 1, cellsCleared: 9 } });
    expect(game.hold).toEqual(dot);
    expect(game.board).toEqual(rowGapBoard());
    expect(game.score).toBe(0);
    expect(game.streak).toBe(0);
    expect(game.clearsThisGame).toBe(0);
  });

  it('undo reopens a game that a Hold placement ended', () => {
    const game = holdGame({ board: checkeredBoard(), tray: [square3, null, null] });
    game.tryPlaceHold(0, 0);
    expect(game.gameOver).toBe(true);
    expect(game.undo().ok).toBe(true);
    expect(game.gameOver).toBe(false);
    expect(findContinueGame()).not.toBeNull();
  });
});

describe('parking a piece', () => {
  beforeEach(() => localStorage.clear());

  it('swaps with the parked piece without scoring or dealing', () => {
    const game = holdGame({ tray: [square3, null, null] });
    expect(game.swapHold(0)).toEqual({ ok: true, dealt: false });
    expect(game.tray).toEqual([dot, null, null]);
    expect(game.hold).toEqual(square3);
    expect(game.score).toBe(0);
  });

  it('ends the game when parking deals a tray and nothing fits', () => {
    const full = createEmptyBoard().map((row) => row.map(() => 1));
    const game = holdGame({ board: full, tray: [square3, null, null], hold: null });
    expect(game.swapHold(0)).toEqual({ ok: true, dealt: true });
    expect(game.gameOver).toBe(true);
  });
});
