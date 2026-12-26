// Достаёт ссылку из сообщения. Понимает и «Мой вишлист https://…», и просто «ozon.ru/t/abc».
const MAX_LINK = 500;

function toUrl(s) {
  const url = URL.parse(s);
  const ok = url && /^https?:$/.test(url.protocol) && !url.username && !url.password && /\.[^.\d]{2,}$/.test(url.hostname);
  return ok && url.href.length <= MAX_LINK ? url.href : null;
}

export const hasLink = (text) => /https?:\/\/\S/i.test(text);

export function findLink(text) {
  const full = text.match(/https?:\/\/\S+/i)?.[0].replace(/[.,;!)»"']+$/, '');
  if (full) return toUrl(full);
  const bare = text.trim();
  return /^[a-z\d-]+(\.[a-z\d-]+)+([/?#]\S*)?$/i.test(bare) ? toUrl(`https://${bare}`) : null;
}

export const isWishDeck = (link) => /^(www\.)?wishdeck\.com$/.test(URL.parse(link)?.hostname ?? '');

// Всё сообщение — одна ссылка, без других слов.
export const onlyLink = (text) => (/\s/.test(text.trim()) ? null : findLink(text));
