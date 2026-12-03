import { directoryData, localityData } from './merchant-directory-data.js';
import { normalized, transferLabel } from './transaction-text.js';

const bankPrefix = /^(?:(?:compra|pagament|pago)(?: (?:(?:(?:amb|con) )?(?:targeta|tarjeta)(?: (?:a|en))?|a|en))?|tpv|pos|sum ?up|paycomet|stripe)(?: |$)/;
const branchCode = /^(?:bcn|barcelona|terrassa|madrid|espana|es|\d+)$/;
const branchSuffix = / (?:bcn|barcelona|terrassa|madrid) (?:es|espana)(?: \d+)?$/;
const legalSuffix = / (?:s l u|s l|s a u|s a|sl|slu|sa|sau|scp|sccp)$/;
const nameWord = /[\p{L}\p{N}]+/gu;
const numberedBranch = /^(\p{L}{3,})\d{2,8}$/u;
const countryCode = /^(?:es|esp|espana|espanya|spain)$/;
const locationField = /^(?:ciudad|ciutat|localidad|localitat|municipio|municipi|provincia|calle|carrer|avenida|avinguda|passeig|paseo|address|city)$/;
const dateField = /^(?:del|el|al|fecha|data|cada)$/;
const tradingArticle = /^(?:el|els|la|las|les|los|l|o|os|a|as|sa|ses) /;
const bankReference = /^(?:(?:op|operacio|operacion|cargo|carrec|rebut) (?:num )?\d{3,} )+/;
const referenceSuffix = / (?:traza|traca|ref|referencia|aut|autoritzacio|autorizacion) (?=[a-z0-9]*\d)[a-z0-9]{3,}$/;
const bareRental = /^(?:alquiler|lloguer) (?:de |d )?(?:cotxes?|coches?|vehicles?|vehiculos?|biciclet[ae]s?|motos?|garajes?|garatges?)$/;
const joinedPlace = / (?:de|del|dels|da|do|das|dos)(?: |$)/;
const genericLead = /^(?:alimentacio|alimentacion|apartaments?|apartamentos?|barcelona|bocadillos|cafeteria|centre|centro|comerc|comercio|comercial|consulta|consultant|consulting|consultoria|asesoria|assessoria|distribucio|distribuciones?|distribuidora|comercializadora|comercialitzadora|farmacia|ferreteria|fruteria|gimnasio|hotel|market|mercado|merchant|pasteleria|pastisseria|peluqueria|perruqueria|restaurante?|supermercad[oa]s?|supermercats?|tienda|inmobiliarias?|immobiliari(?:a|es)|fincas|finques|propiedades|immobles|inmuebles|energia|energy|electricidad|electricitat|network|telecomunicaciones|telecomunicacions|internet|hosting|servicios|serveis|gestion|gestio|administracion|administracio)$/;
let index;
let shortBuckets;
let localityIndex;
let localityStems;
const shortMatches = new Map();
const shortPrefixLength = 5;

function merchantText(label) {
  return normalized(label).replace(bankPrefix, '').replace(bankPrefix, '');
}

function buildIndex() {
  const namesByCategory = new Map();
  for (const [category, names] of Object.entries(directoryData))
    for (const name of names) namesByCategory.set(name, category);
  return namesByCategory;
}

function lookupName(name, ignoreName) {
  const found = index.get(name);
  return found && !ignoreName?.(name) ? found : undefined;
}

function matchLabel(label, ignoreName, allowShortNames) {
  const raw = normalized(label);
  if (!raw) return undefined;
  const ignoreInField = ignoreName && (name => ignoreName(name, raw));
  index ??= buildIndex();
  let text = raw;
  // Check each field before stripping another prefix. Some trading names start with "Compra", "Pago" or "TPV".
  for (let attempt = 0; attempt < 3; attempt++) {
    const category = registeredName(text, ignoreInField);
    if (category !== undefined) return category;
    const withoutReference = text.replace(referenceSuffix, '');
    if (withoutReference !== text) {
      const merchant = registeredName(withoutReference, ignoreInField);
      if (merchant !== undefined) return merchant;
    }
    const trimmed = text.replace(bankPrefix, '').replace(bankReference, '');
    if (text === trimmed) break;
    text = trimmed;
  }
  return embeddedName(text.replace(referenceSuffix, ''), ignoreInField, allowShortNames);
}

