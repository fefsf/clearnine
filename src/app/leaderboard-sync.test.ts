import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchBoard, markPosted, syncLocalBests } from './leaderboard';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a server that never answers', () => {
  it('gives up, whether the reply or its body hangs', async () => {
    vi.useFakeTimers();
    try {
      const hang = (signal: AbortSignal) =>
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      for (const reply of [
        (signal: AbortSignal) => hang(signal),
        async (signal: AbortSignal) => ({ ok: true, json: () => hang(signal) }),
      ]) {
        vi.stubGlobal('fetch', (_url: string, init: RequestInit) => reply(init.signal!));
        const result = fetchBoard('classic', '2026-08-28', '2026-W35').then(
          () => 'loaded',
          () => 'gave up',
        );
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await Promise.race([result, Promise.resolve('still waiting')])).toBe('gave up');
      }
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('scores already posted', () => {
  const bests = [
    { mode: 'classic' as const, expert: false, periodKey: '', score: 9000 },
    { mode: 'blitz' as const, expert: true, periodKey: '', score: 900 },
  ];

  function countPosts(): { count: number } {
    const seen = { count: 0 };
    vi.stubGlobal('fetch', async () => {
      seen.count += 1;
      return { ok: true, json: async () => ({ ok: true, improved: false }) };
    });
    return seen;
  }

  it('settles after months of Daily boards instead of posting on every visit', async () => {
    markPosted('Ada', 'classic', false, '', 9000);
    markPosted('Ada', 'blitz', true, '', 900);
    for (let day = 0; day < 85; day++) {
      const date = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10);
      markPosted('Ada', 'daily', false, date, 500);
    }
    const seen = countPosts();
    for (let visit = 0; visit < 5; visit++) await syncLocalBests('Ada', bests);
    expect(seen.count).toBeLessThanOrEqual(bests.length);
  });

  it('posts again under each new name, including a return to an old one', async () => {
    const seen = countPosts();
    for (const name of ['Ada', 'Grace', 'Ada']) await syncLocalBests(name, bests);
    expect(seen.count).toBe(6);
    await syncLocalBests('Ada', bests);
    expect(seen.count).toBe(6);
  });
});
