import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {findLozhokActs} from '../scripts/find-lozhok-acts.mjs';

const earlier = {date: '2026-03-31', number: '778-па'};
const trusted = {date: '2026-04-30', number: '1180-па'};
const hosts = {
  gus: 'gus-18.edusite.ru', krglin: 's-7-krglin.edusite.ru',
  izd: 'school58izd.edusite.ru', bary: 'baryshevo.edusite.ru'
};
const digital = 'https://school58izd.edusite.ru/sveden/files/cee74f780ac1855459722c8d0f1ef86e.pdf';
const signed = '/sveden/files/6acfd049544a34dfb7400e7b3e0e33c6.pdf';
const fixture = name => readFileSync(new URL(`fixtures/lozhok-listing-${name}.html`, import.meta.url), 'utf8');
const liveListings = {
  [hosts.gus]: fixture('gus18'), [hosts.krglin]: fixture('krglin'),
  [hosts.izd]: fixture('school58'), [hosts.bary]: fixture('baryshevo')
};

const subject = 'О внесении изменений в перечень учреждений, закреплённых за территориями Новосибирского района Новосибирской области';
const next = `Постановление от 09.03.2027 № 406-па «${subject}» к постановлению от 13.03.2025 № 473-апа`;
const fresh = '/sveden/files/406.pdf';
const freshDigital = '/sveden/files/406-text.pdf';
const publication = 'Официально опубликовано в газете «Новосибирский район — территория развития» (специальный выпуск № 340 от 10.03.2027)';

function options(listings = liveListings, readPdfText = async () => '') {
  return {fetchPage: async page => new Response(listings[page.hostname] ?? ''), readPdfText};
}

function card(url, title, note = '') {
  return `<li><a class="document" href="${url}"><span class="document-name">${title}</span><span class="document-info">PDF</span></a>${note}</li>`;
}

function pdf(date, number, title = subject) {
  return `АДМИНИСТРАЦИЯ НОВОСИБИРСКОГО РАЙОНА\nНОВОСИБИРСКОЙ ОБЛАСТИ\nПОСТАНОВЛЕНИЕ\n` +
    `${date} г.   г. Новосибирск   № ${number}\n${title}\nПОСТАНОВЛЯЕТ:\n1. Приложение изложить в новой редакции.\fПриложение к постановлению.`;
}

test('школьные карточки подтверждают №1180-па, а короткая подпись у цифровой копии уточняется по самому PDF', async () => {
  const text = pdf('30.04.2026', '1180-па');
  const read = async url => {
    assert.equal(url, digital);
    return text;
  };
  const result = await findLozhokActs(earlier, options(liveListings, read));
  assert.deepEqual(result, {source: 'schools', documents: [{
    ...trusted, url: digital, urls: [digital, ...[hosts.gus, hosts.krglin, hosts.izd].map(host => `https://${host}${signed}`)],
    publishedOn: null, text
  }]});
  assert.deepEqual(await findLozhokActs(trusted, options(liveListings, read)), {source: 'schools', documents: []});
});

test('новый акт обнаруживается на одном сайте, а для проверки списка нужны две школы', async () => {
  const added = {...liveListings, [hosts.gus]: liveListings[hosts.gus] + card(fresh, next)};
  const {documents} = await findLozhokActs(trusted, options(added));
  assert.deepEqual(documents, [{date: '2027-03-09', number: '406-па', url: `https://${hosts.gus}${fresh}`,
    urls: [`https://${hosts.gus}${fresh}`], publishedOn: null}]);
  await assert.rejects(findLozhokActs(trusted, options({
    [hosts.gus]: added[hosts.gus].repeat(2), [hosts.bary]: liveListings[hosts.bary]
  })), /не подтверждено/);
});

