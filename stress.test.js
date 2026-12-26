// Случайные действия и большие группы. Поддельный Telegram отвергает то же, что и настоящий.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSanta, emptyState } from './santa.js';

const ADMIN = 1000;
const config = { gamePassword: 'Ёлка', adminPassword: 'босс' };

// Повторяемая случайность: при ошибке номер игры покажет, как её воспроизвести.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function telegram() {
  const chats = new Map();
  const blocked = new Set();
  const rejected = [];
  let messageId = 0;
  const api = async (method, p) => {
    const fail = (code, message) => {
      if (code === 400) rejected.push(`${method}: ${message}`);
      throw Object.assign(new Error(message), { code });
    };
    if (method === 'answerCallbackQuery') {
      if (p.text?.length > 200) fail(400, 'alert too long');
      return true;
    }
    if (method === 'setMyCommands') return true;
    if (blocked.has(p.chat_id)) fail(403, 'blocked');
    if (['deleteMessage', 'sendChatAction'].includes(method)) return true;
    if (!p.text?.trim() || p.text.length > 4096) fail(400, `text length ${p.text?.length}`);
    for (const e of p.entities ?? []) if (e.length < 1 || e.offset + e.length > p.text.length) fail(400, 'entity');
    const buttons = p.reply_markup?.inline_keyboard.flat() ?? [];
    if (buttons.length > 100) fail(400, `${buttons.length} buttons`);
    for (const b of buttons) {
      if (!b.text || (!b.url && !b.callback_data) || Buffer.byteLength(b.callback_data ?? '') > 64) fail(400, 'button');
      if (b.url && URL.parse(b.url)?.protocol !== 'https:') fail(400, 'button url');
    }
    const message = { ...p, method, message_id: ++messageId };
    if (!chats.has(p.chat_id)) chats.set(p.chat_id, []);
    chats.get(p.chat_id).push(message);
    return message;
  };
  return { api, blocked, rejected, chat: (id) => chats.get(id) ?? [] };
}

