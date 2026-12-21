// @vitest-environment node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUBMIT_TOKEN, clientIp, createApp } from './index.mjs';

function scoreBody(overrides = {}) {
  return {
    deviceId: 'player-0001',
    name: 'Ada',
    mode: 'classic',
    expert: false,
    score: 40,
    cleared: 2,
    periodKey: '',
    version: '1.12.21',
    ...overrides,
  };
}

async function withApp(opts, fn) {
  const app = createApp({
    persist: false,
    trustProxy: false,
    allRequestsPerHour: 10_000,
    ipPostsPerHour: 10_000,
    devicePostsPerHour: 10_000,
    token: 'test-token',
    ...opts,
  });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {{ port: number }} */ (server.address());
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn({ app, base });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

async function postScore(base, body, extra = {}) {
  const headers = { 'content-type': 'application/json', ...(extra.headers ?? {}) };
  if (extra.token !== null) headers['x-c9-token'] = extra.token ?? 'test-token';
  if (extra.xff) headers['x-forwarded-for'] = extra.xff;
  const res = await fetch(`${base}/v1/score`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

describe('leaderboard server', () => {
  it('keeps the public token installed clients already send', () => {
    expect(SUBMIT_TOKEN).toBe(process.env.C9_SUBMIT_TOKEN || 'c9hzy_4f8e2a91b0c6d3e7');
  });

  it('accepts a classic score and omits the port from health', async () => {
    await withApp({}, async ({ base }) => {
      const posted = await postScore(base, scoreBody());
      expect(posted.status).toBe(200);
      expect(posted.json.ok).toBe(true);
      const health = await fetch(`${base}/health`);
      const body = await health.json();
      expect(body.ok).toBe(true);
      expect(body.port).toBeUndefined();
    });
  });

  it('rejects a bad token, missing id, and the shared anonymous id', async () => {
    await withApp({}, async ({ base }) => {
      const badToken = await postScore(base, scoreBody(), { token: 'nope' });
      expect(badToken.status).toBe(401);
      const bearer = await postScore(base, scoreBody({ deviceId: 'player-0002' }), {
        token: null,
        headers: { authorization: 'Bearer test-token' },
      });
      expect(bearer.status).toBe(200);
      const missing = await postScore(base, scoreBody({ deviceId: '' }));
      expect(missing.status).toBe(400);
      const anon = await postScore(base, scoreBody({ deviceId: 'c9-anonymous' }));
      expect(anon.status).toBe(400);
      expect(anon.json.error).toBe('bad device');
    });
  });

  it('accepts only the period shapes the client sends', async () => {
    await withApp({ now: () => Date.parse('2026-08-28T12:00:00Z') }, async ({ base }) => {
      const daily = await postScore(base, scoreBody({ mode: 'daily', periodKey: '2026-08-28', deviceId: 'player-day001' }));
      expect(daily.status).toBe(200);
      const week = await postScore(base, scoreBody({ mode: 'weekly', periodKey: '2026-W35', deviceId: 'player-week01' }));
      expect(week.status).toBe(200);
      const all = await postScore(base, scoreBody({ mode: 'daily', periodKey: 'all', deviceId: 'player-day002' }));
      expect(all.status).toBe(400);
      const junk = await postScore(base, scoreBody({ mode: 'classic', periodKey: '../x', deviceId: 'player-0003' }));
      expect(junk.status).toBe(400);
      const badWeek = await postScore(base, scoreBody({ mode: 'weekly', periodKey: '2026-W54', deviceId: 'player-week02' }));
      expect(badWeek.status).toBe(400);
      const board = await fetch(`${base}/v1/board?mode=daily&expert=0&period=nope`);
      expect(board.status).toBe(400);
      const classic = await fetch(`${base}/v1/board?mode=classic&expert=0&period=`);
      expect(classic.status).toBe(200);
    });
  });

  it('refuses scores for days and weeks that are not current', async () => {
    const boards = { 'daily-2026-08-27': [], 'daily-2026-08-28': [] };
    await withApp({ keepPeriods: 2, db: { boards }, now: () => Date.parse('2026-08-28T12:00:00Z') }, async ({ app, base }) => {
      const future = await postScore(base, scoreBody({ mode: 'daily', periodKey: '2099-12-31', deviceId: 'player-fut001' }));
      expect(future.status).toBe(400);
      expect(future.json.error).toBe('period closed');
      const old = await postScore(base, scoreBody({ mode: 'daily', periodKey: '2026-08-01', deviceId: 'player-old001' }));
      expect(old.status).toBe(400);
      const farWeek = await postScore(base, scoreBody({ mode: 'weekly', periodKey: '2099-W01', deviceId: 'player-fut002' }));
      expect(farWeek.status).toBe(400);
      // A run that ended just after midnight still posts to yesterday.
      const yesterday = await postScore(base, scoreBody({ mode: 'daily', periodKey: '2026-08-27', deviceId: 'player-yday01' }));
      expect(yesterday.status).toBe(200);
      // The real boards were not pushed out.
      expect(Object.keys(app.getDb().boards).sort()).toEqual(['daily-2026-08-27', 'daily-2026-08-28']);
    });
  });

  it('caps the body size', async () => {
    await withApp({}, async ({ base }) => {
      const res = await postScore(base, 'x'.repeat(5000));
      expect(res.status).toBe(413);
    });
  });

  it('rate limits posts per IP and ignores X-Forwarded-For unless trusted', async () => {
    await withApp({ ipPostsPerHour: 2, trustProxy: false }, async ({ base }) => {
      const first = await postScore(base, scoreBody({ deviceId: 'player-ip0001' }), { xff: '203.0.113.8' });
      const second = await postScore(base, scoreBody({ deviceId: 'player-ip0002' }), { xff: '203.0.113.9' });
      const third = await postScore(base, scoreBody({ deviceId: 'player-ip0003' }), { xff: '198.51.100.2' });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(429);
    });

    await withApp({ ipPostsPerHour: 2, trustProxy: true }, async ({ base }) => {
      const a = await postScore(base, scoreBody({ deviceId: 'player-xff001' }), { xff: 'spoofed, 203.0.113.5' });
      const b = await postScore(base, scoreBody({ deviceId: 'player-xff002' }), { xff: 'other, 203.0.113.5' });
      const c = await postScore(base, scoreBody({ deviceId: 'player-xff003' }), { xff: '203.0.113.5' });
      const d = await postScore(base, scoreBody({ deviceId: 'player-xff004' }), { xff: 'spoofed, 203.0.113.9' });
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(c.status).toBe(429);
      expect(d.status).toBe(200);
    });
  });

  it('prunes old daily and weekly boards down to the newest periods', async () => {
    const row = {
      deviceId: 'seed-device-1',
      name: 'Ada',
      score: 10,
      cleared: 1,
      version: '1.12.21',
      at: '2024-01-01T00:00:00.000Z',
    };
    const boards = {
      'daily-2024-01-01': [{ ...row }],
      'expert-daily-2024-01-01': [{ ...row }],
      'daily-2024-01-02': [{ ...row }],
      'daily-2024-01-03': [{ ...row }],
      'daily-not-a-date': [{ ...row }],
      'weekly-2024-W01': [{ ...row }],
      'weekly-2024-W02': [{ ...row }],
      'weekly-2024-W03': [{ ...row }],
      classic: [{ ...row, score: 99 }],
    };
    await withApp({ keepPeriods: 2, db: { boards }, now: () => Date.parse('2024-01-03T12:00:00Z') }, async ({ app, base }) => {
      const posted = await postScore(
        base,
        scoreBody({ mode: 'daily', periodKey: '2024-01-03', deviceId: 'player-new001', score: 50 }),
      );
      expect(posted.status).toBe(200);
      expect(Object.keys(app.getDb().boards).sort()).toEqual([
        'classic',
        'daily-2024-01-02',
        'daily-2024-01-03',
        'weekly-2024-W02',
        'weekly-2024-W03',
      ]);
    });
  });
});

describe('client address for rate limits', () => {
  const from = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} });

  it('reads the proxy header only from a proxy on this network', () => {
    expect(clientIp(from('::ffff:192.168.1.20', 'spoofed, 203.0.113.5'), true)).toBe('203.0.113.5');
    expect(clientIp(from('127.0.0.1', '203.0.113.5'), true)).toBe('203.0.113.5');
    expect(clientIp(from('fe80::1%12', '203.0.113.5'), true)).toBe('203.0.113.5');
  });

  it('ignores the header on a request straight from the internet', () => {
    expect(clientIp(from('198.51.100.7', '203.0.113.5'), true)).toBe('198.51.100.7');
    expect(clientIp(from('::ffff:198.51.100.7', '203.0.113.5'), true)).toBe('198.51.100.7');
    expect(clientIp(from('2001:db8::7', '203.0.113.5'), true)).toBe('2001:db8::7');
    expect(clientIp(from(undefined, '203.0.113.5'), true)).toBe('unknown');
  });

  it('ignores the header everywhere when no proxy is trusted', () => {
    expect(clientIp(from('192.168.1.20', '203.0.113.5'), false)).toBe('192.168.1.20');
  });
});

