const schoolsByRow = new Map([
  [1, ["gym3", /гимназия №\s*3\b/iu]],
  [2, ["gym5", /гимназия №\s*5\b/iu]],
  [3, ["gornostay", /гимназия №\s*6\b.*горностай/iu]],
  [4, ["sch61", /школа №\s*61\b/iu]],
  [8, ["sch119", /школа №\s*119\b/iu]],
  [9, ["sch121", /школа №\s*121\b/iu]],
  [10, ["lic130", /лицей №\s*130\b/iu]],
  [11, ["integral", /лицей\s+«?интеграл(?![а-яё])/iu]],
  [14, ["sch190", /школа №\s*190\b/iu]]
]);
const trackedSchoolNumbers = new Set(["3", "5", "6", "61", "119", "121", "130", "190"]);

const streetKinds = new Map([
  ["улицы", ""], ["проспекты", "проспект "], ["проезды", "проезд "],
  ["переулки", "переулок "], ["бульвары", "бульвар "], ["тупики", "тупик "]
]);
const streetWord = "[А-ЯЁ][А-ЯЁа-яё]*(?:-[А-ЯЁа-яё]+)*";
const streetName = new RegExp(`^(?:[1-9]\\d*-(?:й|я|е) )?${streetWord}(?: ${streetWord})*$`, "u");
const houseNumber = /^[1-9]\d{0,4}(?:[а-яё]|\/[1-9]\d{0,3}| \(корпус [1-9]\d{0,3}\))?$/u;

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

