import {fetchPublic} from './find-school-amendments.mjs';
import {readPdfText as extractPdfText} from './update-school-rules.mjs';

const schoolListings = [
  'https://gus-18.edusite.ru/sveden/vacant2.html',
  'https://s-7-krglin.edusite.ru/sveden/document',
  'https://school58izd.edusite.ru/sveden/vacant',
  'https://baryshevo.edusite.ru/sveden/vacant'
];
const datePattern = '(\\d{2}\\.\\d{2}\\.\\d{4})';
const numberPattern = '(\\d+-(?:а)?па)(?![\\p{L}\\d/-])';
const dateThenNumber = new RegExp(`${datePattern}\\s*(?:г(?:ода)?\\.?\\s*)?(?:г\\.\\s*Новосибирск\\s+)?[№N]\\s*${numberPattern}`, 'iu');
const numberThenDate = new RegExp(`${numberPattern}\\s*от\\s*${datePattern}`, 'iu');
const subject = /(?:^|\s+)[«“"]?\s*(?:о\s+(?:закреплении|внесении\s+изменений)|об\s+изменении)/iu;
const draft = /(?:^|[^\p{L}])проект(?:а|у|ом)?(?=$|[^\p{L}])/iu;
const gazette = /официально\s+опубликован(?:о|а)?\s+в\s+(?:газете|специальном\s+выпуске\s+газеты)\s+[«“"]новосибирский район\s*-\s*территория развития[»”"]\s*[,()]?\s*(?:специальный выпуск\s+)?/giu;
const issueThenDate = new RegExp(`^№\\s*(\\d+)\\s*(?:,\\s*)?(?:от\\s+)?${datePattern}(?!\\d)`, 'iu');
const dateThenIssue = new RegExp(`^(?:от\\s+)?${datePattern}\\s*,?\\s*№\\s*(\\d+)(?![\\p{L}\\d/-])`, 'iu');
const maxHtmlLength = 1024 * 1024;

function normalize(text) {
  return text.replace(/[‐‑‒–—−]/g, '-').replace(/\s*-(?=\s*[аА]?[пП][аА](?!\p{L}))\s*/gu, '-')
    .replace(/\s+/g, ' ').trim();
}

function readIdentity(header) {
  const forward = dateThenNumber.exec(header);
  const reverse = numberThenDate.exec(header);
  if (!forward && !reverse) return null;
  const [dateValue, number] = reverse && (!forward || reverse.index < forward.index) ? [reverse[2], reverse[1]] : forward.slice(1);
  const date = isoDate(dateValue);
  return date ? {date, number: number.toLowerCase()} : null;
}

function isoDate(dateValue) {
  const date = dateValue.split('.').reverse().join('-');
  const parsed = new Date(date);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function relevantTitle(title) {
  return subject.test(title) && !draft.test(title) && /закрепл[её]н/iu.test(title) &&
    /территори/iu.test(title) && /новосибирского района/iu.test(title);
}

function decodeCaption(caption) {
  const entities = {nbsp: ' ', amp: '&', quot: '"', laquo: '«', raquo: '»', numero: '№', ndash: '–', mdash: '—'};
  return normalize(caption.replace(/<[^>]*>/g, ' ').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (!name.startsWith('#')) return entities[name.toLowerCase()] ?? entity;
    const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }));
}

function readGazetteCitations(text) {
  const citations = [];
  for (const phrase of text.matchAll(gazette)) {
    const details = text.slice(phrase.index + phrase[0].length);
    const issueFirst = issueThenDate.exec(details);
    const dateFirst = dateThenIssue.exec(details);
    const issue = issueFirst?.[1] ?? dateFirst?.[2];
    if (!issue) continue;
    const date = isoDate(issueFirst?.[2] ?? dateFirst[1]);
    if (date) citations.push({date, issue});
  }
  return citations;
}

