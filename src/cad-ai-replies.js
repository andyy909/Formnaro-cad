import { completeQuestion, finishDialog } from './cad-ai-clarification.js';

const names = {
  x: 'X',
  y: 'Y',
  diameter: 'Durchmesser',
  depth: 'Tiefe',
  mode: 'Bohrart oder Tiefe',
  thread: 'Gewindegröße',
};
const fail = (message) => {
  throw Error(message);
};
const ambiguous =
  'Bitte nenne jedes Maß eindeutig, etwa „X35, Y24, Ø6, 5 mm tief“. Die bisherigen Antworten bleiben erhalten.';
const mismatch =
  'Die KI konnte nicht alle Angaben sicher zuordnen. Bitte formuliere sie mit X, Y, Ø, Tiefe oder M neu.';
const adjust =
  /\b(?:korrektur|doch lieber|berichtige|stattdessen|korrigiere|correction|instead|change to)\b|(?:^|\s)ändere\b/iu;

// An independent check of the values proposed by the adapter. A missing,
// additional, duplicated or swapped value must never reach the CAD tool.
const join = String.raw`\s*(?:[:=]|ist|auf|von|soll|wäre|schon mal|nehmen wir|machen wir)?\s*`;
const prefix =
  String.raw`(?:(?<axis>\b[xy])|(?<dia>ø|\bd(?:urchmesser)?)|(?<deep>\b(?:bohr)?tiefe)|(?<screw>\bm))` +
  join +
  String.raw`(?<n>\d{1,2})(?!\d)(?:\s*(?:mm|millimeter)\b)?`;
const suffix = String.raw`\b(?<value>\d{1,2})\s*(?:(?:mm|millimeter)\s*)?(?:im\s+)?(?<what>tief(?:e)?|breit|durchmesser)\b`;
const through = String.raw`\b(?:durch(?:gehend|bohren|gang)?)\b`;
const token = new RegExp([prefix, suffix, through].join('|'), 'giu');
const filler =
  /\b(?:bitte|mach|mache|mal|machst|auf|bei|den|der|das|die|dem|ein|eine|einer|und|sowie|plus|mit|ich|wir|nehme|nimm|nehmen|möchte|hätte|gern|gerne|für|mich|setz|setze|es|soll|sollen|sein|ist|sind|bleibt|bleiben|dann|noch|erst mal nur|schon mal|nur noch|bohren|bohr|ganz|komplett|einmal|also|rest|gleich|später|durchmesser später|tiefe später|passt|gewinde|da|dazu|korrektur|doch lieber|berichtige|stattdessen|korrigiere|jetzt|betragen|wäre|sollte|an|position|als|zum|liegt|setzen)\b|(?:^|\s)ändere\b/giu;

