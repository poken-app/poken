// Number words read as values, so "nineteen forty five" and "1945" compare equal and "two" and "three" do not.
// Words are looked up as the tidy-up check spells them: lower case, without accents or Arabic hamza.

export const plainWord = (word: string): string => word.normalize('NFD').replace(/[\u0300-\u036f\u064b-\u065f'’]/g, '');

/** "0:zero 1:one|a" or a list counted up from a start. */
function table(spec: string, start?: number): [string, number][] {
  return spec.split(' ').flatMap((entry, i) => {
    const [value, words] = start === undefined ? entry.split(':') : [String(start + i), entry];
    return words.split('|').map(w => [plainWord(w), Number(value)] as [string, number]);
  });
}

type Numerals = { values: Map<string, number>; join: string[]; point: string[]; one: string[] };
const numerals = (entries: [string, number][], join: string, point: string, one: string): Numerals =>
  ({ values: new Map(entries), join: join.split(' '), point: point.split(' ').map(plainWord), one: one.split(' ').map(plainWord) });

const HUNDRED = 100, THOUSAND = 1000, MILLION = 1e6, BILLION = 1e9;

const arabicUnits = 'واحد|واحدة|أحد|إحدى اثنان|اثنين|اثنا|اثني|اثنتان|اثنتين|اثنتا ثلاثة|ثلاث أربعة|أربع خمسة|خمس ستة|ست سبعة|سبع ثمانية|ثمان|ثماني تسعة|تسع';
const arabicHundreds = arabicUnits.split(' ').slice(2).flatMap((forms, i) =>
  forms.split('|').flatMap(f => ['مئة', 'مائة'].map(h => [plainWord(f.replace(/ة$/, '') + h), (i + 3) * 100] as [string, number])));

const NUMERALS: Record<string, Numerals> = {
  English: numerals([...table('zero|nought|naught one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen', 0),
    ...table('20:twenty 30:thirty 40:forty 50:fifty 60:sixty 70:seventy 80:eighty 90:ninety 100:hundred 1000:thousand 100000:lakh|lakhs 10000000:crore|crores 1000000:million 1000000000:billion')],
  'and', 'point', 'one'),
  Spanish: numerals([...table('cero uno|un|una dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno|veintiún|veintiuna veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve', 0),
    ...table('30:treinta 40:cuarenta 50:cincuenta 60:sesenta 70:setenta 80:ochenta 90:noventa 100:cien|ciento 200:doscientos|doscientas 300:trescientos|trescientas 400:cuatrocientos|cuatrocientas 500:quinientos|quinientas 600:seiscientos|seiscientas 700:setecientos|setecientas 800:ochocientos|ochocientas 900:novecientos|novecientas 1000:mil 1000000:millón|millones')],
  'y', 'coma punto', 'uno un una'),
  French: numerals([...table('zéro un|une deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize', 0),
    ...table('20:vingt|vingts 30:trente 40:quarante 50:cinquante 60:soixante 70:septante 80:huitante 90:nonante 100:cent|cents 1000:mille 1000000:million|millions 1000000000:milliard|milliards')],
  'et', 'virgule point', 'un une'),
  German: numerals([...table('null eins|ein|eine|einen|einem|einer zwei|zwo drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn', 0),
    ...table('20:zwanzig 30:dreißig 40:vierzig 50:fünfzig 60:sechzig 70:siebzig 80:achtzig 90:neunzig 100:hundert 1000:tausend 1000000:million|millionen 1000000000:milliarde|milliarden')],
  'und', 'komma', 'ein eine einen einem einer eins'),
  Portuguese: numerals([...table('zero um|uma dois|duas três quatro cinco seis sete oito nove dez onze doze treze quatorze|catorze quinze dezesseis|dezasseis dezessete|dezassete dezoito dezenove|dezanove', 0),
    ...table('20:vinte 30:trinta 40:quarenta 50:cinquenta 60:sessenta 70:setenta 80:oitenta 90:noventa 100:cem|cento 200:duzentos|duzentas 300:trezentos|trezentas 400:quatrocentos|quatrocentas 500:quinhentos|quinhentas 600:seiscentos|seiscentas 700:setecentos|setecentas 800:oitocentos|oitocentas 900:novecentos|novecentas 1000:mil 1000000:milhão|milhões 1000000000:bilhão|bilhões|bilião|biliões')],
  'e', 'vírgula ponto', 'um uma'),
  Hindi: numerals([...table('शून्य एक दो तीन चार पांच|पाँच छह|छः|छे सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे', 0),
    ...table('100:सौ 1000:हज़ार|हजार 100000:लाख 10000000:करोड़')],
  'और', 'दशमलव पॉइंट', 'एक'),
  Arabic: numerals([...table('صفر', 0), ...table(arabicUnits, 1),
    ...table('10:عشرة|عشر 20:عشرون|عشرين 30:ثلاثون|ثلاثين 40:أربعون|أربعين 50:خمسون|خمسين 60:ستون|ستين 70:سبعون|سبعين 80:ثمانون|ثمانين 90:تسعون|تسعين 100:مئة|مائة 200:مئتان|مئتين|مائتان|مائتين 1000:ألف|آلاف 2000:ألفان|ألفين 1000000:مليون|ملايين 1000000000:مليار|مليارات'),
    ...arabicHundreds],
  'و', 'فاصلة', 'واحد واحدة أحد إحدى'),
  'Simplified Chinese': numerals([...table('零|〇 一 二|两 三 四 五 六 七 八 九 十', 0), ...table('100:百 1000:千 10000:万 100000000:亿')],
  '', '点', '一'),
};

// Ordinals: the irregular ones by name, the rest by their ending. "cuarto" is left out: it is also a quarter and a room.
const ORDINALS: Record<string, [RegExp | null, Map<string, number>]> = {
  English: [/(?:ie)?th$/, new Map(table('first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth', 1))],
  German: [/(?:s?te)[nmrs]?$/, new Map(table('1:erste|ersten|erster|erstes 3:dritte|dritten|dritter 7:siebte|siebten 8:achte|achten|achter'))],
  French: [/iemes?$/, new Map(table('1:premier|premiere 5:cinquième 9:neuvième'))],
  Spanish: [null, new Map(table('1:primero|primer|primera 2:segundo|segunda 3:tercero|tercer|tercera 5:quinto|quinta 6:sexto|sexta 7:séptimo 8:octavo 9:noveno 10:décimo'))],
  Portuguese: [null, new Map(table('1:primeiro|primeira 2:segundo|segunda 3:terceiro|terceira 5:quinto|quinta 6:sexto|sexta 7:sétimo 8:oitavo 9:nono 10:décimo'))],
  Hindi: [/(?:वा|वां|वाँ|वीं|वें)$/, new Map(table('1:पहला|पहली|पहले 2:दूसरा|दूसरी|दूसरे 3:तीसरा|तीसरी|तीसरे 4:चौथा|चौथी|चौथे 6:छठा|छठी|छठे'))],
  Arabic: [null, new Map(['الأول|الأولى', 'الثاني|الثانية', 'الثالث|الثالثة', 'الرابع|الرابعة', 'الخامس|الخامسة', 'السادس|السادسة',
    'السابع|السابعة', 'الثامن|الثامنة', 'التاسع|التاسعة', 'العاشر|العاشرة'].flatMap((w, i) => table(`${i + 1}:${w}`)))],
};

function ordinal(word: string, language: string, values: Map<string, number>): number | undefined {
  const [ending, named] = ORDINALS[language] ?? [null, new Map<string, number>()];
  if (named.has(word) || !ending || !ending.test(word)) return named.get(word);
  const stem = word.replace(ending, '');
  // "twentieth" is "twenty", "quatrième" is "quatre".
  return values.get(stem) ?? values.get(stem + (language === 'French' ? 'e' : 'y'));
}

// Clock times said in words, as "hour offset,minutes"; # is the hour.
const CLOCK: Record<string, string> = {
  English: 'half past #=0,30|quarter past #=0,15|quarter to #=-1,45|# oclock=0,0',
  Spanish: '# y media=0,30|# y cuarto=0,15',
  Portuguese: '# e meia=0,30|# e quarto=0,15',
  French: '# heures et demie=0,30|# heures et quart=0,15',
  German: 'halb #=-1,30|viertel nach #=0,15|viertel vor #=-1,45',
  Hindi: 'साढ़े #=0,30|सवा #=0,15|पौने #=-1,45',
  Arabic: '# والنصف=0,30|# والربع=0,15',
  'Simplified Chinese': '# 点 半=0,30|# 点 一 刻=0,15',
};

/** "half past three" as the two numbers of "3:30". */
function readClock(tokens: Token[], language: string): Token[] {
  for (const rule of (CLOCK[language] ?? CLOCK.English).split('|')) {
    const [phrase, time] = rule.split('=');
    const parts = phrase.split(' ').map(plainWord);
    const [offset, minutes] = time.split(',').map(Number);
    for (let i = 0; i + parts.length <= tokens.length; i++) {
      const said = tokens.slice(i, i + parts.length);
      if (!said.every((t, k) => parts[k] === '#' ? Number(t.value) >= 1 && Number(t.value) <= 24 : (t.spoken ?? t.plain) === parts[k])) continue;
      const hour = said[parts.indexOf('#')];
      const number = (n: number, spoken: string): Token => ({ word: hour.word, plain: String(n), value: String(n), spoken });
      tokens.splice(i, parts.length, number(Number(hour.value) + offset, said.map(t => t.spoken ?? t.plain).join('')), number(minutes, ''));
    }
  }
  return tokens;
}

/** A German compound in its parts ("fünf und zwanzig"), or null when some of it is no number. */
function germanParts(word: string, values: Map<string, number>): string[] | null {
  const parts: string[] = [];
  for (let at = 0; at < word.length;) {
    let end = Math.min(word.length, at + 10);
    while (end > at && !values.has(word.slice(at, end)) && word.slice(at, end) !== 'und') end--;
    if (end === at) return null;
    parts.push(word.slice(at, end));
    at = end;
  }
  return parts;
}

export type Token = { word: string; plain: string; value?: number | string; soft?: boolean; spoken?: string };

/** The same words, with every run that names a number made into one token carrying its value. */
export function readNumbers(words: string[], language: string): Token[] {
  const lang = NUMERALS[language] ?? NUMERALS.English;
  const tokens: Token[] = words.flatMap(word => {
    const plain = plainWord(word);
    const parts = language === 'German' && !lang.values.has(plain) && germanParts(plain, lang.values);
    return parts ? parts.map(p => ({ word: p, plain: p })) : [{ word, plain }];
  });
  const digits = (t?: Token) => !!t && /^-?\d/.test(t.plain);
  // Arabic writes "and" onto the next word: وعشرون.
  const look = (t: Token) => lang.values.get(t.plain) ?? ordinal(t.plain, language, lang.values)
    ?? (language === 'Arabic' && t.plain.startsWith('و') ? lang.values.get(t.plain.slice(1)) : undefined);
  const unitsFirst = language === 'Arabic' || language === 'German'; // "five and twenty"

  const out: Token[] = [];
  for (let i = 0; i < tokens.length;) {
    let j = i, sign = 1;
    if (tokens[i].plain === '-' && tokens[i + 1] && (digits(tokens[i + 1]) || look(tokens[i + 1]) !== undefined)) { sign = -1; j++; }
    let total = 0, cur = 0, read = 0, end = j;
    const groups: [sum: number, unit: number][] = []; // what each large unit has made so far; they add up to total
    let decimals = '';
    for (; j < tokens.length; j++) {
      const t = tokens[j];
      if (digits(t)) {
        if (read) break;
        cur = Number(t.plain);
        if (Number.isNaN(cur)) break; // "3.10.2"
        if (t.plain.includes('.')) decimals = t.plain.slice(t.plain.indexOf('.'));
      } else {
        const v = look(t);
        if (v === undefined) {
          const next = tokens[j + 1];
          // 10点30 is a time of day: in Chinese a decimal is said in Chinese digits on both sides of the point.
          const figures = language !== 'Simplified Chinese' && digits(next);
          if (read && !decimals && lang.point.includes(t.plain) && next && (figures || look(next)! < 100)) {
            let k = j + 1;
            for (decimals = '.'; k < tokens.length && (digits(tokens[k]) || look(tokens[k])! < 100); k++) decimals += digits(tokens[k]) ? tokens[k].plain : look(tokens[k]);
            end = k; read++;
            // "three point five million": the unit is read next, over the decimal.
            if (look(tokens[k] ?? t)! >= THOUSAND) { cur = Number(cur + decimals); decimals = ''; j = k - 1; continue; }
          }
          if (read && !decimals && lang.join.includes(t.plain) && tokens[j + 1] && look(tokens[j + 1]) !== undefined) continue;
          break;
        }
        // 一百零五: the 零 only says that there are no tens.
        if (v === 0 && language === 'Simplified Chinese' && cur % 100 === 0 && (cur || total)) continue;
        if (v >= THOUSAND) {
          if (decimals) { cur = Number(Math.trunc(cur) + decimals); decimals = ''; }
          // A unit multiplies everything before it that is smaller than itself: 三千万, "two thousand crore".
          let part = cur;
          while (groups.length && groups[groups.length - 1][1] < v) part += groups.pop()![0];
          groups.push([(part || 1) * v, v]);
          total = groups.reduce((sum, [n]) => sum + n, 0); cur = 0;
        } else if (v === HUNDRED) {
          const low = cur % HUNDRED;
          cur += (low || 1) * HUNDRED - low;
        } else if (!read) cur = v;
        else if (!decimals && v > HUNDRED && cur % THOUSAND === 0 && (cur || total)) cur += v; // mil novecientos
        else if (decimals) break;
        else if (language === 'French' && v === 20 && cur % 100 === 4) cur += 76; // quatre-vingts
        else if (v === 10 && language === 'Simplified Chinese') cur += (cur % 10 || 1) * 10 - cur % 10;
        else if (v < 10 && v > 0 && cur % 10 === 0 && cur) cur += v;
        else if (v < 10 && v > 0 && !cur && total) cur = v;
        else if (v >= 10 && v < 100 && ((cur % 100 === 0 && (cur || total)) || (unitsFirst && cur % 100 < 10)
          || (language === 'French' && v < 20 && (cur % 100 === 60 || cur % 100 === 80)))) cur += v;
        else break;
      }
      read++;
      end = j + 1;
    }
    if (!read) { if (tokens[i].plain !== '-') out.push(tokens[i]); i++; continue; }
    const big = decimals.length > 1 && !total ? `${Math.trunc(cur)}${decimals}` : String(total + cur);
    const value = sign < 0 ? `-${big.replace(/^-/, '')}` : big;
    // "one of them", "ein Metall": a 1 that may be no number at all.
    // So may "first", "second" and "third", which order a list as often as they count.
    const soft = end - i === 1 && (lang.one.includes(tokens[i].plain) || (!lang.values.has(tokens[i].plain) && total + cur <= 3 && !digits(tokens[i])));
    out.push({ word: tokens[i].word, plain: value, value, soft, spoken: tokens.slice(i, end).map(t => t.plain).join('') });
    i = end;
  }
  // Years said in two halves, "nineteen forty five", or figure by figure, 一九四九.
  const figure = (t?: Token) => !!t && language === 'Simplified Chinese' && /^[零〇一二三四五六七八九]$/.test(t.word);
  for (let i = 0; i < out.length - 1; i++) {
    const [a, b] = [Number(out[i].value), Number(out[i + 1].value)];
    if (a >= 11 && a <= 20 && b >= 10 && b <= 99) {
      out.splice(i, 2, { word: out[i].word, plain: String(a * 100 + b), value: String(a * 100 + b) });
    } else if (figure(out[i]) && figure(out[i + 1])) {
      let j = i + 1, value = String(a);
      while (figure(out[j])) value += out[j++].value;
      out.splice(i, j - i, { word: out[i].word, plain: value, value });
    }
  }
  return readClock(out, language);
}

/** The same numbers in the same order; a soft 1 may be there or not. */
export function sameNumbers(a: Token[], b: Token[]): boolean {
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].value === b[j].value) { i++; j++; }
    else if (a[i]?.soft) i++;
    else if (b[j]?.soft) j++;
    else return false;
  }
  return true;
}
