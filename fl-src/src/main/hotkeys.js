import { globalShortcut } from 'electron';

let registered = [];

// Re-registered wholesale whenever settings change, so a rebound key can never
// leave a stale accelerator behind. Handlers that are not wired up yet (the
// offset nudges arrive with the interpolated clock) are simply skipped.
export function applyHotkeys(settings, handlers) {
  unregisterHotkeys();
  const h = (settings && settings.hotkeys) || {};
  const pairs = [
    [h.toggleLock, handlers.toggleLock],
    [h.toggleVisible, handlers.toggleVisible],
    [h.toggleDemo, handlers.toggleDemo],
    [h.openSettings, handlers.openSettings],
    [h.offsetPlus, handlers.offsetPlus],
    [h.offsetMinus, handlers.offsetMinus],
  ];
  const failed = [];
  const seen = new Set();
  for (const [accelerator, fn] of pairs) {
    if (!accelerator || typeof fn !== 'function') continue;
    const norm = String(accelerator).trim().toLowerCase().replace(/\s+/g, '');
    if (seen.has(norm)) {
      failed.push(accelerator);
      continue;
    }
    seen.add(norm);
    try {
      if (globalShortcut.register(accelerator, fn)) registered.push(accelerator);
      else failed.push(accelerator);
    } catch {
      failed.push(accelerator);
    }
  }
  return failed;
}

export function unregisterHotkeys() {
  for (const accelerator of registered) globalShortcut.unregister(accelerator);
  registered = [];
}