function truncatedLocality(label) {
  if (!/^\p{L}{3,}(?: \p{L}+){1,6}$/u.test(label)) return false;
  localityStems ??= Map.groupBy(localityData.filter(name => name.includes(' ')), name => name.split(' ')[0]);
  return localityStems.get(label.split(' ')[0])?.some(name => name.startsWith(label));
}

function geographicSuffix(words, firstOnly = false) {
  let end = words.length;
  while (end && /^\d+$/.test(words[end - 1])) end--;
  const country = countryCode.test(words[end - 1] ?? '');
  if (country) end--;
  if (end < 1) return end;
  const last = words[end - 1];
  // Only treat an attached ES as a country suffix if the preceding text is a known place or its prefix.
  const attachedCountry = !country && last.length >= 3 && last.endsWith('es');
  if (!country && !attachedCountry) return words.length;
  localityIndex ??= new Set(localityData);
  let first = end;
  while (first > 0) {
    let start = Math.max(0, first - 9);
    for (; start < first; start++) {
      const location = words.slice(start, first).join(' ');
      if (country && localityIndex.has(location)) break;
      if (first !== end) continue;
      if (country && truncatedLocality(location)) break;
      if (attachedCountry) {
        const fragment = location.slice(0, -2);
        if (joinedPlace.test(fragment) && (localityIndex.has(fragment) || truncatedLocality(fragment))) break;
      }
    }
    if (start === first) break;
    first = start;
    if (firstOnly || !country) break;
  }
  return first === end ? words.length : first;
}

function embeddedName(text, ignoreName, allowShortNames) {
  const words = [...text.matchAll(nameWord)].map(match => ({
    word: match[0],
    offset: match.index,
    branch: numberedBranch.exec(match[0])?.[1],
  }));
  const locationStart = geographicSuffix(words.map(({word}) => word));
  let coveredThrough = -1;
  let category;
  for (let start = 0; start < locationStart; start++) {
    // The generator caps names at nine words. At each position, prefer the full name over a name contained in it.
    const from = words[start].offset;
    const previous = words[start - 1]?.word ?? '';
    const next = words[start + 1]?.word ?? '';
    for (let end = Math.min(start + 8, words.length - 1); end >= start && end > coveredThrough; end--) {
      const {word, offset, branch} = words[end];
      if (end === start && (locationField.test(previous) || (branchCode.test(word) && countryCode.test(next)) ||
          (word === 'dia' && dateField.test(previous) && /^\d{1,2}$/.test(next)))) continue;
      let candidate = lookupName(text.slice(from, offset + word.length), ignoreName);
      if (!candidate && branch) {
        candidate = lookupName(text.slice(from, offset + branch.length), ignoreName);
        // The digits can belong to a real brand. Prefer an unambiguous longer alias that preserves them.
        if (candidate && allowShortNames && end + 1 < locationStart) {
          candidate = matchShortName(text.slice(from), ignoreName) ?? candidate;
        }
      }
      if (!candidate) continue;
      if (category && category !== candidate) return null;
      category = candidate;
      coveredThrough = end;
      break;
    }
  }
  return category;
}

function registeredName(text, ignoreName) {
  const exact = tradingName(text, ignoreName);
  if (exact) return exact;
  const original = text;
  const withoutBranch = tradingName(text.replace(branchSuffix, ''), ignoreName);
  let end = text.lastIndexOf(' ');
  while (end >= 0 && branchCode.test(text.slice(end + 1))) {
    text = text.slice(0, end);
    const candidate = tradingName(text, ignoreName);
    if (candidate) return withoutBranch && withoutBranch !== candidate ? null : candidate;
    end = text.lastIndexOf(' ');
  }
  const words = original.split(' ');
  const locationStart = geographicSuffix(words);
  if (locationStart > 0 && locationStart < words.length)
    return tradingName(words.slice(0, locationStart).join(' '), ignoreName);
}

function tradingName(text, ignoreName) {
  return lookupName(text, ignoreName) ?? lookupName(text.replace(legalSuffix, ''), ignoreName);
}

