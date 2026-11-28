import {readFile, rename, rm, writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {findLozhokActs} from "./find-lozhok-acts.mjs";
import {parseLozhokAct} from "./parse-lozhok-act.mjs";
import {readPdfText} from "./update-school-rules.mjs";

const rulesFile = new URL("../data/lozhok-rules.js", import.meta.url);
const dataPrefix = "const lozhokRulesData = ";
const schoolPublicationOrigins = new Set([
  "https://gus-18.edusite.ru", "https://s-7-krglin.edusite.ru",
  "https://school58izd.edusite.ru", "https://baryshevo.edusite.ru"
]);

function isDay(value) {
  const date = new Date(value);
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function isAct(value) {
  return value && /^[1-9]\d*-(?:а)?па$/u.test(value.number) && isDay(value.date);
}

function safeUrl(value) {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.port) {
    throw new Error("Некорректная ссылка на районное постановление");
  }
  return url.href;
}

function sameAct(a, b) {
  return a?.number === b.number && a?.date === b.date;
}

function actIdentity({number, date}) {
  return {number, date};
}

function actKey(act) {
  return act.date + ":" + act.number;
}

function addDays(day, days) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function sameData(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function readLozhokRules(source) {
  const content = source.trim();
  if (!content.startsWith(dataPrefix) || !content.endsWith(";")) {
    throw new Error("Не удалось прочитать файл районного закрепления");
  }
  const data = JSON.parse(content.slice(dataPrefix.length, -1));
  if (!isAct(data.base) || !isAct(data.act) || data.base.date > data.act.date ||
      typeof data.school?.name !== "string" || !data.school.name.trim()) {
    throw new Error("Неполный файл районного закрепления");
  }
  safeUrl(data.act.url);
  return data;
}

export function serializeLozhokRules(data) {
  return dataPrefix + JSON.stringify(data, null, 2) + ";\n";
}

function publicationFromSchools(publication) {
  if (typeof publication?.issue !== "string" || !/^[1-9]\d*$/u.test(publication.issue) || !Array.isArray(publication.sources)) return null;
  const sources = [...new Set(publication.sources.map(safeUrl))].sort();
  const origins = new Set(sources.map(source => new URL(source).origin));
  return origins.size >= 2 && [...origins].every(origin => schoolPublicationOrigins.has(origin))
    ? {issue: publication.issue, sources}
    : null;
}

function candidateRecord(documents, document, source) {
  if (!isAct(document)) throw new Error("Обнаружено районное постановление с неясными реквизитами");
  const key = actKey(document);
  const url = safeUrl(document.url);
  const urls = (document.urls ?? [url]).map(safeUrl);
  const current = documents.get(key) ?? {
    ...actIdentity(document), url, urls: [], publicationDates: [], suppliedCopies: [], conflict: false
  };
  current.urls = [...new Set([...current.urls, ...urls])];
  current.conflict ||= Boolean(document.conflict);
  if (document.text) current.suppliedCopies.push({url, text: document.text});
  const publication = publicationFromSchools(document.publication);
  if ((source === "district" || source === "stored" || publication) && document.publishedOn) {
    if (!isDay(document.publishedOn) || document.publishedOn < document.date) {
      current.conflict = true;
    } else {
      current.url = url;
      current.publicationDates.push(document.publishedOn);
      if (publication) {
        current.conflict ||= Boolean(current.publication && current.publication.issue !== publication.issue);
        current.publication = {
          issue: publication.issue,
          sources: [...new Set([...(current.publication?.sources ?? []), ...publication.sources])].sort()
        };
      }
    }
  }
  if (source === "stored" && document.publicationDates) current.publicationDates.push(...document.publicationDates);
  current.publicationDates = [...new Set(current.publicationDates)].sort();
  current.publishedOn = current.publicationDates.length === 1 ? current.publicationDates[0] : null;
  current.conflict ||= current.publicationDates.length > 1;
  const report = document.reportedPublication;
  if (isDay(report?.date) && report.date >= document.date && typeof report.issue === "string" && /^[1-9]\d*$/u.test(report.issue)) {
    if (source === "stored" || (source === "schools" && current.publishedOn &&
        (report.date !== current.publishedOn || (current.publication && report.issue !== current.publication.issue)))) {
      current.reportedPublication = {date: report.date, issue: report.issue};
      current.conflict = true;
    }
  }
  documents.set(key, current);
}

export async function readLozhokDocument(document, current, loadPdf = readPdfText) {
  const matched = [];
  const unreadable = [];
  const rejected = [];
  function inspect(text, url) {
    try {
      matched.push({parsed: parseLozhokAct(text, document, current), url});
    } catch (error) {
      (error.reason === "unreadable" ? unreadable : rejected).push(error);
    }
  }

  for (const {url, text} of document.suppliedCopies) inspect(text, url);
  const suppliedUrls = new Set(document.suppliedCopies.map(({url}) => url));
  for (const url of document.urls) {
    if (suppliedUrls.has(url)) continue;
    try {
      inspect(await loadPdf(url), url);
    } catch (error) {
      unreadable.push(error);
    }
  }
  if (matched.length && (rejected.length || matched.some(copy => !sameData(copy.parsed, matched[0].parsed)))) {
    throw Object.assign(new Error("Копии районного постановления дают разные результаты"), {reason: "conflicting"});
  }
  if (!matched.length) {
    if (rejected.length) throw rejected[0];
    throw Object.assign(new Error(unreadable[0]?.message ?? "Машиночитаемая копия постановления отсутствует"), {reason: "unreadable"});
  }
  return matched[0];
}

function applicableDay(document, parsed) {
  if (!document.publishedOn) return null;
  const publicationDay = [0, 1].includes(parsed.publicationDelayDays)
    ? addDays(document.publishedOn, parsed.publicationDelayDays)
    : null;
  const effectiveOn = parsed.effectiveDate ?? publicationDay;
  return isDay(effectiveOn) && effectiveOn >= document.publishedOn ? effectiveOn : null;
}

function pendingState(current, document, reason, verified = null) {
  const pending = {
    ...actIdentity(document),
    url: document.url,
    urls: document.urls,
    publishedOn: document.publishedOn,
    reason,
    ...(document.publication && {publication: document.publication}),
    ...(document.reportedPublication && {reportedPublication: document.reportedPublication}),
    ...(document.conflict && {conflict: true, publicationDates: document.publicationDates}),
    ...(verified && {effectiveOn: verified.effectiveOn, verified})
  };
  return sameData(current.pending, pending) ? current : {...current, pending};
}

function checkedState(current, next, today, source) {
  if (next !== current || !isDay(current.checked?.date) || addDays(current.checked.date, 7) <= today) {
    return {...next, checked: {date: today, source}};
  }
  return next;
}

export async function refreshLozhokRules(current, today, discover = findLozhokActs, parse = readLozhokDocument) {
  const {source, documents} = await discover(current.act);
  if (!["district", "schools"].includes(source) || !Array.isArray(documents) || !isDay(today)) {
    throw new Error("Не удалось подтвердить результаты поиска районных постановлений");
  }
  const candidates = new Map();
  if (current.pending) candidateRecord(candidates, current.pending, "stored");
  for (const document of documents) candidateRecord(candidates, document, source);
  const publishedKeys = new Set(documents.filter(document => document.publishedOn &&
    (source === "district" || publicationFromSchools(document.publication))).map(actKey));
  const ordered = [...candidates.values()].filter(document => document.date >= current.act.date &&
    !sameAct(current.act, document)).sort((a, b) => a.date.localeCompare(b.date));
  let next = current;
  for (const [index, document] of ordered.entries()) {
    if (document.date === next.act.date || document.date === ordered[index + 1]?.date) document.conflict = true;
    if (document.conflict) {
      next = pendingState(next, document, "conflicting");
      break;
    }
    if (!document.publishedOn) {
      next = pendingState(next, document, "publication");
      break;
    }

    let verified;
    const stored = sameAct(current.pending, document) ? current.pending.verified : null;
    if (stored && sameAct(stored.against, next.act) && !publishedKeys.has(actKey(document))) {
      verified = stored;
    } else {
      try {
        const {parsed, url} = await parse(document, next);
        const effectiveOn = applicableDay(document, parsed);
        if (!effectiveOn || !isAct(parsed.base) || typeof parsed.schoolName !== "string" || !parsed.schoolName.trim()) {
          next = pendingState(next, document, "effective-date");
          break;
        }
        verified = {
          against: actIdentity(next.act), base: parsed.base, schoolName: parsed.schoolName,
          effectiveOn, url: safeUrl(url)
        };
      } catch (error) {
        console.warn("Постановление № " + document.number + ": " + error.message);
        document.conflict ||= error.reason === "conflicting";
        next = pendingState(next, document, error.reason ?? "unreadable");
        break;
      }
    }

    if (document.publishedOn > today || verified.effectiveOn > today) {
      next = pendingState(next, document, "future", verified);
      break;
    }
    const school = verified.schoolName === next.school.name ? next.school : {name: verified.schoolName};
    next = {
      ...next,
      base: verified.base,
      act: {
        ...actIdentity(document), url: verified.url, publishedOn: document.publishedOn, effectiveOn: verified.effectiveOn,
        ...(document.publication && {publication: document.publication})
      },
      school,
      pending: null
    };
    console.log("Применено районное постановление № " + document.number + " от " + document.date + ".");
  }

  return checkedState(current, next, today, source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && args[0] !== "--check")) {
      throw new Error("Запуск: node scripts/update-lozhok-rules.mjs [--check]");
    }
    const current = readLozhokRules(await readFile(rulesFile, "utf8"));
    const today = new Date().toLocaleDateString("sv-SE", {timeZone: "Asia/Novosibirsk"});
    const next = await refreshLozhokRules(current, today);
    if (!args.length && next !== current) {
      const temporary = new URL("./lozhok-rules." + process.pid + ".tmp", rulesFile);
      try {
        await writeFile(temporary, serializeLozhokRules(next), {flag: "wx"});
        await rename(temporary, rulesFile);
      } finally {
        await rm(temporary, {force: true});
      }
    }
    console.log(next.pending
      ? "Найдено районное постановление № " + next.pending.number + ". На карте сохранено проверенное ранее закрепление."
      : "Проверены районные постановления.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