function normalizeParagraph(value) {
  return value
    .replace(/([а-яё])[-\u00ad\u0002] *\n *([а-яё])/giu, "$1$2")
    .replace(/[\u00ad\u0002]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseDate(value) {
  const [day, month, year] = value.split(".");
  const iso = `${year}-${month}-${day}`;
  const date = new Date(iso);
  requireMatch(Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso), `Некорректная дата ${value}`);
  return iso;
}

function readRowNumbers(value) {
  const rows = new Set();
  for (const item of value.split(/,\s*/)) {
    const match = /^([1-9]\d{0,2})(?:\s*[-–—]\s*([1-9]\d{0,2}))?$/u.exec(item);
    requireMatch(match, `Неизвестное обозначение строки таблицы: ${item}`);
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    requireMatch(from <= to, `Обратный диапазон строк: ${item}`);
    for (let row = from; row <= to; row += 1) {
      requireMatch(!rows.has(row), `Строка ${row} указана дважды`);
      rows.add(row);
    }
  }
  return rows;
}

function readChange(clause, label) {
  const replacement = /^Строк(?:а|и|у) ([\d, –—-]+) таблицы приложения №?\s*([1-9]\d*) изложить в редакции приложения №?\s*([1-9]\d*) к настоящему постановлению\.$/iu.exec(clause);
  if (replacement) {
    const [, rows, baseAppendix, appendix] = replacement;
    return {appendix, baseAppendix, rows: readRowNumbers(rows.trim())};
  }

  const replacementAndAddition = /^В таблице приложения ([1-9]\d*): строки ([\d, –—-]+) изложить в редакции приложения ([1-9]\d*) к настоящему постановлению; дополнить строкой ([1-9]\d{0,2}) в редакции приложения \3 к настоящему постановлению\.$/iu.exec(clause);
  requireMatch(replacementAndAddition, `Не распознано изменение в пункте ${label}`);
  const [, baseAppendix, rowText, appendix, addedRowText] = replacementAndAddition;
  const addedRow = Number(addedRowText);
  const rows = readRowNumbers(rowText.trim());
  requireMatch(!rows.has(addedRow), `Строка ${addedRow} указана дважды`);
  rows.add(addedRow);
  return {appendix, baseAppendix, rows, addedRow};
}

function readOperativePart(text, number, date) {
  const body = normalizeParagraph(text.split("\f").map((page, index) => index === 0
    ? page
    : page.replace(new RegExp(`^\\s*${index + 1} *\\n`, "u"), "")).join("\n"));
  requireMatch(!/(?:^|[\s(])проект(?=$|[\s).:])/iu.test(body), "В тексте постановления есть помета «Проект»");
  const header = /^МЭРИЯ ГОРОДА НОВОСИБИРСКА ПО\s*СТАНО\s*ВЛЕ\s*НИЕ От (\d{2}\.\d{2}\.\d{4}) №\s*([1-9]\d*)\s+О внесении изменений в постановление мэрии города Новосибирска от 22\.01\.2019 №\s*202(?!\d)/iu.exec(body);
  requireMatch(header && header[2] === number && parseDate(header[1]) === date, "Шапка постановления расходится с записью реестра или отсутствует");

  const operative = /ПОСТАНОВЛЯЮ:\s*1\.\s+Внести в постановление мэрии города Новосибирска от 22\.01\.2019 №\s*202\s+«[^»]+»\s*\(в редакции постановлени(?:й|я) мэрии города Новосибирска ([^()]+)\) следующие изменения:\s*/iu.exec(body);
  requireMatch(operative, "Не найден пункт об изменениях и предыдущих редакциях постановления № 202");
  let previousAmendment;
  for (const entry of operative[1].split(/\s*,\s*|\s+и\s+/u)) {
    const reference = /^от (\d{2}\.\d{2}\.\d{4}) №\s*([1-9]\d*)$/iu.exec(entry);
    requireMatch(reference, `Не распознана предыдущая редакция: ${entry}`);
    const referenceDate = parseDate(reference[1]);
    requireMatch(referenceDate <= date && referenceDate >= (previousAmendment?.date ?? "2019-01-22") &&
      (referenceDate !== date || reference[2] !== number), "Нарушен порядок дат предыдущих редакций");
    previousAmendment = {number: reference[2], date: referenceDate};
  }

  const operativeText = body.slice(operative.index + operative[0].length);
  const signature = /Мэр города Новосибирска (?:[А-ЯЁ]\. *){2}[А-ЯЁ][а-яё-]+/u.exec(operativeText);
  requireMatch(signature, "В постановлении отсутствует подпись мэра");
  const clauses = operativeText.slice(0, signature.index).trim();
  const [before, ...parts] = clauses.split(/(?:^|\s)(1\.\d+|[2-9]\d*)\.\s+/u);
  requireMatch(!before && parts.length >= 4, "Не распознаны пункты постановления");

  const changes = new Map();
  let subpoint = 1;
  let nextPoint = 2;
  let publication = false;
  let effectiveDate = null;
  // Статья 51 Устава Новосибирска устанавливает следующий день после опубликования.
  let publicationDelayDays = 1;
  let explicitEffectiveDate = false;

  for (let i = 0; i < parts.length; i += 2) {
    const [label, clause] = [parts[i], parts[i + 1].trim()];
    if (label.startsWith("1.")) {
      requireMatch(label === `1.${subpoint++}` && nextPoint === 2, `Пропуск или перестановка пунктов перед ${label}`);
      const {appendix, ...change} = readChange(clause, label);
      requireMatch(!changes.has(appendix), `Приложение ${appendix} указано в нескольких пунктах`);
      changes.set(appendix, change);
      continue;
    }

    requireMatch(Number(label) === nextPoint++, `Пропуск или перестановка пунктов перед ${label}`);
    if (/^(Департаменту|Управлению) [^.]+ обеспечить (?:официальное )?опубликование постановления\.$/iu.test(clause)) {
      publication = true;
    } else if (/^Контроль за исполнением постановления возложить на [а-яё -]+ [А-ЯЁ]\. *[А-ЯЁ]\.$/iu.test(clause)) {
      continue;
    } else {
      requireMatch(!explicitEffectiveDate, "В постановлении указано несколько условий вступления в силу");
      const fixedDate = /^Настоящее постановление вступает в силу с (\d{2}\.\d{2}\.\d{4})\.$/iu.exec(clause);
      const afterPublication = /^Настоящее постановление вступает в силу (со дня|на следующий день после) (?:его )?официального опубликования\.$/iu.exec(clause);
      requireMatch(fixedDate || afterPublication, `Не распознан пункт ${label} или условие вступления в силу`);
      explicitEffectiveDate = true;
      effectiveDate = fixedDate ? parseDate(fixedDate[1]) : null;
      publicationDelayDays = fixedDate ? null : Number(afterPublication[1].toLowerCase().startsWith("на следующий"));
    }
  }

  requireMatch(changes.size && publication, "В постановлении отсутствуют изменения или распоряжение об опубликовании");
  return {changes, previousAmendment, effectiveDate, publicationDelayDays};
}

function readTable(text, expectedRows) {
  const rows = new Map();
  let current;
  let tableClosed = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (!current && /^ *№(?: +п\/п)? {2,}Территория {2,}Образовательное учреждение *$/iu.test(line)) continue;
    if (/^\s*_{4,}\s*$/u.test(line)) {
      tableClosed = true;
      continue;
    }
    requireMatch(!tableClosed, "Неожиданный текст после конца таблицы");

    const start = /^( *)([1-9]\d*) {2,}(?=\S)/u.exec(line);
    if (start && (!current || start[1].length < current.addressStart)) {
      const row = Number(start[2]);
      requireMatch(expectedRows.has(row) && !rows.has(row), `Лишняя или повторная строка ${row} в таблице`);
      const addressStart = start[0].length;
      const school = / {2,}Муниципальное(?= |$)/u.exec(line.slice(addressStart));
      requireMatch(school, `Не найдена колонка школы в строке ${row}`);
      const schoolStart = addressStart + school.index + school[0].length - "Муниципальное".length;
      current = {row, addressStart, schoolStart, addresses: [], school: []};
      rows.set(row, current);
    } else {
      requireMatch(current && !line.slice(0, current.addressStart).trim(), "Не распознано продолжение строки таблицы");
    }

    const addressCell = line.slice(current.addressStart, current.schoolStart);
    const schoolCell = line.slice(current.schoolStart);
    requireMatch(!addressCell.trim() || !schoolCell.trim() || / {2}$/.test(addressCell) || /^ {2}/.test(schoolCell),
      `Граница между колонками в строке ${current.row} не определена`);
    if (addressCell.trim()) current.addresses.push(addressCell.trim());
    if (schoolCell.trim()) current.school.push(schoolCell.trim());
  }
  requireMatch(tableClosed && rows.size === expectedRows.size, "Таблица неполная или её строки расходятся с пунктом постановления");
  return rows;
}

