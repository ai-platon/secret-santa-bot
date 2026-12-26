import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { test } from 'node:test';
import { createSanta, emptyState, makeDraw, people } from './santa.js';
import { findLink, isWishDeck, onlyLink } from './links.js';
import { createStore } from './store.js';

const ADMIN = 100;
const TRIO = [[1, 'Аня'], [2, 'Боря'], [3, 'Вера']];

function setup({ budget } = {}) {
  const config = { gamePassword: 'Ёлка', adminPassword: 'босс', budget };
  const state = emptyState();
  const calls = [];
  const blocked = new Set();
  const clock = { t: 0 };
  const opts = { rejectEffects: false };
  let messageId = 0;
  const api = async (method, params) => {
    if (method === 'sendMessage' && blocked.has(params.chat_id)) throw Object.assign(new Error('Forbidden'), { code: 403 });
    if (opts.rejectEffects && params.message_effect_id) throw Object.assign(new Error('EFFECT_ID_INVALID'), { code: 400 });
    calls.push({ method, ...params });
    return { message_id: ++messageId };
  };
  const handle = createSanta({ config, state, api, save() {}, now: () => clock.t });
  const profiles = {}; // профили Telegram: { [id]: { first_name, last_name } }
  const say = (id, text, type = 'private') => handle({ message: { chat: { id, type }, from: { id, ...profiles[id] }, text } });
  const press = (id, data) =>
    handle({ callback_query: { id: 'q', from: { id, ...profiles[id] }, data, message: { chat: { id }, message_id: 1 } } });
  const inbox = (id) => calls.filter((c) => c.method === 'sendMessage' && c.chat_id === id);
  const last = (id) => inbox(id).at(-1);
  const screen = () => calls.filter((c) => c.method === 'editMessageText').at(-1);
  const alert = () => calls.filter((c) => c.method === 'answerCallbackQuery').at(-1).text;
  const join = async (id, name, wish) => {
    await say(id, '/start');
    await say(id, 'ёлка');
    await say(id, name);
    await say(id, wish || 'сюрприз');
    if (state.awaiting[id] === 'firstLink') await press(id, 'keep');
  };
  const joinAll = async (list = TRIO) => {
    for (const [id, name, wish] of list) await join(id, name, wish);
  };
  const admin = async (wish) => {
    await say(ADMIN, 'босс');
    await say(ADMIN, 'Админ');
    await say(ADMIN, wish || 'сюрприз');
    await press(ADMIN, 'keep');
  };
  return { handle, admin, profiles, state, calls, blocked, clock, opts, say, press, inbox, last, screen, alert, join, joinAll };
}

const hasButton = (msg, data) => msg.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data === data) ?? false;
const results = (s, id) => s.inbox(id).filter((m) => m.text.includes('Хо-хо-хо') && m.entities);
const spoilers = (m) => m.entities.filter((e) => e.type === 'spoiler').map((e) => m.text.slice(e.offset, e.offset + e.length));

test('жеребьёвка: каждый дарит и получает ровно один раз, никто не сам себе', () => {
  for (let n = 4; n <= 30; n++) {
    for (let k = 0; k < 200; k++) {
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      const draw = makeDraw(ids);
      assert.equal(Object.keys(draw).length, n);
      assert.equal(new Set(Object.values(draw)).size, n);
      for (const id of ids) assert.notEqual(draw[id], id);
    }
  }
});

test('склонение', () => {
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25].map(people), [
    '1 человек', '2 человека', '5 человек', '11 человек', '12 человек', '21 человек', '22 человека', '25 человек',
  ]);
});

for (const size of [4, 5, 17]) {
  test(`играет столько, сколько записалось: ${size}`, async () => {
    const s = setup();
    await s.admin();
    const list = Array.from({ length: size - 1 }, (_, i) => [i + 1, `Игрок ${i + 1}`, i % 2 ? '🧦 носки' : 'чай']);
    await s.joinAll(list);
    assert.ok(hasButton(s.last(ADMIN), 'sort'));
    await s.press(ADMIN, 'sort');
    assert.equal(s.state.draw, null, 'без подтверждения не сортируем');
    assert.ok(hasButton(s.screen(), `go:${size}`));
    await s.press(ADMIN, `go:${size}`);
    for (const [id] of list) {
      assert.equal(results(s, id).length, 1);
      const [, name, wish] = list[s.state.draw[id] - 1] ?? [ADMIN, 'Админ', 'сюрприз'];
      assert.deepEqual(spoilers(results(s, id)[0]), [name, wish]);
    }
    assert.equal(results(s, ADMIN).length, 1);
    assert.match(s.screen().text, /Все узнали/);
  });
}

