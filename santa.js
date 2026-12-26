// Вся логика игры. Про сеть и файлы не знает: api и save передаются снаружи.
import { randomInt } from 'node:crypto';
import { findLink, hasLink, isWishDeck, onlyLink } from './links.js';

// Втроём каждый вычислит все пары, зная только свою. Вчетвером уже нет.
export const MIN_PLAYERS = 4;
const MAX_NAME = 40;
const MAX_WISH = 500;
const MAX_ATTEMPTS = 5;
const LOCK_MS = 10 * 60 * 1000;
const MAX_LIST = 3000; // Telegram не принимает сообщения длиннее 4096 символов
const KICK_PAGE = 50; // и больше 100 кнопок
const WISHDECK = 'https://www.wishdeck.com/ru'; // бесплатный сервис вишлистов
const CONFETTI = '5046509860389126442'; // эффект 🎉 на весь экран

export const emptyState = () => ({
  admins: [],
  panels: {}, // { [id админа]: id сообщения с панелью }
  awaiting: {}, // { [id]: 'name' | 'wish' | 'link' | 'firstLink' } — чего ждём; firstLink — второй шаг записи
  step2: {}, // { [id]: [номера сообщений] } — «Шаг 2 из 2» и подсказки к нему, удаляются после записи
  drafts: {}, // { [id]: имя } — назвались, но ещё не написали пожелание, поэтому не в игре
  players: [], // { id, name, wish, link }, заполнено хотя бы одно из wish и link
  draw: null, // { [id дарителя]: id получателя }
  delivered: [],
});

