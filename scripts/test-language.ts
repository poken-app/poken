// Runnable check for the language-switch and cleanup-guard helpers:
//   npx tsx --env-file=.env scripts/test-language.ts
// (server.ts throws at import unless GEMINI_API_KEY is non-empty; no network calls are made,
//  so any placeholder value in .env is enough to run these.)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectLanguageSwitchRequest, dominantScript, spokenScript, cleanupLooksBroken, joinChunk, speaksLatin, enforceTranscriptLanguage, transcriptChunk, silencePcmBase64, cleanupChangesMeaning } from '../api/server.js';
// api/server.ts logs uncaught errors and carries on; here a failed assertion has to fail the run.
process.removeAllListeners('uncaughtException').removeAllListeners('unhandledRejection');

// explicit requests, including Gemini's fragmented ASR and CJK phrasing
assert.equal(detectLanguageSwitchRequest('Can we switch to Chinese now?'), 'Simplified Chinese');
assert.equal(detectLanguageSwitchRequest('swi tch to chi nese'), 'Simplified Chinese');
assert.equal(detectLanguageSwitchRequest('let\'s continue in Spanish'), 'Spanish');
assert.equal(detectLanguageSwitchRequest('可以用中文吗'), 'Simplified Chinese');
assert.equal(detectLanguageSwitchRequest('please respond in English from now on'), 'English');
for (const [language, texts] of Object.entries({
  'Simplified Chinese': ['switch to Chinese because I like it', 'Can you guys speak Chinese?', 'okay speak chinese', 'Switch to Chinese only', 'Switch to Chinese mode',
    'switch to chinese right now', 'switch to chinese thank you', 'Can you explain that in Chinese to me?', 'Switch to Chinese and speak slowly',
    'i dont know how to say it so please switch to chinese', 'I am not sure how you say this, can you speak in Chinese?', '我们说中文吧', '你会说中文吗', '用中文再说一遍',
    '请用中文再解释一下', '能不能说中文啊', '请用中文和我说话', '我们用中文交流吧', '用中文告诉我', '说中文就行', '用中文对话', '请用中文提问', '大家用中文吧', '说回中文吧', '要不要换成中文？', 'Can you repeat that in Chinese?'],
  English: ['用英语讲', '用英语再解释一次', 'Back to English, please.', 'Go back to English.'],
  Spanish: ['Use Spanish from now on.', 'speak Spanish please', 'Can you all speak Spanish please', 'Explain it in Spanish one more time', 'Can you explain photosynthesis in Spanish?'],
  French: ['Can you speak French?', "Let's try French", 'everyone speak French', 'Speak in simple French', 'Can you say that in French one more time?', 'explain the last part in French, please'],
  German: ['Could you explain that in German?'], Hindi: ['OK. Switch from English to Hindi'],
  Arabic: ['change the language to Arabic, I am tired'], Portuguese: ['please say that again in Portuguese'],
})) for (const text of texts) assert.equal(detectLanguageSwitchRequest(text), language, text);
// not requests: a lesson that mentions a language or a people
for (const text of [
  'Let me explain how the French Revolution started in 1789.', "I'll explain the Chinese remainder theorem in three steps.",
  'Can you explain why we write Arabic numerals in place value order?', 'So say the French and Indian War ended in 1763.',
  'I want to talk about Spanish colonies in the Americas.', "Let's go to the German unification of 1871.", 'People in Brazil speak Portuguese.',
  'How do you say water in French?', 'How do you say it in French?', 'They answered the king in French.', '法国人说法语和一点英语的历史很长', '他们都说英语',
  'Teach me to use English units', 'Explain the reasons that led to the French invasion', 'Explain what happened to the Chinese immigrants',
  'Let me explain what happened to the Spanish soldiers', 'Explain why people in English-speaking countries drive differently',
  'Let me explain again the French forces', 'Explain how trade in Chinese porcelain worked.', 'the Chinese remainder theorem', "Let's continue in French history",
  "Don't switch to Spanish.", "Don't ever answer in French.", "I don't want you to speak Spanish.", 'No need to switch to French.', "You don't need to answer in German.", 'Please do not speak French.', 'You should never answer in German.', 'How do you explain that in English?', '不要说英语', '别用中文',
  "OK, let's switch to Chinese dynasties.", 'Now let\'s switch to French cinema.', "Let's go on to Arabic poetry.", 'Immigrants need to speak English to get the job.',
  'Most Swiss children start to speak French at school.', 'Some of us speak Spanish at home.', 'In Morocco, they can speak French and Arabic.',
  '苹果用英语怎么说', '科学家经常用英语发表论文', '我们来说英语和法语的区别', '下面讲英语中的过去时', '我们讲汉语拼音的声调', '这首歌用西班牙语唱的',
]) assert.equal(detectLanguageSwitchRequest(text), null, text);
{
  const started = Date.now();
  for (const piece of ['switch it to ', 'explain french ', 'to to to in ', '用中文的', 'how do you say ']) detectLanguageSwitchRequest(piece.repeat(8_000 / piece.length));
  assert.ok(Date.now() - started < 500, 'slow on long input');
}
// script detection
assert.equal(dominantScript('光合作用是植物制造养分的过程'), 'Han');
assert.equal(dominantScript('the water cycle'), 'Latin');
assert.equal(dominantScript('ok'), null);
assert.equal(dominantScript('光合作用是 water cycle'), null); // mixed, no 70% majority
const ENGLISH = 'So plants use the light to make their food, and that is why they need it. ';
for (const [said, script] of [['植物需要阳光才能生长。', 'Han'], ['好的。我们继续。植物需要光。', 'Han'], ['تحدث بالعربية من فضلك', 'Arabic'], ['पौधों को प्रकाश चाहिए।', 'Devanagari'],
  ['光合作用', 'Latin'], ['中华人民共和国', 'Latin'], ['The word 光合作用 means that', 'Latin']] as const) assert.equal(spokenScript(ENGLISH + said), script, said); // a term is not a switch
