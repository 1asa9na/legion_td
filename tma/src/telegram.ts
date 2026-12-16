import { init, initData, miniApp, swipeBehavior, viewport } from "@telegram-apps/sdk";

export interface ShellStatus {
  insideTelegram: boolean;
  userLabel: string | null;
  initData: string | null;
}

export async function bootTelegram(): Promise<ShellStatus> {
  try {
    init();
  } catch {
    return { insideTelegram: false, userLabel: null, initData: null };
  }

  // init() only opens the bridge. The signed payload stays empty until restore().
  try {
    initData.restore();
  } catch {
    return { insideTelegram: true, userLabel: null, initData: null };
  }

  if (miniApp.mountSync.isAvailable()) {
    miniApp.mountSync();
  }
  if (miniApp.ready.isAvailable()) {
    miniApp.ready();
  }
  // Pan on the field must not collapse the Mini App (Bot API 7.7+).
  if (swipeBehavior.mount.isAvailable()) {
    swipeBehavior.mount();
    if (swipeBehavior.disableVertical.isAvailable()) {
      swipeBehavior.disableVertical();
    }
  }
  if (viewport.mount.isAvailable()) {
    try {
      await viewport.mount();
      // expand = fullsize height; requestFullscreen = true fullscreen (Mini Apps v8+).
      if (viewport.expand.isAvailable()) {
        viewport.expand();
      }
      if (viewport.requestFullscreen.isAvailable()) {
        await viewport.requestFullscreen();
      }
    } catch {
      // Viewport metrics and fullscreen are optional for the shell.
    }
  }

  const user = initData.user();
  const userLabel = user?.username ? `@${user.username}` : (user?.first_name ?? null);
  return { insideTelegram: true, userLabel, initData: initData.raw() ?? null };
}
