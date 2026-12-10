import { BrowserWindow, nativeImage, nativeTheme, screen } from 'electron';
import CH from '../renderer/shared/ipc-channels.cjs';
import { settingsUrl, srcPath, assetPath } from './util/paths.js';
import { t } from '../renderer/shared/i18n.js';

let win = null;

// The taskbar button for a *running* window is not reliably the exe's embedded
// icon. Windows serves it out of its own shell icon cache, which is keyed on the
// executable path and is not invalidated by replacing that file - so a correctly
// rebuilt exe went on displaying the previous blank square until the cache was
// dropped by hand.
//
// Setting the icon on the window itself sidesteps the cache entirely: Chromium
// hands this image straight to the window, so what is on disk is what is drawn.
// Failures are non-fatal by design: a missing asset must not stop the settings
// panel from opening, and the exe's own RT_ICON resources remain the fallback.
function windowIcon() {
  try {
    const img = nativeImage.createFromPath(assetPath('icon-256.png'));
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

export function getSettingsWindow() {
  return win && !win.isDestroyed() ? win : null;
}

// A singleton on purpose: two panels editing the same config file would fight
// over it, and the tray item plus Ctrl+Alt+S can both fire while one is open.
// `tab` optionally deep-links a section (used by first-run onboarding and the
// tray's "歌词源" entry); it is a fragment on the settings URL.
export function openSettingsWindow(tab) {
  const existing = getSettingsWindow();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    if (tab) existing.webContents.send(CH.SETTINGS_NAVIGATE, tab);
    return existing;
  }

  nativeTheme.themeSource = 'dark';
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = cursorDisplay.workArea;
  const width = Math.min(1140, Math.max(760, area.width - 48));
  const height = Math.min(780, Math.max(600, area.height - 48));
  const x = area.x + Math.max(0, Math.round((area.width - width) / 2));
  const y = area.y + Math.max(0, Math.round((area.height - height) / 2));

  win = new BrowserWindow({
    x,
    y,
    width,
    height,
    minWidth: Math.min(760, area.width),
    minHeight: Math.min(600, area.height),
    title: t('FloatLyrics 设置'),
    icon: windowIcon(),
    backgroundColor: '#0b0c10',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0b0c10',
      symbolColor: '#a6a9b6',
      height: 44,
    },
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: srcPath('preload', 'settings.preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Sandboxed: the preload inlines the channel names instead of requiring
      // the shared file (a sandboxed preload cannot resolve a relative path),
      // so this window cannot reach Node even if its renderer is compromised.
      sandbox: true,
      spellcheck: false,
    },
  });

  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!String(url || '').startsWith('app://local/')) e.preventDefault();
  });

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(tab ? `${settingsUrl}#${tab}` : settingsUrl);
  return win;
}

export function sendToSettings(channel, payload) {
  const w = getSettingsWindow();
  if (w) w.webContents.send(channel, payload);
}

export function broadcastSettings(settings) {
  sendToSettings(CH.SETTINGS_APPLY, settings);
}