describe('changing the leaderboard name', () => {
  it('shows the new name without needing a better score', async () => {
    await withApp({}, async ({ base }) => {
      await postScore(base, scoreBody({ score: 500 }));
      const renamed = await postScore(base, scoreBody({ name: 'Grace', score: 500 }));
      expect(renamed.json).toMatchObject({ ok: true, improved: false, best: 500 });
      const board = await (await fetch(`${base}/v1/board?mode=classic&expert=0&period=`)).json();
      expect(board.rows).toEqual([{ rank: 1, name: 'Grace', score: 500, you: false }]);
    });
  });
});

describe('score file', () => {
  let dir;
  let dataFile;
  let backupFile;
  const row = (deviceId, score) => ({ deviceId, name: 'Ada', score, cleared: 1, version: '1', at: '2026-01-01T00:00:00.000Z' });
  const onDisk = (file = dataFile) => JSON.parse(fs.readFileSync(file, 'utf8')).boards.classic?.map((r) => r.score);
  const write = (file, scores) =>
    fs.writeFileSync(file, JSON.stringify({ boards: { classic: scores.map((n) => row(`player-${n}`, n)) } }));

  function load() {
    const app = createApp({ token: 'test-token', persist: true, dataFile });
    app.loadDb();
    return app;
  }

  it('writes a failed save when the player retries', async () => {
    const app = load();
    await withApp({ persist: true, dataFile, db: app.getDb() }, async ({ base }) => {
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      });
      expect((await postScore(base, scoreBody({ score: 500 }))).status).toBe(500);
      rename.mockRestore();
      expect(fs.existsSync(dataFile)).toBe(false);
      expect((await postScore(base, scoreBody({ score: 500 }))).status).toBe(200);
      expect(onDisk()).toEqual([500]);
    });
  });

  async function restartAndPost(score) {
    const app = load();
    await withApp({ persist: true, dataFile, db: app.getDb() }, async ({ base }) => {
      expect((await postScore(base, scoreBody({ deviceId: `player-${score}`, score }))).status).toBe(200);
    });
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c9-board-'));
    dataFile = path.join(dir, 'scores.json');
    backupFile = path.join(dir, 'scores.backup.json');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('starts empty when there has never been a file', async () => {
    await restartAndPost(100);
    expect(onDisk()).toEqual([100]);
  });

  it('keeps the previous save as a backup', async () => {
    write(dataFile, [300]);
    await restartAndPost(200);
    expect(onDisk()).toEqual([300, 200]);
    expect(onDisk(backupFile)).toEqual([300]);
  });

  it.each([
    ['cut short', (good) => good.slice(0, 40)],
    ['empty', () => ''],
    ['missing its boards', () => '{}'],
    ['holding a list', () => '{"boards":[]}'],
  ])('uses the backup when the file is %s, and keeps the damaged file', async (_what, damage) => {
    write(dataFile, [300, 250]);
    fs.copyFileSync(dataFile, backupFile);
    const broken = damage(fs.readFileSync(dataFile, 'utf8'));
    fs.writeFileSync(dataFile, broken);
    await restartAndPost(200);
    expect(onDisk()).toEqual([300, 250, 200]);
    const aside = fs.readdirSync(dir).filter((name) => name.includes('.damaged-'));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, aside[0]), 'utf8')).toBe(broken);
  });

  it('refuses to start, and touches nothing, when the file is damaged and there is no good backup', () => {
    fs.writeFileSync(dataFile, '{"boards":{"classic":[{"dev');
    expect(load).toThrow(/damaged/);
    fs.writeFileSync(backupFile, 'also broken');
    expect(load).toThrow(/damaged/);
    expect(fs.readFileSync(dataFile, 'utf8')).toBe('{"boards":{"classic":[{"dev');
    expect(fs.readdirSync(dir).sort()).toEqual(['scores.backup.json', 'scores.json']);
  });

  it('does not fall back to older scores when the file is only unreadable for now', () => {
    write(dataFile, [300, 250]);
    write(backupFile, [300]);
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => {
      if (file === dataFile) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return real(file, ...rest);
    });
    expect(load).toThrow('busy');
    vi.restoreAllMocks();
    expect(onDisk()).toEqual([300, 250]);
  });

  it('uses the backup when a crash landed between the two renames', async () => {
    write(backupFile, [300]);
    await restartAndPost(200);
    expect(onDisk()).toEqual([300, 200]);
  });
});