// one English term, however long, is not a switch; a sentence is
for (const text of ['我们今天讲 photosynthesis', '这个叫做 mitochondria', 'نشرح photosynthesis', 'DNA replication 是', '我们今天讲 the law of supply and demand', 'the law of supply and demand 是什么？', 'نشرح the law of supply and demand', 'deoxyribonucleic acid', 'I am a cat']) assert.equal(speaksLatin(text), false, text);
for (const text of ['OK. That is right. Plants need light. ', '我们开始。 That is right. Plants need light.', 'So the light reaction happens', "Newton's second law says force", 'ok, now we switch over', '好的。Now we do this in English', 'So the light reaction happens. ']) assert.equal(speaksLatin(text), true, text);
// cleanup guard
const prompt = 'Raw speech-to-text (may have missing spaces). Task: produce a transcript … Transcription: Change language.';
assert.equal(cleanupLooksBroken('Change language.', prompt), true);
assert.equal(cleanupLooksBroken('thewater cycle', 'the water cycle'), false);
assert.equal(cleanupLooksBroken('hi', 'x'.repeat(200)), true);
// chunk joining: verbatim concatenation — Gemini streams sub-word fragments and adds its own leading spaces
assert.equal(joinChunk('光合', '作用'), '光合作用');
assert.equal(joinChunk('photosynthesis', 'turns'), 'photosynthesisturns');
assert.equal(joinChunk('the', ' water'), 'the water');
assert.equal(joinChunk('', '光'), '光');
assert.equal(joinChunk('hello,', ' world'), 'hello, world');
// transcript enforcement: Traditional characters become Simplified in a Simplified Chinese session
assert.equal(enforceTranscriptLanguage('光合作用需要陽光', 'Simplified Chinese'), '光合作用需要阳光');
assert.equal(enforceTranscriptLanguage('葉綠素吸收陽光', 'Simplified Chinese'), '叶绿素吸收阳光');
assert.equal(enforceTranscriptLanguage('光合作用需要阳光', 'Simplified Chinese'), '光合作用需要阳光');
assert.equal(enforceTranscriptLanguage('葉綠素 absorbs 陽光', 'Simplified Chinese'), '叶绿素 阳光');
// other languages are untouched by the converter
assert.equal(enforceTranscriptLanguage('the water cycle', 'English'), 'the water cycle');
assert.equal(enforceTranscriptLanguage('photosynthesis needs 陽光', 'English'), 'photosynthesis needs');
assert.equal(enforceTranscriptLanguage('', 'Simplified Chinese'), '');
// Latin-script sessions: full-width punctuation becomes ASCII, a leading continuation ellipsis is dropped
assert.equal(enforceTranscriptLanguage('... Awesome。So let\'s talk about functions。', 'English'), 'Awesome. So let\'s talk about functions.');
assert.equal(enforceTranscriptLanguage('All right。Well，um，how do I？', 'English'), 'All right. Well, um, how do I?');
assert.equal(enforceTranscriptLanguage('All right。Well，um，how do I…？', 'English'), 'All right. Well, um, how do I…?');
assert.equal(enforceTranscriptLanguage('… Wait！ Really： yes； no （maybe）', 'Spanish'), 'Wait! Really: yes; no (maybe)');
assert.equal(enforceTranscriptLanguage('光合作用需要阳光。', 'Simplified Chinese'), '光合作用需要阳光。');
assert.equal(enforceTranscriptLanguage('the water cycle.', 'English'), 'the water cycle.');
// A reply in the wrong script is dropped whole, never reduced to its punctuation: CJK marks are
// Script=Common, so "光合作用，就是阳光。对吗？" in an English session used to surface as ", . ?".
assert.equal(enforceTranscriptLanguage('光合作用，就是阳光。对吗？', 'English'), '');
assert.equal(enforceTranscriptLanguage('光合作用。', 'Spanish'), '');
assert.equal(transcriptChunk('对吗？', 'English'), '');
// …but punctuation that is merely unaccompanied in this chunk still streams normally.
assert.equal(enforceTranscriptLanguage('123。', 'English'), '123.');
assert.equal(enforceTranscriptLanguage('光合作用，对吗？', 'Simplified Chinese'), '光合作用，对吗？');
assert.equal(transcriptChunk(' water', 'English'), ' water');
assert.equal(transcriptChunk(' ?', 'French'), ' ?');
assert.equal(transcriptChunk(' ?', 'German'), '?');
assert.equal(transcriptChunk(' 光', 'Simplified Chinese'), '光');
assert.equal(transcriptChunk(',', 'English'), ',');
assert.equal(transcriptChunk(' 陽光', 'English'), '');
assert.equal(['为什', '么', '麼'].map(c => transcriptChunk(c, 'Simplified Chinese')).join(''), '为什么么'); // 么 alone is not 幺
// trailing silence sent at speech_end: 16 kHz 16-bit mono zeros (800ms = 25600 bytes)
const silence = Buffer.from(silencePcmBase64(800), 'base64');
assert.equal(silence.length, 16000 * 2 * 0.8);
assert.ok(silence.every(b => b === 0));
assert.equal(Buffer.from(silencePcmBase64(0), 'base64').length, 0);

