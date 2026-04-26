// filters.js — Junk text detection and stop words
// Extracted from content.js for testability

export const STOP_WORDS = new Set([
  "the","a","an","is","are","was","were","be","been","being",
  "have","has","had","do","does","did","will","would","could",
  "should","may","might","shall","can","need","dare","ought",
  "used","to","of","in","for","on","with","at","by","from",
  "as","into","through","during","before","after","above","below",
  "between","out","off","over","under","again","further","then",
  "once","here","there","when","where","why","how","all","both",
  "each","few","more","most","other","some","such","no","nor",
  "not","only","own","same","so","than","too","very","just",
  "don","now","and","but","or","if","while","about","up",
  "this","that","these","those","it","its","i","me","my",
  "we","our","you","your","he","him","his","she","her",
  "they","them","their","what","which","who","whom",
  "rt","via","lol","lmao","omg","tbh","imo","imho","fwiw",
  "thread","just","new","says","said","like","get",
  "got","going","think","know","want","see","look","make",
  "people","really","still","even","much","also","well",
  "one","two","first","last","many","way","thing","things",
  "time","year","years","day","days","today","back","right",
  "big","good","bad","best","worst","great","long","little",
  // Extended set from content.js — reduces false positives
  "either","neither","however","meanwhile","perhaps","actually",
  "already","always","apparently","certainly","clearly","definitely",
  "especially","eventually","exactly","finally","honestly","hopefully",
  "instead","literally","maybe","obviously","probably","seriously",
  "simply","surely","whether","absolutely","never","every","another",
  "enough","around","without","everything","something","nothing",
  "everyone","someone","anyone","though","since","until","able",
]);

export const MIN_SIGNIFICANT_WORDS = 2;

const JUNK_PATTERNS = [
  /^(lol|lmao|bruh|wtf|omg|smh|ngl|fr|ong|chat|bro|damn|rip|gg|w$|l$)/i,
  /^.{0,15}$/,   // only reject very short text (was 25 — too aggressive for news headlines)
  /^[^a-zA-Z]*$/,
  /we.?re cooked/i,
  /\bratio\b/i,
  /^(this|that|it).{0,15}$/i,
  /^(no way|i can.?t|help|please|stop|wow)/i,
  /💀|😭|🤣|😂|🔥{2,}/,
  /^@\w+\s*$/,
];

export function isJunkText(text) {
  const clean = text.replace(/https?:\/\/\S+/g, "").replace(/@\w+/g, "").trim();
  if (clean.length < 15) return true;  // was 20 — too aggressive for short news headlines

  for (const p of JUNK_PATTERNS) {
    if (p.test(clean)) return true;
  }

  const words = clean.split(/\s+/).filter((w) => {
    const l = w.toLowerCase().replace(/[^a-z]/g, "");
    return l.length > 2 && !STOP_WORDS.has(l);
  });

  if (words.length < MIN_SIGNIFICANT_WORDS) return true;

  return false;
}