test('меньше четырёх человек сортировать нельзя', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll(TRIO.slice(0, 2));
  assert.ok(!hasButton(s.last(ADMIN), 'sort'));
  await s.press(ADMIN, 'sort');
  await s.press(ADMIN, 'go:3');
  assert.equal(s.state.draw, null);
});

test('админ узнаёт о каждом новичке, старая панель удаляется', async () => {
  const s = setup();
  await s.admin();
  const oldPanel = s.state.panels[ADMIN];
  await s.join(1, 'Аня');
  assert.match(s.last(ADMIN).text, /Новый участник: Аня/);
  assert.notEqual(s.state.panels[ADMIN], oldPanel);
  assert.equal(s.calls.filter((c) => c.method === 'deleteMessage' && c.message_id === oldPanel).length, 1);
});

test('если состав изменился после вопроса, просим проверить ещё раз', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  await s.press(ADMIN, 'sort');
  await s.join(4, 'Гена');
  await s.press(ADMIN, 'go:4');
  assert.equal(s.state.draw, null);
  assert.match(s.alert(), /Состав изменился/);
});

test('подтверждение предупреждает о тех, кто ещё записывается', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  await s.say(4, 'Ёлка');
  await s.say(5, 'Ёлка');
  await s.say(5, 'Даша');
  await s.press(1, 'name');
  await s.press(ADMIN, 'sort');
  assert.match(s.screen().text, /Ещё записываются: 2/);
  await s.press(ADMIN, 'go:4');
  await s.say(4, 'Гена');
  assert.match(s.last(4).text, /уже прошла/);
  assert.equal(s.state.players.length, 4);
});

test('повторное нажатие не меняет пары и не шлёт сообщения снова', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  await s.press(ADMIN, 'go:4');
  const before = structuredClone(s.state.draw);
  for (const b of ['go:4', 'resend', 'kick:1', 'join', 'sort']) await s.press(ADMIN, b);
  assert.deepEqual(s.state.draw, before);
  assert.equal(s.state.players.length, 4);
  assert.equal(results(s, 1).length, 1);
});

test('кнопки админа недоступны остальным', async () => {
  const s = setup();
  await s.joinAll();
  for (const b of ['sort', 'go:4', 'kick:2', 'join', 'kicklist']) await s.press(1, b);
  assert.equal(s.state.draw, null);
  assert.equal(s.state.players.length, 3);
});

test('неверный пароль не пускает, после пяти ошибок пауза', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) await s.say(1, 'мимо');
  await s.say(1, 'Ёлка');
  assert.match(s.last(1).text, /Слишком много попыток/);
  s.clock.t += 11 * 60 * 1000;
  await s.say(1, 'Ёлка');
  assert.match(s.last(1).text, /Как тебя зовут/);
});

test('пароль: регистр не важен, повторный ввод не становится пожеланием', async () => {
  for (const typed of ['ёлка', 'Ёлка', 'ЁЛКА', ' Ёлка '.normalize('NFD')]) {
    const s = setup();
    s.profiles[1] = { first_name: 'Аня' };
    await s.say(1, typed);
    assert.match(s.last(1).text, /Пароль верный[^]*Шаг 1 из 2/, typed);
    await s.say(1, typed);
    assert.match(s.last(1).text, /Пароль уже принят[^]*Шаг 1 из 2/);
    assert.equal(s.state.players.length, 0);
    await s.say(1, 'книга');
    assert.equal(s.state.players[0].wish, 'книга');
  }
});

