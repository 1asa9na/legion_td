import { Bot } from "grammy";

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
    const me = await bot.api.getMe();
    if (!me.username) {
      console.log("menu button skipped: bot has no username");
      return;
    }
    const url = `https://t.me/${me.username}?startapp&mode=fullscreen`;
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
