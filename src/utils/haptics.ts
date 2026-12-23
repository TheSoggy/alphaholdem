/**
 * Cross-platform Haptic Feedback helper.
 * Uses Capacitor native Haptics plugin on iOS/Android when running in a native shell,
 * and falls back cleanly to Web Vibration API (or no-op) in desktop/mobile browsers.
 */

type HapticKind = 'light' | 'medium' | 'heavy' | 'success' | 'warning';

interface CapacitorHapticsLike {
  impact?: (opts: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }) => Promise<void>;
  notification?: (opts: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void>;
}

export function triggerHaptic(kind: HapticKind = 'light'): void {
  try {
    const cap = (globalThis as unknown as {
      Capacitor?: { Plugins?: { Haptics?: CapacitorHapticsLike } };
    }).Capacitor;
    const plugin = cap?.Plugins?.Haptics;
    if (plugin) {
      if (kind === 'success' || kind === 'warning') {
        void plugin.notification?.({ type: kind === 'success' ? 'SUCCESS' : 'WARNING' });
      } else {
        const style = kind === 'heavy' ? 'HEAVY' : kind === 'medium' ? 'MEDIUM' : 'LIGHT';
        void plugin.impact?.({ style });
      }
      return;
    }

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ms = kind === 'heavy' ? 30 : kind === 'medium' ? 18 : kind === 'success' ? 22 : 10;
      navigator.vibrate(ms);
    }
  } catch {
    // ignore unsupported environments
  }
}