test('написанное, пока проверялся пароль, не становится пожеланием', async () => {
  const s = setup();
  s.profiles[1] = { first_name: 'Аня' };
  const at = (message_id, text) => s.handle({ message: { message_id, chat: { id: 1, type: 'private' }, from: { id: 1, first_name: 'Аня' }, text } });
  await at(-2, 'Ёлка');
  await at(-1, 'ау, ты тут?');
  assert.equal(s.state.players.length, 0);
  assert.equal(s.inbox(1).length, 1);
  await at(1000, 'книга');
  assert.equal(s.state.players[0].wish, 'книга');
});

test('имена: проверки, изменение, занятость даже до пожелания', async () => {
  const s = setup();
  await s.say(1, 'ёлка');
  await s.say(1, 'Саша');
  await s.say(2, 'ёлка');
  for (const bad of [' саша ', 'ёлка', 'х'.repeat(41)]) await s.say(2, bad);
  assert.deepEqual(Object.values(s.state.drafts), ['Саша']);
  await s.say(2, 'Саша  К.');
  await s.say(2, 'чай');
  await s.press(2, 'name');
  await s.say(2, 'Александр');
  assert.deepEqual(s.state.players.map((p) => p.name), ['Александр']);
});

test('имя подставляется из профиля и меняется кнопкой до и после пожелания', async () => {
  const s = setup();
  s.profiles[1] = { first_name: 'Аня', last_name: 'Петрова' };
  await s.say(1, 'ёлка');
  assert.match(s.last(1).text, /«Аня Петрова», имя взял из твоего профиля[^]*Что тебе подарить/);
  await s.press(1, 'name');
  assert.ok(hasButton(s.last(1), 'keep'));
  await s.press(1, 'keep');
  assert.match(s.last(1).text, /оставляем «Аня Петрова»/);
  await s.press(1, 'name');
  await s.say(1, 'Анюта');
  await s.say(1, 'книга');
  assert.equal(s.state.players[0].name, 'Анюта');
  await s.press(1, 'keep');
  await s.press(1, 'name');
  await s.press(1, 'keep');
  assert.equal(s.state.players[0].name, 'Анюта');
});

test('«Шаг 2 из 2» и подсказки к нему исчезают, когда приходит «Готово»', async () => {
  const finish = {
    пропустить: (s) => s.press(1, 'keep'),
    ссылка: (s) => s.say(1, 'https://a.ru/x'),
    старт: (s) => s.say(1, '/start'),
  };
  for (const [how, act] of Object.entries(finish)) {
    const s = setup();
    s.profiles[1] = { first_name: 'Аня' };
    await s.say(1, 'ёлка');
    await s.say(1, 'книга');
    await s.say(1, 'не ссылка');
    const step2 = s.state.step2[1];
    assert.equal(step2.length, 2, how);
    await act(s);
    assert.match(s.last(1).text, /Готово, Аня, ты в игре/, how);
    const done = s.calls.findIndex((c) => /Готово, Аня/.test(c.text ?? ''));
    const deleted = s.calls.filter((c, i) => c.method === 'deleteMessage' && i > done);
    assert.deepEqual(deleted.map((c) => [c.chat_id, c.message_id]), step2.map((m) => [1, m]), how);
    assert.deepEqual(s.state.step2, {}, how);
  }
});

test('если «Готово» не дошло, «Шаг 2 из 2» остаётся', async () => {
  const s = setup();
  s.profiles[1] = { first_name: 'Аня' };
  await s.say(1, 'ёлка');
  await s.say(1, 'книга');
  s.blocked.add(1);
  await assert.rejects(s.press(1, 'keep'));
  assert.equal(s.calls.filter((c) => c.method === 'deleteMessage').length, 0);
  assert.equal(s.state.step2[1].length, 1);
});

test('«Записываю тебя как …» выделено жирным у участника и у админа', async () => {
  for (const [id, password] of [[1, 'ёлка'], [ADMIN, 'босс']]) {
    const s = setup();
    s.profiles[id] = { first_name: '🎄 Аня <b>&' };
    await s.say(id, password);
    const { text, entities, reply_markup } = s.last(id);
    assert.deepEqual(entities.map((e) => [e.type, text.slice(e.offset, e.offset + e.length)]), [['bold', 'Записываю тебя как «🎄 Аня <b>&»']]);
    assert.ok(reply_markup);
  }
});

