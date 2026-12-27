// Keeps videos in one language. Sources label many videos; titles are checked
// as well, because labels are often missing and sometimes wrong.
const NONE = new Set(['zxx', 'und', 'mul', 'mis']); // no words, unknown, several
export const base = tag => { const code = String(tag ?? '').toLowerCase().split(/[-_]/)[0]; return { nb: 'no', nn: 'no', iw: 'he', in: 'id' }[code] ?? code; };
export const phoneLanguage = () => base(globalThis.navigator?.language) || 'en';
export const languageName = (code, shownIn = 'en') => { try { return new Intl.DisplayNames([shownIn], { type: 'language' }).of(code) ?? code; } catch { return code; } };

// Common short words. Single letters are ignored: they are mostly initials. Words shared by several languages count for each of them.
const WORDS = Object.fromEntries(Object.entries({
  en: 'the a an and of to in is it on for with my your his her their our this that at from by when what how why who are was were be been not no you i we they he she me so but or if just like about after before all new best first into over out up his do does did can will have has had get got more one day vs its as',
  de: 'der die das und ist nicht ein eine einen einem einer mit für auf von zu zum zur im den dem des wir ich sie es wie was wenn auch noch nur bei nach über unter aus vor mein dein sein ihr kein keine wird werden sind hat haben warum weg geld kurzerklärt heute mehr oder aber durch gegen beim vom am',
  fr: 'le la les un une des du de et est dans pour avec sur pas que qui ce cette ces mon ma mes son sa ses au aux en je tu il elle nous vous ils sont été plus mais ou où comment pourquoi chez par très fait à',
  es: 'el la los las un una unos unas de del y es en con por para que no se su sus mi tu al lo como más pero o porque cuando qué cómo muy este esta son fue hay ya sin sobre',
  pt: 'o a os as um uma de do da dos das e é em no na nos nas com por para que não se seu sua meu minha ao mais mas ou como quando muito este esta são foi já sem sobre pelo pela você',
  it: 'il lo la i gli le un uno una di del della dei delle e è in nel nella con per che non si su mio tuo suo al alla come più ma o perché quando molto questo questa sono anche ci da dal',
  nl: 'de het een en van is niet in op te met voor zijn dat die aan ook als maar bij naar uit door over wat hoe waarom wij ik jij je mijn zij nog wel geen om heeft worden wordt deze',
  sv: 'och att det en ett som är på för med inte av till den har jag vi du han hon om men så när hur var från min din sin mig',
  no: 'og det en et som er på for med ikke av til den har jeg vi du han hun om men så når hvordan var fra min din sin meg å',
  da: 'og det en et som er på for med ikke af til den har jeg vi du han hun om men så når hvordan var fra min din sin mig at',
  fi: 'ja on ei se että hän minä sinä mutta kun niin myös kuin ovat oli tämä mitä miten miksi ole',
  pl: 'i w na z do to nie się jest że o jak po co ale od za dla przez czy tak już przy ten ta są był',
  tr: 've bir bu da de için ile çok ne var mı mi gibi daha ama ben sen o biz siz nasıl neden değil olan',
  cs: 'a se na je v že to s z do o k jak ale po co za by pro si tak jsem už od jsou při',
  hu: 'a az és egy hogy nem is van ez meg de már csak mint volt ha ki mi vagy',
  id: 'yang dan di ini itu dengan untuk tidak dari dalam akan pada juga saya kamu ada ke bisa apa',
}).map(([code, words]) => [code, new Set(words.split(' '))]));
const PLACES = /\b(los angeles|las vegas|la la land|el paso|(?:san|santa|de la|van der|von der) \p{L}+)\b/giu;

const scripts = { Jpan: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, Kore: /[\p{Script=Hangul}\p{Script=Han}]/u, Hans: /\p{Script=Han}/u, Hant: /\p{Script=Han}/u };
function script(code) {
  let name = 'Latn'; try { name = new Intl.Locale(code).maximize().script ?? name; } catch { /* unknown code */ }
  try { return { name, test: scripts[name] ?? new RegExp(`\\p{Script=${name}}`, 'u') }; } catch { return { name: 'Latn', test: /\p{Script=Latin}/u }; }
}
// True only with real evidence: short or unusual titles stay undecided.
export function looksForeign(text, wanted) {
  const clean = String(text ?? '').replace(/https?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/\S*)?|[@#][\p{L}\p{N}_.-]+/gu, ' ').replace(PLACES, ' ').normalize('NFC');
  const letters = clean.match(/\p{L}/gu) ?? [], own = script(wanted), latin = letters.filter(c => /\p{Script=Latin}/u.test(c)).length;
  if (letters.length < 2) return false;
  if (own.name === 'Latn') { if (letters.length - latin > letters.length * 0.4) return true; }
  else { const mine = letters.filter(c => own.test.test(c)).length; if (mine > letters.length * 0.3) return own.name.startsWith('Han') && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(clean); if (latin < letters.length * 0.6) return true; }
  const words = [...new Set(clean.toLowerCase().match(/\p{L}+/gu) ?? [])].filter(w => !/^[a-z]$/.test(w)), hits = code => words.filter(w => WORDS[code]?.has(w)).length;
  const mine = hits(wanted), other = Math.max(...Object.keys(WORDS).filter(c => c !== wanted).map(hits));
  if (!WORDS[wanted]) return other > 2; // no word list: only clear cases
  const accented = wanted === 'en' ? words.filter(w => /[^\x00-\x7f]/.test(w)).length : 0;
  return (other >= 2 && other > mine * 1.5) || (accented >= 1 && other >= 1 && mine === 0) || (accented >= 2 && mine === 0);
}
export function inLanguage(item, wanted) {
  const labels = (item.languages ?? []).map(base).filter(Boolean), spoken = labels.filter(l => !NONE.has(l));
  if (labels.includes('zxx') && !spoken.length) return true;
  if (spoken.length && !spoken.includes(wanted)) return false;
  return /^Video by /.test(item.title) || !looksForeign(item.title, wanted);
}
// Wikimedia: "Videos in German" style categories, else the language the
// description was first written in.
const KNOWN = 'en de fr es pt it nl sv no da fi pl tr cs hu id ru uk ja ko zh ar he fa hi bn ta te ur el ro bg sr hr sk sl lt lv et ca eu gl cy ga eo la vi th ms sw yo ig ha zu xh am ka hy az kk mn ne si my km lo tl'.split(' ');
let names;
export function commonsLanguages(categories, description) {
  names ??= new Map(KNOWN.map(code => [languageName(code).toLowerCase(), code]));
  const found = String(categories ?? '').split('|').flatMap(c => { const name = c.match(/\b(?:videos?|films?) in (\p{L}+)$/iu)?.[1] ?? c.match(/^(\p{L}+)-language (?:videos?|films?)\b/iu)?.[1]; return names.get(name?.toLowerCase()) ?? []; });
  if (found.length) return found;
  const first = description && typeof description === 'object' ? Object.keys(description).find(k => k !== '_type') : undefined;
  return first ? [first] : undefined;
}