function shortAliases(name) {
  const words = name.split(' ');
  const [first, second] = words;
  const aliases = [];
  const compact = words.join('');
  if (words.length <= 5 && name.length >= 6) aliases.push(name);
  if (words.length > 1 && compact.length >= 9) aliases.push(compact);
  if (words.length <= 2 || genericLead.test(first) || branchCode.test(first)) return aliases;
  if (/^\p{L}{6,}$/u.test(first)) aliases.push(first);
  if (first.length + second.length >= 10) {
    for (let length = 2; length < Math.min(words.length, 6); length++) {
      const prefix = words.slice(0, length);
      aliases.push(prefix.join(' '), prefix.join(''));
    }
  }
  return aliases;
}

const compactName = name => name.replaceAll(' ', '');
const shortKey = name => compactName(name).slice(0, shortPrefixLength);

function buildShortBuckets() {
  const buckets = Map.groupBy(index.keys(), shortKey);
  for (const name of index.keys()) {
    const withoutArticle = name.replace(tradingArticle, '');
    if (name === withoutArticle || withoutArticle.length < 8) continue;
    const key = shortKey(withoutArticle);
    if (key === shortKey(name)) continue;
    if (buckets.has(key)) buckets.get(key).push(name);
    else buckets.set(key, [name]);
  }
  return buckets;
}

function matchesShortAlias(name, spaced, compact, allowWholeWords) {
  if (allowWholeWords && shortAliases(name).some(alias => alias === spaced || alias === compact)) return true;
  const last = spaced.split(' ').at(-1);
  if (compact.length < 9 || !/^[\p{L}\p{N}]{3,}$/u.test(last) || !/\p{L}/u.test(last)) return false;
  if (name.startsWith(spaced) && /^\p{L}/u.test(name.slice(spaced.length))) return true;
  // A fused truncation needs more characters than a label with intact word boundaries.
  return !spaced.includes(' ') && compact.length >= 12 && name.includes(' ') && compactName(name).startsWith(compact);
}

function matchShortName(label, ignoreName) {
  const text = merchantText(label).replace(bankReference, '').replace(referenceSuffix, '');
  let words = text.split(' ');
  words = words.slice(0, geographicSuffix(words, true));
  while (words.length > 1 && branchCode.test(words.at(-1))) words.pop();
  words = words.join(' ').replace(legalSuffix, '').split(' ');
  if (ignoreName && words.length < 2) return undefined;
  const compact = words.join('');
  if (words.length > 9 || compact.length < 6 || branchCode.test(words[0]) ||
      (genericLead.test(words[0]) && compact.length - words[0].length < 3)) return undefined;
  const spaced = words.join(' ');
  if (bareRental.test(spaced) || ignoreName?.(spaced)) return undefined;
  if (!ignoreName && shortMatches.has(spaced)) return shortMatches.get(spaced) ?? undefined;
  // Full and contracted names share this prefix. Generate variants only for the matching bucket.
  shortBuckets ??= buildShortBuckets();
  let winner;
  for (const candidate of shortBuckets.get(compact.slice(0, shortPrefixLength)) ?? []) {
    if (!matchesShortAlias(candidate, spaced, compact, !ignoreName)) {
      const withoutArticle = candidate.replace(tradingArticle, '');
      if (candidate === withoutArticle || withoutArticle.length < 8 ||
          !matchesShortAlias(withoutArticle, spaced, compact, !ignoreName)) continue;
    }
    if (ignoreName?.(candidate)) continue;
    const category = index.get(candidate);
    if (winner && winner !== category) {
      winner = null;
      break;
    }
    winner = category;
  }
  if (!ignoreName) {
    if (shortMatches.size >= 1024) shortMatches.delete(shortMatches.keys().next().value);
    shortMatches.set(spaced, winner);
  }
  return winner ?? undefined;
}

export function findMerchantCategory(party, description, {ignoreName, allowShortNames = true} = {}) {
  if (transferLabel(party, '')) party = '';
  const direct = matchLabel(party, ignoreName, allowShortNames);
  if (direct !== undefined) return direct ?? undefined;
  const notes = description.split(' | ').filter(part => !transferLabel(part, ''));
  let category;
  for (const part of notes) {
    const candidate = matchLabel(part, ignoreName, allowShortNames);
    if (candidate === null) return undefined;
    if (!candidate) continue;
    if (category && candidate !== category) return undefined;
    category = candidate;
  }
  if (category || !allowShortNames) return category;
  const shortened = new Set([party, ...notes].map(label => {
    const field = normalized(label);
    return matchShortName(label, ignoreName && (name => ignoreName(name, field)));
  }).filter(Boolean));
  return shortened.size === 1 ? shortened.values().next().value : undefined;
}