test('если имя из профиля не подходит, бот спрашивает своё', async () => {
  const s = setup();
  const named = async (id, first_name, last_name) => {
    s.profiles[id] = { first_name, last_name };
    await s.say(id, 'ёлка');
    return s.state.drafts[id];
  };
  assert.equal(await named(1, 'Саша'), 'Саша');
  assert.equal(await named(2, 'саша'), undefined);
  assert.match(s.last(2).text, /из твоего профиля уже занято/);
  assert.equal(await named(3, '🔥🔥'), undefined);
  assert.match(s.last(3).text, /Как тебя зовут/);
  assert.equal(await named(4, 'Ёлка'), undefined, 'пароль не станет именем');
  assert.equal(await named(5, 'Боря', 'х'.repeat(60)), 'Боря', 'слишком длинное: берём без фамилии');
  await s.say(2, 'Саша К.');
  assert.equal(s.state.drafts[2], 'Саша К.');
  assert.equal(await named(6, 'Аня', 'Петрова'), 'Аня Петрова');
  assert.equal(await named(7, 'Аня', 'Петрова'), undefined, 'полного тёзку не записываем просто «Аней»');
});

test('админу имя тоже подставляется', async () => {
  const s = setup();
  s.profiles[ADMIN] = { first_name: 'Главный' };
  await s.say(ADMIN, 'босс');
  await s.say(ADMIN, 'чай');
  assert.equal(s.state.players[0].name, 'Главный');
  await s.press(ADMIN, 'kick:100');
  await s.press(ADMIN, 'join');
  assert.equal(s.state.drafts[ADMIN], 'Главный');
});

test('порядок сообщений при записи: два шага и поздравление один раз в конце', async () => {
  const dialog = async (id, password) => {
    const s = setup();
    s.profiles[id] = { first_name: 'Аня' };
    for (const text of ['/start', password, 'книга', 'https://a.ru/x']) await s.say(id, text);
    return s.inbox(id).map((m) => m.text);
  };
  const matches = (texts, expected) => {
    assert.equal(texts.length, expected.length, texts.join('\n---\n'));
    expected.forEach((re, i) => assert.match(texts[i], re));
  };
  const steps = [/Введи пароль/, /Шаг 1 из 2/, /Шаг 2 из 2/, /Готово, Аня, ты в игре/];
  matches(await dialog(1, 'ёлка'), steps);
  // Админ проходит то же самое и только потом видит панель, без новости о самом себе.
  const admin = await dialog(ADMIN, 'босс');
  matches(admin, [...steps, /твоя панель[^]*В игре: 1 человек/]);
  assert.ok(!admin.some((text) => text.includes('Новый участник')));
});

test('админ увидит панель, даже если на втором шаге займётся именем', async () => {
  const s = setup();
  s.profiles[ADMIN] = { first_name: 'Оля' };
  await s.say(ADMIN, 'босс');
  await s.say(ADMIN, 'книга');
  await s.press(ADMIN, 'name');
  await s.say(ADMIN, 'Ольга');
  assert.match(s.last(ADMIN).text, /твоя панель[^]*Ольга/);
  await s.press(ADMIN, 'link');
  await s.say(ADMIN, 'https://a.ru/x');
  assert.match(s.last(ADMIN).text, /Ссылку сохранил/, 'второй раз панель сама не приходит');
});

test('бюджет виден при записи, в карточке и в результате, а без настройки не упоминается', async () => {
  for (const budget of ['70–80 PLN', undefined]) {
    const s = setup({ budget });
    await s.say(ADMIN, 'босс');
    await s.say(ADMIN, 'Админ');
    const askedWish = s.last(ADMIN).text;
    await s.say(ADMIN, 'чай');
    for (const [id, name] of TRIO) await s.join(id, name, `подарок-${id}`);
    const card = s.last(1).text;
    await s.press(ADMIN, 'go:4');
    const [result] = results(s, 1);
    for (const text of [askedWish, card, result.text]) assert.equal(text.includes('Бюджет подарка: 70–80 PLN'), Boolean(budget));
    assert.ok(!s.calls.some((c) => c.text?.includes('undefined')));
    assert.equal(spoilers(result).length, 2);
  }
});

