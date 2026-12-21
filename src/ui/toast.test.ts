// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { showToast } from './screens';

const messages = () => [...document.querySelectorAll('.toast-stack > .toast')].map((el) => el.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
});

afterEach(() => vi.useRealTimers());

it('keeps several messages in one stack', () => {
  showToast('Trophy: A');
  showToast('Theme unlocked: B');
  expect(document.querySelectorAll('.toast-stack')).toHaveLength(1);
  expect(messages()).toEqual(['Trophy: A', 'Theme unlocked: B']);
});

it('replaces a repeated message instead of adding a copy', () => {
  showToast('No room there');
  showToast('Saved');
  showToast('No room there');
  expect(messages()).toEqual(['Saved', 'No room there']);
});

it('removes each message after a while', async () => {
  showToast('Saved');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(messages()).toEqual([]);
});
