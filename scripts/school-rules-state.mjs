const dataPrefix = 'const schoolRulesData = ';
const dataSuffix = ';\nconst schoolRulesStartYear = schoolRulesData.startYear;\nconst schoolRules = schoolRulesData.rules;';

export function readSchoolRules(source) {
  const content = source.trimEnd();
  if (!content.startsWith(dataPrefix) || !content.endsWith(dataSuffix)) {
    throw new Error('Не удалось прочитать файл школьных правил');
  }
  return JSON.parse(content.slice(dataPrefix.length, -dataSuffix.length));
}

export function serializeSchoolRules({startYear, checked, pending, amendments, rules}) {
  const lines = [
    `${dataPrefix}{`,
    `  "startYear": ${JSON.stringify(startYear)},`,
    `  "checked": ${JSON.stringify(checked)},`,
    `  "pending": ${JSON.stringify(pending)},`,
    '  "amendments": [',
    amendments.map(item => `    ${JSON.stringify(item)}`).join(',\n'),
    '  ],',
    '  "rules": {',
    Object.entries(rules).map(([id, streets]) => [
      `    ${JSON.stringify(id)}: [`,
      streets.map(rule => `      ${JSON.stringify(rule)}`).join(',\n'),
      '    ]'
    ].join('\n')).join(',\n'),
    '  }',
    `}${dataSuffix}`,
    ''
  ];
  return lines.join('\n');
}

export function applySchoolAmendment(current, document, parsed, today) {
  const last = current.amendments.at(-1);
  const previous = parsed.previousAmendment;
  if (document.date < last.date || previous?.date !== last.date || previous?.number !== last.number) {
    throw new Error(`Постановление № ${document.number} не продолжает проверенную цепочку поправок`);
  }
  if (!document.publishedOn || document.publishedOn < document.date) {
    throw new Error(`Постановление № ${document.number} найдено на сайте школы, дата официальной публикации не подтверждена`);
  }
  let applicableFrom = parsed.effectiveDate;
  if (parsed.publicationDelayDays !== null && document.publishedOn) {
    const publication = new Date(document.publishedOn + 'T00:00:00Z');
    publication.setUTCDate(publication.getUTCDate() + parsed.publicationDelayDays);
    applicableFrom = publication.toISOString().slice(0, 10);
  }
  if (!applicableFrom || applicableFrom < document.date) {
    throw new Error(`Дата вступления в силу постановления № ${document.number} не подтверждена`);
  }
  if (document.publishedOn > today || applicableFrom > today) {
    return current;
  }
  const rules = {...current.rules};
  for (const [schoolId, streets] of Object.entries(parsed.replacements)) {
    if (!Object.hasOwn(rules, schoolId) || !Array.isArray(streets) || streets.length === 0) {
      throw new Error(`Постановление № ${document.number} содержит неполные правила школы ${schoolId}`);
    }
    rules[schoolId] = streets;
  }
  return {
    ...current,
    startYear: parsed.startYear ?? (document.date.slice(0, 4) === String(current.startYear) ? current.startYear : null),
    amendments: [...current.amendments, {number: document.number, date: document.date, url: document.url}],
    rules
  };
}
