const bbox = "54.8,83,54.895,83.225";
const endpoints = [
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter"
];

const datasets = {
  background: {
    selectors: [
      'way["highway"]',
      'way["railway"]',
      'way["waterway"]',
      'way["natural"="water"]',
      'way["landuse"~"forest|residential|retail|industrial|commercial|grass|meadow|cemetery"]',
      'way["leisure"~"park|garden|sports_centre|pitch"]',
      'way["building"]'
    ],
    output: "geom",
    tags: ["natural", "waterway", "landuse", "leisure", "highway", "railway", "building"],
    limit: 18000
  },
  addresses: {
    selectors: ['node["addr:housenumber"]', 'way["addr:housenumber"]', 'relation["addr:housenumber"]'],
    output: "center geom",
    tags: ["addr:housenumber", "addr:housename", "addr:street", "addr:place", "addr:suburb", "addr:city"]
  },
  schools: {
    selectors: ['node["amenity"="school"]', 'way["amenity"="school"]', 'relation["amenity"="school"]'],
    output: "center geom",
    tags: ["name", "official_name", "addr:street", "addr:housenumber"]
  }
};

function createQuery({selectors, output}) {
  const lines = selectors.map(selector => `  ${selector}(${bbox});`).join("\n");
  return `[out:json][timeout:35][maxsize:134217728];\n(\n${lines}\n);\nout body ${output};`;
}

function copyPoint(point) {
  if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) {
    throw new Error("Некорректные координаты объекта OpenStreetMap");
  }
  return {lat: point.lat, lon: point.lon};
}

function compactElement(element, tagNames) {
  const {type, id} = element;
  const tags = Object.fromEntries(tagNames
    .filter(name => element.tags?.[name] !== undefined)
    .map(name => [name, element.tags[name]]));
  const result = {type, id, tags};

  if (type === "node" && element.lat !== undefined && element.lon !== undefined) {
    Object.assign(result, copyPoint(element));
  } else if (element.geometry?.length) {
    result.geometry = element.geometry.map(copyPoint);
  } else if (element.center) {
    result.center = copyPoint(element.center);
  } else {
    // Карта использует геометрию первого подходящего объекта в отношении OSM.
    const member = element.members?.find(item => item.geometry?.length);
    if (member) {
      result.geometry = member.geometry.map(copyPoint);
    }
  }

  return result;
}

function prepareDataset(response, name, dataset, minimumDate) {
  if (response?.remark) {
    throw new Error(`${name}: Overpass сообщил об ошибке: ${response.remark}`);
  }
  if (!Array.isArray(response?.elements) || response.elements.length === 0) {
    throw new Error(`${name}: набор данных OpenStreetMap пуст или повреждён`);
  }

  const timestamp = Date.parse(response.osm3s?.timestamp_osm_base);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`${name}: ответ Overpass не содержит дату данных OpenStreetMap`);
  }
  if (timestamp < Date.parse(minimumDate)) {
    throw new Error(`${name}: данные Overpass старше уже загруженных`);
  }

  const elements = dataset.limit ? response.elements.slice(0, dataset.limit) : response.elements;
  return {
    date: new Date(timestamp).toISOString(),
    elements: elements.map(element => compactElement(element, dataset.tags))
  };
}

function combineDatasets(prepared) {
  const entries = Object.entries(prepared);
  const sourceDates = Object.fromEntries(entries.map(([name, {date}]) => [name, date]));
  const sourceDate = new Date(Math.min(...Object.values(sourceDates).map(Date.parse))).toISOString();
  const elements = Object.fromEntries(entries.map(([name, data]) => [name, data.elements]));
  return {sourceDate, sourceDates, ...elements};
}

export function buildMapData(responses) {
  const prepared = Object.fromEntries(Object.entries(datasets).map(([name, dataset]) => [
    name, prepareDataset(responses[name], name, dataset)
  ]));
  return combineDatasets(prepared);
}

async function fetchDataset(name, dataset, minimumDate) {
  const query = createQuery(dataset);
  const errors = [];

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const url = new URL(endpoint);
      url.searchParams.set("data", query);
      const response = await fetch(url, {cache: "no-store", signal: controller.signal});
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return prepareDataset(await response.json(), name, dataset, minimumDate);
    } catch (error) {
      errors.push(`${endpoint}: ${controller.signal.aborted ? "истекло время ожидания" : error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`${name}: ${errors.join("; ")}`);
}

export async function fetchMapData(minimumDates = {}) {
  const results = await Promise.allSettled(Object.entries(datasets).map(async ([name, dataset]) => [
    name, await fetchDataset(name, dataset, minimumDates[name])
  ]));
  const failed = results.find(result => result.status === "rejected");
  if (failed) {
    throw failed.reason;
  }
  return combineDatasets(Object.fromEntries(results.map(result => result.value)));
}