function readAddressRules(lines, row, number, date) {
  let text = lines.join("\n");
  const amendment2520 = number === "2520" && date === "2026-03-13";
  const amendment2196 = number === "2196" && date === "2025-03-03";
  if (row === 4 && amendment2520) {
    // В опубликованной таблице название «Рубиновая» перенесено на две строки.
    text = text.replace("Рубино-\nвая", "Рубиновая");
  }
  requireMatch(!/[а-яё]-\n[а-яё]/iu.test(text), `Неоднозначный перенос в адресе, строка ${row}`);
  text = normalizeParagraph(text);
  if (row === 4 && (amendment2520 || amendment2196)) {
    // В этих поправках между номерами 19 и 21 на бульваре Молодежи стоит точка с запятой.
    text = text.replace(/^((?:Улицы: )?Бульвар Молодежи, № 3, 5, 7, 9, 11, 13, 15, 17, 19); 21;/u, "$1, 21;");
  }

  let kind;
  const streets = new Set();
  return text.split(/;\s*/u).flatMap(entry => {
    const section = /^([а-яё]+): (.+)$/iu.exec(entry);
    if (section) {
      kind = streetKinds.get(section[1].toLowerCase());
      requireMatch(kind !== undefined, `Неизвестная группа адресов: ${section[1]}`);
      entry = section[2];
    }

    if (row === 8 && entry === "территория садоводческого некоммерческого товарищества «Маяк»") {
      return ['СНТ "Маяк"', 'с/т "Маяк"', "Гаражная (СНТСН Маяк)"].map(street => ({street, all: true}));
    }
    if (row === 11 && entry === "территория Казарма 31 км") {
      return [{street: "Казарма 31 км", all: true}];
    }

    const parts = entry.split(/,\s*(?:№|N)\s*/u);
    requireMatch(parts.length <= 2, `В строке ${row} несколько списков домов без названия улицы`);
    const [label, numbers] = parts;
    const explicitKind = /^(улица|бульвар|проспект|проезд|переулок|тупик) (.+)$/iu.exec(label);
    const name = explicitKind?.[2] ?? label;
    const prefix = explicitKind ? explicitKind[1].toLowerCase().replace(/^улица$/, "") : kind;
    const streetKey = name.toLowerCase().replaceAll("ё", "е");
    requireMatch(prefix !== undefined && streetName.test(name) && !streets.has(streetKey),
      `Неоднозначный адрес или повторная улица в строке ${row}: ${entry}`);
    streets.add(streetKey);
    const street = prefix ? `${prefix.trim()} ${name}` : name;
    if (numbers === undefined) return [{street, all: true}];

    const houses = [];
    const ranges = [];
    for (const item of numbers.split(/,\s*/u)) {
      const range = /^([1-9]\d{0,4})(?:\s+-\s+|\s*[–—]\s*)([1-9]\d{0,4})$/u.exec(item);
      if (range) {
        const [, from, to] = range.map(Number);
        requireMatch(from <= to, `Обратный диапазон домов на улице ${street}: ${item}`);
        ranges.push({from, to});
      } else {
        requireMatch(houseNumber.test(item), `Не распознан номер дома на улице ${street}: ${item}`);
        houses.push(item.replace(/ \(корпус (\d+)\)$/u, "к$1"));
      }
    }
    return [{street, ...(houses.length && {houses}), ...(ranges.length && {ranges})}];
  });
}