// English words are normalized for independent verification only. The
// network received the full reply. Unknown words and unlabelled numbers stop it.
function englishUnits(text) {
  return text
    .toLowerCase()
    .replace(/\b(?:all the way through|drill through|through)\b/g, 'durch')
    .replace(/\b(\d{1,2}\s*mm)\s+(?:for|as)\s+(?:the\s+)?(diameter|depth)\b/g, '$1 $2')
    .replace(/\bfor\s+the\s+(diameter|depth)\s+use\s+(?=\d)/g, '$1 ')
    .replace(/^\s*(?:please\s+)?take\s+(?=\d{1,2}\s*mm\b)/, '')
    .replace(/\b(?:in |bore )?diameter(?: of)?\b/g, 'durchmesser')
    .replace(/\bdepth(?: of)?\b/g, 'tiefe')
    .replace(/\bdeep\b/g, 'tief')
    .replace(/^(\d+)\s*mm\s+durch\b/g, 'Ø$1 durch')
    .replace(/\b(?:durchmesser|tiefe) later\b/g, ' ')
    .replace(/\b(?:is|to)\b/g, 'ist')
    .replace(
      /\b(?:please|make it|make that|make|set it|set|use|and|with|at|it|a|the|correction|instead|go|i want|later)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

// A reply can introduce its labelled values. Do not ignore arbitrary prose,
// cancellation words, qualifiers or additional numbers in the actual reply.
const replyHeading = new RegExp(
  String.raw`^\s*(?:` +
    String.raw`(?:(?:mein\s+)?nachtrag|(?:(?:meine|als)\s+)?ergänzung|(?:hier\s+)?(?:noch\s+)?(?:meine|die)\s+(?:maße|daten))` +
    String.raw`(?:\s+(?:für das loch|fürs loch|für die bohrung|zur bohrung|zum loch|zur position))?(?:\s+sind)?` +
    String.raw`|bei den (?:maßen|daten) ergänze ich|(?:bitte nimm )?(?:zu dem loch|zum loch|zur bohrung|zur position|für das loch|für die bohrung)(?: noch| brauche ich)?` +
    String.raw`|(?:das\s+loch\s+(?:bitte|kommt)|setz(?:e)?\s+das\s+loch)\s+bei` +
    String.raw`|meine\s+angaben\s+lauten|ergänzend|es\s+fehlt\s+noch` +
    String.raw`)(?:\s*[:,.]\s*|\s+)(?=[xyødm]|tiefe)`,
  'iu',
);
const deferredDiameter = /[.,]\s*(?:ø|durchmesser|den durchmesser)\s+reiche ich später nach[.!]?\s*$/iu;

export function verifyValues(text, raw, english = false) {
  if (english) text = englishUnits(text);
  else {
    text = text.replace(replyHeading, '').replace(/\s+bitte übernehmen[.!]?\s*$/iu, '');
    if (deferredDiameter.test(text)) {
      text = text.replace(deferredDiameter, '');
      if (/ø|\bd(?:urchmesser)?\b|\bd\d/iu.test(text)) fail(ambiguous);
    }
  }
  const seen = new Map();
  if (/\d[.,]\d|[-+−]|\?|\d\s*(?:cm|zoll)\b/iu.test(text)) fail(ambiguous);
  const rest = text.toLowerCase().replace(token, (match, ...args) => {
    const g = args.at(-1);
    const key = g.axis
      ? g.axis
      : g.screw
        ? 'thread'
        : g.dia || ['breit', 'durchmesser'].includes(g.what)
          ? 'diameter'
          : 'depth';
    const n = Number(g.n ?? g.value ?? 0);
    if (seen.has(key))
      fail('Für ' + names[key] + ' stehen mehrere Angaben in der Antwort. Bitte gib nur einen Wert an.');
    if (n === 0 && (g.n || g.value)) fail('Bitte gib ein positives Maß an.');
    seen.set(key, n);
    return ' ';
  });
  if (!seen.size || rest.replace(filler, ' ').replace(/[\s,./:;!]+/g, '')) fail(ambiguous);
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    fail(mismatch);
  }
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).length !== seen.size ||
    (english && (raw.match(/:/g) || []).length !== seen.size) ||
    Object.entries(v).some(([k, n]) => !Number.isInteger(n) || seen.get(k) !== n)
  )
    fail(mismatch);
  return v;
}

export function bareReply(text, field) {
  return (
    /^\d{1,2}(?:\s*mm)?$/iu.test(text.trim()) ||
    (field === 'mode' &&
      /^(?:durch|ganz durch|durchgehend|durchgang|through|drill through|all the way through)$/iu.test(text.trim())) ||
    (field === 'depth' && /^(?:(?:tiefe|depth)\s*)?\d{1,2}\s*(?:mm)?\s*(?:tief|deep)?$/iu.test(text.trim())) ||
    (field === 'diameter' && /^(?:ø|durchmesser|diameter|d=)\s*\d{1,2}\s*(?:mm)?$/iu.test(text.trim())) ||
    (field === 'x' && /^x\s*=?\s*\d{1,2}\s*(?:mm)?$/iu.test(text.trim())) ||
    (field === 'y' && /^y\s*=?\s*\d{1,2}\s*(?:mm)?$/iu.test(text.trim())) ||
    (field === 'thread' && /^m\s*\d{1,2}$/iu.test(text.trim()))
  );
}

