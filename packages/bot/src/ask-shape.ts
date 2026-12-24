// what shape an ask has. shared by the search gate and the current-fact rule. pure.

// a question: leading interrogative or auxiliary, a question mark, or "tell me about".
export const QUESTION_RE = /^\s*(?:who|whats?|who'?s|when|where|why|how|which|is|are|does|do|did|can|will|should|would|was|were)\b|\?|\b(?:tell me about|explain)\b/i
// a fact ask typed as a noun phrase, no question word: "price of a 5090", "sela paradox worth",
// "latest news on the strike", "release date for silksong". only these shapes, not any line
// that happens to say "cost" ("that cost me a run" is chat, not an ask).
export const FACT_PHRASE_RE = /^\s*(?:the\s+)?(?:(?:current|latest|newest|last)\s+)?(?:prices?|costs?|value|release date|score|news|msrp|standings|results?|update)\b|\b(?:prices?|release date|msrp|market value)\s+(?:of|for|on)\b|\S\s+(?:worth|prices?|release date)\s*\??\s*$|^\s*latest\s+(?:on|about)\b/i
// "what a play" — an exclamation wearing a question word
export const EXCLAIM_RE = /^\s*what an?\s+\S+(?:\s+\S+)?\s*[!.]*\s*$/i
// "what 9+10" — a question, not a fact to look up.
export const ARITHMETIC_RE = /^\s*(?:what'?s?|whats)?\s*[\d\s+\-*/x×÷().^%]+\??\s*$/i
// asking the bot for a take ("what's your favorite song", "how would you rate X"): no fact
// to look up. only applied when no other game is named — "which hero would you recommend
// in deadlock" is the case the tool exists for.
export const OPINION_RE = /\b(?:your|you)\b[^?]{0,40}\b(?:favou?rite|opinion|rate|rating|prefer|think of)\b|\bwould you\b|\bdo you (?:think|like|prefer)\b|\bhow would you rate\b/i