function requireOtherSchool(label, row) {
  const identifiers = [...label.matchAll(/(?:школа|лицей|гимназия|центр образования|образовательный центр) №\s*([1-9]\d*)\b/giu)];
  const isTracked = [...schoolsByRow.values()].some(([, name]) => name.test(label));
  requireMatch(!isTracked && /учреждение города Новосибирска «/iu.test(label) && label.endsWith("»") &&
    identifiers.length === 1 && !trackedSchoolNumbers.has(identifiers[0][1]),
    `Не удалось подтвердить, что строка ${row} относится к другой школе`);
}

// Входной текст извлекается из полного PDF командой pdftotext -layout -enc UTF-8.
export function parseSchoolAmendment(text, {number, date}) {
  requireMatch(typeof text === "string" && text.trim(), "В постановлении отсутствует машиночитаемый текст");
  const pages = text.split("\f");
  if (!pages.at(-1).trim()) pages.pop();
  requireMatch(pages.every(page => page.trim()), "В постановлении есть страницы без машиночитаемого текста");
  const layout = pages.join("\f\n").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/[\u00a0\u202f]/g, " ");
  const headings = [...layout.matchAll(/^ *Приложение +(?:№ *)?([1-9]\d*) *$/gmu)];
  requireMatch(headings.length, "В постановлении отсутствуют приложения");
  const {changes, ...metadata} = readOperativePart(layout.slice(0, headings[0].index), String(number), date);
  requireMatch(headings.length === changes.size, "Перечень приложений расходится с пунктами постановления");

  const replacements = {};
  for (const [i, heading] of headings.entries()) {
    const appendix = heading[1];
    const change = changes.get(appendix);
    requireMatch(change, `Неожиданное или повторное приложение ${appendix}`);
    changes.delete(appendix);

    const section = layout.slice(heading.index + heading[0].length, headings[i + 1]?.index);
    const appendixHeader = /^\s*к постановлению мэрии\s+города Новосибирска\s+от (\d{2}\.\d{2}\.\d{4}) №\s*([1-9]\d*) *\n/iu.exec(section);
    requireMatch(appendixHeader && appendixHeader[2] === String(number) && parseDate(appendixHeader[1]) === date,
      `Шапка приложения ${appendix} расходится с записью реестра`);
    const table = section.slice(appendixHeader[0].length);
    const tableEnd = /\n *_{4,}\s*$/u.exec(table);
    requireMatch(tableEnd && table.slice(0, tableEnd.index).trim(), `Отсутствует или оборвана таблица приложения ${appendix}`);
    if (change.baseAppendix !== "9") continue;

    for (const [row, cells] of readTable(table, change.rows)) {
      const school = schoolsByRow.get(row);
      const label = normalizeParagraph(cells.school.join("\n"));
      requireMatch(cells.addresses.length, `В строке ${row} отсутствуют адреса`);
      if (!school) {
        requireOtherSchool(label, row);
        continue;
      }
      requireMatch(change.addedRow !== row, `Новая строка ${row} меняет нумерацию школ приложения 9`);
      const [id, schoolName] = school;
      requireMatch(!replacements[id], `Школа в строке ${row} изменена дважды`);
      requireMatch(schoolName.test(label), `Название школы не соответствует строке ${row}`);
      replacements[id] = readAddressRules(cells.addresses, row, String(number), date);
    }
  }

  return {...metadata, replacements};
}
