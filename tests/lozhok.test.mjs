import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {buildMapData} from "../scripts/overpass-map-data.mjs";

function latLngBounds(first, second) {
  const points = second ? [first, second] : first;
  const latitudes = points.map(point => point[0]);
  const longitudes = points.map(point => point[1]);
  const south = Math.min(...latitudes);
  const north = Math.max(...latitudes);
  const west = Math.min(...longitudes);
  const east = Math.max(...longitudes);
  return {
    contains([lat, lon]) {
      return lat >= south && lat <= north && lon >= west && lon <= east;
    },
    pad(ratio) {
      const lat = ratio * (north - south);
      const lon = ratio * (east - west);
      return latLngBounds([south - lat, west - lon], [north + lat, east + lon]);
    }
  };
}

const readProjectFile = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const mapScript = readProjectFile("index.html").match(/<script>([\s\S]+)<\/script>/)[1];
const initialization = mapScript.indexOf('document.getElementById("panelToggle").addEventListener');
assert(initialization > 0);
const leaflet = {
  latLngBounds,
  latLng: (lat, lon) => [lat, lon],
  map: () => ({fitBounds() {}}),
  layerGroup: () => ({addTo() { return this; }}),
  control: () => ({addTo() {}})
};
function loadMap(rules) {
  return runInNewContext([
    readProjectFile("data/school-rules.js"),
    readProjectFile("data/lozhok.js"),
    `const lozhokRulesData = ${JSON.stringify(rules)};`,
    mapScript.slice(0, initialization),
    "({classifyAddress, getAddressFromTags, REGION_BOUNDS, SCHOOL_FALLBACK_ADDRESSES, SCHOOLS, tooltipHtml});"
  ].join("\n"), {L: leaflet});
}
const lozhokRules = {school: {name: "Барышевская средняя школа № 9", label: "Барышевская школа № 9"}};
const {classifyAddress, getAddressFromTags, REGION_BOUNDS, SCHOOL_FALLBACK_ADDRESSES, SCHOOLS, tooltipHtml} = loadMap(lozhokRules);

test("Переход к Шлюзу показывает жилые улицы и обе школы", () => {
  const {shlyuz} = REGION_BOUNDS;
  assert(shlyuz.contains([54.845264, 83.039897])); // Русская, 2
  assert(shlyuz.contains([54.854942, 83.050658])); // Балтийская, 29
  assert(shlyuz.contains(SCHOOL_FALLBACK_ADDRESSES.sch119.point));
  assert(shlyuz.contains(SCHOOL_FALLBACK_ADDRESSES.sch121.point));
});

const addressTags = (street, house, location = {}) => ({"addr:street": street, "addr:housenumber": house, ...location});
const schoolIds = (tags, point) => Array.from(classifyAddress(getAddressFromTags(tags), tags, point), ({school}) => school.id);
const tesla = [54.8420749, 83.1785817];

test("Дома Горок Академпарка на улицах Тесла и Флеминга закреплены за школой № 9", () => {
  const teslaTags = addressTags("улица Тесла", "9");
  assert.deepEqual(schoolIds(teslaTags, tesla), ["lozhok"]);
  assert.deepEqual(schoolIds(addressTags("улица Александра Флеминга", "9"), [54.8396038, 83.1732845]), ["lozhok"]);
  assert.deepEqual(schoolIds(addressTags("бульвар Леонардо да Винчи", "9", {
    "addr:suburb": "Коттеджный посёлок «Горки Академпарка»"
  }), [54.8415271, 83.1799198]), ["lozhok"]);
  const address = getAddressFromTags(teslaTags);
  assert.match(tooltipHtml(address, classifyAddress(address, teslaTags, tesla), false), /Барышевская школа № 9/u);
  assert.equal(SCHOOLS.filter(school => school.id === "lozhok").length, 1);
});

test("В карточке дома отображается школа из опубликованного районного закрепления", () => {
  const updated = loadMap({school: {name: "Тестовая школа № 42"}});
  const tags = addressTags("улица Тесла", "9");
  const address = updated.getAddressFromTags(tags);
  const matches = updated.classifyAddress(address, tags, tesla);
  assert.match(updated.tooltipHtml(address, matches, false), /Тестовая школа № 42/u);
});

test("При совпадении названий районная школа различима в фильтре и легенде", () => {
  const {SCHOOLS: schools} = loadMap({school: {name: "Школа №61"}});
  assert.equal(schools.find(school => school.id === "lozhok").name, "Школа №61 (Ложок)");
  assert.equal(schools.find(school => school.id === "sch61").name, "Школа №61");
});

