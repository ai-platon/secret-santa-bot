// Проба: один человек по очереди играет за админа и участников.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoles, demoState } from './demo.js';
import { createSanta } from './santa.js';

const ME = 9;
const GUEST = 5;

function setup() {
  const state = demoState();
  const sent = [];
  const api = async (method, params) => {
    assert.ok(params.chat_id === undefined || params.chat_id > 0, 'выдуманному участнику ушёл настоящий запрос');
    if (method === 'sendMessage') sent.push(params);
    return { message_id: sent.length };
  };
  const config = { gamePassword: 'ёлка', adminPassword: 'босс', budget: '70–80 PLN' };
  const handle = createRoles({ state, api, createGame: (gameApi) => createSanta({ config, state, api: gameApi, save() {} }) });
  const inbox = (id) => sent.filter((m) => m.chat_id === id);
  const last = (id = ME) => inbox(id).at(-1);
  const say = (text, id = ME) => handle({ message: { chat: { id, type: 'private' }, from: { id, first_name: id === ME ? 'Оля' : 'Гость' }, text } });
  const press = (data, id = ME) => handle({ callback_query: { id: 'q', from: { id }, data, message: { chat: { id }, message_id: 1 } } });
  const labels = (m) => m.reply_markup.inline_keyboard.flat().map((b) => b.text);
  const tap = (label) => press(inbox(ME).flatMap((m) => m.reply_markup?.inline_keyboard.flat() ?? []).findLast((b) => b.text.includes(label)).callback_data);
  return { state, sent, inbox, last, say, press, tap, labels };
}

const signUp = async (s) => {
  for (const text of ['босс', 'чай', 'https://a.ru/me']) await s.say(text);
};

test('админ проходит запись за нового участника и возвращается к себе', async () => {
  const s = setup();
  await signUp(s);
  await s.say('/admin');
  assert.match(s.last().text, /За кого играть/);
  assert.deepEqual(s.labels(s.last()), ['👑 За себя (админ)', '👤 Снегурочка (тест)', '👤 Олень Рудольф (тест)', '👤 Снеговик (тест)', '🆕 За нового участника', '🔄 Начать пробу заново']);

  await s.tap('За нового участника');
  assert.match(s.last().text, /Введи пароль/);
  await s.say('ёлка');
  assert.match(s.last().text, /«Новичок 1»[^]*Шаг 1 из 2[^]*70–80 PLN/);
  assert.ok(s.labels(s.last()).some((l) => l.includes('Ты сейчас: Новичок 1')));
  const before = s.sent.length;
  await s.say('кружка');
  assert.equal(s.sent.length, before + 1, 'уведомление админу не должно мешать игре за участника');
  await s.press('sort');
  assert.equal(s.state.draw, null, 'участнику кнопки админа недоступны');
  await s.tap('Пропустить');
  assert.match(s.last().text, /Готово, Новичок 1, ты в игре/);

  await s.tap('Сменить');
  await s.tap('За себя');
  assert.match(s.last().text, /В игре: 5[^]*Новичок 1/);
  assert.equal(s.state.players.find((p) => p.id === ME).wish, 'чай');
});

test('после жеребьёвки за каждого видно его собственный результат', async () => {
  const s = setup();
  await signUp(s);
  await s.press('go:4');
  const names = Object.fromEntries(s.state.players.map((p) => [p.id, p.name]));
  assert.equal(s.inbox(ME).filter((m) => m.text.includes('Жеребьёвка прошла')).length, 1);
  for (const id of [-1, -2, -3]) {
    await s.press(`role:${id}`);
    assert.ok(s.last().text.startsWith(`🎅 Хо-хо-хо, ${names[id]}!`));
    assert.ok(s.last().text.includes(`🎁 ${names[s.state.draw[id]]}`));
    assert.match(s.last().text, /Бюджет подарка: 70–80 PLN/);
  }
});

test('роли доступны только админу, и сыграть за настоящего человека нельзя', async () => {
  const s = setup();
  await signUp(s);
  for (const text of ['ёлка', 'секрет-гостя']) await s.say(text, GUEST);
  for (const data of ['roles', 'role:-1', 'role:me', 'role:reset', `role:${ME}`]) await s.press(data, GUEST);
  await s.say('/admin', GUEST);
  assert.match(s.last(GUEST).text, /\/admin пароль/);
  assert.equal(s.state.players.length, 5, 'гость не смог сбросить пробу');

  await s.say('/admin');
  assert.ok(!s.labels(s.last()).some((l) => l.includes('Гость')));
  await s.press(`role:${GUEST}`);
  assert.match(s.last().text, /За кого играть/);
  assert.ok(!s.inbox(ME).some((m) => m.text.includes('секрет-гостя')));
});

test('меню ролей само появляется после записи админа, один раз', async () => {
  const s = setup();
  const menus = () => s.inbox(ME).filter((m) => m.text.includes('За кого играть')).length;
  await s.say('босс');
  await s.say('чай');
  assert.equal(menus(), 0, 'во время записи меню не мешает');
  await s.tap('Пропустить');
  assert.equal(menus(), 1);
  await s.press('wish');
  await s.say('кофе');
  assert.equal(menus(), 1);
});

test('участник, ставший админом, сразу видит меню ролей', async () => {
  const s = setup();
  for (const text of ['ёлка', 'чай', 'https://a.ru/me', '/admin босс']) await s.say(text);
  assert.match(s.last().text, /За кого играть/);
});

test('пробу можно начать заново', async () => {
  const s = setup();
  await signUp(s);
  await s.press('go:4');
  await s.press('role:-1');
  await s.press('role:reset');
  assert.match(s.last().text, /Введи пароль/);
  assert.deepEqual(s.state, demoState());
  await signUp(s);
  assert.match(s.last().text, /За кого играть/);
  assert.equal(s.state.players.length, 4);
});
