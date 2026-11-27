const registry = new URL('https://nskpravo.info/docs/');
const registryQuery = 'О закреплении муниципальных образовательных организаций';
const schools = [
  new URL('https://www.s-82.ru/roditelyam/priem-v-1y-klass'),
  new URL('https://xn--220-5cd3cgu2f.xn--p1ai/spisok-vsekh-kategorij/2-uncategorised/216-prijom-v-pervyj-klass'),
  new URL('https://school138.edusite.ru/sveden/vacant2.html'),
  new URL('https://153nsk.ru/priyom-v-shkolu/'),
  new URL('https://lit.nios.ru/поступающим/')
];

const russianDate = '\\d{2}\\.\\d{2}\\.\\d{4}';

function toIsoDate(value) {
  const date = value.split('.').reverse().join('-');
  const parsed = new Date(date);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`Некорректная дата ${value}`);
  }
  return date;
}

function decodeHtml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (!name.startsWith('#')) {
      return {nbsp: ' ', quot: '"', amp: '&', laquo: '«', raquo: '»', ndash: '–', mdash: '—', numero: '№'}[name] ?? entity;
    }
    const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function plainText(html) {
  return decodeHtml(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function readLinks(html, page) {
  const links = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(match[1]);
    if (!href) continue;
    const url = new URL(decodeHtml(href[2]), page);
    if (url.hostname === page.hostname && url.protocol === 'http:') url.protocol = 'https:';
    links.push({url, title: plainText(match[2]), start: match.index, end: match.index + match[0].length});
  }
  return links;
}

function readActIdentity(title, headerOnly = false) {
  const prefix = /постановлени[ея]\s+мэри[ия]\s+(?:города\s+|г\.\s*)?новосибирска\s*/iu;
  const match = title.match(prefix);
  if (!match || /проект\s+постановления/iu.test(title)) return null;
  const text = title.slice(match.index + match[0].length);
  const header = headerOnly ? text.split(/\s+(?:[«“"]|(?:о|об)\s)/iu, 1)[0] : text;
  const firstDate = new RegExp(`(?:от\\s*)?(${russianDate})\\s*(?:г(?:ода)?\\.?\\s*)?[№N]\\s*(\\d+)`, 'iu').exec(header);
  const firstNumber = new RegExp(`[№N]\\s*(\\d+)\\s*от\\s*(${russianDate})`, 'iu').exec(header);
  if (!firstDate && !firstNumber) return null;
  const useNumber = firstNumber && (!firstDate || firstNumber.index < firstDate.index);
  const [, date, number] = useNumber ? [null, firstNumber[2], firstNumber[1]] : firstDate;
  return {date: toIsoDate(date), number};
}

function relevantTitle(title) {
  return /22\.01\.2019\s*[№N]\s*202(?!\d)/iu.test(title) ||
    (/закреплен[иеия]+/iu.test(title) && /(?:территори|муниципальных\s+образовательных)/iu.test(title));
}

function isPdf(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && /\.pdf$/i.test(url.pathname);
}

export function readRegistryPage(html) {
  const links = readLinks(html, registry);
  const documents = [];
  const publicationDates = [];
  for (const [index, link] of links.entries()) {
    if (link.url.origin !== registry.origin || !link.title || /^скачать/iu.test(link.title)) continue;
    const candidate = /^постановлени[ея]\s+мэри/iu.test(link.title) && relevantTitle(link.title);
    const download = links[index + 1];
    if (!isPdf(link.url) || download?.url.href !== link.url.href || !/^скачать/iu.test(download.title)) {
      if (candidate) throw new Error('В реестре найдена неполная карточка поправки');
      continue;
    }
    const metadata = plainText(html.slice(link.end, download.start));
    const dates = metadata.match(new RegExp(russianDate, 'g')) ?? [];
    if (dates.length !== 1) throw new Error('Не удалось определить дату публикации в реестре');
    const publishedOn = toIsoDate(dates[0]);
    publicationDates.push(publishedOn);
    if (!candidate) continue;
    const document = readActIdentity(link.title, true);
    if (document) {
      documents.push({...document, publishedOn, url: link.url.href, accessible: /версия для слабовидящих/iu.test(link.title)});
    } else {
      throw new Error('В реестре найдена поправка с нераспознанными реквизитами');
    }
  }
  if (!publicationDates.length || publicationDates.some((date, index) => index && date > publicationDates[index - 1])) {
    throw new Error('Реестр вернул неполный или несортированный список документов');
  }
  return {documents, newest: publicationDates[0], oldest: publicationDates.at(-1)};
}

export function readSchoolPage(html, page) {
  const documents = [];
  for (const link of readLinks(html, page)) {
    if (!relevantTitle(link.title)) continue;
    const document = readActIdentity(link.title);
    if (document) documents.push({...document, url: link.url.origin === page.origin && isPdf(link.url) ? link.url.href : null});
  }
  return documents;
}

export function mergeRegistryDocuments(documents) {
  const byAct = new Map();
  for (const item of documents) {
    const key = `${item.date}:${item.number}`;
    const previous = byAct.get(key);
    if (!previous) {
      byAct.set(key, {...item, urls: [item.url]});
      continue;
    }
    previous.publishedOn = [previous.publishedOn, item.publishedOn].sort()[0];
    if (previous.urls.includes(item.url)) continue;
    if (item.accessible) previous.urls.unshift(item.url);
    else previous.urls.push(item.url);
  }
  return [...byAct.values()].sort((a, b) => a.date.localeCompare(b.date) || Number(a.number) - Number(b.number));
}

export async function fetchPublic(url, accept) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(18000),
    redirect: 'error',
    headers: {Accept: accept}
  });
  if (!response.ok) throw new Error(`${url.hostname}: HTTP ${response.status}`);
  return response;
}

async function readRegistryThroughRelay(url) {
  const response = await fetch(`https://r.jina.ai/${url.href}`, {
    signal: AbortSignal.timeout(35000),
    redirect: 'error',
    headers: {Accept: 'application/json', 'X-Respond-With': 'html', 'X-Cache-Tolerance': '1800'}
  });
  if (!response.ok) throw new Error(`Резервное чтение реестра: HTTP ${response.status}`);
  const {data} = await response.json();
  const returned = data?.finalUrl ? new URL(data.finalUrl) : null;
  if (data?.httpStatus !== 200 || returned?.origin !== registry.origin || returned.pathname !== url.pathname ||
      returned.searchParams.toString() !== url.searchParams.toString() || typeof data.html !== 'string') {
    throw new Error('Резервный ответ не соответствует запросу к реестру');
  }
  return data.html;
}

async function readSchoolListings(fetchPage) {
  const results = await Promise.allSettled(schools.map(async page => {
    const html = await (await fetchPage(page, 'text/html')).text();
    return readSchoolPage(html, page);
  }));
  return results.filter(result => result.status === 'fulfilled').map(result => result.value);
}

export async function findSchoolPdfCopies(document, fetchPage = fetchPublic) {
  const records = (await readSchoolListings(fetchPage)).flat();
  return [...new Set(records.filter(item => item.date === document.date && item.number === document.number && item.url)
    .map(item => item.url))];
}

export async function findSchoolAmendments(trusted, fetchPage = fetchPublic, readRelay = readRegistryThroughRelay) {
  let relay = false;
  try {
    const documents = [];
    const pages = new Set();
    for (let page = 1; page <= 10; page++) {
      const url = new URL(registry);
      url.searchParams.set('namefilter', registryQuery);
      if (page > 1) url.searchParams.set('PAGEN_1', String(page));
      let html;
      if (!relay) {
        try {
          html = await (await fetchPage(url, 'text/html')).text();
        } catch (error) {
          console.warn(`Прямое чтение реестра не удалось: ${error.message}`);
          relay = true;
        }
      }
      if (relay) html = await readRelay(url);
      if (pages.has(html)) throw new Error('Реестр повторил предыдущую страницу');
      pages.add(html);
      const listing = readRegistryPage(html);
      documents.push(...listing.documents);
      const hasTrusted = documents.some(item => item.date === trusted.date && item.number === trusted.number);
      if (hasTrusted && listing.oldest < trusted.date) return {source: 'registry', documents: mergeRegistryDocuments(documents)};
    }
    throw new Error('Поиск в реестре не дошёл до последней известной поправки');
  } catch (error) {
    console.warn(`Реестр мэрии недоступен: ${error.message}`);
  }

  const confirmed = new Map();
  for (const listing of await readSchoolListings(fetchPage)) {
    const acts = new Map(listing.map(item => [`${item.date}:${item.number}`, item]));
    for (const [key, item] of acts) {
      const record = confirmed.get(key) ?? {...item, count: 0, urls: []};
      record.count++;
      if (item.url) record.urls.push(item.url);
      confirmed.set(key, record);
    }
  }
  const current = confirmed.get(`${trusted.date}:${trusted.number}`);
  const newer = [...confirmed.values()].filter(item => item.date > trusted.date ||
    (item.date === trusted.date && Number(item.number) > Number(trusted.number)));
  if (!newer.length && current?.count >= 2) return {source: 'schools', documents: []};
  if (!newer.length || newer.some(item => item.count < 2 || !item.urls.length)) {
    throw new Error('Поправки не удалось подтвердить на двух сайтах муниципальных школ');
  }
  return {source: 'schools', documents: newer.map(item => ({...item, url: item.urls[0]}))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(a.number) - Number(b.number))};
}