test('/stats: числа и имена видит только админ, без пожеланий, ссылок и пар', async () => {
  const s = setup();
  await s.say(ADMIN, 'босс');
  await s.say(ADMIN, 'Админ');
  assert.match((await s.say(ADMIN, '/stats'), s.last(ADMIN).text), /Записались: 0 человек[^]*Ещё записываются: 1[^]*Пока никого/);
  await s.say(ADMIN, 'секрет-чай');
  for (const [id, name] of TRIO) await s.join(id, name, `секрет-${id} https://a.ru/${id}`);
  await s.say(7, 'ёлка'); // вошёл, но ещё не записался
  await s.say(ADMIN, '/stats');
  const before = s.last(ADMIN);
  assert.match(before.text, /Записались: 4 человека[^]*Ещё записываются: 1\n[^]*Жеребьёвки ещё не было/);
  for (const name of ['Админ', ...TRIO.map(([, n]) => n)]) assert.ok(before.text.includes(name));

  s.blocked.add(1);
  await s.press(ADMIN, 'go:4');
  await s.say(ADMIN, '/stats');
  const after = s.last(ADMIN);
  assert.match(after.text, /сообщение получили 3 из 4/);
  assert.ok(!after.text.includes('записываются'));
  for (const m of [before, after]) assert.doesNotMatch(m.text, /секрет|a\.ru/);

  const count = s.inbox(2).length;
  await s.say(2, '/stats');
  assert.equal(s.inbox(2).length, count + 1);
  assert.doesNotMatch(s.last(2).text, /Статистика/);
  await s.say(66, '/stats');
  assert.doesNotMatch(s.last(66).text, /Статистика|Админ/);

  const menus = s.calls.filter((c) => c.method === 'setMyCommands');
  assert.deepEqual(menus.map((c) => c.scope), [{ type: 'chat', chat_id: ADMIN }], 'команды админа видит в меню только он');
});

test('второго Диму или Дмитрия просят добавить букву фамилии', async () => {
  const ask = /Добавь к имени первую букву фамилии/;
  for (const [first, second] of [['Дима', 'Дмитрий'], ['Дмитрий', 'дима'], ['Dmitry', 'Дима'], ['Дима', 'Дима'], ['Дмитрий Петров', 'Dima'], ['Митя', 'Димон'], ['Дмитро', 'Дима 2']]) {
    const s = setup();
    await s.join(1, first);
    await s.say(2, 'ёлка');
    await s.say(2, second);
    assert.match(s.last(2).text, ask, `${first} + ${second}`);
    await s.say(2, `${second} К.`);
    assert.match(s.last(2).text, /Шаг 1 из 2/, `${first} + ${second} К.`);
  }
});

test('Дима из профиля: имя без фамилии уточняем, с фамилией принимаем', async () => {
  const s = setup();
  await s.join(1, 'Дима');
  s.profiles[2] = { first_name: 'Dmitry' };
  await s.say(2, 'ёлка');
  assert.match(s.last(2).text, /Пароль верный[^]*Дима или Дмитрий в игре уже есть/);
  await s.say(2, 'Дмитрий К.');
  assert.match(s.last(2).text, /Шаг 1 из 2/);

  s.profiles[3] = { first_name: 'Дмитрий', last_name: 'Волков' };
  await s.say(3, 'ёлка');
  assert.match(s.last(3).text, /«Дмитрий Волков»/);

  await s.say(4, 'ёлка');
  for (const same of ['Дима К', 'Дима В.']) {
    await s.say(4, same);
    assert.match(s.last(4).text, /Дима на ту же букву уже есть/, same);
  }
  await s.say(4, 'Дима Козлов');
  assert.match(s.last(4).text, /Шаг 1 из 2/);

  await s.say(5, 'ёлка');
  await s.say(5, 'Дмитрий Козлов'); // полный тёзка: выручает прозвище
  assert.match(s.last(5).text, /Дима на ту же букву уже есть/);
  await s.say(5, 'Дмитрий Козлов Рыжий');
  assert.match(s.last(5).text, /Шаг 1 из 2/);
});

