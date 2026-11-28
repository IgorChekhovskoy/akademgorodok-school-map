const district = "Новосибирского (?:муниципального )?района Новосибирской области";
const reference = "(?:от )?(\\d{2}\\.\\d{2}\\.\\d{4})(?: г\\.)? №\\s*([1-9]\\d*[-–—](?:а)?па)(?![а-яё\\d])";
const header = new RegExp(
  "^АДМИНИСТРАЦИЯ НОВОСИБИРСКОГО (?:МУНИЦИПАЛЬНОГО )?РАЙОНА НОВОСИБИРСКОЙ ОБЛАСТИ ПОСТАНОВЛЕНИЕ " +
  reference.replace(" №", "(?: г\\. Новосибирск)? №"), "iu"
);
const appendixReference = new RegExp("^«?ПРИЛОЖЕНИЕ к постановлению администрации " + district + " " + reference + " ", "iu");
const replaceAppendix = new RegExp(
  "^Внести в Приложение «Перечень [^»]+» к постановлению администрации " +
  "Новосибирского (?:муниципального )?района(?: Новосибирской области)? " + reference +
  " «О закреплении [^»]+»,? изменения, изложив его в редакции Приложения к настоящему постановлению\\.$", "iu"
);
const newAssignment = new RegExp(
  "^Закрепить муниципальные образовательные (?:учреждения|организации), реализующие " +
  "основные общеобразовательные программы начального общего, основного общего и среднего общего образования, за территориями " +
  district + ", указанными в Перечне согласно Приложению\\.$", "iu"
);
const repeal = new RegExp(
  "^Признать утратившим силу постановление администрации " + district + " " + reference +
  " «О закреплении [^»]+»\\.$", "iu"
);
const tableHead = /^ *№(?: +п\/п)? {2,}Наименование учреждения {2,}Насел[её]нный пункт \(территория,(?: +дом\))? *$/imu;
const rowStart = /^ *([1-9]\d*)\. +Муниципальное +(?:бюджетное|автономное|каз[её]нное) {2,}(?=\S)/iu;
const schoolPrefix = new RegExp(
  "^Муниципальное (?:бюджетное|автономное|каз[её]нное) (?:общеобразовательное|образовательное) учреждение " + district + " ", "iu"
);
const placeMention = /(?<![а-яё])(?:лож(?:ок|ка|ку|ке|ком)|гор(?:ки|ок|кам|ках) академпарка|да винчи|тесла|александра флеминга|братьев люмьер|тьюринга)(?![а-яё])/giu;
const wholeSettlement = /^(?:[спд]\.|(?:р|д)\.\s*п\.|пос[её]лок|село|деревня) *[А-ЯЁ][а-яё-]*(?: [А-ЯЁ][а-яё-]*)*$/u;
const lozhok = /^(?:п\.|пос[её]лок) *Ложок$/iu;

function requireMatch(condition, message, reason = "unsupported") {
  if (!condition) throw Object.assign(new Error(message), {reason});
}

