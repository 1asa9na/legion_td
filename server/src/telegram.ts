import { Bot } from "grammy";

let cachedUsername: string | undefined;

/** Bot username learned from getMe, if the server already asked Telegram. */
export function botUsername(): string | undefined {
  return cachedUsername;
}

/** Ask Telegram for the bot username and keep it for lobby invite links. */
export async function rememberBotUsername(): Promise<void> {
  if (cachedUsername) return;
  const token = process.env.BOT_TOKEN;
  if (!token) return;
  try {
    const me = await new Bot(token).api.getMe();
    if (me.username) cachedUsername = me.username;
  } catch (error) {
    console.error("bot username failed", error);
  }
}

/**
 * Menu Button with a raw https URL opens as a sheet.
 * A Main Mini App deep link with mode=fullscreen opens like Launch app.
 * Requires Main Mini App set in BotFather; the link itself has no deploy host.
 */
export async function registerMenuButton(): Promise<void> {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    console.log("menu button skipped: BOT_TOKEN is empty");
    return;
  }

  try {
    const bot = new Bot(token);
    const username = cachedUsername ?? (await bot.api.getMe()).username;
    if (!username) {
      console.log("menu button skipped: bot has no username");
      return;
    }
    cachedUsername = username;
    const url = `https://t.me/${username}?startapp&mode=fullscreen`;
    await bot.api.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Играть",
        web_app: { url },
      },
    });
    console.log(`menu button set: ${url}`);
  } catch (error) {
    console.error("menu button failed", error);
  }
}
