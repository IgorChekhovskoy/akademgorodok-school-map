import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {findLozhokActs} from "../scripts/find-lozhok-acts.mjs";
import {parseLozhokAct} from "../scripts/parse-lozhok-act.mjs";
import {readLozhokDocument, readLozhokRules, refreshLozhokRules, serializeLozhokRules} from "../scripts/update-lozhok-rules.mjs";

const fixture = file => readFileSync(new URL("./fixtures/" + file, import.meta.url), "utf8");
// Извлечение Poppler из цифровой копии постановления № 1180-па Издревинской школы № 58.
const official = fixture("lozhok-1180-layout.txt");
const baseline = {
  base: {number: "473-апа", date: "2025-03-13"},
  act: {number: "1180-па", date: "2026-04-30", url: "https://s-7-krglin.edusite.ru/sveden/files/6acfd049544a34dfb7400e7b3e0e33c6.pdf#page=4"},
  school: {name: "Барышевская средняя школа № 9", label: "Барышевская школа № 9", address: "с. Барышево, ул. Матросова, 5", url: "https://baryshevo.edusite.ru/sveden/common"},
  checked: null,
  pending: null
};
const nextUrl = "https://baryshevo.edusite.ru/sveden/files/synthetic-catchment-1400.pdf";
const nextAct = {number: "1400-па", date: "2027-04-15", url: nextUrl, urls: [nextUrl], publishedOn: "2027-04-20"};
const updated = official.replaceAll("1180-па", nextAct.number).replaceAll("30.04.2026", "15.04.2027");
const replacementSchool = "Луговая средняя школа №";
const oldSchool = "Барышевская средняя школа №";
const updatedSchool = updated.replace(oldSchool, replacementSchool.padEnd(oldSchool.length))
  .replace("Глава района", "5. Настоящее постановление вступает в силу с 22.04.2027.\n\nГлава района");
const fixedSchool = replacementSchool + " 9";

function discovery(documents, source = "district") {
  return async () => ({source, documents});
}

const parseNext = (text, document = nextAct) => parseLozhokAct(text, document, baseline);

test("Полный перечень № 1180-па закрепляет Ложок за Барышевской школой", () => {
  assert.deepEqual(parseLozhokAct(official, baseline.act, baseline), {
    base: baseline.base, effectiveDate: null, publicationDelayDays: 1, schoolName: baseline.school.name
  });
  const namedSchool = official.replace("«Ленинская средняя школа № 6»", "«Лицей «Ложок»»");
  assert.equal(parseLozhokAct(namedSchool, baseline.act, baseline).schoolName, baseline.school.name);
});

test("Пропуск страниц, потеря конца перечня и нераспознанные строки отклоняются", () => {
  const pages = updated.split("\f");
  assert.throws(() => parseNext(pages.filter((_, i) => i !== 5).join("\f")), /порядок страниц/u);
  assert.throws(() => parseNext(updated.replace(/^ +» *$/mu, "")), /конец полного перечня/u);
  assert.throws(() => parseNext(updated.replace(/^7\. +Муниципальное/mu, "7.    Частное")), /нераспознанным названием/u);
  assert.throws(() => parseNext("\f\f\f"), /нет машиночитаемого текста/u);
});

test("Закрепление должно охватывать целый Ложок в одной строке", () => {
  assert.throws(() => parseNext(updated.replace("п. Ложок", "п. Пример")), /единственной записи/u);
  assert.throws(() => parseNext(updated.replace("п. Новый", "п. Ложок")), /единственной записи/u);
  assert.throws(() => parseNext(updated.replace("п. Ложок,", "п. Ложок: ул. Школьная,")), /всего посёлка/u);
  assert.throws(() => parseNext(updated.replace("п. Новый", "Горки Академпарка")), /единственной записи/u);
  assert.throws(() => parseNext(updated.replace("с. Красноглинное.", 'ЖК «Да Винчи».')), /единственной записи/u);
  assert.throws(() => parseNext(updated.replace("с. Красноглинное.", "улица Тесла.")), /единственной записи/u);
});

