import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { Capacitor } from '@capacitor/core';

let enabled = true;

export function setHapticsEnabled(on: boolean): void {
  enabled = on;
}

/** Android's own feedback, or a plain vibration where that is missing. */
async function buzz(native: () => Promise<void>, pattern: number | number[]): Promise<void> {
  if (!enabled) return;
  try {
    if (Capacitor.isNativePlatform()) {
      await native();
      return;
    }
  } catch {
    /* fall through */
  }
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* ignore */
  }
}

function impact(style: ImpactStyle): Promise<void> {
  const ms = style === ImpactStyle.Heavy ? 24 : style === ImpactStyle.Medium ? 14 : 8;
  return buzz(() => Haptics.impact({ style }), ms);
}

export function hapticTap(): void {
  void impact(ImpactStyle.Light);
}

export function hapticPlace(): void {
  void impact(ImpactStyle.Light);
}

export function hapticClear(combo = 1): void {
  void impact(combo >= 3 ? ImpactStyle.Heavy : ImpactStyle.Medium);
}

export function hapticBad(): void {
  void buzz(() => Haptics.notification({ type: NotificationType.Warning }), [12, 40, 12]);
}

export function hapticUndo(): void {
  void impact(ImpactStyle.Medium);
}

export function hapticCheer(): void {
  void impact(ImpactStyle.Heavy);
}
