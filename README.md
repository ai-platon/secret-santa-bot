**English** | [Русский](README.ru.md)

# 🎅 Secret Santa Bot

A Telegram bot that runs a Secret Santa for a group of friends. The organizer plays too, so the bot never shows them anyone else's match or wishes.

Plain Node.js, no dependencies. The bot talks to players in Russian.

## Features

- **Two passwords.** A shared one lets participants in, a separate one opens the admin panel. Five wrong attempts lock the user out for 10 minutes.
- **No headcount needed.** Whoever signs up before the draw is in. The minimum is 4 players: with 3, everyone could work out all the pairs from their own.
- **Quick sign-up.** The name is filled in from the Telegram profile and can be changed. If two players are called Dmitry or Dima, the second is asked to add the first letter of their surname. A gift wish is required, and a wishlist link can be added or sent instead.
- **WishDeck shortcut.** Players without a wishlist get a button to make one on [WishDeck](https://www.wishdeck.com). If someone sends a WishDeck link, their Santa gets a tip about reserving gifts in secret. Links to any other site work too.
- **Gift budget.** Set `BUDGET` in the settings (for example, `70–80 PLN`) and players see it when they sign up and in their result.
- **Fair draw.** Nobody gets themselves, and every valid arrangement is equally likely.
- **No spoilers.** Each result arrives as a private message with the name hidden under a spoiler. The organizer only sees who is playing and who got their message.
- **Survives failures.** Pairs are saved before messages go out, so a crash or a blocked chat never changes them. Undelivered messages can be resent.

## Quick start

You need Node.js 22.9 or newer.

1. Send `/newbot` to [@BotFather](https://t.me/BotFather) and copy the token.
2. Create your settings file and fill in the token and two different passwords:

   ```bash
   cp config.example.env config.env
   ```

3. Start the bot:

   ```bash
   npm start
   ```

4. Open the link it prints, press **Start** and enter the admin password.
5. Share the link and the participant password with your friends.

When at least four people have signed up, the admin panel shows the **🎲 Рассортировать** (draw) button.

### Commands

| Command | Who | What it does |
| --- | --- | --- |
| `/start` | everyone | Shows your card, or your match after the draw |
| `/admin` | organizer | Opens the admin panel |
| `/stats` | organizer | Shows how many people signed up, who they are and whether their messages arrived |
| `/admin <password>` | participant | Makes a participant the organizer |

## Try it alone

```bash
npm run demo
```

This starts the same bot with three made-up players. Nothing is saved, and the real game is left alone. Once you've entered the admin password, `/admin` also lets you switch roles: play as any test player, add a new one, or start over. You can't switch to a real person. Don't run it while another copy of the bot is using the same token.

## Hosting

The bot uses long polling, so it needs no domain or open ports, just an always-on process and a small persistent disk. For example, on [Railway](https://railway.com):

1. Create a service and attach a volume mounted at `/data`.
2. Set the variables `BOT_TOKEN`, `GAME_PASSWORD`, `ADMIN_PASSWORD` and `DATA_DIR=/data`, plus `BUDGET` if you want one.
3. Deploy this repository. The start command is `npm start`.

To copy the token and passwords from `config.env` to Railway without printing them, fill in the `DEPLOY_*` IDs and run `npm run send-settings`. You need to be signed in to the Railway CLI. Redeploy afterwards.

Setting `TEST_PLAYERS=1` adds three test players to a live game, so you can try the draw. Remove the variable and restart to delete them along with the test draw.

## Privacy

The game is stored in one file, `game.dat`, encrypted with AES-256-GCM. The key is derived from the bot token, so changing the token mid-game makes the file unreadable.

This stops the organizer from seeing pairs by accident. It doesn't stop someone who has both the token and the file and is determined to decrypt it. If you need that guarantee, let someone who isn't playing host the bot.

To start a new game, stop the bot, delete `game.dat` and start it again.

## Tests

```bash
npm test
```

The tests cover the game rules, 300 randomized games, groups of up to 250 people, network failures and a crash in the middle of sending results. They use a fake Telegram server, so no token is needed.

## Project structure

| File | Purpose |
| --- | --- |
| `santa.js` | Game logic, with no network or file access |
| `bot.js` | Telegram API, settings, startup |
| `store.js` | Encrypted storage |
| `links.js` | Wishlist link parsing |
| `demo.js` | Test players and role switching for `npm run demo` |
| `send-settings.js` | Copies settings to Railway |

---

Made by [ai-platon](https://github.com/ai-platon)
