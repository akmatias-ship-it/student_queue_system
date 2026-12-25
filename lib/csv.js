function parseCsv(input, maxRows) {
  const text = String(input || '').replace(/^\uFEFF/, '');
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      if (field.length !== 0) throw new Error('CSV contains a quote in an unquoted field.');
      quoted = true;
    } else if (character === ',') {
      record.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      record.push(field);
      if (record.some((value) => value.trim() !== '')) {
        records.push(record);
        if (records.length > maxRows + 1) throw new Error(`CSV may contain at most ${maxRows} data rows.`);
      }
      record = [];
      field = '';
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error('CSV contains an unclosed quoted field.');
  record.push(field);
  if (record.some((value) => value.trim() !== '')) records.push(record);
  if (!records.length) throw new Error('CSV file is empty.');

  const headers = records.shift().map((header) => header.trim().toLowerCase());
  if (new Set(headers).size !== headers.length) throw new Error('CSV contains duplicate column names.');

  const rows = records.map((values, index) => {
    if (values.length !== headers.length) {
      throw new Error(`CSV row ${index + 2} has a different number of columns than the header.`);
    }
    return Object.fromEntries(headers.map((header, column) => [header, values[column].trim()]));
  });
  if (rows.length > maxRows) throw new Error(`CSV may contain at most ${maxRows} data rows.`);

  return { headers, rows };
}

module.exports = { parseCsv };