test("Реквизиты района, ссылка на предыдущий перечень и тип изменения проверяются", () => {
  assert.throws(() => parseNext(updated, {...nextAct, date: "2027-04-16"}), /Реквизиты/u);
  assert.throws(() => parseNext(updated.replace("АДМИНИСТРАЦИЯ НОВОСИБИРСКОГО", "АДМИНИСТРАЦИЯ ИСКИТИМСКОГО")), /Реквизиты/u);
  assert.throws(() => parseNext("ПРОЕКТ\n" + updated), /помета «Проект»/u);
  assert.throws(() => parseNext(updated.replaceAll("№ 473-апа", "№ 474-апа")), /другое базовое/u);
  const rowAmendment = updated.replace(/1\. Внести в Приложение[\s\S]+?(?=\n +2\.)/u,
    "1. В строке 7 приложения заменить слова «п. Ложок».");
  assert.throws(() => parseNext(rowAmendment), {reason: "scope"});
});

test("Новый базовый акт требует полной таблицы и отмены действующего базового акта", () => {
  const replacement = updated
    .replace(/О внесении изменений в Приложение[\s\S]+?(?= +В соответствии)/u,
      "О закреплении муниципальных образовательных учреждений за территориями Новосибирского района Новосибирской области\n\n")
    .replace(/1\. Внести в Приложение[\s\S]+?(?=\n +2\.)/u,
      "1. Закрепить муниципальные образовательные учреждения, реализующие основные общеобразовательные программы начального общего, основного общего и среднего общего образования, за территориями Новосибирского района Новосибирской области, указанными в Перечне согласно Приложению.")
    .replace(/^\s*«ПРИЛОЖЕНИЕ[\s\S]+?№ 473-апа\n/mu, "")
    .replace("Глава района", "5. Признать утратившим силу постановление администрации Новосибирского района Новосибирской области от 13.03.2025 № 473-апа «О закреплении муниципальных образовательных учреждений».\n\nГлава района");
  assert.deepEqual(parseNext(replacement).base, {number: nextAct.number, date: nextAct.date});
  assert.throws(() => parseNext(replacement.replace(/5\. Признать[^\n]+/u, "")), /не связан с действующим постановлением/u);
  assert.throws(() => parseNext(replacement.replace(/^ +» *$/mu, "")), /конец полного перечня/u);
});

test("Без подтверждённой публикации рабочая версия сохраняется", async () => {
  const uncertified = {
    ...nextAct, publication: {issue: "999", sources: [
      "https://baryshevo.edusite.ru/sveden/vacant", "https://baryshevo.edusite.ru/sveden/document"
    ]}
  };
  const noPdf = () => assert.fail("PDF читается только после подтверждения публикации");
  const found = discovery([uncertified], "schools");
  const pending = await refreshLozhokRules(baseline, "2027-04-21", found, noPdf);
  assert.strictEqual(pending.school, baseline.school);
  assert.strictEqual(pending.act, baseline.act);
  assert.equal(pending.pending.publishedOn, null);
  assert.equal(pending.pending.reason, "publication");
  assert.strictEqual(await refreshLozhokRules(pending, "2027-04-22", found, noPdf), pending);
});

