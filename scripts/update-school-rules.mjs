import {execFileSync} from 'node:child_process';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {fetchPublic, findSchoolAmendments, findSchoolPdfCopies} from './find-school-amendments.mjs';
import {parseSchoolAmendment} from './parse-school-amendment.mjs';
import {applySchoolAmendment, readSchoolRules, serializeSchoolRules} from './school-rules-state.mjs';

const rulesFile = new URL('../data/school-rules.js', import.meta.url);
const maxPdfBytes = 24 * 1024 * 1024;

function previousDate(date, days) {
  const result = new Date(date + 'T00:00:00Z');
  result.setUTCDate(result.getUTCDate() - days);
  return result.toISOString().slice(0, 10);
}

export async function readPdfText(url) {
  const response = await fetchPublic(new URL(url), 'application/pdf');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxPdfBytes) {
      await reader.cancel();
      throw new Error('Файл постановления превышает 24 МиБ');
    }
    chunks.push(value);
  }
  const pdf = Buffer.concat(chunks, size);
  if (pdf.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Ссылка не ведёт к PDF');
  return execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], {
    input: pdf, encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true
  });
}

async function readAmendment(document) {
  const errors = new Map();
  async function tryCopies(urls) {
    for (const url of urls) {
      if (errors.has(url)) continue;
      try {
        return {parsed: parseSchoolAmendment(await readPdfText(url), document), url};
      } catch (error) {
        errors.set(url, error.message);
      }
    }
    return null;
  }
  const result = await tryCopies(document.urls) ?? await tryCopies(await findSchoolPdfCopies(document));
  if (!result) {
    const details = [...errors].map(([url, message]) => `${url}: ${message}`).join('\n');
    throw new Error(`Не удалось прочитать постановление № ${document.number}\n${details}`);
  }
  return result;
}

export async function refreshSchoolRules(current, today, discover = findSchoolAmendments, parse = readAmendment) {
  const trusted = current.amendments.at(-1);
  const {source, documents} = await discover(trusted);
  const byAct = new Map(documents.map(document => [`${document.date}:${document.number}`, document]));
  if (current.pending) {
    const key = `${current.pending.date}:${current.pending.number}`;
    if (!byAct.get(key)?.publishedOn) byAct.set(key, current.pending);
  }
  const ordered = [...byAct.values()].sort((a, b) => a.date.localeCompare(b.date) || Number(a.number) - Number(b.number));
  let next = current;
  for (const document of ordered) {
    if (document.date < trusted.date || current.amendments.some(item =>
      item.date === document.date && item.number === document.number)) continue;
    if (document.date > today) throw new Error(`Дата постановления № ${document.number} ещё не наступила`);
    if (!document.publishedOn) {
      throw new Error(`Найдено постановление № ${document.number}. Дата его публикации в реестре не подтверждена.`);
    }
    const {parsed, url} = await parse(document);
    const updated = applySchoolAmendment(next, {...document, url}, parsed, today);
    if (updated === next) {
      console.log(`Постановление № ${document.number} ещё не вступило в силу.`);
      const pending = {number: document.number, date: document.date, url, publishedOn: document.publishedOn, urls: document.urls};
      return JSON.stringify(next.pending) === JSON.stringify(pending) ? next : {...next, pending};
    }
    console.log(`Применено постановление № ${document.number} от ${document.date}.`);
    next = {...updated, pending: null};
  }

  if (next !== current || current.checked?.source !== source || current.checked.date <= previousDate(today, 7)) {
    next = {...next, checked: {date: today, source}};
  }
  console.log(source === 'registry' ? 'Проверен реестр мэрии.' : 'Проверены публикации муниципальных школ.');
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && args[0] !== '--check')) {
      throw new Error('Запуск: node scripts/update-school-rules.mjs [--check]');
    }
    const source = await readFile(rulesFile, 'utf8');
    const current = readSchoolRules(source);
    const today = new Date().toLocaleDateString('sv-SE', {timeZone: 'Asia/Novosibirsk'});
    const next = await refreshSchoolRules(current, today);
    if (!args.length && next !== current) {
      const temporary = new URL(`./school-rules.${process.pid}.tmp`, rulesFile);
      try {
        await writeFile(temporary, serializeSchoolRules(next), {flag: 'wx'});
        await rename(temporary, rulesFile);
      } finally {
        await rm(temporary, {force: true});
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
