import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {parseSchoolAmendment} from "../scripts/parse-school-amendment.mjs";

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const act = {number: "2520", date: "2026-03-13"};
// Распорядительная часть из официальной машиночитаемой версии постановления.
const head = fixture("amendment-2520-head.txt");
// Последняя страница опубликованной копии, извлечённая Poppler с ключом -layout.
const appendix = fixture("amendment-2520-appendix-9.txt");
const expected = JSON.parse(fixture("amendment-2520-rules.json"));

const otherAppendices = Array.from({length: 8}, (_, index) => [
  `Приложение ${index + 1}`,
  "к постановлению мэрии города Новосибирска",
  "от 13.03.2026 № 2520",
  "Строки таблицы другого района",
  "____________"
].join("\n")).join("\f");
const documentText = (body = head, table = appendix) => [body, otherAppendices, table].join("\f");
const otherSchoolRow = (row, schoolLabel) => `${String(row).padEnd(5)}${"Улицы: Центральная, № 1".padEnd(70)}` +
  `Муниципальное бюджетное общеобразовательное учреждение города Новосибирска «${schoolLabel}»\n`;
const appendRows = (...rows) => appendix.replace(/^( +_{4,})$/mu, `${rows.join("")}$1`);

test("Замена строк 4 и 14 по постановлению № 2520", () => {
  const paginatedHead = head.replace("1.8.", "\f                                     2\n\n1.8.");
  assert.deepEqual(parseSchoolAmendment(documentText(paginatedHead), act), {
    replacements: expected,
    previousAmendment: {number: "2196", date: "2025-03-03"},
    effectiveDate: null,
    publicationDelayDays: 1
  });
});

test("Пробелы в шапке опубликованной копии № 2520 не меняют результат", () => {
  const spaced = head.replace("ПОСТАНОВЛЕНИЕ", "ПО СТАНО ВЛЕ НИЕ");
  assert.deepEqual(parseSchoolAmendment(documentText(spaced), act).replacements, expected);
});

test("Изменения к другим приложениям не заменяют закрепление в Советском районе", () => {
  const body = head.replace("14 таблицы приложения 9", "14 таблицы приложения 8");
  assert.deepEqual(parseSchoolAmendment(documentText(body), act).replacements, {});
});

test("Замена и добавление строк в другом районе распознаются", () => {
  const text = documentText(head.replace(
    /1\.3\.[\s\S]+?(?=1\.4\.)/u,
    "1.3. В таблице приложения 3: строки 4 – 6, 8, 11 – 13 изложить в редакции приложения 3 к настоящему постановлению; дополнить строкой 17 в редакции приложения 3 к настоящему постановлению.\n"
  ));
  assert.deepEqual(parseSchoolAmendment(text, act).replacements, expected);
});

test("Из смешанной таблицы приложения 9 получаются правила школ карты", () => {
  const mixedBody = head.replace("Строки 4, 14", "Строки 4, 6, 12, 14");
  const mixedTable = appendRows(otherSchoolRow(6, "Средняя общеобразовательная школа № 102"),
    otherSchoolRow(12, "Центр образования № 165 имени героя Советского Союза В. А. Бердышева"));
  assert.deepEqual(parseSchoolAmendment(documentText(mixedBody, mixedTable), act).replacements, expected);

  const addingRow = row => head.replace(/1\.9\.[\s\S]+?(?=\n2\.)/u,
    `1.9. В таблице приложения 9: строки ${row === 14 ? "4" : "4, 14"} изложить в редакции приложения 9 к настоящему постановлению; дополнить строкой ${row} в редакции приложения 9 к настоящему постановлению.\n`);
  const addedOther = appendRows(otherSchoolRow(6, "Средняя общеобразовательная школа № 102"));
  assert.deepEqual(parseSchoolAmendment(documentText(addingRow(6), addedOther), act).replacements, expected);
  assert.throws(() => parseSchoolAmendment(documentText(addingRow(14)), act), /Новая строка 14 меняет нумерацию/u);
});

