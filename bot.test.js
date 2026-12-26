// Настоящий процесс bot.js против поддельного сервера Telegram: сбои сети, падения, битые файлы.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = '123:SECRET-TOKEN';
const NAMES = { 9: 'Хозяин', 1: 'Аня', 2: 'Боря', 3: 'Вера' };

async function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'santa-'));
  const w = { dir, queue: [], sent: [], intercept: () => undefined, output: '', bots: [] };
  let updateId = 1;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const method = req.url.split('/').pop();
    const p = JSON.parse(raw);
    const special = w.intercept(method, p, res);
    if (special === 'handled') return;
    if (special) return res.end(JSON.stringify({ ok: false, ...special }));
    let result = {};
    if (method === 'getMe') result = { username: 'x_bot' };
    if (method === 'getUpdates') {
      w.queue = w.queue.filter((u) => u.update_id >= p.offset);
      if (!w.queue.length) await wait(10);
      result = w.queue;
    }
    if (method === 'sendMessage') {
      w.sent.push(p);
      result = { message_id: w.sent.length };
    }
    res.end(JSON.stringify({ ok: true, result }));
  });
  server.listen(0);
  await once(server, 'listening');
  w.start = (args = [], env = {}) => {
    const bot = spawn(process.execPath, ['bot.js', ...args], {
      cwd: import.meta.dirname,
      env: { PATH: process.env.PATH, DATA_DIR: dir, TELEGRAM_API_URL: `http://127.0.0.1:${server.address().port}`, BOT_TOKEN: TOKEN, GAME_PASSWORD: 'Ёлка', ADMIN_PASSWORD: 'босс', ...env },
    });
    for (const s of [bot.stdout, bot.stderr]) s.on('data', (d) => (w.output += d));
    w.bots.push(bot);
    return bot;
  };
  w.push = (u) => w.queue.push({ update_id: updateId++, ...u });
  w.say = (id, text, extra = {}) => w.push({ message: { chat: { id, type: 'private' }, from: { id, first_name: NAMES[id] }, text, ...extra } });
  w.press = (id, data) => w.push({ callback_query: { id: 'q', from: { id }, data, message: { chat: { id }, message_id: 1 } } });
  w.until = async (what, cond, ms = 10_000) => {
    for (const end = Date.now() + ms; !cond(); await wait(10)) if (Date.now() > end) assert.fail(`не дождались: ${what}\n${w.output}`);
  };
  w.to = (id, re) => w.sent.filter((m) => m.chat_id === id && re.test(m.text));
  w.signUpAll = async () => {
    w.say(9, 'босс');
    w.say(9, 'чай');
    for (const id of [1, 2, 3]) {
      w.say(id, 'Ёлка');
      w.say(id, `подарок-${id}`);
    }
    await w.until('все записались', () => w.to(3, /Шаг 2 из 2/).length === 1);
  };
  t.after(() => {
    for (const b of w.bots) b.kill('SIGKILL');
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true });
    assert.doesNotMatch(w.output, /SECRET-TOKEN|подарок-|Боря/, 'в журнал попало личное');
  });
  return w;
}
const RESULT = /Хо-хо-хо, .*[^]*Тайный Санта для/;

