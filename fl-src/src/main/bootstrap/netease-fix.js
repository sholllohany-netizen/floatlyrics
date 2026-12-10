import { Notification } from 'electron';

import { humanizeFailedSteps } from '../services/netease-fixer.js';

// The NetEase sync repair: detection, prompt, download/install, and the two
// follow-up notifications. Extracted from start() as the first slice of a
// 427-line function - this block is self-contained apart from the primitives
// below, and it was the largest single chunk in there.
//
// `state.running` is shared with the tray (setTrayState.fixing) so the menu item
// can grey out while a repair is in flight. It lives on an object rather than a
// closure variable precisely so both sides can hold the same reference.
export function createNeteaseFix({ fixer, nudge, say, msgBox, notify, syncTray, state }) {
  // Retain the active notification against GC while awaiting the user's click.
  let activeNudgeNotification = null;

  function showNudgePrompt() {
    if (!Notification.isSupported() || state.running) return;
    const n = new Notification({
      title: say('网易云歌词需要一次修复'),
      body: say('网易云不向系统报告播放进度，歌词只能估算。点击立即自动修复（约几秒）。'),
    });
    activeNudgeNotification = n;
    n.on('click', () => {
      activeNudgeNotification = null;
      // The pipeline owns its single-flight guard and reports its own state.
      void fixNeteaseSync();
    });
    n.on('close', () => {
      if (activeNudgeNotification === n) activeNudgeNotification = null;
    });
    n.show();
  }

  function showNudgeVerified() {
    if (!Notification.isSupported()) return;
    notify({
      title: '网易云歌词同步已生效',
      body: '检测到网易云现在会报告播放进度，歌词将精确跟随。',
    });
  }

  // The fix was applied but the timeline never came back within the deadline:
  // say so once, with the two things that actually fix it, rather than leaving
  // the user waiting for a 已生效 notification that will never arrive.
  function showNudgeStale() {
    if (!Notification.isSupported()) return;
    notify({
      title: '网易云歌词修复似乎还没生效',
      body: '如果网易云还开着，先完全退出再打开；若仍无效，打开网易云插件里的 InfLink 设置，确认「SMTC」已开启。',
    });
  }

  async function fixNeteaseSync() {
    // Single-flight: the tray item, the settings panel button and the nudge
    // notification all call this, and a second run would race the same temp
    // files and the same UAC prompt. The tray item greys out via syncTray().
    if (state.running) return false;
    state.running = true;
    syncTray();
    try {
      const d = await fixer.detect();
      if (!d.found) {
        await msgBox({ type: 'info', message: '没有在这台电脑上找到网易云音乐。' });
        return;
      }
      if (d.storeVersion) {
        await msgBox({ type: 'warning', message: '你安装的是微软商店版网易云，无法自动修复。请从 music.163.com 下载桌面版。' });
        return;
      }
      if (!d.needsFix) {
        await msgBox({ type: 'info', message: `网易云的歌词同步修复已就位。\n安装目录：${d.installDir}` });
        return;
      }
      // A running client keeps the old DLL loaded and may lock its install dir;
      // quitting it first is what makes the copy reliable, and it is why the
      // success message can simply say "reopen and you are done".
      const running = await fixer.isCloudMusicRunning();
      const confirm = await msgBox({
        type: 'question',
        title: '网易云歌词需要一次修复',
        message:
          (running
            ? say('检测到网易云音乐正在运行，点「立即修复」会先自动退出它。\n\n')
            : '') +
          say('检测到网易云音乐不会向系统报告播放进度，歌词只能靠估算，拖动进度条或暂停后会错位。\n\n') +
          say('点击「立即修复」将自动完成（约几秒）：\n') +
          say('1. 下载两个小工具（BetterNCM 1.3.4 和 InfLink-rs 3.2.11，GitHub 直连失败会自动改用镜像）\n') +
          say('2. 写入：\n') +
          `    ${d.installDir}\\msimg32.dll\n` +
          '    C:\\betterncm\\plugins\\InfLink-rs.plugin\n' +
          say('3. 重启网易云音乐\n\n') +
          say('过程中可能弹出一次 Windows 管理员授权（写入安装目录需要），请点「是」。'),
        buttons: ['暂不', '立即修复'],
        defaultId: 1,
        cancelId: 0,
        checkboxLabel: '不再提示',
        checkboxChecked: false,
      });
      if (confirm.response !== 1) {
        if (confirm.checkboxChecked) await nudge.dismiss();
        return;
      }
      if (running) {
        const gone = await fixer.stopCloudMusic();
        if (!gone) {
          await msgBox({
            type: 'warning',
            message: '没能自动退出网易云音乐。请手动完全退出它（包括右下角托盘图标），再从托盘菜单重试。',
          });
          return;
        }
      }
      if (Notification.isSupported()) {
        notify({ title: '正在下载修复组件…', body: 'BetterNCM + InfLink-rs，约 3MB' });
      }
      const fix = await fixer.fix({ detected: d });
      if (fix.ok) await nudge.markFixPending();
      if (fix.ok) {
        await msgBox({
          type: 'info',
          title: '修复完成，还差两步',
          message:
            say('已自动安装 BetterNCM + InfLink-rs。\n\n') +
            say('请现在：\n') +
            (running
              ? say('1. 重新打开网易云音乐（刚才已自动退出）\n')
              : say('1. 完全退出网易云音乐（包括右下角托盘图标），再重新打开\n')) +
            say('2. 如果歌词仍不滚动：点网易云右上角插件图标 → InfLink 设置 → 打开「SMTC」\n\n') +
            say('完成后 FloatLyrics 会自动检测并通知你同步已生效。') +
            (d.versionSupported === false ? say(`\n\n注意：你的网易云版本 ${d.version} 未在插件官方测试范围内（3.1.20-3.1.27），如无效请反馈。`) : ''),
        });
      } else {
        // The raw step details are English fetch/fs errors; map them to what
        // the user can actually do about each one.
        const detail = humanizeFailedSteps(fix.steps);
        await msgBox({
          type: 'warning',
          title: '修复未完成',
          message: say(`以下步骤未成功：\n${detail || '部分步骤未成功。'}\n\n你可以从托盘菜单「修复网易云歌词同步」重试。`),
        });
      }
    } catch (e) {
      try {
        await msgBox({ type: 'error', message: `修复失败：${(e && e.message) || e}` });
      } catch {
        // No dialog available: the failure is already in the console below.
      }
      console.error('[FloatLyrics] netease fix failed:', e);
    } finally {
      state.running = false;
      syncTray();
    }
  }

  return { fixNeteaseSync, showNudgePrompt, showNudgeVerified, showNudgeStale };
}