test("Явная дата вступления в силу и срок от официального опубликования", () => {
  const withEffectiveDate = wording => documentText(head.replace("Мэр города Новосибирска", `4. ${wording}\nМэр города Новосибирска`));
  const fixed = parseSchoolAmendment(withEffectiveDate("Настоящее постановление вступает в силу с 01.09.2027."), act);
  assert.equal(fixed.effectiveDate, "2027-09-01");
  assert.equal(fixed.publicationDelayDays, null);

  const sameDay = parseSchoolAmendment(withEffectiveDate("Настоящее постановление вступает в силу со дня его официального опубликования."), act);
  assert.equal(sameDay.effectiveDate, null);
  assert.equal(sameDay.publicationDelayDays, 0);

  assert.throws(() => parseSchoolAmendment(withEffectiveDate("Настоящее постановление вступает в силу после согласования."), act), /условие вступления в силу/u);
  assert.throws(() => parseSchoolAmendment(withEffectiveDate("Настоящее постановление вступает в силу с 30.02.2027."), act), /Некорректная дата/u);
});

test("Проект, расхождение с реестром и PDF без текста распорядительной части отклоняются", () => {
  assert.throws(() => parseSchoolAmendment(documentText(`Проект\n${head}`), act), /помета «Проект»/u);
  assert.throws(() => parseSchoolAmendment(documentText(), {...act, number: "2521"}), /Шапка постановления/u);
  assert.throws(() => parseSchoolAmendment(documentText(), {...act, date: "2026-03-14"}), /Шапка постановления/u);
  assert.throws(() => parseSchoolAmendment(documentText("\f"), act), /страницы без машиночитаемого текста/u);
});

test("Неполный документ и неоднозначный текст пункта не дают пустое обновление", () => {
  assert.throws(() => parseSchoolAmendment(documentText(head, ""), act), /Перечень приложений/u);
  assert.throws(() => parseSchoolAmendment(documentText(head, appendix.replace(/_+/u, "")), act), /оборвана таблица/u);
  assert.throws(() => parseSchoolAmendment(documentText(head, appendix.replace("5/1, 8, 10", "\f\f5/1, 8, 10")), act), /страницы без машиночитаемого текста/u);
  assert.throws(() => parseSchoolAmendment(documentText(head.replace("от 03.03.2025 № 2196", "последней редакции")), act), /Не распознана предыдущая редакция/u);
  assert.throws(() => parseSchoolAmendment(documentText(head.replace("таблицы приложения 9 изложить", "таблицы приложения 9 дополнить")), act), /Не распознано изменение/u);
});

test("Строки и школы должны совпадать с пунктом и приложением", () => {
  const movedBody = head.replace("Строки 4, 14", "Строки 4, 12");
  const movedTable = appendix.replace(/^14(?= +Бульвар)/mu, "12");
  assert.throws(() => parseSchoolAmendment(documentText(movedBody, movedTable), act), /строка 12 относится к другой школе/u);
  const unknownBody = head.replace("Строки 4, 14", "Строки 4, 6, 14");
  assert.throws(() => parseSchoolAmendment(documentText(unknownBody, appendRows(otherSchoolRow(6, "Новая школа"))), act), /строка 6 относится к другой школе/u);
  assert.throws(() => parseSchoolAmendment(documentText(head.replace("Строки 4, 14", "Строку 4")), act), /Лишняя.*14/u);
  assert.throws(() => parseSchoolAmendment(documentText(head, appendix.replace("№ 61 имени", "№ 62 имени")), act), /Название школы/u);
});

test("Неясный номер дома и неоднозначный перенос в названии улицы отклоняются", () => {
  assert.throws(() => parseSchoolAmendment(documentText(head, appendix.replace("2/2, 6 – 10", "2:2, 6 – 10")), act), /Не распознан номер дома/u);
  assert.throws(() => parseSchoolAmendment(documentText(head, appendix.replace("Рубино-", "Резино-")), act), /Неоднозначный перенос/u);
});