test('300 случайных игр: правила не нарушаются, чужое не утекает', async () => {
  let draws = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = random(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const tg = telegram();
    let state = emptyState();
    const start = () => createSanta({ config, state, api: tg.api, save() {} });
    let handle = start();
    const ids = [ADMIN, ...Array.from({ length: 4 + Math.floor(rnd() * 6) }, (_, i) => i + 1)];
    let frozen = null;
    const secrets = new Map(); // пожелание или ссылка → чьё

    const check = () => {
      const where = `игра ${seed}`;
      const { players } = state;
      assert.equal(new Set(players.map((p) => p.id)).size, players.length, where);
      assert.equal(new Set(players.map((p) => p.name.toLowerCase())).size, players.length, where);
      for (const p of players) {
        assert.ok(p.wish || p.link, `${where}: участник без пожелания`);
        for (const secret of [p.wish, p.link]) if (/W\d+-/.test(secret)) secrets.set(secret, p.id);
      }
      assert.ok(state.admins.every((id) => id === ADMIN), `${where}: посторонний стал админом`);
      if (state.draw) {
        const givers = Object.keys(state.draw).map(Number);
        assert.ok(givers.length >= 4, where);
        assert.deepEqual(new Set(givers), new Set(Object.values(state.draw)), where);
        assert.ok(givers.every((id) => state.draw[id] !== id), `${where}: сам себе Санта`);
        const snapshot = JSON.stringify([state.draw, players]);
        frozen ??= snapshot;
        assert.equal(snapshot, frozen, `${where}: состав изменился после жеребьёвки`);
      }
    };

    for (let step = 0; step < 400; step++) {
      const id = rnd() < 0.3 ? ADMIN : pick(ids);
      const from = { id, first_name: pick(['Аня', 'Боря', '🔥', 'Ёлка', `Имя${id}`]), last_name: pick([undefined, 'Ли']) };
      const own = `W${id}-${step}`;
      if (rnd() < 0.05) tg.blocked.has(id) ? tg.blocked.delete(id) : tg.blocked.add(id);
      if (rnd() < 0.03) {
        state = JSON.parse(JSON.stringify(state)); // перезапуск сервера
        handle = start();
      }
      const visible = tg.chat(id).slice(-4).flatMap((m) => m.reply_markup?.inline_keyboard.flat() ?? []).flatMap((b) => b.callback_data ?? []);
      const update =
        rnd() < 0.5
          ? { message: { chat: { id, type: 'private' }, from, text: pick([id === ADMIN ? 'босс' : 'Ёлка', 'Ёлка', '/start', own, own, `https://x.com/${own}`, `Имя${step}`, '', '/admin', '/admin Ёлка', '...', '\u0000', 'я'.repeat(600)]) } }
          : { callback_query: { id: 'q', from, data: pick([...visible, ...visible, 'sort', 'go:4', `go:${state.players.length}`, 'kick:2', 'kicklist', 'resend', 'join', 'name', 'keep', 'unlink', 'panel', '', 'kick:abc', 'мусор:1:2']), message: { chat: { id }, message_id: 1 } } };
      try {
        await handle(update);
      } catch (e) {
        assert.equal(e.code, 403, `игра ${seed}: ${e.stack}`);
      }
      check();
    }

    assert.deepEqual(tg.rejected, [], `игра ${seed}`);
    for (const id of ids) {
      const allowed = new Set([id, state.draw?.[id]]);
      for (const m of tg.chat(id)) {
        for (const [secret, owner] of secrets) {
          if (!allowed.has(owner)) assert.ok(!new RegExp(`${secret}(?!\\d)`).test(m.text), `игра ${seed}: ${id} видит пожелание ${owner}`);
        }
        if (id !== ADMIN) assert.doesNotMatch(m.text, /Тайный Санта\nВ игре|Кого убрать|Играем таким составом/, `игра ${seed}: ${id} видит админку`);
      }
    }
    if (state.draw) draws++;
  }
  assert.ok(draws > 30, `жеребьёвка случилась только в ${draws} играх, тест слишком слабый`);
});

for (const size of [30, 100, 250]) {
  test(`большая компания: ${size} человек с длинными именами`, async () => {
    const tg = telegram();
    const state = emptyState();
    const handle = createSanta({ config, state, api: tg.api, save() {} });
    const say = (id, text, first_name) => handle({ message: { chat: { id, type: 'private' }, from: { id, first_name }, text } });
    const press = (id, data) => handle({ callback_query: { id: 'q', from: { id }, data, message: { chat: { id }, message_id: 1 } } });
    await say(ADMIN, 'босс', 'Админ');
    await say(ADMIN, 'чай');
    for (let id = 1; id < size; id++) {
      await say(id, 'Ёлка', `${id} ${'Константинопольский'.repeat(2)}`.slice(0, 40));
      await say(id, '🎁'.repeat(200));
    }
    assert.equal(state.players.length, size);
    const last = () => tg.chat(ADMIN).at(-1);
    const can = (data) => last().reply_markup.inline_keyboard.flat().some((b) => b.callback_data === data);
    await say(ADMIN, '/admin');
    assert.ok(can('sort'), 'у админа есть кнопка');
    await press(ADMIN, 'kicklist');
    for (let id = 1; !can(`kick:${size - 1}`); id++) {
      assert.ok(can(`kicklist:${id}`), 'до последнего участника можно долистать');
      await press(ADMIN, `kicklist:${id}`);
    }
    await press(ADMIN, 'sort');
    assert.ok(can(`go:${size}`));
    await press(ADMIN, `go:${size}`);
    assert.match(last().text, /Все узнали/);
    for (const p of state.players) assert.equal(tg.chat(p.id).filter((m) => m.message_effect_id).length, 1);
    assert.deepEqual(tg.rejected, []);
  });
}