test("Солнечная улица распознаётся по контуру Ложка при отсутствии населённого пункта", () => {
  const tags = addressTags("Солнечная улица", "6");
  assert.deepEqual(schoolIds(tags, [54.844992, 83.1947534]), ["lozhok"]);
  assert.deepEqual(schoolIds(tags, [54.857, 83.18]), []);
  assert.deepEqual(schoolIds(tags, [54.822, 83.14]), []);
  assert(REGION_BOUNDS.lozhok.contains(tesla));
  assert(REGION_BOUNDS.lozhok.contains([54.844992, 83.1947534]));
});

test("Подтверждённый посёлок в адресе позволяет сопоставить дом без улицы", () => {
  const tags = {"addr:housenumber": "3", "addr:city": "п. Ложок"};
  assert.deepEqual(schoolIds(tags, [54.8412059, 83.1971862]), ["lozhok"]);
  assert.deepEqual(schoolIds(tags, [54.843, 83.095]), []);
});

test("Название квартала дополняет адрес с указанным посёлком Ложок", () => {
  const tags = addressTags("Солнечная", "43", {"addr:city": "Ложок", "addr:suburb": "Да Винчи"});
  assert.deepEqual(schoolIds(tags, [54.84499, 83.19475]), ["lozhok"]);
});

test("Противоречивые поля адреса и неизвестная улица внутри посёлка оставляют дом без закрепления", () => {
  const solar = [54.84499, 83.19475];
  assert.deepEqual(schoolIds(addressTags("Солнечная", "6", {"addr:city": "Новосибирск"}), solar), []);
  assert.deepEqual(schoolIds(addressTags("Солнечная", "6", {"addr:place": "СНТ Надежда-3"}), solar), []);
  assert.deepEqual(schoolIds(addressTags("Солнечная", "6", {
    "addr:city": "Новосибирск", "addr:suburb": "Ложок"
  }), solar), []);
  assert.deepEqual(schoolIds(addressTags("Солнечная", "6", {
    "addr:city": "Ложок", "addr:place": "Барышево"
  }), solar), []);
  assert.deepEqual(schoolIds(addressTags("Солнечная", "6", {
    "addr:city": "Барышево", "addr:suburb": "Горки Академпарка"
  }), solar), []);
  assert.deepEqual(schoolIds(addressTags("Тихая", "1"), tesla), []);
});

test("Городское закрепление действует за пределами Ложка", () => {
  assert.deepEqual(schoolIds(addressTags("Тихая", "1"), [54.8522984, 83.0594961]), ["sch121"]);
  assert.deepEqual(schoolIds(addressTags("Академическая", "12", {"addr:city": "Новосибирск"}), [54.843, 83.095]), ["gym5"]);
});

test("Тихая, 195 у СНТ «Экспериментатор-1» остаётся без подтверждённого закрепления", () => {
  const east = [54.8517479, 83.1741384];
  assert.deepEqual(schoolIds(addressTags("Тихая улица", "195"), east), []);
  assert.deepEqual(schoolIds(addressTags("Тихая улица", "195", {"addr:city": "Новосибирск"}), east), []);
});

test("Дома на Тихой улице Шлюза сопоставляются со школой № 121 по координатам", () => {
  assert.deepEqual(schoolIds(addressTags("Тихая улица", "5"), [54.8480741, 83.0617544]), ["sch121"]);
  const six = [54.8530996, 83.0668092];
  assert.deepEqual(schoolIds(addressTags("Тихая улица", "6", {"addr:city": "Новосибирск"}), six), ["sch121"]);
  assert.deepEqual(schoolIds(addressTags("Тихая улица", "6"), six), ["sch121"]);
  assert.deepEqual(schoolIds(addressTags("улица Тихая", "2"), [54.8516739, 83.0643127]), ["sch121"]);
});

test("При подготовке снимка Overpass сохраняется населённый пункт адресного объекта", () => {
  const element = {
    type: "node", id: 1, lat: tesla[0], lon: tesla[1],
    tags: addressTags("Тесла", "9", {"addr:city": "Ложок"})
  };
  const response = {osm3s: {timestamp_osm_base: "2026-11-27T17:55:49Z"}, elements: [element]};
  const snapshot = buildMapData({background: response, addresses: response, schools: response});
  assert.equal(snapshot.addresses[0].tags["addr:city"], "Ложок");
  assert.equal(snapshot.background[0].tags["addr:city"], undefined);
  assert.equal(snapshot.schools[0].tags["addr:city"], undefined);
});