function readListing(html, page) {
  const links = new Map();
  const rows = [...html.matchAll(/<li\b[^>]*>(?:(?!<\/?li\b)[\s\S])*<\/li\s*>/gi)];
  for (const anchor of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /(?:^|\s)href\s*=\s*(["'])(.*?)\1/i.exec(anchor[1]);
    if (!href) continue;
    const url = URL.parse(href[2], page);
    if (url?.origin !== page.origin || url.username || url.password || url.search ||
        !/^\/sveden\/files\/[\w.-]+\.pdf$/i.test(url.pathname)) continue;
    const title = decodeCaption(anchor[2]);
    if (!relevantTitle(title)) continue;
    const act = readIdentity(title.slice(0, title.search(subject)));
    url.hash = '';
    const row = rows.find(match => match.index <= anchor.index && anchor.index < match.index + match[0].length);
    const rowHasOneDocument = row && [...row[0].matchAll(/<a\b[^>]*\/sveden\/files\//gi)].length === 1;
    const citations = readGazetteCitations(rowHasOneDocument ? decodeCaption(row[0]) : title);
    const existing = links.get(url.href);
    links.set(url.href, {url, page: page.href, act: act ?? existing?.act, citations: [...(existing?.citations ?? []), ...citations]});
  }
  return [...links.values()];
}

function inspectPdf(text) {
  const firstPage = normalize(text.split('\f', 1)[0]);
  const heading = /^администрация новосибирского района новосибирской области постановление\s+/iu.exec(firstPage);
  if (!heading || draft.test(firstPage)) return null;
  const start = heading[0].length;
  const end = firstPage.slice(start).search(subject);
  if (end < 0 || !relevantTitle(firstPage.slice(start + end)) || !/постановляет\s*:/iu.test(firstPage)) return null;
  return readIdentity(firstPage.slice(start, start + end));
}

function compareActs(a, b) {
  return a.date.localeCompare(b.date) || Number.parseInt(a.number, 10) - Number.parseInt(b.number, 10);
}

function actKey(act) {
  return `${act.date}:${act.number}`;
}

async function identifyUnlabelled(entries, readPdfText) {
  const labelledFiles = new Map();
  for (const {url, act} of entries) {
    if (!act) continue;
    const matches = labelledFiles.get(url.pathname) ?? new Map();
    matches.set(actKey(act), act);
    labelledFiles.set(url.pathname, matches);
  }
  const unlabelled = [];
  for (const entry of entries.filter(item => !item.act)) {
    const matches = labelledFiles.get(entry.url.pathname);
    if (matches?.size === 1) {
      entry.act = matches.values().next().value;
      entry.citations = [];
    }
    else unlabelled.push(entry);
  }
  if (unlabelled.length > 16) throw new Error('Слишком много районных постановлений без реквизитов в списках школ');
  await Promise.allSettled(unlabelled.map(async entry => {
    const text = await readPdfText(entry.url.href);
    const act = inspectPdf(text);
    if (act) Object.assign(entry, {act, text});
  }));
}

async function readListingHtml(page, fetchPage, fetchRelay) {
  try {
    const response = await fetchPage(page, 'text/html');
    const html = await response.text();
    if (!response.ok || html.length > maxHtmlLength) throw new Error('Некорректный ответ школьного сайта');
    return html;
  } catch {
    const response = await fetchRelay(new URL(`https://r.jina.ai/${page.href}`), {
      signal: AbortSignal.timeout(25000),
      redirect: 'error',
      headers: {Accept: 'application/json', 'X-Respond-With': 'html', 'X-Cache-Tolerance': '1800'}
    });
    if (!response.ok) throw new Error(`Резервное чтение ${page.hostname}: HTTP ${response.status}`);
    const {data} = await response.json();
    if (data?.httpStatus !== 200 || typeof data.finalUrl !== 'string' || URL.parse(data.finalUrl)?.href !== page.href ||
        typeof data.html !== 'string' || data.html.length > maxHtmlLength) {
      throw new Error(`Резервный ответ не соответствует запросу к ${page.hostname}`);
    }
    return data.html;
  }
}

export async function findLozhokActs(trustedAct, {fetchPage = fetchPublic, readPdfText = extractPdfText, fetchRelay = fetch} = {}) {
  const results = await Promise.allSettled(schoolListings.map(async address => {
    const page = new URL(address);
    return readListing(await readListingHtml(page, fetchPage, fetchRelay), page);
  }));
  const entries = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  await identifyUnlabelled(entries, readPdfText);

  const acts = new Map();
  for (const {url, page, act, text, citations} of entries) {
    if (!act) continue;
    const key = actKey(act);
    const item = acts.get(key) ?? {...act, urls: [], origins: new Set(), citations: new Map()};
    item.origins.add(url.origin);
    for (const citation of citations) {
      if (citation.date < act.date) continue;
      const citationKey = `${citation.date}:${citation.issue}`;
      const record = item.citations.get(citationKey) ?? {...citation, sources: new Set()};
      record.sources.add(page);
      item.citations.set(citationKey, record);
    }
    if (text && !item.text) {
      item.text = text;
      item.urls.unshift(url.href);
    } else {
      item.urls.push(url.href);
    }
    acts.set(key, item);
  }
  const observed = [...acts.values()];
  if (!observed.some(item => item.origins.size >= 2 && (actKey(item) === actKey(trustedAct) || compareActs(item, trustedAct) > 0))) {
    throw new Error('Последнее известное или более новое районное постановление не подтверждено в списках двух школ');
  }
  const documents = observed.filter(item => compareActs(item, trustedAct) > 0).sort(compareActs).map(item => {
    const publication = item.citations.size === 1 ? item.citations.values().next().value : null;
    const verified = publication?.sources.size >= 2;
    return {
      number: item.number, date: item.date, url: item.urls[0], urls: item.urls,
      publishedOn: verified ? publication.date : null,
      ...(verified ? {publication: {issue: publication.issue, sources: [...publication.sources]}} : {}),
      ...(!verified && publication ? {reportedPublication: {date: publication.date, issue: publication.issue}} : {}),
      ...(item.citations.size > 1 ? {conflict: true} : {}),
      ...(item.text ? {text: item.text} : {})
    };
  });
  return {source: 'schools', documents};
}
