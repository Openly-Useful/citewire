// Product tokens are self-declared. A browser UA, an assistant's user-triggered
// fetch and an unfamiliar crawler all remain unclassified by these rules.
const ai = /(?:^|[\s;(])(?:GPTBot|OAI-SearchBot|ClaudeBot|Claude-SearchBot|PerplexityBot|anthropic-ai|cohere-ai)(?=$|[\s/;)])/i;
const other = /(?:^|[\s;(])(?:Googlebot(?:-Image|-News|-Video)?|GoogleOther|bingbot|BingPreview|DuckDuckBot|YandexBot|Baiduspider|Slurp|Applebot|CCBot|AhrefsBot|SemrushBot|MJ12bot|PetalBot|facebookexternalhit|Twitterbot|LinkedInBot|Discordbot|TelegramBot|Slackbot(?:-LinkExpanding)?|UptimeRobot)(?=$|[\s/;)])/i;

export function classify(userAgent) {
  return ai.test(userAgent) ? 'ai' : other.test(userAgent) ? 'other' : 'unclassified';
}