test('реквизиты нового базового акта читаются на его первой странице, а проект и ссылки на другие сайты исключаются', async () => {
  const baseTitle = 'О закреплении муниципальных образовательных учреждений за территориями Новосибирского района Новосибирской области';
  const draft = `Проект ${next}`;
  const listings = {
    ...liveListings,
    [hosts.gus]: liveListings[hosts.gus] + card(fresh, draft) + card(`https://outside.example${fresh}`, next) +
      card('/sveden/files/472.pdf', 'Постановление «' + baseTitle + '»'),
    [hosts.krglin]: liveListings[hosts.krglin] + card('/sveden/files/draft.pdf', subject)
  };
  const {documents} = await findLozhokActs(trusted, options(listings, async url => {
    switch (new URL(url).pathname) {
      case '/sveden/files/472.pdf': return pdf('30.03.2027', '472-апа', baseTitle);
      case '/sveden/files/draft.pdf': return pdf('09.03.2027', '406-па', `Проект ${subject}`);
      default:
        assert.equal(url, digital);
        return '';
    }
  }));
  assert.deepEqual(documents.map(({number, date}) => ({number, date})), [{number: '472-апа', date: '2027-03-30'}]);
});

test('дата официальной публикации подтверждается совпадающими сведениями о выпуске в карточках двух школ', async () => {
  const listings = {
    ...liveListings,
    [hosts.gus]: liveListings[hosts.gus] + card(fresh, next, `<span>${publication}</span>`),
    [hosts.izd]: liveListings[hosts.izd] + card(freshDigital, subject,
      '<span>Официально опубликовано в специальном выпуске газеты &laquo;Новосибирский район – территория развития&raquo; от 10.03.2027, № 340</span>')
  };
  const text = pdf('09.03.2027', '406-па');
  const discover = records => findLozhokActs(trusted, options(records, async url => url.endsWith(freshDigital) ? text : ''));
  const result = await discover(listings);
  assert.deepEqual(result.documents, [{date: '2027-03-09', number: '406-па', publishedOn: '2027-03-10',
    publication: {issue: '340', sources: [`https://${hosts.gus}/sveden/vacant2.html`, `https://${hosts.izd}/sveden/vacant`]},
    url: `https://${hosts.izd}${freshDigital}`, urls: [`https://${hosts.izd}${freshDigital}`, `https://${hosts.gus}${fresh}`], text}]);

  for (const change of [
    html => html.replace('№ 340', '№ 339'),
    html => html.replace(/<span>Официально опубликовано[^<]+<\/span>/, '<span>Опубликован/изменён 10.03.2027</span>'),
    html => html.replace('<span>Официально опубликовано', '</li><li><span>Официально опубликовано')
  ]) {
    const {documents} = await discover({...listings, [hosts.izd]: change(listings[hosts.izd])});
    assert.equal(documents[0].publishedOn, null);
    assert.equal(documents[0].publication, undefined);
  }
});

test('резервное чтение принимает только HTML точной школьной страницы с успешным статусом источника', async () => {
  const relayOptions = {
    readPdfText: async () => '',
    fetchPage: async () => { throw new Error('Тайм-аут прямого запроса'); }
  };
  function relay(rewrite = data => data) {
    return async (url, request) => {
      assert.equal(url.origin, 'https://r.jina.ai');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers['X-Respond-With'], 'html');
      const page = new URL(url.pathname.slice(1));
      const data = {finalUrl: page.href, httpStatus: 200, html: liveListings[page.hostname]};
      return Response.json({data: page.hostname === hosts.gus ? data : rewrite(data)});
    };
  }
  assert.deepEqual(await findLozhokActs(trusted, {...relayOptions, fetchRelay: relay()}), {source: 'schools', documents: []});
  for (const rewrite of [
    data => ({...data, finalUrl: data.finalUrl.replace('/sveden/', '/other/')}),
    data => ({...data, finalUrl: 'https://outside.example/sveden/vacant'}),
    data => ({...data, httpStatus: 401}),
    data => ({...data, html: {body: data.html}})
  ]) {
    await assert.rejects(findLozhokActs(trusted, {...relayOptions, fetchRelay: relay(rewrite)}), /не подтверждено/);
  }
});