test('правило про Диму не трогает его самого и другие имена', async () => {
  const s = setup();
  await s.join(1, 'Дима');
  await s.press(1, 'name');
  await s.say(1, 'Дмитрий');
  assert.equal(s.state.players[0].name, 'Дмитрий');
  for (const [i, name] of ['Саша', 'Александр', 'Дина', 'Димитра', 'Митяй', 'Вадим', 'Диана'].entries()) {
    await s.join(10 + i, name);
    assert.equal(s.state.players.at(-1).name, name);
  }
});

test('без пожелания в игру не попасть', async () => {
  const s = setup();
  await s.admin();
  await s.say(1, 'ёлка');
  await s.say(1, 'Аня');
  assert.ok(!hasButton(s.last(1), 'keep'), 'кнопки пропуска нет');
  for (const bad of ['...', '  ', 'я'.repeat(501), '/start']) await s.say(1, bad);
  for (const b of ['keep', 'wish', 'link', 'unlink']) await s.press(1, b);
  assert.equal(s.state.players.length, 1);
  assert.doesNotMatch(s.last(ADMIN).text, /Аня/);
  await s.say(1, 'книга');
  assert.equal(s.state.players.length, 2);
  assert.match(s.last(ADMIN).text, /Новый участник: Аня/);
  assert.match(s.last(1).text, /Шаг 2 из 2/);
  assert.ok(!s.inbox(1).some((m) => m.text.includes('ты в игре')), 'поздравляем только в конце');
  await s.press(1, 'keep');
  assert.match(s.last(1).text, /Готово, Аня, ты в игре/);
});

test('ссылка на вишлист: добавить, изменить, убрать', async () => {
  const s = setup();
  await s.say(1, 'ёлка');
  await s.say(1, 'Аня');
  await s.say(1, 'книга');
  await s.say(1, 'нет ссылки');
  assert.match(s.last(1).text, /Не похоже на ссылку/);
  await s.say(1, 'Мой список: https://ozon.ru/t/abc.');
  const p = s.state.players[0];
  assert.deepEqual([p.wish, p.link], ['книга', 'https://ozon.ru/t/abc']);
  await s.press(1, 'link');
  await s.press(1, 'keep');
  assert.equal(p.link, 'https://ozon.ru/t/abc');
  await s.press(1, 'link');
  await s.press(1, 'unlink');
  assert.equal(p.link, null);
});

test('вместо пожелания можно прислать только вишлист, но нельзя остаться совсем без подсказки', async () => {
  const s = setup();
  await s.join(1, 'Аня', 'mywishlist.com/anya');
  const p = s.state.players[0];
  assert.deepEqual([p.wish, p.link], ['', 'https://mywishlist.com/anya']);
  await s.press(1, 'link');
  assert.ok(!hasButton(s.last(1), 'unlink'));
  await s.press(1, 'unlink');
  assert.equal(p.link, 'https://mywishlist.com/anya');
  await s.say(1, 'чай');
  assert.equal(p.wish, 'чай');
});

test('ссылка доходит до Санты: под спойлером, кликабельная, без превью', async () => {
  const s = setup();
  const link = (id) => `https://wish.example.com/${id}`;
  await s.say(ADMIN, 'босс');
  await s.say(ADMIN, 'Админ');
  await s.say(ADMIN, link(ADMIN));
  for (const [id, name] of TRIO) await s.join(id, name, link(id));
  await s.press(ADMIN, 'go:4');
  for (const id of [ADMIN, 1, 2, 3]) {
    const [m] = results(s, id);
    const url = link(s.state.draw[id]);
    assert.equal(spoilers(m)[1], url);
    assert.equal(m.entities.find((e) => e.type === 'text_link').url, url);
    assert.equal(m.link_preview_options.is_disabled, true);
  }
});

