// Preserve the original wording and use only values the user supplied.
export function completeQuestion(text, field, value, needsPosition = false, english = false) {
  const answer = value.trim().toLowerCase();
  if (!answer) throw Error(english ? 'Enter a value first.' : 'Bitte gib zuerst eine Antwort ein.');
  let suffix;
  if (field === 'thread') {
    const match = /^m?\s*(6|8|10)$/.exec(answer);
    if (!match) throw Error(english ? 'Enter M6, M8 or M10.' : 'Bitte M6, M8 oder M10 angeben.');
    suffix = 'M' + match[1];
  } else if (
    field === 'mode' &&
    /^(?:durch|durchgehend|durchgang|ganz durch|through|all the way through|drill through)$/.test(answer)
  ) {
    suffix = english ? 'through' : 'durchgehend';
  } else {
    const rules = {
      x: [/^x?\s*=?\s*(\d{1,2})\s*(?:mm)?$/, 1, 79],
      y: [/^y?\s*=?\s*(\d{1,2})\s*(?:mm)?$/, 1, 59],
      diameter: [/^(?:ø|durchmesser|diameter|d=)?\s*(\d{1,2})\s*(?:mm)?$/, 2, 24],
      depth: [/^(?:(?:tiefe|depth)\s*)?(\d{1,2})\s*(?:mm)?\s*(?:tief|deep)?$/, 1, 29],
    };
    const key = field === 'mode' ? 'depth' : field;
    if (!Object.hasOwn(rules, key)) throw Error('Bitte korrigiere den vollständigen Auftrag oben.');
    const [format, min, max] = rules[key],
      n = Number(format.exec(answer)?.[1]);
    const positioned = needsPosition || /\b[xy]\s*[:=]?\s*[-+]?\d/i.test(text);
    const limit = positioned && key === 'diameter' ? 12 : positioned && key === 'depth' ? 9 : max;
    if (!Number.isInteger(n) || n < min || n > limit)
      throw Error(
        english
          ? 'Enter a whole number between ' + min + ' and ' + limit + ' mm.'
          : 'Erwartet wird eine ganze Zahl von ' + min + ' bis ' + limit + ' mm.',
      );
    suffix =
      key === 'depth' ? n + (english ? ' mm deep' : ' mm tief') : key === 'diameter' ? 'Ø' + n : key.toUpperCase() + n;
  }
  const combined = text.trim().replace(/[.?!,]+$/, '') + ', ' + suffix;
  if (combined.length > 160)
    throw Error(
      english
        ? 'Please shorten the original request to 160 characters in total.'
        : 'Bitte kürze den ursprünglichen Auftrag auf insgesamt 160 Zeichen.',
    );
  return combined;
}

// Substitute a resolved location only when both coordinates came from the dialog.
export function finishDialog(text, questions, english = false) {
  // The dialog appends validated answers. Only retire an explicit statement
  // of missing dimensions once both fields are supplied. Keep all other text.
  if (!english && ['diameter', 'depth'].every((field) => questions.some((q) => q.field === field))) {
    text = text.replace(
      /[.,]\s*(?:durchmesser und tiefe|tiefe und durchmesser)\s+(?:fehlen(?: noch)?|sind noch offen)(?=, Ø\d{1,2}, \d{1,2} mm tief$)/iu,
      '',
    );
    // Rephrase only a complete centre request, with no other qualifiers.
    text = text.replace(
      /^(?:das|ein) sackloch soll (mittig|zentral) in die platte, (Ø\d{1,2}), (\d{1,2} mm tief)$/iu,
      'Sackloch $1 in der Platte, $2, $3.',
    );
  }
  if (!['x', 'y'].every((k) => questions.some((q) => q.field === k))) return text;
  if (english) {
    // Bind both supplied coordinates to the plate. Keep all other constraints.
    const resolved = text
      .replace(/,?\s*\bposition still open\b/i, '')
      .replace(/\ban off[- ]cent(?:er|re) /i, 'a ')
      .replace(/\boff[- ]cent(?:er|re)\b\s*/i, '')
      .replace(/\s*, (X\d+), (Y\d+)(?=,|$)/i, ' at $1 $2')
      .trim();
    // Only rephrase an entire, simple hole request. Never remove an
    // unrecognized qualification, thread direction or extra measurement.
    const hole =
      /^(?:please |could you |can you |i need |i want )?(?:make |add |put |drill )?(?:a )?(?:blind )?hole (?:in|on|to) (?:my |the )?plate at (X\d+ Y\d+), (Ø\d+), (\d+ mm deep|through)$/i.exec(
        resolved,
      );
    if (hole && !(/blind/i.test(resolved) && hole[3] === 'through'))
      return 'Drill ' + hole[2] + ' in the plate at ' + hole[1] + ', ' + hole[3] + '.';
    const pilot =
      /^(?:(?:i need |i want |add )a thread in|(?:please )?(?:tap|thread)) the pilot hole (?:in|on) the plate at (X\d+ Y\d+), (M\d+)$/i.exec(
        resolved,
      );
    if (pilot) return 'Tap ' + pilot[2] + ' in the pilot hole at ' + pilot[1] + ' in the plate.';
    return resolved;
  }
  return text
    .replace(/\ban (?:einer )?freie[nr] (?:Stelle|Position)\b([^,]*), (X\d+), (Y\d+)(?=,|$)/i, 'bei $2 $3$1')
    .replace(/(?:,\s*freie Position|[.]\s*Die Position ist noch offen), (X\d+), (Y\d+)(?=,|$)/i, ' bei $1 $2');
}