function paragraph(value) {
  return value.replace(/([а-яё])\u00ad *\n *([а-яё])/giu, "$1$2")
    .replace(/([а-яё]-) *\n *([а-яё])/giu, "$1$2")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isoDate(date) {
  const iso = date.split(".").reverse().join("-");
  const parsed = new Date(iso);
  requireMatch(Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === iso,
    "Некорректная дата в постановлении: " + date, "effective-date");
  return iso;
}

function identity([, date, number]) {
  return {number: number.toLowerCase().replace(/[–—]/g, "-"), date: isoDate(date)};
}

function sameAct(a, b) {
  return a.number === b.number && a.date === b.date;
}

function readOperativePart(pages, document, current) {
  const text = paragraph(pages.join("\n"));
  requireMatch(!/(?:^|\s)проект(?=$|[\s.:])/iu.test(text), "В тексте есть помета «Проект»", "draft");
  const stamp = header.exec(text);
  requireMatch(stamp && sameAct(identity(stamp), document), "Реквизиты постановления Новосибирского района расходятся с записью об опубликовании", "identity");
  const actBody = text.slice(stamp[0].length).trim();
  requireMatch(/^О (?:внесении изменений в Приложение|закреплении муниципальных образовательных)/iu.test(actBody),
    "Заголовок не подтверждает изменение школьного закрепления");
  const start = actBody.indexOf("ПОСТАНОВЛЯЕТ:");
  const signed = /Глава (?:Новосибирского (?:муниципального )?)?района (?:[А-ЯЁ]\. *){2}[А-ЯЁ][а-яё-]+/u.exec(actBody);
  requireMatch(start >= 0 && signed && signed.index > start, "В документе нет полного текста распорядительной части");

  const clauses = actBody.slice(start + "ПОСТАНОВЛЯЕТ:".length, signed.index).trim();
  const [leading, ...parts] = clauses.split(/(?:^|\s)([1-9]\d*(?:\.[1-9]\d*)?)\. +/u);
  requireMatch(!leading && parts.length >= 4 && parts[0] === "1", "Не распознаны пункты постановления");
  const amendment = replaceAppendix.exec(parts[1].trim());
  const replacement = newAssignment.test(parts[1].trim());
  requireMatch(amendment || replacement, "Пункт 1 не подтверждает замену полного перечня. Точечные поправки требуют сверки", "scope");
  requireMatch(!amendment || sameAct(identity(amendment), current.base),
    "Поправка ссылается на другое базовое постановление", "chain");

  let publishing = false;
  let repealed = false;
  let explicitEffective = false;
  let effectiveDate = null;
  // При дате публикации без времени ждём следующего дня по местному календарю.
  let publicationDelayDays = 1;
  for (let i = 2; i < parts.length; i += 2) {
    const label = parts[i];
    const clause = parts[i + 1].trim();
    requireMatch(label === String(i / 2 + 1), "Нарушен порядок пунктов постановления");
    const oldAct = repeal.exec(clause);
    if (oldAct) {
      requireMatch(replacement && !repealed && sameAct(identity(oldAct), current.base),
        "Отмена прежнего постановления расходится с проверенным закреплением", "chain");
      repealed = true;
    } else if (/^(?:Руководителю [а-яё .«»-]+ обеспечить опубликование настоящего постановления|Опубликовать настоящее постановление) в газете «Новосибирский район *[-–—] *территория развития»(?: и размещение на сайте администрации Новосибирского района Новосибирской области в информационно-телекоммуникационной сети «Интернет»)?\.$/iu.test(clause)) {
      publishing = true;
    } else if (/^Руководителям муниципальных образовательных (?:учреждений|организаций), [^.]+ разместить на своих информационных стендах и официальных сайтах в информационно-телекоммуникационной сети «Интернет» настоящее постановление и обеспечить прием в образовательные учреждения граждан, проживающих на территориях Новосибирского района Новосибирской области, за которыми закреплено образовательное учреждение\.$/iu.test(clause)) {
      continue;
    } else if (/^Контроль за исполнением настоящего постановления возложить на [а-яё -]+ (?:[а-яё]\. *){2}$/iu.test(clause)) {
      continue;
    } else {
      const fixed = /^Настоящее постановление вступает в силу с (\d{2}\.\d{2}\.\d{4})(?: г\.)?\.$/iu.exec(clause);
      const sincePublication = /^Настоящее постановление вступает в силу (со дня|на следующий день после|после) (?:его )?официального опубликования\.$/iu.exec(clause);
      requireMatch(!explicitEffective && (fixed || sincePublication),
        "Условия пункта " + label + " требуют сверки", "effective-date");
      explicitEffective = true;
      effectiveDate = fixed ? isoDate(fixed[1]) : null;
      publicationDelayDays = fixed ? null : Number(sincePublication[1].toLowerCase() !== "со дня");
    }
  }
  requireMatch(publishing, "Порядок официального опубликования не подтверждён");
  requireMatch(!replacement || repealed, "Новый перечень не связан с действующим постановлением", "chain");
  const base = amendment ? current.base : {number: document.number, date: document.date};
  return {base, amendment: Boolean(amendment), effectiveDate, publicationDelayDays};
}

function readTable(pages, document, base, amendment) {
  const rows = [];
  let row;
  let closed = false;
  for (const [pageIndex, page] of pages.entries()) {
    const heading = tableHead.exec(page);
    requireMatch(heading, "На странице приложения не распознаны заголовки колонок", "incomplete");
    const caption = paragraph(page.slice(0, heading.index));
    if (pageIndex === 0) {
      const outer = appendixReference.exec(caption);
      requireMatch(outer && sameAct(identity(outer), document), "Реквизиты приложения расходятся с постановлением", "identity");
      let title = caption.slice(outer[0].length);
      if (amendment) {
        const inner = appendixReference.exec(title);
        requireMatch(inner && sameAct(identity(inner), base), "Перечень ссылается на другое базовое постановление", "chain");
        title = title.slice(inner[0].length);
      }
      requireMatch(/^ПЕРЕЧЕНЬ муниципальных образовательных (?:учреждений|организаций), .+ закрепленных за территориями Новосибирского (?:муниципального )?района Новосибирской области$/iu.test(title),
        "Не подтверждён перечень школьных закреплений района");
    } else {
      requireMatch(!caption, "Между страницами перечня найден другой документ", "incomplete");
    }

    const lines = page.slice(heading.index + heading[0].length).split("\n").filter(line => line.trim());
    if (/^ *п\/п +(?:дом\))? *$/iu.test(lines[0] ?? "")) lines.shift();
    const firstNewRow = lines.map(line => rowStart.exec(line)).find(Boolean);
    let column = firstNewRow?.[0].length ?? heading[0].indexOf("Насел") - 1;
    for (const line of lines) {
      requireMatch(!closed, "После конца перечня найден другой текст", "incomplete");
      if (/^ *» *$/u.test(line) || /^ *_{4,} *$/u.test(line)) {
        closed = true;
        continue;
      }
      const start = rowStart.exec(line);
      requireMatch(start || !/^ {0,8}[1-9]\d*\.(?: |$)/u.test(line),
        "В перечне есть строка с нераспознанным названием учреждения", "incomplete");
      if (start) {
        requireMatch(Number(start[1]) === rows.length + 1, "В перечне пропущена или повторена строка " + start[1], "incomplete");
        row = {school: [], territory: []};
        rows.push(row);
        column = start[0].length;
      }
      requireMatch(row && column > 25, "Порядок строк или положение колонки не подтверждены", "incomplete");
      const split = line[column - 2] === " " && /\S\S/u.test(line.slice(column - 1, column + 1)) ? column - 1 : column;
      const left = line.slice(0, split);
      const right = line.slice(split);
      requireMatch(!left.trim() || !right.trim() || / $/.test(left) || /^ /.test(right),
        "Не удалось разделить колонки перечня", "incomplete");
      if (left.trim()) row.school.push(left.trim().replace(/^[1-9]\d*\. +/u, ""));
      if (right.trim()) row.territory.push(right.trim());
    }
  }
  // В проверенном перечне из постановления № 1180-па 38 строк.
  requireMatch(rows.length >= 38 && closed,
    "Не найден конец полного перечня", "incomplete");
  return rows.map(({school, territory}, index) => {
    const schoolText = paragraph(school.join("\n"));
    const places = paragraph(territory.join("\n"));
    requireMatch(schoolPrefix.test(schoolText) && places, "В строке " + (index + 1) + " отсутствует школа или территория", "incomplete");
    const name = schoolText.replace(schoolPrefix, "").replace(/^[-–—] *|^«|»$/g, "").trim();
    requireMatch(name, "В строке " + (index + 1) + " отсутствует название школы", "incomplete");
    return {name, places};
  });
}