// Мешаем, пока хоть кто-то попадает сам на себя. Так все допустимые расклады
// равновероятны, и по своей паре нельзя ничего точно узнать о чужих.
export function makeDraw(ids) {
  if (ids.length < MIN_PLAYERS) throw new Error('Слишком мало участников');
  const a = [...ids];
  do {
    for (let i = a.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
  } while (a.some((id, i) => id === ids[i]));
  return Object.fromEntries(ids.map((id, i) => [id, a[i]]));
}

export function people(n) {
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  return `${n} ${few ? 'человека' : 'человек'}`;
}

const normalize = (s) => s.normalize('NFC').trim().toLowerCase();
const DIMA = /^(д[иі]м(а|ка|он|ас|очка)|дм[иі]тр(ий|ии|ік|ик|о)|митя|d[iy]m(a|ka|on)|dm[iy]tr(y|i|iy|yi|yy|ii|ij|o)|mitya)$/;

// Дима и Дмитрий — одно имя. Возвращает остальные слова («к» для «Дима К.») или null, если это не Дима.
function dimaSurname(name) {
  const words = name.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const i = words.findIndex((word) => DIMA.test(word));
  return i < 0 ? null : words.toSpliced(i, 1).join(' ');
}

const clean = (s) => s.replace(/[\p{Cc}\s]+/gu, ' ').trim();
const ADMIN_COMMANDS = [
  { command: 'start', description: '🎄 Моя игра' },
  { command: 'admin', description: '👑 Панель админа' },
  { command: 'stats', description: '📊 Кто записался' },
];

const button = (text, data) => [{ text, callback_data: data }];
const linkButton = (text, url) => [{ text, url }];

// Сколько поместится, остальное считаем: «…и ещё 12».
function fit(items, separator) {
  let text = '';
  for (const [i, item] of items.entries()) {
    const next = text + (i ? separator : '') + item;
    if (next.length > MAX_LIST) return `${text}${separator}…и ещё ${items.length - i}`;
    text = next;
  }
  return text;
}

const keyboard = (...rows) => ({ reply_markup: { inline_keyboard: rows } });

export function createSanta({ config, state, api, save, now = Date.now }) {
  const attempts = new Map();
  const greeted = new Map(); // { id: номер сообщения «Пароль верный» } — написанное раньше него не ответ на вопрос

  const player = (id) => state.players.find((p) => p.id === id);
  const budget = config.budget ? `💰 Бюджет подарка: ${config.budget}` : '';
  const isAdmin = (id) => state.admins.includes(id);
  const send = (id, text, extra = {}) => 
    // Превью выключено: иначе картинка вишлиста выдала бы имя, спрятанное под спойлер.
    api('sendMessage', { chat_id: id, text, link_preview_options: { is_disabled: true }, ...extra });

  function setAwaiting(id, what) {
    if (what) state.awaiting[id] = what;
    else delete state.awaiting[id];
    save();
  }

  // --- пароли ---

  function lockedMinutes(id) {
    const until = attempts.get(id)?.until ?? 0;
    return until > now() ? Math.ceil((until - now()) / 60000) : 0;
  }

  // Возвращает подошедший пароль или undefined. Ошибки считаются вместе для обоих паролей.
  function checkPassword(id, input, ...allowed) {
    const match = allowed.find((password) => normalize(input) === normalize(password));
    if (match !== undefined) {
      attempts.delete(id);
      return match;
    }
    const count = (attempts.get(id)?.count ?? 0) + 1;
    attempts.set(id, count >= MAX_ATTEMPTS ? { count: 0, until: now() + LOCK_MS } : { count, until: 0 });
    return undefined;
  }

  // --- экраны админа ---

  function panelView(adminId) {
    const n = state.players.length;
    const lines = state.players.map((p, i) => {
      const mark = state.draw ? (state.delivered.includes(p.id) ? ' ✅' : ' ⚠️ не доставлено') : '';
      return `${i + 1}. ${p.name}${mark}`;
    });
    const list = fit(lines, '\n');

    if (state.draw) {
      const allDelivered = state.players.every((p) => state.delivered.includes(p.id));
      return {
        text: `🎄 Тайный Санта: жеребьёвка прошла\n\n${list}\n\n${allDelivered ? '🎉 Все узнали, кому дарят подарок!' : 'Сообщения дошли не всем.'}`,
        ...keyboard(...(allDelivered ? [] : [button('📨 Отправить ещё раз', 'resend')])),
      };
    }

    const rows = [];
    if (n >= MIN_PLAYERS) rows.push(button(`🎲 Рассортировать (${n})`, 'sort'));
    if (!player(adminId) && !state.awaiting[adminId]) rows.push(button('🙋 Записать себя', 'join'));
    if (n) rows.push(button('🚫 Убрать участника', 'kicklist'));
    const hint =
      n >= MIN_PLAYERS
        ? 'Когда все запишутся, жми «Рассортировать».'
        : `Кнопка «Рассортировать» появится, когда запишутся хотя бы ${MIN_PLAYERS} человека.`;
    return { text: `🎄 Тайный Санта\nВ игре: ${people(n)}\n\n${list || 'Пока никого ☃️'}\n\n${hint}`, ...keyboard(...rows) };
  }

  function confirmView() {
    const n = state.players.length;
    const pending = Object.keys(state.awaiting).filter((id) => !player(Number(id))).length;
    const warning = pending ? `\n\n✍️ Ещё записываются: ${pending}. Может, подождать?` : '';
    return {
      text: `🎲 Играем таким составом: ${people(n)}?\n\n${fit(state.players.map((p) => p.name), ', ')}${warning}\n\nПосле жеребьёвки записаться будет нельзя.`,
      ...keyboard(button('🎅 Да, поехали!', `go:${n}`), button('← Назад', 'panel')),
    };
  }

  function kickView(page) {
    const start = page * KICK_PAGE;
    const rows = state.players.slice(start, start + KICK_PAGE).map((p) => button(`❌ ${p.name}`, `kick:${p.id}`));
    if (page > 0) rows.push(button('⬅️ Предыдущие', `kicklist:${page - 1}`));
    if (start + KICK_PAGE < state.players.length) rows.push(button('➡️ Следующие', `kicklist:${page + 1}`));
    return { text: 'Кого убрать из игры?', ...keyboard(...rows, button('← Назад', 'panel')) };
  }

  // Держим у админа одну свежую панель: старую удаляем, чтобы кнопки не копились.
  async function sendPanel(id, headline = '') {
    const view = panelView(id);
    const old = state.panels[id];
    const message = await send(id, headline ? `${headline}\n\n${view.text}` : view.text, { reply_markup: view.reply_markup });
    state.panels[id] = message?.message_id;
    save();
    if (old) await api('deleteMessage', { chat_id: id, message_id: old }).catch(() => {});
  }

  async function tellAdmins(headline, except) {
    for (const id of state.admins) if (id !== except) await sendPanel(id, headline).catch(() => {});
  }

  // Экран мог не измениться или уже удалён: это не повод ронять обработку.
  const show = (message, view) =>
    api('editMessageText', { chat_id: message.chat.id, message_id: message.message_id, ...view }).catch(() => {});

  // --- экраны участника ---

  // Запоминаем сообщения второго шага, чтобы потом убрать их вместе с ненужными кнопками.
  async function sendStep2(id, text, extra) {
    const message = await send(id, text, extra);
    if (!message?.message_id) return;
    (state.step2[id] ??= []).push(message.message_id);
    save();
  }

  async function clearStep2(id) {
    const old = state.step2[id];
    if (!old) return;
    delete state.step2[id];
    save();
    for (const messageId of old) await api('deleteMessage', { chat_id: id, message_id: messageId }).catch(() => {});
  }

  async function sendCard(p, headline) {
    await send(
      p.id,
      `${headline}\n\n🎄 Имя: ${p.name}\n💭 Пожелание: ${p.wish || 'смотри вишлист'}\n🔗 Вишлист: ${p.link || 'нет ссылки'}${budget && `\n${budget}`}\n\nВсего в игре: ${people(state.players.length)}. Когда начнётся жеребьёвка, я напишу, кому ты даришь подарок 🤫`,
      keyboard(
        button('✏️ Изменить имя', 'name'),
        button('💭 Изменить пожелание', 'wish'),
        button(p.link ? '🔗 Изменить ссылку' : '🔗 Добавить ссылку на вишлист', 'link'),
      ),
    );
    await clearStep2(p.id); // только после карточки: если она не дойдёт, вопрос останется на экране
    // Админ, который записался, но панели ещё не видел (даже если вместо второго шага менял имя).
    if (isAdmin(p.id) && !state.panels[p.id]) {
      await sendPanel(p.id, '👑 А это твоя панель, открыть её снова: /admin\nО новых участниках я буду писать. Чужие пары и пожелания не покажу: ты играешь наравне со всеми 🤫');
    }
  }

  const askName = (id, text) => {
    setAwaiting(id, 'name');
    const current = player(id)?.name ?? state.drafts[id];
    return send(id, text, current ? keyboard(button(`Оставить «${current}»`, 'keep')) : {});
  };

  // Запись идёт в два шага: пожелание и (по желанию) ссылка. Поздравляем только в конце.
  const askWish = (id, headline = '', bold = '') => {
    setAwaiting(id, 'wish');
    if (player(id)) return send(id, `${headline}💭 Напиши новое пожелание:${budget && `\n\n${budget}`}`, keyboard(button('Оставить как было', 'keep')));
    return send(
      id,
      `${headline}💭 Шаг 1 из 2. Что тебе подарить?\n\nНапиши пару слов: что тебя порадует, а что лучше не дарить 🙂 Это увидит только твой Санта.${budget && `\n\n${budget}`}`,
      {
        ...keyboard(button('✏️ Изменить имя', 'name')),
        ...(bold && { entities: [{ type: 'bold', offset: headline.indexOf(bold), length: bold.length }] }),
      },
    );
  };

  const wishDeckHint = '\n\nНет вишлиста? Его можно бесплатно собрать на WishDeck.';
  const wishDeckButton = linkButton('✨ Создать вишлист на WishDeck', WISHDECK);

  const askFirstLink = (id) => {
    setAwaiting(id, 'firstLink');
    return sendStep2(
      id,
      `👍 Записал!\n\n🔗 Шаг 2 из 2, необязательный. Пришли ссылку на вишлист или на конкретный подарок.${wishDeckHint}`,
      keyboard(wishDeckButton, button('Пропустить', 'keep')),
    );
  };

  const askLink = (p) => {
    setAwaiting(p.id, 'link');
    const rows = p.link
      ? [button('Оставить как было', 'keep'), ...(p.wish ? [button('🗑 Убрать ссылку', 'unlink')] : [])]
      : [wishDeckButton, button('Оставить без ссылки', 'keep')];
    return send(p.id, `🔗 Пришли ссылку на вишлист или на конкретный подарок.${p.link ? '' : wishDeckHint}`, keyboard(...rows));
  };

  async function finishSignUp(p) {
    setAwaiting(p.id, null);
    const hadPanel = state.panels[p.id];
    await sendCard(p, `🎉 Готово, ${p.name}, ты в игре!`);
    if (isAdmin(p.id) && hadPanel) await sendPanel(p.id); // в старой панели его ещё нет
  }

  // --- результат жеребьёвки ---

  async function sendResult(p) {
    const receiver = player(state.draw[p.id]);
    let text = `🎅 Хо-хо-хо, ${p.name}!\n\nЖеребьёвка прошла, и ты Тайный Санта для…\n\n🎁 `;
    const entities = [];
    const spoiler = (s) => {
      entities.push({ type: 'spoiler', offset: text.length, length: s.length });
      text += s;
    };
    spoiler(receiver.name);
    if (receiver.wish) {
      text += '\n\n💭 Пожелание: ';
      spoiler(receiver.wish);
    }
    if (receiver.link) {
      text += '\n\n🔗 Вишлист: ';
      entities.push({ type: 'text_link', offset: text.length, length: receiver.link.length, url: receiver.link });
      spoiler(receiver.link);
      if (isWishDeck(receiver.link)) {
        text += '\n💡 На WishDeck подарок можно тайно забронировать: другие увидят, что он занят, а получатель не узнает, кто его выбрал.';
      }
    }
    if (budget) text += `\n\n${budget}`;
    text += '\n\nНажми на скрытый текст, чтобы его увидеть. И никому ни слова 🤫';

    try {
      await send(p.id, text, { entities, message_effect_id: CONFETTI });
    } catch (e) {
      // Салют — украшение: если Telegram его не принял, шлём без него.
      if (e.code !== 400) throw e;
      await send(p.id, text, { entities });
    }
    if (!state.delivered.includes(p.id)) {
      state.delivered.push(p.id);
      save();
    }
  }

  async function deliver(adminId) {
    const failed = [];
    for (const p of state.players) {
      if (state.delivered.includes(p.id)) continue;
      try {
        await sendResult(p);
      } catch {
        failed.push(p.name);
      }
    }
    if (!failed.length) return;
    await send(
      adminId,
      `⚠️ Не удалось написать: ${fit(failed, ', ')}.\nСкорее всего, бот у них заблокирован. Пусть разблокируют его и нажмут /start, тогда он покажет результат. Или нажми «Отправить ещё раз» на панели.`,
    );
  }

  // --- сообщения ---

  async function onStart(id) {
    const p = player(id);
    if (p && state.draw) return sendResult(p);
    if (state.draw) return isAdmin(id) ? sendPanel(id) : send(id, 'Жеребьёвка уже прошла, записаться нельзя 😔');
    if (p) {
      if (state.awaiting[id] === 'firstLink') return finishSignUp(p);
      setAwaiting(id, null);
      return sendCard(p, 'Ты в игре!');
    }
    if (state.awaiting[id] === 'name') return send(id, '✍️ Напиши своё имя:');
    if (state.awaiting[id] === 'wish') return askWish(id, `Продолжим, ${state.drafts[id]}!\n\n`);
    if (isAdmin(id)) return sendPanel(id);
    return send(id, '🎅 Хо-хо-хо! Это «Тайный Санта».\n\nКаждый дарит подарок одному человеку, а кто чей Санта, остаётся секретом.\n\n🔑 Введи пароль, чтобы войти в игру:');
  }

  // Только числа и имена: пожелания, ссылки и пары админ видеть не должен.
  function sendStats(id) {
    const { players, awaiting, draw, delivered } = state;
    const signingUp = Object.keys(awaiting).filter((key) => !player(Number(key))).length;
    const received = players.filter((p) => delivered.includes(p.id)).length;
    const names = fit(players.map((p, i) => `${i + 1}. ${p.name}`), '\n');
    const lines = [
      `✅ Записались: ${people(players.length)}`,
      ...(draw ? [] : [`⏳ Ещё записываются: ${signingUp}`]),
      draw ? `🎲 Жеребьёвка прошла, сообщение получили ${received} из ${players.length}` : '🎲 Жеребьёвки ещё не было',
    ];
    return send(id, `📊 Статистика\n\n${lines.join('\n')}\n\n${names || 'Пока никого ☃️'}`);
  }

  async function onAdmin(id, arg, from) {
    if (isAdmin(id)) return sendPanel(id);
    const minutes = lockedMinutes(id);
    if (minutes) return send(id, `Слишком много попыток. Попробуй через ${minutes} мин.`);
    if (!arg) return send(id, 'Напиши так: /admin пароль');
    if (!checkPassword(id, arg, config.adminPassword)) return send(id, 'Неверный пароль админа.');
    return becomeAdmin(id, from);
  }

  async function becomeAdmin(id, from) {
    state.admins.push(id);
    save();
    // Команды админа видны в меню только ему. Это удобство: без него всё тоже работает.
    await api('setMyCommands', { commands: ADMIN_COMMANDS, scope: { type: 'chat', chat_id: id } }).catch(() => {});
    if (!player(id) && !state.draw && !state.awaiting[id]) {
      return signUp(id, from, '👑 Привет, админ! Ты тоже играешь, поэтому сначала запишемся, а потом я открою панель.\n\n');
    }
    await sendPanel(id, '👑 Теперь ты админ! Открыть панель снова: /admin\nО новых участниках я буду писать. Чужие пары и пожелания не покажу: ты играешь наравне со всеми 🤫');
    if (!player(id) && !state.draw) return onStart(id); // напоминаем, на чём остановилась запись
  }

  // Подставляем имя из профиля Telegram. Если оно не подходит, просим написать своё.
  async function signUp(id, from, hello = '') {
    const first = clean(from?.first_name ?? '');
    const full = clean(`${first} ${from?.last_name ?? ''}`);
    // Если полный тёзка уже играет, одно имя без фамилии только запутает: пусть человек уточнит сам.
    const options = isTaken(id, full) ? [] : [full, first];
    const name = options.find((n) => /[\p{L}\p{N}]/u.test(n) && !nameProblem(id, n));
    if (!name) {
      const dima = dimaProblem(id, full);
      if (dima) return askName(id, `${hello}✍️ ${dima}`);
      const taken = full && isTaken(id, full) ? `Имя «${full}» из твоего профиля уже занято.\n\n` : '';
      return askName(id, `${hello}${taken}✍️ Как тебя зовут? Напиши так, чтобы Санта точно тебя узнал:`);
    }
    state.drafts[id] = name;
    const bold = `Записываю тебя как «${name}»`;
    return askWish(id, `${hello}✍️ ${bold}, имя взял из твоего профиля.\n\n`, bold);
  }

  function otherNames(id) {
    const all = [...state.players.map((p) => [p.id, p.name]), ...Object.entries(state.drafts)];
    return all.filter(([other]) => Number(other) !== id).map(([, name]) => name);
  }

  const isTaken = (id, name) => otherNames(id).some((other) => normalize(other) === normalize(name));

  // Второго Диму или Дмитрия просим добавить первую букву фамилии, чтобы их не перепутали.
  function dimaProblem(id, name) {
    const surname = dimaSurname(name);
    if (surname === null) return null;
    const others = otherNames(id).map(dimaSurname).filter((other) => other !== null);
    if (!others.length) return null;
    if (!/\p{L}/u.test(surname)) {
      return 'Дима или Дмитрий в игре уже есть. Добавь к имени первую букву фамилии, чтобы вас не перепутали. Например: Дима К.';
    }
    // Если Дима на ту же букву уже есть, одной буквы мало: просим фамилию целиком.
    const unclear = (other) => other === surname || (surname.length === 1 && other.startsWith(surname));
    return others.some(unclear) ? 'Дима на ту же букву уже есть. Напиши фамилию целиком или добавь прозвище:' : null;
  }

  // Человек не увидел ответа и ввёл пароль ещё раз: это не имя и не пожелание.
  function isPasswordAgain(id, text) {
    const typed = normalize(text);
    return typed === normalize(config.gamePassword) || (isAdmin(id) && typed === normalize(config.adminPassword));
  }

  function nameProblem(id, name) {
    if (isPasswordAgain(id, name)) {
      return 'Пароль уже принят 👍 Теперь напиши своё имя:';
    }
    if (!name || name.length > MAX_NAME) return `Имя должно быть не длиннее ${MAX_NAME} символов. Попробуй ещё раз:`;
    const dima = dimaProblem(id, name);
    if (dima) return dima;
    if (isTaken(id, name)) return `Имя «${name}» уже занято. Добавь фамилию или прозвище, чтобы вас не перепутали:`;
    return null;
  }

  async function onName(id, raw) {
    const name = clean(raw);
    const problem = nameProblem(id, name);
    if (problem) return send(id, problem);

    const existing = player(id);
    if (existing) {
      existing.name = name;
      setAwaiting(id, null);
      return sendCard(existing, '✅ Имя изменено!');
    }
    state.drafts[id] = name;
    return askWish(id, `Приятно познакомиться, ${name}!\n\n`);
  }

  async function onWish(id, raw) {
    if (isPasswordAgain(id, raw)) return askWish(id, '🔓 Пароль уже принят 👍\n\n');
    const link = onlyLink(raw);
    const wish = link ? '' : clean(raw);
    if (!link && !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(wish)) return send(id, 'Напиши хотя бы пару слов, чтобы Санте было проще 🙏');
    if (wish.length > MAX_WISH) return send(id, `Пожелание должно быть не длиннее ${MAX_WISH} символов. Попробуй короче:`);

    const existing = player(id);
    if (existing) {
      if (link) existing.link = link;
      else existing.wish = wish;
      setAwaiting(id, null);
      return sendCard(existing, '✅ Записал! Передам твоему Санте.');
    }

    // Пожелание обязательно, поэтому человек попадает в игру только здесь.
    const p = { id, name: state.drafts[id], wish, link };
    state.players.push(p);
    delete state.drafts[id];
    save();
    // Сначала сообщаем админам: сбой у участника не должен скрыть новичка.
    await tellAdmins(`🎉 Новый участник: ${p.name}!`, id);
    return link || hasLink(wish) ? finishSignUp(p) : askFirstLink(id);
  }

  async function onLink(id, raw) {
    const link = findLink(raw);
    const first = state.awaiting[id] === 'firstLink';
    if (!link) return (first ? sendStep2 : send)(id, 'Не похоже на ссылку 🤔 Скопируй её целиком, она начинается с https://', keyboard(button(first ? 'Пропустить' : 'Оставить как было', 'keep')));
    const p = player(id);
    p.link = link;
    if (first) return finishSignUp(p);
    setAwaiting(id, null);
    return sendCard(p, '✅ Ссылку сохранил! Передам твоему Санте.');
  }

  async function onPassword(id, text, from) {
    const minutes = lockedMinutes(id);
    if (minutes) return send(id, `Слишком много попыток. Попробуй через ${minutes} мин.`);
    api('sendChatAction', { chat_id: id, action: 'typing' }).catch(() => {}); // «печатает…», пока проверяем
    const match = checkPassword(id, text, config.gamePassword, config.adminPassword);
    if (match === undefined) return send(id, '🙅 Неверный пароль. Попробуй ещё раз:');
    const reply = await (match === config.adminPassword ? becomeAdmin(id, from) : signUp(id, from, '🔓 Пароль верный!\n\n'));
    if (reply?.message_id) greeted.set(id, reply.message_id);
  }

  async function onMessage({ chat, from, text, message_id: messageId }) {
    if (chat.type !== 'private') return;
    const id = chat.id;
    // Запретить писать в Telegram нельзя, поэтому пропускаем то, что отправили, пока проверялся пароль.
    if (messageId < greeted.get(id) && !text?.trim().startsWith('/')) return;
    if (!text) return send(id, 'Я понимаю только текст 🙂');

    const [, command, arg] = text.trim().match(/^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/) ?? [];
    if (command === 'admin') return onAdmin(id, arg.trim(), from);
    if (command === 'stats' && isAdmin(id)) return sendStats(id);
    if (command || state.draw) return onStart(id);
    if (state.awaiting[id] === 'name') return onName(id, text);
    if (state.awaiting[id] === 'wish') return onWish(id, text);
    if (['link', 'firstLink'].includes(state.awaiting[id])) return onLink(id, text);
    if (player(id) || isAdmin(id)) return onStart(id);
    return onPassword(id, text, from);
  }

  // --- кнопки ---

  async function onPlayerButton(id, action, answer) {
    const p = player(id);
    if (state.draw && p) return answer('Жеребьёвка уже прошла, ничего изменить нельзя.');
    if (!p) {
      // Назвался, но ещё без пожелания: пока можно только поправить имя.
      if (!state.drafts[id] || !['name', 'keep'].includes(action)) return answer('Сначала войди в игру: /start');
      await answer();
      if (action === 'name') return askName(id, '✍️ Напиши новое имя:');
      return state.awaiting[id] === 'name' ? askWish(id, `Хорошо, оставляем «${state.drafts[id]}».\n\n`) : undefined;
    }
    await answer();
    if (action === 'name') return askName(id, '✍️ Напиши новое имя:');
    if (action === 'wish') return askWish(id);
    if (action === 'link') return askLink(p);
    if (action === 'unlink' && p.link) {
      if (!p.wish) return askWish(id, 'Сначала напиши пожелание словами, чтобы Санта не остался без подсказки.\n\n');
      p.link = null;
      setAwaiting(id, null);
      return sendCard(p, '🗑 Ссылку убрал.');
    }
    if (state.awaiting[id] === 'firstLink') return finishSignUp(p);
    if (!state.awaiting[id]) return; // старая кнопка
    setAwaiting(id, null);
    return sendCard(p, '👌 Хорошо!');
  }

  async function onAdminButton(from, action, arg, message, answer) {
    const { id } = from;
    if (action === 'resend' && state.draw) {
      await answer();
      await deliver(id);
      return show(message, panelView(id));
    }
    if (state.draw) {
      if (action !== 'panel') await answer('Жеребьёвка уже проведена.');
      else await answer();
      return show(message, panelView(id));
    }

    if (action === 'join') {
      await answer();
      if (!player(id)) return signUp(id, from);
    }
    if (action === 'kicklist') {
      await answer();
      return show(message, kickView(Math.max(0, Number.parseInt(arg, 10) || 0)));
    }
    if (action === 'kick') {
      const p = player(Number(arg));
      await answer();
      if (p) {
        state.players = state.players.filter((x) => x !== p);
        setAwaiting(p.id, null);
        await clearStep2(p.id);
        await send(p.id, 'Организатор убрал тебя из игры. Если это ошибка, напиши ему.').catch(() => {});
      }
      return show(message, panelView(id));
    }
    if ((action === 'sort' || action === 'go') && !player(id)) {
      await answer('Сначала запиши себя: ты тоже играешь!');
      return show(message, panelView(id));
    }
    if (action === 'sort' && state.players.length >= MIN_PLAYERS) {
      await answer();
      return show(message, confirmView());
    }
    if (action === 'go') {
      const n = state.players.length;
      if (n < MIN_PLAYERS || n !== Number(arg)) {
        await answer('Состав изменился. Проверь список ещё раз.');
        return show(message, panelView(id));
      }
      await answer();
      // Сначала сохраняем: если бот упадёт посреди рассылки, пары не изменятся.
      state.draw = makeDraw(state.players.map((p) => p.id));
      state.awaiting = {};
      state.step2 = {};
      state.drafts = {};
      save();
      await show(message, { text: '🥁 Трясу шапку с именами и рассылаю письма…' });
      await deliver(id);
      return show(message, panelView(id));
    }
    await answer();
    return show(message, panelView(id));
  }

  async function onButton({ id: queryId, from, data = '', message }) {
    const answer = (text) =>
      api('answerCallbackQuery', { callback_query_id: queryId, ...(text && { text, show_alert: true }) }).catch(() => {});
    if (!message) return answer();

    const [action, arg] = data.split(':');
    if (['name', 'wish', 'link', 'unlink', 'keep'].includes(action)) return onPlayerButton(from.id, action, answer);
    if (!isAdmin(from.id)) return answer('Эта кнопка только для организатора.');
    return onAdminButton(from, action, arg, message, answer);
  }

  return async function handleUpdate(update) {
    if (update.message) return onMessage(update.message);
    if (update.callback_query) return onButton(update.callback_query);
  };
}
