// a chatter pushing back on what the bot holds about them. pure: no db, no model.

// about themselves: they know what they said, the bot only has notes
export const SELF_RE = /\b(?:i (?:have |'?ve )?(?:never|didn'?t|did not|haven'?t|have not)(?: even| ever| actually| once)? (?:say|said|ask(?:ed)?|mention(?:ed)?|typed?|write|wrote|written|call(?:ed)?|tell|told|(?:do|did|done) (?:that|this|it|any of))\b|(?:that'?s|thats|it'?s|its) (?:not (?:me|my name|what i (?:said|asked|meant|typed|wrote))|a lie\b)|not what i (?:said|asked|meant|typed|wrote)|i (?:don'?t|do not) (?:remember|recall) (?:saying|asking|typing|telling|that)|(?:don'?t|do not|stop|quit) call(?:ing)? me\b|stop (?:putting words|making (?:things|stuff|shit) up about me|saying i\b)|words in my mouth|misquot|you(?:'?re| are)? (?:lying|a liar)|ur (?:lying|a liar))/i
// "who says i have a sore throat? wtf", "why are you saying X", "who did that": asked as a question,
// meant as a no. it also reads as "show me", so the answer still shows the line, but the note is done
const RESENT_RE = /\bwho (?:says?|said|told (?:you|u)|did) (?:that|this|i\b)|\bwhy (?:are|r|do|did|would|were) (?:you|u) (?:keep |still |always |even )?(?:say|call|think|bring|mention|tell|claim)|\bstop (?:saying|calling|mentioning|bringing|telling)\b|\bnot true\b|\bi(?:'?m| am) not\b|\bi (?:don'?t|do not) have\b|\bi (?:have )?never\b/i

/** the line takes issue with something the bot said about its author */
export const objects = (line: string): boolean => SELF_RE.test(line) || RESENT_RE.test(line)