// Gemini returns Chinese spaced out ("光 合 作 用"); the transcript must not inherit that.
assert.equal(transcriptChunk('光 合 作 用 需 要 阳 光 , 水 。', 'Simplified Chinese'), '光合作用需要阳光,水。');
assert.equal(transcriptChunk('叶 绿 素 absorbs 光', 'Simplified Chinese'), '叶绿素光'); // Latin stripped, Han joined
assert.equal(transcriptChunk(' water and carbon dioxide', 'English'), ' water and carbon dioxide');
// A tidied line never changes a number, moves, gains or loses a negation, or turns a word into its opposite.
const tidyings: [string, string, string, boolean][] = [ // language, heard, tidied, refused
  ['English', '3 . 5 metres', '3.5 metres.', false], ['English', '1000 people', '1,000 people', false], ['English', 'i cant', "I can't.", false],
  ['English', 'do not move', "Don't move.", false], ['English', "its not not true", "It's not true.", false], ['English', 'um no no it is', 'No, it is.', false],
  ['English', 'it isnot hard', 'It is not hard.', false], ['French', 'je sais pas', 'Je ne sais pas.', false], ['Hindi', '३.५ है', '3.5 है।', false],
  ['Simplified Chinese', '看下这个', '看一下这个。', false],
  ['English', 'it is 3.5', 'it is 35', true], ['English', 'it is -5', 'it is 5', true], ['English', 'water is not a metal', 'water is a metal', true],
  ['English', 'water is a metal', 'water is not a metal', true], ['English', 'it isnot hard', 'It is hard.', true], ['English', "i can't", 'I can', true],
  ['English', 'three point five', '3.5', false], ['English', 'nineteen forty five', '1945.', false], ['English', 'two cats', 'Three cats.', true],
  ['Spanish', 'mil novecientos cuarenta y cinco', '1945', false], ['German', 'fünfundzwanzig prozent', '25%.', false],
  ['French', 'quatre vingt dix neuf', '99', false], ['Hindi', 'पच्चीस प्रतिशत', '25%', false], ['Arabic', 'خمسة وعشرون', '25', false],
  ['Simplified Chinese', '一九四九年', '1949年。', false], ['Simplified Chinese', '一百二十五', '125', false],
  ['English', 'three no four', 'Four.', false], ['English', 'twenty twenty four', '2024.', false], ['German', 'zweitausendvierundzwanzig', '2024.', false],
  ['English', 'half past three', '3:30.', false], ['German', 'um halb drei', 'Um 2:30.', false], ['Simplified Chinese', '三点半', '3:30。', false],
  ['French', 'au dix neuvième siècle', 'Au XIXe siècle.', false], ['English', 'nought point five', '0.5.', false], ['English', 'the fifteenth one', 'The fifth one.', true],
  ['English', 'plants take in oxygen rather plants take in carbon dioxide', 'Plants take in carbon dioxide.', false],
  ['English', 'it goes to the arteries sorry veins', 'It goes to the veins.', false], ['English', 'it might rain', 'It will rain.', true],
  ['English', 'does the sun move?', 'The sun moves.', true], ['English', 'we need water light and air', 'We need water and air.', true],
  ['English', 'the moon orbits the planet', 'The planet orbits the moon.', true], ['English', 'pressure increases', 'Pressure decreases.', true],
  ['Spanish', 'no es un metal sino un gas', 'Es un metal, no un gas.', true], ['English', 'the leaves no i mean the roots', 'The roots.', false], ['English', 'three no four', 'Three.', true],
  ['English', 'the arteries carry it', 'The veins carry it.', true], ['English', 'fotosynthesis needs light', 'Photosynthesis needs light.', false],
  ['Simplified Chinese', '温度增加', '温度减少。', true],
  ['English', 'it is minus 3 degrees', 'It is -3 degrees.', false], ['English', 'negative 3', '- 3', false], ['English', '5 minus 3', '5 - 3', false],
  ['English', 'pages 3 to 5', 'Pages 3 to 5.', false], ['English', 'it is minus 3 degrees', 'It is 3 degrees.', true], ['Spanish', 'menos 3', '3', true],
  ['Simplified Chinese', '负3度', '3度', true],
  ['German', '3,141', '3141', true], ['German', '3,141', '3.141', true], ['German', '3.141', '3141', false], ['French', '3 141', '3141', false],
  ['German', '1,5', '1.5', false], ['English', '3,141', '3141', false], ['English', '1,000,000', '1000000', false],
  ['Simplified Chinese', '这个非常重要', '这个很重要。', false], ['Simplified Chinese', '特别重要', '很重要', false],
  ['Spanish', 'no es 5', 'Es 5.', true], ['French', "ce n'est pas vrai", "C'est vrai.", true], ['German', 'das ist kein Metall', 'Das ist ein Metall.', true],
  ['Portuguese', 'não é', 'É.', true], ['Hindi', 'यह नहीं है', 'यह है', true], ['Arabic', 'لا يمكن', 'يمكن', true],
  ['Simplified Chinese', '这不是金属', '这是金属。', true], ['Arabic', 'هو ٢٥', 'هو 52', true],
  ['English', 'the plant is not dead it is dormant', 'The plant is dead, it is not dormant.', true],
  ['English', 'acids do not taste sweet they taste sour', 'Acids do taste sweet, they do not taste sour.', true],
  ['German', 'er ist nicht tot er ruht', 'Er ist tot, er ruht nicht.', true], ['English', 'this is irreversible', 'This is reversible.', true],
  ['Hindi', 'यह संभव है', 'यह असंभव है।', true], ['Arabic', 'ما رأيت شيئا', 'رأيت شيئا.', true], ['German', 'er kommt nimmer', 'Er kommt.', true],
  ['English', 'it is 25% salt', 'It is 25 salt.', true], ['English', 'the area is 5²', 'The area is 52.', true],
  ['English', 'add 1,50,000 to 1\'500', 'Add 150000 to 1500.', false], ['Spanish', 'al menos, eh, 5 cosas', 'Al menos 5 cosas.', false],
  ['English', 'I dont I dont know', "I don't know.", false], ['Spanish', 'sin sinoxígeno se apaga', 'Sin oxígeno se apaga.', false],
  ['English', 'we put it in to the beaker', 'We put it into the beaker.', false],
];
for (const [language, heard, tidy, refused] of tidyings) assert.equal(cleanupChangesMeaning(heard, tidy, language), refused, `${language}: ${heard} -> ${tidy}`);

