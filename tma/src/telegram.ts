import { init, initData, miniApp, swipeBehavior } from "@telegram-apps/sdk";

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

  const user = initData.user();
  const userLabel = user?.username ? `@${user.username}` : (user?.first_name ?? null);
  return { insideTelegram: true, userLabel, initData: initData.raw() ?? null };
}
