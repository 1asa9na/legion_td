import { createGameServer } from "./game.js";
import { closeStaleSessions } from "./sessionLog.js";
import { registerMenuButton, rememberBotUsername } from "./telegram.js";

const port = Number(process.env.PORT ?? 2567);
closeStaleSessions();
const { gameServer } = createGameServer();

if (!process.env.BOT_TOKEN) {
  console.log("match auth closed: BOT_TOKEN is empty");
}

await rememberBotUsername();
await gameServer.listen(port);
console.log(`server listening on ${port}`);

await registerMenuButton();