// Number words against figures, in every language: the same value passes; the next one, a lost or a doubled digit do not.
const spelled: Record<string, string> = {
  English: '0:zero 7:seven 11:eleven 21:twenty one 105:one hundred and five 1000:one thousand 1919:nineteen nineteen 2024:two thousand and twenty four 9999:nine thousand nine hundred and ninety nine 100000:one lakh 3.11:three point one one',
  Spanish: '7:siete 21:veintiuno 105:ciento cinco 1919:mil novecientos diecinueve 2024:dos mil veinticuatro 9999:nueve mil novecientos noventa y nueve 3.11:tres coma uno uno',
  French: '7:sept 21:vingt et un 71:soixante et onze 99:quatre vingt dix neuf 1919:mille neuf cent dix neuf 9999:neuf mille neuf cent quatre vingt dix neuf 3.11:trois virgule un un',
  German: '7:sieben 21:einundzwanzig 105:einhundertfünf 1919:neunzehnhundertneunzehn 2024:zweitausendvierundzwanzig 9999:neuntausendneunhundertneunundneunzig 3.11:drei komma eins eins',
  Portuguese: '7:sete 21:vinte e um 31:trinta e um 101:cento e um 1919:mil novecentos e dezenove 10001:dez mil e um 1000000:um milhão 3.11:três vírgula um um',
  Hindi: '7:सात 21:इक्कीस 105:एक सौ पाँच 1919:उन्नीस सौ उन्नीस 2024:दो हज़ार चौबीस 150000:एक लाख पचास हज़ार 3.11:तीन दशमलव एक एक',
  Arabic: '7:سبعة 11:أحد عشر 21:واحد وعشرون 105:مئة وخمسة 1919:ألف وتسعمئة وتسعة عشر 2024:ألفين وأربعة وعشرين 3.8:ثلاثة فاصلة ثمانية',
  'Simplified Chinese': '7:七 11:十一 101:一百零一 1111:一千一百一十一 2011:二零一一 9999:九千九百九十九 10001:一万零一 3.11:三点一一',
};
for (const [language, numbers] of Object.entries(spelled)) {
  for (const [, figures, words] of numbers.matchAll(/([\d.]+):(\D+?)(?= [\d.]+:|$)/g)) {
    assert.equal(cleanupChangesMeaning(words, figures, language), false, `${language}: ${words} -> ${figures}`);
    const wrong = [String(Number(figures) + 1), figures.slice(0, -1), figures + figures.slice(-1)].filter(n => /\d$/.test(n) && Number(n) !== Number(figures));
    for (const other of wrong) assert.equal(cleanupChangesMeaning(words, other, language), true, `${language}: ${words} -> ${other}`);
  }
}
// Large numbers put together from units, against the value worked out here.
const [PARTS, THOUSAND, MILLION] = [[2, 3, 20, 45, 100, 300, 345, 999], 1000, 1e6];
const large: [string, string, [number, string][]][] = [ // language, the parts above as said, units
  ['English', 'two|three|twenty|forty five|one hundred|three hundred|three hundred and forty five|nine hundred and ninety nine', [[THOUSAND, 'thousand'], [1e5, 'lakh'], [MILLION, 'million'], [1e7, 'crore'], [1e9, 'billion']]],
  ['Spanish', 'dos|tres|veinte|cuarenta y cinco|cien|trescientos|trescientos cuarenta y cinco|novecientos noventa y nueve', [[THOUSAND, 'mil'], [MILLION, 'millones']]],
  ['French', 'deux|trois|vingt|quarante cinq|cent|trois cent|trois cent quarante cinq|neuf cent quatre vingt dix neuf', [[THOUSAND, 'mille'], [MILLION, 'millions'], [1e9, 'milliards']]],
  ['German', 'zwei|drei|zwanzig|fünfundvierzig|einhundert|dreihundert|dreihundertfünfundvierzig|neunhundertneunundneunzig', [[THOUSAND, 'tausend'], [MILLION, 'millionen'], [1e9, 'milliarden']]],
  ['Portuguese', 'dois|três|vinte|quarenta e cinco|cem|trezentos|trezentos e quarenta e cinco|novecentos e noventa e nove', [[THOUSAND, 'mil'], [MILLION, 'milhões'], [1e9, 'bilhões']]],
  ['Hindi', 'दो|तीन|बीस|पैंतालीस|एक सौ|तीन सौ|तीन सौ पैंतालीस|नौ सौ निन्यानवे', [[THOUSAND, 'हज़ार'], [1e5, 'लाख'], [1e7, 'करोड़']]],
  ['Arabic', 'اثنان|ثلاثة|عشرون|خمسة وأربعين|مئة|ثلاثمئة|ثلاثمئة وخمسة وأربعين|تسعمئة وتسعة وتسعين', [[THOUSAND, 'ألف'], [MILLION, 'مليون'], [1e9, 'مليار']]],
  ['Simplified Chinese', '二|三|二十|四十五|一百|三百|三百四十五|九百九十九', [[THOUSAND, '千'], [1e4, '万'], [1e8, '亿']]],
];
let generated = 0;
for (const [language, said, units] of large) {
  const parts = said.split('|').map((words, i) => [PARTS[i], words] as const);
  const join = (...words: string[]) => words.join(language === 'Simplified Chinese' ? '' : ' ');
  const check = (words: string, value: number) => {
    if (value < 1e4 || value > 1e10) return;
    generated++;
    assert.equal(cleanupChangesMeaning(words, String(value), language), false, `${language}: ${words} is ${value}`);
    assert.equal(cleanupChangesMeaning(words, String(value + 1), language), true, `${language}: ${words} is not ${value + 1}`);
  };
  for (const [a, first] of parts) for (const [u, unit] of units) {
    check(join(first, unit), a * u);
    for (const [v, over] of units) if (v > u) check(join(first, unit, over), a * u * v); // 三千万, "two thousand crore"
    for (const [b, second] of parts) for (const [v, under] of units) {
      if (v >= u) continue;
      check(join(first, unit, second, under), a * u + b * v);
      for (const [w, over] of units) if (w > u) check(join(first, unit, second, under, over), (a * u + b * v) * w); // 三千二百万
    }
  }
}
assert.ok(generated > 1300, `${generated} large numbers checked`);
assert.equal(cleanupChangesMeaning('it is .5', 'It is 0.5.', 'English'), false);

