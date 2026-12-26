// Запуск: npm start. Настройки лежат в config.env, данные игры зашифрованы в game.dat.
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRoles, demoPlayers, demoState } from './demo.js';
import { createSanta, emptyState } from './santa.js';
import { createStore } from './store.js';

// На сервере DATA_DIR указывает на постоянный диск, дома файл лежит рядом с ботом.
const DATA_FILE = process.env.DATA_DIR ? join(process.env.DATA_DIR, 'game.dat') : fileURLToPath(new URL('./game.dat', import.meta.url));
const API_URL = process.env.TELEGRAM_API_URL || 'https://api.telegram.org';

function readConfig() {
  const { BOT_TOKEN = '', GAME_PASSWORD = '', ADMIN_PASSWORD = '' } = process.env;
  const problems = [];
  if (!BOT_TOKEN.trim()) problems.push('BOT_TOKEN: вставь токен от @BotFather');
  if (!GAME_PASSWORD.trim()) problems.push('GAME_PASSWORD: придумай пароль для участников');
  if (!ADMIN_PASSWORD.trim()) problems.push('ADMIN_PASSWORD: придумай пароль админа');
  else if (ADMIN_PASSWORD.trim().toLowerCase() === GAME_PASSWORD.trim().toLowerCase()) {
    problems.push('ADMIN_PASSWORD: должен отличаться от GAME_PASSWORD');
  }
  if (problems.length) {
    console.error('Заполни настройки (дома в config.env, на сервере в переменных):\n' + problems.map((p) => `  • ${p}`).join('\n'));
    process.exit(1);
  }
  return {
    token: BOT_TOKEN.trim(),
    gamePassword: GAME_PASSWORD,
    adminPassword: ADMIN_PASSWORD,
    budget: (process.env.BUDGET ?? '').trim(), // необязательно
  };
}

const config = readConfig();

async function request(method, params, timeoutMs) {
  const res = await fetch(`${API_URL}/bot${config.token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res.json();
}

// Связь с Telegram иногда рвётся. Повторяем запрос, иначе человек не увидит ответа на своё сообщение.
async function api(method, params = {}, timeoutMs = 10_000) {
  for (let attempt = 1; ; attempt++) {
    let body;
    try {
      body = await request(method, params, timeoutMs);
    } catch (e) {
      // getUpdates повторяет главный цикл, а «печатает…» не стоит ожидания.
      if (attempt >= 3 || method === 'getUpdates' || method === 'sendChatAction') throw e;
      await sleep(attempt * 500);
      continue;
    }
    if (body.ok) return body.result;
    // Telegram просит притормозить: ждём, сколько сказал, и повторяем.
    if (body.error_code === 429 && attempt < 4) {
      await sleep((body.parameters?.retry_after ?? 1) * 1000);
      continue;
    }
    throw Object.assign(new Error(`${method}: ${body.description}`), { code: body.error_code });
  }
}

const store = createStore(DATA_FILE, config.token);

function loadState() {
  try {
    return { ...emptyState(), ...store.load() };
  } catch {
    console.error('Не удалось прочитать game.dat. Он открывается только с тем токеном, с которым был создан.\nВерни прежний BOT_TOKEN или удали game.dat, чтобы начать новую игру.');
    process.exit(1);
  }
}

// Пробный режим (npm run demo): трое выдуманных игроков, всё только в памяти, /admin меняет роль.
// Файл настоящей игры не читается и не меняется.
const DEMO = process.argv.includes('--demo');
const isDemoPlayer = (id) => demoPlayers.some((p) => p.id === id);

const state = DEMO ? demoState() : loadState();
const save = DEMO ? () => {} : () => store.save(state);

// TEST_PLAYERS=1 добавляет тех же троих в настоящую игру, чтобы проверить жеребьёвку вживую.
// Без этой настройки они при запуске удаляются вместе с пробной жеребьёвкой, настоящие люди остаются.
if (!DEMO) {
  const hasTestPlayers = state.players.some((p) => isDemoPlayer(p.id));
  if (process.env.TEST_PLAYERS === '1' && !hasTestPlayers && !state.draw) {
    state.players.push(...structuredClone(demoPlayers));
    save();
    console.log('🧪 Добавлены тестовые игроки.');
  } else if (process.env.TEST_PLAYERS !== '1' && hasTestPlayers) {
    state.players = state.players.filter((p) => !isDemoPlayer(p.id));
    state.draw = null;
    state.delivered = [];
    save();
    console.log('🧹 Тестовые игроки и пробная жеребьёвка удалены.');
  }
}

// Выдуманным игрокам писать некуда, поэтому их сообщения просто пропускаем.
const skipDemoPlayers = async (method, params) => (isDemoPlayer(params.chat_id) ? {} : api(method, params));

const createGame = (gameApi) => createSanta({ config, state, api: gameApi, save });
const handleUpdate = DEMO ? createRoles({ state, api, createGame }) : createGame(skipDemoPlayers);

try {
  const me = await api('getMe');
  await api('setMyCommands', { commands: [{ command: 'start', description: '🎄 Моя игра' }] });
  if (DEMO) console.log('🧪 ПРОБНЫЙ РЕЖИМ: игроки выдуманные, ничего не сохраняется.');
  console.log(`Бот запущен: https://t.me/${me.username}\nОстановить: Ctrl+C`);
  // Только числа: имена, пары и пожелания в журнал не попадают.
  const outsiders = state.players.filter((p) => !state.admins.includes(p.id)).length;
  console.log(`В игре: ${state.players.length}, из них не админы: ${outsiders}. Ещё записываются: ${Object.keys(state.drafts).length}. Жеребьёвка: ${state.draw ? 'была' : 'не проводилась'}`);
} catch (e) {
  const badToken = e.code === 401 || e.code === 404;
  console.error(badToken ? 'Telegram не принял BOT_TOKEN. Проверь его в config.env.' : `Нет связи с Telegram: ${e.message}`);
  process.exit(1);
}

let offset = 0;
let offline = false;
while (true) {
  try {
    // Короткое ожидание: если соединение зависнет, бот заметит это через 30 секунд.
    const updates = await api('getUpdates', { offset, timeout: 20, allowed_updates: ['message', 'callback_query'] }, 30_000);
    if (offline) console.log('Связь восстановлена, бот работает.');
    offline = false;
    for (const update of updates) {
      offset = update.update_id + 1;
      await handleUpdate(update).catch((e) => console.error('Ошибка при обработке:', e.message));
    }
  } catch (e) {
    offline = true;
    console.error(e.code === 409 ? 'Бот уже запущен в другом месте. Останови лишнюю копию.' : `Связь с Telegram прервалась, переподключаюсь (${e.message})`);
    await sleep(3000);
  }
}
