// Только для пробы (npm run demo): админ с одного телефона играет за разных участников.
import { emptyState } from './santa.js';

export const demoPlayers = [
  { id: -1, name: 'Снегурочка (тест)', wish: 'Тёплые варежки', link: 'https://www.wishdeck.com/ru' },
  { id: -2, name: 'Олень Рудольф (тест)', wish: 'Морковка и чай', link: null },
  { id: -3, name: 'Снеговик (тест)', wish: '', link: 'https://example.com/snowman' },
];

export const demoState = () => ({ ...emptyState(), players: structuredClone(demoPlayers) });

// У выдуманных участников отрицательные номера, у людей в Telegram положительные.
// Поэтому сыграть за настоящего человека нельзя.
export function createRoles({ state, api, createGame }) {
  const acting = new Map(); // чат админа → за кого он сейчас играет
  const menuShown = new Set(); // кому уже показали меню ролей
  let newcomers = 0;

  const isAdmin = (chat) => state.admins.includes(chat);
  const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? state.drafts[id] ?? 'новый участник';
  const roles = () => [...new Set([...state.players.map((p) => p.id), ...Object.keys(state.drafts).map(Number)])].filter((id) => id < 0);

  // Показываем только сообщения того, за кого сейчас играют, и подписываем их кнопкой.
  async function gameApi(method, params) {
    const id = params.chat_id;
    if (id === undefined) return api(method, params);
    if (id > 0) return acting.has(id) ? {} : api(method, params);
    const chat = [...acting].find(([, role]) => role === id)?.[0];
    if (!chat) return {};
    if (!['sendMessage', 'editMessageText'].includes(method)) return api(method, { ...params, chat_id: chat });
    const rows = [...(params.reply_markup?.inline_keyboard ?? []), [{ text: `🧪 Ты сейчас: ${nameOf(id)}. Сменить`, callback_data: 'roles' }]];
    return api(method, { ...params, chat_id: chat, reply_markup: { inline_keyboard: rows } });
  }

  const game = createGame(gameApi);

  const say = (id, text) =>
    game({ message: { chat: { id, type: 'private' }, from: { id, first_name: `Новичок ${-id - 100}` }, text } });

  const sendMenu = (chat) => {
    menuShown.add(chat);
    const role = (id, text) => [{ text, callback_data: `role:${id}` }];
    return api('sendMessage', {
      chat_id: chat,
      text: '🧪 Проба. За кого играть дальше?\n\nВернуться сюда можно в любой момент: /admin',
      reply_markup: {
        inline_keyboard: [
          role('me', '👑 За себя (админ)'),
          ...roles().map((id) => role(id, `👤 ${nameOf(id)}`)),
          role('new', '🆕 За нового участника'),
          role('reset', '🔄 Начать пробу заново'),
        ],
      },
    });
  };

  async function choose(chat, role) {
    if (role === 'reset') {
      acting.clear();
      menuShown.clear();
      newcomers = 0;
      Object.assign(state, demoState());
      return say(chat, '/start');
    }
    if (role === 'me') {
      acting.delete(chat);
      return say(chat, '/admin');
    }
    const id = role === 'new' ? -101 - newcomers++ : Number(role);
    if (role !== 'new' && !roles().includes(id)) return sendMenu(chat); // кнопка из прошлой пробы
    acting.set(chat, id);
    return say(id, '/start');
  }

  // Как только админ записался, один раз сами показываем меню: про /admin легко не догадаться.
  async function playAsSelf(chat, update) {
    await game(update);
    const signedUp = state.players.some((p) => p.id === chat) && !state.awaiting[chat];
    if (isAdmin(chat) && signedUp && !menuShown.has(chat)) await sendMenu(chat);
  }

  return async function handleUpdate(update) {
    const { message, callback_query: query } = update;
    const chat = query ? query.from.id : message?.chat.id;
    if (!isAdmin(chat)) return playAsSelf(chat, update);

    if (message && /^\/admin(@\w+)?$/.test(message.text?.trim() ?? '')) {
      acting.delete(chat);
      await game(update);
      return sendMenu(chat);
    }
    const [action, arg] = query?.data?.split(':') ?? [];
    if (action === 'roles' || action === 'role') {
      await api('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
      return action === 'role' ? choose(chat, arg) : sendMenu(chat);
    }

    const id = acting.get(chat);
    if (!id) return playAsSelf(chat, update);
    if (message) return say(id, message.text);
    return game({ callback_query: { ...query, from: { id }, message: query.message && { ...query.message, chat: { id } } } });
  };
}