describe('процесс бота', { concurrency: true }, () => {
  test('полная игра: посторонний, участники с WishDeck и без, уборка лишнего, перезапуск, жеребьёвка', async (t) => {
    const w = await world(t);
    const bot = w.start();
    // Жмём только те кнопки, которые человек видит в последнем сообщении с такой надписью.
    const tap = async (id, label) => {
      const find = () => w.sent.filter((m) => m.chat_id === id).flatMap((m) => m.reply_markup?.inline_keyboard.flat() ?? []).findLast((b) => b.text.includes(label));
      await w.until(`кнопка «${label}» у ${id}`, find);
      assert.ok(find().callback_data, `«${label}» — ссылка, а не кнопка бота`);
      w.press(id, find().callback_data);
    };

    for (const data of ['sort', 'go:4', 'kick:1', 'join', 'link']) w.press(66, data);
    for (let i = 0; i < 5; i++) w.say(66, `угадай${i}`);
    w.say(66, 'Ёлка');
    await w.until('блокировка', () => w.to(66, /Слишком много попыток/).length === 1);

    w.say(9, 'босс');
    w.say(9, 'чай');
    await tap(9, 'Пропустить');
    w.say(1, 'Ёлка');
    w.say(1, 'подарок-1');
    await w.until('предложение WishDeck', () => w.to(1, /Шаг 2 из 2/).length === 1);
    const buttons = w.to(1, /Шаг 2 из 2/)[0].reply_markup.inline_keyboard.flat();
    assert.equal(buttons.find((b) => b.url)?.url, 'https://www.wishdeck.com/ru');
    w.say(1, 'Вот: https://www.wishdeck.com/anya');
    await w.until('ссылка сохранена', () => w.to(1, /ты в игре[^]*wishdeck\.com\/anya/).length === 1);

    bot.kill('SIGKILL');
    await once(bot, 'exit');
    w.start();
    w.say(2, 'Ёлка');
    await tap(2, 'Изменить имя');
    w.say(2, 'Борис');
    w.say(2, 'подарок-2');
    await tap(2, 'Пропустить');
    w.say(3, 'Ёлка');
    w.say(3, 'https://ozon.ru/t/vera');
    w.say(4, 'Ёлка');
    w.say(4, 'Лишний');
    w.say(4, 'подарок-4');
    await w.until('пятый в игре', () => w.to(9, /Новый участник: Лишний/).length === 1);
    w.press(9, 'kick:4');
    await w.until('лишний убран', () => w.to(4, /убрал тебя/).length === 1);

    w.press(9, 'go:4');
    const players = [9, 1, 2, 3];
    await w.until('результат у всех', () => players.every((id) => w.to(id, RESULT).length === 1));
    assert.equal(w.to(4, RESULT).length + w.to(66, RESULT).length, 0);
    const own = { Хозяин: 'чай', Аня: 'https://www.wishdeck.com/anya', Борис: 'подарок-2', Вера: 'https://ozon.ru/t/vera' };
    const names = { 9: 'Хозяин', 1: 'Аня', 2: 'Борис', 3: 'Вера' };
    const receivers = players.map((id) => {
      const { text } = w.to(id, RESULT)[0];
      const receiver = text.match(/🎁 (.+)/)[1];
      assert.notEqual(receiver, names[id]);
      for (const [name, wish] of Object.entries(own)) assert.equal(text.includes(wish), name === receiver, `${names[id]} → ${name}`);
      assert.equal(text.includes('тайно забронировать'), receiver === 'Аня');
      return receiver;
    });
    assert.equal(new Set(receivers).size, 4);
  });

  test('проба: админ меняет роль, бюджет показывается, на диск ничего не пишется', async (t) => {
    const w = await world(t);
    w.start(['--demo'], { BUDGET: ' 70–80 PLN ' });
    w.say(9, 'босс');
    await w.until('бюджет', () => w.to(9, /Шаг 1 из 2[^]*Бюджет подарка: 70–80 PLN$/).length === 1);
    w.say(9, 'чай');
    w.press(9, 'keep');
    w.press(9, 'go:4');
    w.say(9, '/admin');
    w.press(9, 'role:-2');
    await w.until('результат Рудольфа', () => w.to(9, /Хо-хо-хо, Олень Рудольф[^]*Жеребьёвка прошла/).length === 1);
    assert.ok(w.sent.every((m) => m.chat_id === 9));
    assert.deepEqual(readdirSync(w.dir), []);
  });

  test('сервер падает посреди рассылки: пары не меняются, сообщения получают все', async (t) => {
    const w = await world(t);
    const bot = w.start();
    await w.signUpAll();
    let results = 0;
    w.intercept = (method, p) => {
      if (method !== 'sendMessage' || !RESULT.test(p.text) || ++results < 3) return undefined;
      bot.kill('SIGKILL');
      return 'handled';
    };
    w.press(9, 'go:4');
    await once(bot, 'exit');
    const before = w.sent.filter((m) => RESULT.test(m.text));
    assert.equal(before.length, 2);
    w.intercept = () => undefined;
    w.start(); // Telegram присылает то же нажатие ещё раз
    w.say(9, '/admin');
    await w.until('панель с кнопкой', () => w.to(9, /дошли не всем/).length > 0);
    w.press(9, 'resend');
    await w.until('результат у всех', () => [9, 1, 2, 3].every((id) => w.to(id, RESULT).length === 1));
    const names = w.sent.filter((m) => RESULT.test(m.text)).map((m) => m.text.match(/🎁 (.+)/)[1]);
    assert.equal(new Set(names).size, 4, 'каждый получает ровно один подарок');
  });

  test('Telegram просит притормозить (429): бот ждёт и досылает', async (t) => {
    const w = await world(t);
    w.start();
    await w.signUpAll();
    let limited = 0;
    w.intercept = (method, p) => (method === 'sendMessage' && RESULT.test(p.text) && limited++ < 2 ? { error_code: 429, parameters: { retry_after: 1 } } : undefined);
    w.press(9, 'go:4');
    await w.until('результат у всех', () => [9, 1, 2, 3].every((id) => w.to(id, RESULT).length === 1));
  });

  test('Telegram отвечает ошибкой 502 с HTML: бот переживает и отвечает потом', async (t) => {
    const w = await world(t);
    let broken = 2;
    w.intercept = (method, p, res) => {
      if (method !== 'getUpdates' || broken-- <= 0) return undefined;
      res.statusCode = 502;
      res.end('<html>Bad Gateway</html>');
      return 'handled';
    };
    w.start();
    w.say(1, '/start');
    await w.until('ответ', () => w.to(1, /Введи пароль/).length === 1, 15_000);
    assert.match(w.output, /Связь восстановлена/);
  });

  test('связь оборвалась на ответе про пароль: бот отправляет его ещё раз', async (t) => {
    const w = await world(t);
    let drops = 2;
    w.intercept = (method, p, res) => {
      if (method !== 'sendMessage' || drops-- <= 0) return undefined;
      res.destroy();
      return 'handled';
    };
    w.start();
    w.say(1, 'ёлка');
    await w.until('ответ на пароль', () => w.to(1, /Пароль верный/).length === 1);
  });

  test('ошибка на одном сообщении не мешает остальным', async (t) => {
    const w = await world(t);
    w.intercept = (method, p) => (method === 'sendMessage' && p.chat_id === 1 ? { error_code: 403, description: 'blocked' } : undefined);
    w.start();
    w.say(1, '/start');
    w.say(2, '/start');
    await w.until('ответ второму', () => w.to(2, /Введи пароль/).length === 1);
  });

  test('фото, стикеры, группы, правки сообщений и мусор не роняют бота', async (t) => {
    const w = await world(t);
    w.start();
    w.say(1, undefined, { photo: [{}] });
    w.push({ message: { chat: { id: -5, type: 'supergroup' }, from: { id: 1 }, text: 'Ёлка' } });
    w.push({ edited_message: { chat: { id: 1, type: 'private' }, text: 'Ёлка' } });
    w.push({ callback_query: { id: 'q', from: { id: 1 }, data: 'sort' } });
    w.push({ callback_query: { id: 'q', from: { id: 1 }, message: { chat: { id: 1 }, message_id: 1 } } });
    w.push({});
    w.say(2, '/start');
    await w.until('бот жив', () => w.to(2, /Введи пароль/).length === 1);
    assert.equal(w.to(1, /только текст/).length, 1);
    assert.equal(w.sent.filter((m) => m.chat_id === -5).length, 0);
    assert.doesNotMatch(w.output, /Ошибка/);
  });

  test('неверный токен: понятная ошибка и выход', async (t) => {
    const w = await world(t);
    w.intercept = () => ({ error_code: 401, description: 'Unauthorized' });
    const [code] = await once(w.start(), 'exit');
    assert.equal(code, 1);
    assert.match(w.output, /не принял BOT_TOKEN/);
  });

  test('испорченный файл игры: бот не запускается и не затирает его', async (t) => {
    const w = await world(t);
    writeFileSync(join(w.dir, 'game.dat'), 'сломано, но, может быть, поправимо');
    const [code] = await once(w.start(), 'exit');
    assert.equal(code, 1);
    assert.equal(readFileSync(join(w.dir, 'game.dat'), 'utf8'), 'сломано, но, может быть, поправимо');
  });
});
