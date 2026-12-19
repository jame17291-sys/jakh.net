import { applyShareImage } from './share-images.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { partyLanding } from '../party-games-markup.js';
import { PARTY_COPY } from '../party-games-copy.js';
import { partyPath, PARTY_ROUTES } from '../party-games-engine.js';
import { FRIENDSHIP_COPY } from '../friendship-games-copy.js';
import { FRIENDSHIP_ROUTES, friendshipPath } from '../friendship-games-engine.js';
import { friendshipLanding } from '../friendship-games-markup.js';
import { siteHeader, navigationScript } from './site-navigation-markup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The on-page intro is a short tagline. Search results and link previews need a
// sentence that says what the game is, so these three pages carry their own.
const SEARCH_DESCRIPTIONS = Object.freeze({
  mostLikely: {
    en: 'Most Likely To is a party game for friends on one phone: read a funny scenario, vote for the friend who fits it best, and see who collects the most picks.',
    ar: 'لعبة جماعية للأصدقاء على هاتف واحد: اقرؤوا موقفًا طريفًا، وصوّتوا للصديق الذي ينطبق عليه أكثر، واعرفوا من يحصد أكبر عدد من الأصوات.',
  },
  knowMe: {
    en: 'Answer ten questions about yourself, send the link to your friends, and see who knows you best. A friendship quiz in English and Arabic with a leaderboard.',
    ar: 'أجب عن عشرة أسئلة عن نفسك، وأرسل الرابط إلى أصدقائك، واعرف من يعرفك أكثر. اختبار صداقة بالعربية والإنجليزية مع لوحة نتائج مشتركة.',
  },
  impostor: {
    en: 'A bluffing party game on one phone: everyone sees the secret word except one friend. Give careful clues, spot who is guessing, and vote out the impostor.',
    ar: 'لعبة خداع جماعية على هاتف واحد: يرى الجميع الكلمة السرية إلا لاعبًا واحدًا. قدّموا تلميحات حذرة، وراقبوا من يخمّن، ثم صوّتوا لكشف المندسّ.',
  },
});
export function generatePartyGames({ check = false } = {}) {
  const allGames = [...Object.keys(PARTY_ROUTES), ...Object.keys(FRIENDSHIP_ROUTES)];
  for (const game of allGames) for (const lang of ['en', 'ar']) {
    const ar = lang === 'ar', t = PARTY_COPY[lang], most = game === 'mostLikely';
    const friendship = Object.hasOwn(FRIENDSHIP_ROUTES, game);
    const ft = FRIENDSHIP_COPY[lang]?.[game];
    const route = friendship ? friendshipPath(game, lang) : partyPath(game, lang), alternate = friendship ? friendshipPath(game, ar ? 'en' : 'ar') : partyPath(game, ar ? 'en' : 'ar');
    const name = friendship ? ft.title : most ? t.mostTitle : t.knowTitle, description = SEARCH_DESCRIPTIONS[game]?.[lang] || (friendship ? ft.intro : most ? t.mostIntro : t.knowIntro);
    const brand = ar ? 'ريدل أرابيا' : 'Riddle Arabia';
    const title = `${name} | ${brand}`, url = `https://riddlearabia.com${route}`;
    const graph = { '@context': 'https://schema.org', '@graph': [
      { '@type': 'WebPage', '@id': `${url}#webpage`, name, description, url, inLanguage: lang, isPartOf: { '@id': 'https://riddlearabia.com/#website' }, mainEntity: { '@id': `${url}#game` } },
      { '@type': 'VideoGame', '@id': `${url}#game`, name, description, url, inLanguage: lang, gamePlatform: 'Web browser', isAccessibleForFree: true },
      { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: ar ? 'الرئيسية' : 'Home', item: ar ? 'https://riddlearabia.com/ar/' : 'https://riddlearabia.com/' }, { '@type': 'ListItem', position: 2, name: ar ? 'الألعاب' : 'Games', item: `https://riddlearabia.com${ar ? '/ar/play/' : '/play'}` }, { '@type': 'ListItem', position: 3, name, item: url }] },
    ] };
    const html = `<!doctype html>
<html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head>
<meta charset="utf-8"><meta name="viewport" content="viewport-fit=cover, width=device-width, initial-scale=1"><meta name="theme-color" content="#fffaf2">
<title>${title}</title><meta name="description" content="${description}"><meta name="robots" content="index,follow,max-image-preview:large"><meta name="referrer" content="no-referrer">
<link rel="canonical" href="${url}"><link rel="alternate" hreflang="${lang}" href="${url}"><link rel="alternate" hreflang="${ar ? 'en' : 'ar'}" href="https://riddlearabia.com${alternate}"><link rel="alternate" hreflang="x-default" href="https://riddlearabia.com${lang === 'en' ? route : alternate}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${url}"><meta property="og:type" content="website"><meta property="og:locale" content="${ar ? 'ar_AE' : 'en_US'}"><meta property="og:site_name" content="Riddle Arabia"><meta property="og:image" content="https://riddlearabia.com/assets/riddlearabia-og-image.png"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${brand}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${description}"><meta name="twitter:image" content="https://riddlearabia.com/assets/riddlearabia-og-image.png">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/styles.css?v=2026091102"><link rel="stylesheet" href="/party-games.css"><script defer src="/privacy-consent.js?v=2026080101"></script>${navigationScript}<script type="module" src="/${friendship ? 'friendship-games' : 'party-games'}.js"></script>
<script type="application/ld+json">${JSON.stringify(graph).replaceAll('<', '\\u003c')}</script>
</head><body ${friendship ? `data-friendship-game="${game}"` : `data-party-game="${game}"`} data-route-lang="${lang}"><a class="skip-link" href="#party-main">${ar ? 'انتقل إلى المحتوى' : 'Skip to main content'}</a>
${siteHeader({ lang, alternate, active: 'games' })}
<main class="party-shell" id="party-main"><nav class="page-breadcrumb" aria-label="${ar ? 'مسار التصفح' : 'Breadcrumb'}"><a href="${ar ? '/ar/' : '/'}">${ar ? 'الرئيسية' : 'Home'}</a><span aria-hidden="true">›</span><a href="${ar ? '/ar/play/' : '/play'}">${ar ? 'الألعاب' : 'Games'}</a><span aria-hidden="true">›</span><span aria-current="page">${name}</span></nav>${friendship ? friendshipLanding(game, lang) : partyLanding(game, lang)}<noscript><p class="party-warning">${ar ? 'تحتاج هذه اللعبة إلى جافاسكريبت. يمكنك تفعيله في المتصفح، ثم تحديث الصفحة.' : 'This game needs JavaScript. Enable it in your browser, then refresh this page.'}</p></noscript></main>
<footer class="shell site-footer"><p>${t.about}</p><a href="${ar ? '/ar/play/' : '/play'}">${t.games}</a> · <a href="${ar ? '/ar/privacy/' : '/privacy'}">${t.privacy}</a><p>© 2026 ${brand}</p></footer></body></html>\n`;
    const slug = friendship ? FRIENDSHIP_ROUTES[game] : PARTY_ROUTES[game];
    const relative = ar ? `ar/games/${slug}/index.html` : `${slug}.html`;
    const target = path.join(root, relative);
    if (check) {
      if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== applyShareImage(html)) throw Error(`Party game page is stale: ${relative}`);
    } else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, applyShareImage(html)); }
  }
}
generatePartyGames({ check: process.argv.includes('--check') });
