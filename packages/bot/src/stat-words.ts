// the stat vocabulary every number guard keys on. one list, so the reply guard (ai-sanitize)
// and the grounding check (ai-verify) can't drift apart when a stat word is added.
export const STAT_WORDS = 'damage|dmg|heal|shield|burn|poison|freeze|slow|haste|crit|regen|lifesteal|multicast|charge|ammo|hp|health|armou?r|cooldown'

// poe2's stat vocabulary, for the grounding check only when a poe2 card is in the prompt — the
// bazaar list above has no "life", "spirit" or "stun threshold", so a wrong unique roll sailed
// through. never merged into STAT_WORDS: "level 3" and "4 seconds" are ordinary bazaar talk.
export const POE2_STAT_WORDS = 'life|mana|energy shield|evasion|spirit|strength|str|dexterity|dex|intelligence|int|stun threshold|resistances?|res|attack speed|cast speed|critical (?:hit )?chance|level|lvl|seconds?|secs?|charm slots?|duration|projectiles?|minions?'