function known(original, k, n) {
  const pat = {
    x: /\bx\s*[:=]?\s*(\d+)/gi,
    y: /\by\s*[:=]?\s*(\d+)/gi,
    diameter: /(?:ø|durchmesser)\s*[:=]?\s*(\d+)/gi,
    depth: /(\d+)\s*(?:mm\s*)?tief/gi,
    thread: /\bm\s*(\d+)/gi,
  }[k];
  if (k === 'depth' && n === 0) return /\bdurch(?!messer)/i.test(original);
  if (!pat) return false;
  const matches = [...original.matchAll(pat)];
  return matches.length === 1 && Number(matches[0][1]) === n && !/\d[.,]\d/.test(original);
}

// Rebuild from the original in a stable order. No mutation before the entire
// reply passes, including ranges and the length of the final request.
export function advanceReply(dialog, input, raw) {
  if (dialog.language !== 'en') return advance(dialog, input, raw, false);
  try {
    return advance(dialog, input, raw, true);
  } catch (error) {
    if (error.message.includes('bereits festgelegt'))
      fail('That value is already set. Start with “Correction” to change it.');
    if (error.message.startsWith('Enter ') || error.message.startsWith('Please shorten')) throw error;
    fail(
      'Please give each missing value once, for example “X47, Y23, diameter 7, depth 5”. Previous answers are unchanged.',
    );
  }
}
function advance(dialog, input, raw, english) {
  const { original } = dialog;
  let questions = [...dialog.questions];
  const accepted = { ...dialog.accepted };
  const current = questions.find((q) => !Object.hasOwn(accepted, q.field));
  const has = (k) => questions.some((q) => q.field === k);
  const single = raw === undefined;
  const proposed = single ? { [current.field]: input.trim() } : verifyValues(input, raw, english);
  if (
    !single &&
    ('x' in proposed || 'y' in proposed) &&
    !has('x') &&
    !has('y') &&
    /\b(?:platte|plate)\b/i.test(original) &&
    !/\b[xy]\s*[:=]?\s*[-+]?\d|mittig|mitte|zentrum|zentral|center|centre|middle/i.test(original)
  ) {
    questions = [
      {
        field: 'x',
        question: english ? 'What is the X position in mm?' : 'An welcher X-Position soll ich arbeiten (in mm)?',
      },
      {
        field: 'y',
        question: english ? 'What is the Y position in mm?' : 'An welcher Y-Position soll ich arbeiten (in mm)?',
      },
      ...questions,
    ];
  }
  let changed = false;
  for (const [k, value] of Object.entries(proposed)) {
    const field = k === 'depth' && has('mode') ? 'mode' : k;
    if (!has(field)) {
      if (known(english ? englishUnits(original) : original, k, value)) continue;
      fail(names[k] + ' passt nicht zur offenen Frage. Ändere bereits im Auftrag genannte Maße bitte direkt oben.');
    }
    const answer = k === 'depth' && value === 0 ? 'durch' : String(value);
    const checked = completeQuestion(original, field, answer, has('x') || has('y'), english);
    const suffix = checked.slice(checked.lastIndexOf(', ') + 2);
    if (accepted[field]?.suffix === suffix) continue;
    if (accepted[field] && !adjust.test(input))
      fail(names[field] + ' ist bereits festgelegt. Für eine Änderung beginne mit „Korrektur“.');
    accepted[field] = { answer, suffix };
    changed = true;
  }
  if (!changed) fail('Diese Angaben habe ich schon. Bitte ergänze die offene Angabe.');
  let text = original;
  const values = [];
  for (const { field } of questions) {
    if (!accepted[field]) continue;
    text = completeQuestion(text, field, accepted[field].answer, has('x') || has('y'), english);
    values.push(accepted[field].suffix);
  }
  const index = questions.findIndex((q) => !Object.hasOwn(accepted, q.field));
  if (index < 0) text = finishDialog(text, questions, english);
  return { ...dialog, text, questions, accepted, values, index };
}