// The page does not put a space inside a number when the line was tidied between "3." and "5".
const spaced = new Function(`return ${readFileSync(new URL('../public/app.js', import.meta.url), 'utf8').match(/const spaced = (.*);/)![1]}`)();
assert.equal(spaced({ rawText: 'It is 3.' }, '5'), '5');
assert.equal(spaced({ rawText: 'It is done.' }, 'Next'), ' Next');
console.log('language + cleanup checks OK');

// Greek letters used as symbols stay; Greek words still go.
{
  const { enforceTranscriptLanguage: f } = await import('../api/server.js');
  const maths = 'The angle θ is π over 2, so Δv = 0.';
  if (f(maths, 'English') !== maths) throw new Error('symbols lost: ' + f(maths, 'English'));
  if (/\p{Script=Greek}/u.test(f('the cell καλημέρα is small', 'English'))) throw new Error('Greek words kept');
  console.log('Greek symbol checks OK');
}

// Symbols stay in every lesson; words from another language still go.
{
  const { enforceTranscriptLanguage: f } = await import('../api/server.js');
  for (const [language, text] of [
    ['Simplified Chinese', 'DNA 是双螺旋结构，pH 值是 7，所以 x = 3，Δθ 和 sin x，mRNA，NaCl，F = ma。'],
    ['Arabic', 'الحمض النووي DNA و CO2'],
    ['Hindi', 'ATP ऊर्जा देता है, F = ma'],
    ['English', 'The angle Δθ is π/2, so Δv = 0.'],
  ] as const) if (f(text, language) !== text) throw new Error(language + ' lost: ' + f(text, language));
  for (const [language, text] of [['Simplified Chinese', '光 absorbs the Water of it'], ['English', 'the cell καλημέρα και']] as const)
    if (/absorbs|the Water| of | it|καλημέρα|και/.test(f(text, language)) && language !== 'English') throw new Error('foreign words kept: ' + f(text, language));
  if (/\p{Script=Greek}/u.test(f('the cell καλημέρα και', 'English'))) throw new Error('Greek words kept');
  console.log('symbol checks OK');
}

