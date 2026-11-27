import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {findSchoolAmendments, mergeRegistryDocuments, readRegistryPage, readSchoolPage} from '../scripts/find-school-amendments.mjs';
import {applySchoolAmendment, readSchoolRules, serializeSchoolRules} from '../scripts/school-rules-state.mjs';
import {refreshSchoolRules} from '../scripts/update-school-rules.mjs';

const url = 'https://nskpravo.info/upload/new.pdf';
const base = {date: '2026-03-13', number: '2520', url: 'https://nskpravo.info/upload/base.pdf'};
const rules = {startYear: 2026, checked: null, pending: null, amendments: [base], rules: {
  sch61: [{street: 'Иванова', houses: ['7']}], sch190: [{street: 'Иванова', houses: ['26']}]
}};
const newAct = {number: '321', date: '2027-03-11', publishedOn: '2027-03-12', url, urls: [url]};
const accepted = {previousAmendment: base, effectiveDate: null, publicationDelayDays: 1,
  replacements: {sch61: [{street: 'Иванова', houses: ['9']}]}};

const title = 'Постановление мэрии города Новосибирска от 11.03.2027 № 321 «О внесении изменений в постановление от 22.01.2019 № 202»';
function card(documentTitle, href, date) {
  return `<div><a href="${href}">${documentTitle}</a><span>pdf, 24 Кб</span><span>${date}</span><a href="${href}">Скачать</a></div>`;
}

test('архив различает дату акта и дату публикации, объединяет версии и исключает проект', async () => {
  const page1 = card(title, '/upload/new.pdf', '12.03.2027') +
    card(title + ' (версия для слабовидящих)', '/upload/new-ua.pdf', '12.03.2027') +
    card(title.replace(/^Постановление/, 'Проект постановления'), '/upload/draft.pdf', '12.03.2027');
  const page2 = card(title.replace('11.03.2027 № 321','13.03.2026 № 2520'), '/upload/base.pdf', '13.03.2026') +
    card('Приказ иного органа', '/upload/other.pdf', '25.02.2026');
  const result = await findSchoolAmendments(base, async page => {
    assert.equal(page.searchParams.get('namefilter'), 'О закреплении муниципальных образовательных организаций');
    return new Response(page.searchParams.get('PAGEN_1') ? page2 : page1);
  });
  assert.equal(result.source, 'registry');
  assert.equal(result.documents.length, 2);
  assert.equal(result.documents.at(-1).publishedOn, '2027-03-12');
  assert.deepEqual(result.documents.at(-1).urls, ['https://nskpravo.info/upload/new-ua.pdf', url]);
  assert.throws(() => readRegistryPage(card(title.replace('11.03.2027 № 321','от марта'), '/upload/unreadable.pdf', '12.03.2027')), /реквизит/);
  assert.throws(() => readRegistryPage(`<a href="/upload/new.pdf">${title}</a><a href="/record/321">Карточка документа</a>` + page2), /неполная карточка/);
  assert.equal(mergeRegistryDocuments([]).length, 0);
});

test('опубликованный файл содержит правила всех девяти школ', () => {
  const file = readSchoolRules(readFileSync(new URL('../data/school-rules.js', import.meta.url), 'utf8'));
  assert.equal(file.amendments.length > 0, true);
  assert.deepEqual(Object.keys(file.rules).sort(), ['gornostay','gym3','gym5','integral','lic130','sch119','sch121','sch190','sch61']);
  assert.ok(Object.values(file.rules).every(list => Array.isArray(list) && list.length > 0));
});

test('резервный источник распознаёт реквизиты в заголовках школьных ссылок', () => {
  const page = new URL('https://www.s-82.ru/roditelyam/priem-v-1y-klass');
  assert.deepEqual(readSchoolPage('<a href="/files/2026.pdf"><i></i><span>Постановление мэрии г. Новосибирска о закреплении территорий за образовательными учреждениями № 2520 от 13.03.2026</span></a>', page), [
    {date:'2026-03-13', number:'2520', url:'https://www.s-82.ru/files/2026.pdf'}
  ]);
});

test('после публикации изменяются только затронутые правила и сохраняется источник', () => {
  assert.equal(applySchoolAmendment(rules, newAct, accepted, '2027-03-12'), rules);
  const result = applySchoolAmendment(rules, newAct, accepted, '2027-03-13');
  assert.deepEqual(result.rules.sch61, accepted.replacements.sch61);
  assert.deepEqual(result.rules.sch190, rules.rules.sch190);
  assert.equal(result.startYear, null);
  assert.equal(result.amendments.at(-1).url, url);
  assert.deepEqual(readSchoolRules(serializeSchoolRules(result)), result);
});

test('без даты официальной публикации и непрерывной цепочки данные не меняются', () => {
  const fixed = {...accepted, effectiveDate: '2027-03-20', publicationDelayDays:null};
  assert.throws(() => applySchoolAmendment(rules, {...newAct, publishedOn: undefined}, fixed, '2027-03-22'), /официальной публикации/);
  assert.throws(() => applySchoolAmendment(rules, newAct, {...accepted, previousAmendment: null}, '2027-03-13'), /цепочку/);
});

test('найденная заранее поправка применяется после вступления в силу, даже когда её нет в свежей выдаче', async () => {
  const fixed = {...accepted, effectiveDate: '2027-05-01', publicationDelayDays:null};
  const parse = async document => {
    assert.equal(document.number, newAct.number);
    return {parsed: fixed, url};
  };
  const pending = await refreshSchoolRules(rules, '2027-03-20', async () => ({source: 'registry', documents: [newAct]}), parse);
  assert.deepEqual(pending.rules, rules.rules);
  const next = await refreshSchoolRules(pending, '2027-05-01', async () => ({source:'registry',documents:[]}), parse);
  assert.deepEqual(next.rules.sch61, accepted.replacements.sch61);
  assert.equal(next.pending, null);
});