test('кнопка WishDeck есть, пока нет ссылки, и вести дальше она не мешает', async () => {
  const s = setup();
  const wishDeck = (m) => m.reply_markup.inline_keyboard.flat().find((b) => b.url)?.url;
  await s.say(1, 'ёлка');
  await s.say(1, 'Аня');
  await s.say(1, 'книга');
  assert.equal(wishDeck(s.last(1)), 'https://www.wishdeck.com/ru');
  assert.ok(hasButton(s.last(1), 'keep'));
  await s.press(1, 'keep');
  await s.press(1, 'link'); // собрал вишлист и вернулся позже
  assert.ok(wishDeck(s.last(1)));
  await s.say(1, 'wishdeck.com/anya');
  assert.equal(s.state.players[0].link, 'https://wishdeck.com/anya');
  await s.press(1, 'link');
  assert.equal(wishDeck(s.last(1)), undefined);
});

test('подсказка про бронь приходит только к вишлистам WishDeck', async () => {
  const s = setup();
  await s.say(ADMIN, 'босс');
  await s.say(ADMIN, 'Админ');
  await s.say(ADMIN, 'https://ozon.ru/t/admin');
  for (const [id, name] of TRIO) await s.join(id, name, `https://www.wishdeck.com/user${id}`);
  await s.press(ADMIN, 'go:4');
  for (const id of [ADMIN, 1, 2, 3]) {
    const [m] = results(s, id);
    assert.equal(m.text.includes('тайно забронировать'), s.state.draw[id] !== ADMIN);
    assert.equal(spoilers(m).length, 2, 'имя и ссылка по-прежнему скрыты');
  }
});

test('распознавание ссылок', () => {
  for (const yes of ['https://www.wishdeck.com/anna', 'https://wishdeck.com/']) assert.ok(isWishDeck(yes));
  for (const no of ['https://wishdeck.com.evil.ru/x', 'https://notwishdeck.com/x', 'https://a.ru/wishdeck.com', '']) assert.ok(!isWishDeck(no), no);
  assert.equal(findLink('https://a.ru/x?y=1#z'), 'https://a.ru/x?y=1#z');
  assert.equal(findLink('вот (https://a.ru/x)'), 'https://a.ru/x');
  assert.equal(findLink('ozon.ru/t/abc'), 'https://ozon.ru/t/abc');
  for (const bad of ['носки', '1.5', 'javascript:alert(1)', 'https://', 'http://localhost', 'https://a:b@c.ru', 'ftp://a.ru']) assert.equal(findLink(bad), null, bad);
  assert.equal(onlyLink('хочу https://a.ru'), null);
});

test('два пароля: общий пускает только в игру, админский открывает админку', async () => {
  const s = setup();
  for (const b of ['sort', 'go:4', 'kicklist', 'name', 'keep']) await s.press(7, b);
  await s.say(7, 'привет');
  assert.equal(s.inbox(7).length, 1);
  assert.match(s.last(7).text, /Неверный пароль/);
  await s.join(1, 'Аня');
  await s.say(1, '/admin');
  await s.say(1, '/admin ёлка');
  assert.deepEqual(s.state.admins, []);
  await s.say(ADMIN, '/start');
  await s.say(ADMIN, 'босс');
  assert.deepEqual(s.state.admins, [ADMIN]);
  await s.say(ADMIN, 'босс');
  assert.deepEqual(s.state.drafts, {}, 'пароль админа не станет именем');
});

test('после жеребьёвки имя и пожелание не меняются', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  await s.press(ADMIN, 'go:4');
  await s.press(1, 'name');
  await s.say(1, 'Другое');
  assert.equal(s.state.players[1].name, 'Аня');
});

test('заблокировавший бота: админ видит имя, результат приходит позже', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  s.blocked.add(2);
  await s.press(ADMIN, 'go:4');
  assert.match(s.last(ADMIN).text, /Не удалось написать: Боря/);
  assert.ok(hasButton(s.screen(), 'resend'));
  s.blocked.clear();
  await s.press(ADMIN, 'resend');
  for (const id of [1, 2, 3]) assert.equal(results(s, id).length, 1);
});

test('если салют не поддерживается, результат всё равно доходит', async () => {
  const s = setup();
  s.opts.rejectEffects = true;
  await s.admin();
  await s.joinAll();
  await s.press(ADMIN, 'go:4');
  for (const id of [1, 2, 3]) assert.equal(results(s, id).length, 1);
});