// A space before a quote, bracket or minus sign is a word break in every language but Chinese.
for (const [chunks, want] of [
  [['The answer is', ' -5.'], 'The answer is -5.'],
  [['It is called', ' "mitosis",', ' (a unit).'], 'It is called "mitosis", (a unit).'],
  [['So, "mitosis"', ' .'], 'So, "mitosis".'],
] as const) {
  const got = chunks.map(c => transcriptChunk(c, 'English')).join('');
  if (got !== want) throw new Error('glued transcript: ' + got);
}
if (transcriptChunk('他说 ， 很重要', 'Simplified Chinese') !== '他说，很重要') throw new Error('Chinese spacing');
console.log('transcript spacing checks OK');

// A tidy-up that is not the teacher's line is not put in its place.
for (const out of ["I'm sorry, but I can't help with that.", '```\num yes\n```', '"um yes"', 'Here is the text: um yes']) assert.equal(cleanupLooksBroken('um yes', out), true, out);
for (const [heard, tidy] of [["i'm sorry i cant remember", "I'm sorry, I can't remember."], ['um i cant divide by zero', "I can't divide by zero."], ["so uh here's the trick", "Here's the trick."]]) assert.equal(cleanupLooksBroken(heard, tidy), false, tidy);
// The prompt's words in the teacher's own line are not an echo of the prompt.
assert.equal(cleanupLooksBroken('um this loop does not output anything, do not output', 'This loop does not output anything, do not output.'), false);
assert.equal(cleanupLooksBroken('hello', 'Do not output the prior conversation.'), true);