// Текст должен содержать постановление и все страницы приложения в раскладке Poppler.
export function parseLozhokAct(text, document, current) {
  requireMatch(typeof text === "string" && text.trim(), "В PDF нет машиночитаемого текста", "unreadable");
  const pages = text.replace(/\r\n?/g, "\n").replace(/[\u00a0\u202f]/g, " ").split("\f");
  if (!pages.at(-1).trim()) pages.pop();
  requireMatch(pages.every(page => page.trim()), "Некоторые страницы PDF без текста", "incomplete");
  const numbered = pages.map((page, i) => {
    if (i === 0) return page;
    const expected = new RegExp("^\\s*" + (i + 1) + " *\\n", "u");
    requireMatch(expected.test(page), "Не подтверждён порядок страниц постановления", "incomplete");
    return page.replace(expected, "");
  });
  const firstAppendix = numbered.findIndex(page => /^ *ПРИЛОЖЕНИЕ *$/imu.test(page));
  requireMatch(firstAppendix > 0, "В документе отсутствует отдельное приложение с полным перечнем", "incomplete");
  const {amendment, ...metadata} = readOperativePart(numbered.slice(0, firstAppendix), document, current);
  const annex = numbered.slice(firstAppendix);
  const rows = readTable(annex, document, metadata.base, amendment);

  const mentionCount = text => [...text.matchAll(placeMention)].length;
  const total = mentionCount(paragraph(annex.join("\n")));
  const inNames = rows.reduce((sum, row) => sum + mentionCount(row.name), 0);
  const relevant = rows.filter(row => mentionCount(row.places));
  requireMatch(total - inNames === 1 && relevant.length === 1 && mentionCount(relevant[0].places) === 1,
    "Перечень не содержит единственной записи о закреплении Ложка", "assignment");
  const territories = relevant[0].places.replace(/\.$/u, "").split(/[,;] */u);
  requireMatch(territories.every(item => wholeSettlement.test(item)) && territories.some(item => lozhok.test(item)),
    "Перечень не подтверждает закрепление всего посёлка Ложок за одной школой", "assignment");
  requireMatch(/(?:школа|лицей|гимназия|центр образования)/iu.test(relevant[0].name),
    "Не удалось распознать название школы, закреплённой за Ложком", "assignment");
  return {...metadata, schoolName: relevant[0].name};
}