test('админ обязан играть: без его имени сортировки нет', async () => {
  const s = setup();
  await s.say(ADMIN, '/admin босс');
  assert.match(s.last(ADMIN).text, /Как тебя зовут/);
  await s.joinAll([...TRIO, [4, 'Гена']]);
  await s.press(ADMIN, 'sort');
  await s.press(ADMIN, 'go:4');
  assert.equal(s.state.draw, null);
  assert.match(s.alert(), /Сначала запиши себя/);
  await s.say(ADMIN, 'Админ');
  await s.say(ADMIN, 'чай');
  await s.press(ADMIN, 'go:5');
  assert.equal(results(s, ADMIN).length, 1);
});

test('пока админ записывается, кнопки «Записать себя» нет, а если он убрал себя, она есть', async () => {
  const s = setup();
  await s.say(ADMIN, 'босс');
  assert.ok(!s.inbox(ADMIN).some((m) => hasButton(m, 'join')));
  await s.say(ADMIN, 'Админ');
  await s.say(ADMIN, 'чай');
  await s.press(ADMIN, `kick:${ADMIN}`);
  assert.ok(hasButton(s.screen(), 'join'));
});

test('админ убирает людей кнопкой', async () => {
  const s = setup();
  await s.admin();
  await s.joinAll();
  await s.press(ADMIN, 'kicklist');
  await s.press(ADMIN, 'kick:2');
  assert.deepEqual(s.state.players.map((p) => p.id), [ADMIN, 1, 3]);
});

test('админ видит только своего получателя: ни чужих пар, ни чужих пожеланий', async () => {
  for (let k = 0; k < 100; k++) {
    const s = setup();
    await s.admin('секрет админа');
    await s.joinAll(TRIO.map(([id, name]) => [id, name, `тайна-${id}`]));
    s.blocked.add(3);
    await s.press(ADMIN, 'sort');
    await s.press(ADMIN, 'go:4');
    s.blocked.clear();
    await s.press(ADMIN, 'resend');
    await s.say(ADMIN, '/admin');
    await s.say(ADMIN, '/start');

    const mine = s.state.draw[ADMIN];
    const seen = JSON.stringify(s.calls.filter((c) => c.chat_id === ADMIN || c.method === 'answerCallbackQuery'));
    for (const id of [1, 2, 3]) assert.equal(seen.includes(`тайна-${id}`), id === mine);
    // Порядок имён на панели — порядок записи, он не зависит от жеребьёвки.
    assert.match(s.screen().text, /1\. Админ.*\n2\. Аня.*\n3\. Боря.*\n4\. Вера/);
  }
});

test('вчетвером по своей паре чужие не вычислить', () => {
  const byMine = {};
  for (let k = 0; k < 5000; k++) {
    const d = makeDraw([1, 2, 3, 4]);
    (byMine[d[1]] ??= new Set()).add(JSON.stringify(d));
  }
  for (const variants of Object.values(byMine)) {
    assert.equal(variants.size, 3);
    for (const giver of [2, 3, 4]) assert.ok(new Set([...variants].map((v) => JSON.parse(v)[giver])).size > 1);
  }
});

test('файл игры зашифрован и открывается только своим токеном', () => {
  const dir = mkdtempSync(joinPath(tmpdir(), 'santa-'));
  try {
    const file = joinPath(dir, 'game.dat');
    const store = createStore(file, 'token');
    assert.equal(store.load(), null);
    const data = { players: [{ id: 12345, name: 'Аня', wish: 'носки' }], draw: { 12345: 777 } };
    store.save(data);
    const raw = readFileSync(file);
    for (const s of ['Аня', 'носки', '12345', 'draw']) assert.equal(raw.includes(s), false);
    assert.deepEqual(store.load(), data);
    assert.throws(() => createStore(file, 'other').load());
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('в группах бот молчит', async () => {
  const s = setup();
  await s.say(-5, 'Ёлка', 'supergroup');
  assert.equal(s.calls.length, 0);
});
