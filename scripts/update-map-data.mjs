import {randomUUID} from "node:crypto";
import {mkdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {buildMapData, fetchMapData} from "./overpass-map-data.mjs";

const args = process.argv.slice(2);

try {
  let data;
  if (args.length === 0) {
    data = await fetchMapData();
  } else if (args[0] === "--from-files" && args.length === 4) {
    const [background, addresses, schools] = await Promise.all(args.slice(1).map(async path =>
      JSON.parse(await readFile(path, "utf8"))
    ));
    data = buildMapData({background, addresses, schools});
  } else {
    throw new Error("Запуск: node scripts/update-map-data.mjs [--from-files background.json addresses.json schools.json]");
  }

  const outputDir = new URL("../data/", import.meta.url);
  const output = new URL("map.json", outputDir);
  const temporary = new URL(`map-${randomUUID()}.tmp`, outputDir);
  await mkdir(outputDir, {recursive: true});
  try {
    await writeFile(temporary, JSON.stringify(data) + "\n", {flag: "wx"});
    await rename(temporary, output);
  } finally {
    await rm(temporary, {force: true});
  }
  console.log(`Обновлён data/map.json. Данные OpenStreetMap на ${data.sourceDate}.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