test("Две школьные публикации подтверждают будущую редакцию, которая применяется в срок", async () => {
  const listing = fixture("lozhok-future-listing.html");
  const origins = new Set(["https://gus-18.edusite.ru", "https://baryshevo.edusite.ru"]);
  const findWith = (changeBaryshevo, removeGusCitation) => trusted => findLozhokActs(trusted, {
    fetchPage: async url => {
      if (!origins.has(url.origin)) throw new Error("Тестовый источник недоступен");
      if (changeBaryshevo && url.hostname === "baryshevo.edusite.ru") return new Response(listing.replace("№ 999", "№ 998"));
      if (removeGusCitation && url.hostname === "gus-18.edusite.ru") return new Response(listing.replace(/<span>[^<]+<\/span>/u, ""));
      return new Response(listing);
    },
    fetchRelay: async () => { throw new Error("Тестовый резервный источник недоступен"); },
    readPdfText: async () => updatedSchool
  });
  const parse = (document, current) => readLozhokDocument(document, current, async () => updatedSchool);
  const future = await refreshLozhokRules(baseline, "2027-04-21", findWith(false), parse);
  assert.strictEqual(future.school, baseline.school);
  assert.strictEqual(future.act, baseline.act);
  assert.equal(future.pending.effectiveOn, "2027-04-22");
  assert.equal(future.pending.publication.issue, "999");
  assert.equal(future.pending.publication.sources.length, 2);

  const recovered = readLozhokRules(serializeLozhokRules(future));
  const disputed = await refreshLozhokRules(recovered, "2027-04-22", findWith(true), () => {
    assert.fail("Указания на разные выпуски требуют сверки до повторного разбора PDF");
  });
  assert.deepEqual(disputed.school, baseline.school);
  assert.deepEqual(disputed.act, baseline.act);
  assert.equal(disputed.pending.reason, "conflicting");
  assert.equal(disputed.pending.effectiveOn, undefined);

  const singleReport = await refreshLozhokRules(recovered, "2027-04-22", findWith(true, true), () => {
    assert.fail("Расхождение с подтверждённым ранее выпуском требует сверки");
  });
  assert.deepEqual(singleReport.school, baseline.school);
  assert.deepEqual(singleReport.act, baseline.act);
  assert.deepEqual(singleReport.pending.reportedPublication, {date: "2027-04-20", issue: "998"});
  assert.equal(singleReport.pending.reason, "conflicting");

  const onlyOneSource = await refreshLozhokRules(baseline, "2027-04-22", findWith(true, true), () => {
    assert.fail("Одной цитаты недостаточно для подтверждения публикации");
  });
  assert.equal(onlyOneSource.pending.reason, "publication");
  assert.equal(onlyOneSource.pending.publishedOn, null);

  const applied = await refreshLozhokRules(recovered, "2027-04-22", discovery([], "schools"), () => {
    assert.fail("Проверенная редакция сохраняется, если её больше нет в списке");
  });
  assert.deepEqual(applied.school, {name: fixedSchool});
  assert.equal(applied.act.number, nextAct.number);
  assert.equal(applied.act.publishedOn, nextAct.publishedOn);
  assert.equal(applied.act.effectiveOn, "2027-04-22");
  assert.deepEqual(applied.act.publication, future.pending.publication);
  assert.deepEqual(applied.base, baseline.base);
  assert.equal(applied.pending, null);
});

test("Совпадение школы сохраняет её адрес, а разные версии требуют сверки", async () => {
  const found = discovery([{...nextAct, text: updated}]);
  const applied = await refreshLozhokRules(baseline, "2027-04-22", found);
  assert.strictEqual(applied.school, baseline.school);
  assert.equal(applied.act.effectiveOn, "2027-04-21");

  const conflict = await refreshLozhokRules(baseline, "2027-04-22", discovery([
    {...nextAct, text: updated}, {...nextAct, text: updatedSchool}
  ]));
  assert.strictEqual(conflict.school, baseline.school);
  assert.strictEqual(conflict.act, baseline.act);
  assert.equal(conflict.pending.reason, "conflicting");
  assert.strictEqual(await refreshLozhokRules(conflict, "2027-04-23", found), conflict);
});

test("Проверка без новых актов обновляет отметку раз в неделю", async () => {
  const started = await refreshLozhokRules(baseline, "2027-04-20", discovery([]));
  assert.deepEqual(started.checked, {date: "2027-04-20", source: "district"});
  assert.strictEqual(await refreshLozhokRules(started, "2027-04-26", discovery([])), started);
  const nextWeek = await refreshLozhokRules(started, "2027-04-27", discovery([]));
  assert.equal(nextWeek.checked.date, "2027-04-27");
});
