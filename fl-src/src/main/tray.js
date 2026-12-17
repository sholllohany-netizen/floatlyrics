import { Menu, Tray, nativeImage } from 'electron';
import { assetPath } from './util/paths.js';
// Every label goes through t(). The tray is rebuilt on every state change, so
// it picks up a language switch without any explicit refresh.
import { t } from '../renderer/shared/i18n.js';

let tray = null;
let handlers = {};
let state = { locked: true, visible: true, demo: false, hasMedia: false, fixing: false, storeEdition: false };

export function createTray(h) {
  handlers = h;
  const image = nativeImage.createFromPath(assetPath('tray.png'));
  // A tray constructed from an empty image throws on Windows, so fall back to
  // the executable's own icon rather than losing the only way to quit.
  tray = new Tray(image.isEmpty() ? process.execPath : image);
  tray.setToolTip('FloatLyrics');
  tray.on('click', () => handlers.toggleVisible && handlers.toggleVisible());
  rebuild();
  return tray;
}

export function setTrayState(patch) {
  const next = { ...patch };
  if (typeof next.now === 'string' && next.now.length > 120) {
    next.now = `${next.now.slice(0, 119)}…`;
  }
  state = { ...state, ...next };
  rebuild();
}

function rebuild() {
  if (!tray || tray.isDestroyed()) return;
  // The tray is where a user looks when the overlay is hidden. A disabled first
  // row saying what is playing answers "is it still following me?" without
  // opening anything.
  if (state.now) tray.setToolTip(state.now);
  else tray.setToolTip('FloatLyrics');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(state.now ? [{ label: state.now.replace(/&/g, '&&'), enabled: false }, { type: 'separator' }] : []),
      {
        label: t('锁定悬浮窗（点击穿透）'),
        type: 'checkbox',
        checked: !!state.locked,
        click: () => handlers.toggleLock && handlers.toggleLock(),
      },
      {
        label: t('显示悬浮窗'),
        type: 'checkbox',
        checked: !!state.visible,
        click: () => handlers.toggleVisible && handlers.toggleVisible(),
      },
      {
        label: t('演示模式（假歌词调样式）'),
        type: 'checkbox',
        checked: !!state.demo,
        click: () => handlers.toggleDemo && handlers.toggleDemo(),
      },
      { type: 'separator' },
      // Disabled rather than hidden when nothing is playing: a menu whose items
      // come and go is harder to use than one that shows why it is inert.
      { label: t('上一首'), enabled: !!state.hasMedia, click: () => handlers.mediaPrev && handlers.mediaPrev() },
      { label: t('播放 / 暂停'), enabled: !!state.hasMedia, click: () => handlers.mediaToggle && handlers.mediaToggle() },
      { label: t('下一首'), enabled: !!state.hasMedia, click: () => handlers.mediaNext && handlers.mediaNext() },
      { type: 'separator' },
      { label: t('设置…'), click: () => handlers.openSettings && handlers.openSettings() },
      { type: 'separator' },
      { label: t('重新居中'), click: () => handlers.recenter && handlers.recenter() },
      ...(state.storeEdition
        ? []
        : [
            { type: 'separator' },
            // Disabled while a fix is running: a second click would race it, and the
            // label says why the item is inert.
            {
              label: state.fixing ? t('正在修复网易云同步…') : t('修复网易云歌词同步'),
              enabled: !state.fixing,
              click: () => handlers.fixNetease && handlers.fixNetease(),
            },
          ]),
      { type: 'separator' },
      { label: t('退出 FloatLyrics'), click: () => handlers.quit && handlers.quit() },
    ]),
  );
}

export function destroyTray() {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}
