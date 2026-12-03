import { directoryData } from './merchant-directory-data.js';
import { normalized } from './transaction-text.js';

const bankPrefix = /^(?:(?:compra|pagament|pago)(?: (?:(?:(?:amb|con) )?(?:targeta|tarjeta)(?: (?:a|en))?|a|en))?|tpv|pos|sum ?up|paycomet|stripe) /;
const branchCode = /^(?:bcn|barcelona|terrassa|madrid|espana|es|\d+)$/;
const branchSuffix = / (?:bcn|barcelona|terrassa|madrid) (?:es|espana)(?: \d+)?$/;
const legalSuffix = / (?:s l u|s l|s a u|s a|sl|slu|sa|sau|scp|sccp)$/;
const nameWord = /[\p{L}\p{N}]+/gu;
const numberedBranch = /^(\p{L}{3,})\d{2,8}$/u;
const countryCode = /^(?:es|esp|espana|espanya|spain)$/;
const locationField = /^(?:ciudad|ciutat|localidad|localitat|municipio|municipi|provincia|calle|carrer|avenida|avinguda|passeig|paseo|address|city)$/;
const dateField = /^(?:del|el|al|fecha|data|cada)$/;
const genericLead = /^(?:alimentacio|alimentacion|apartaments?|apartamentos?|barcelona|bocadillos|cafeteria|centre|centro|comerc|comercio|comercial|distribucio|distribuciones?|distribuidora|comercializadora|comercialitzadora|farmacia|ferreteria|fruteria|gimnasio|hotel|market|mercado|merchant|pasteleria|pastisseria|peluqueria|perruqueria|restaurante?|supermercad[oa]s?|supermercats?|tienda|inmobiliarias?|immobiliari(?:a|es)|fincas|finques|propiedades|immobles|inmuebles|energia|energy|electricidad|electricitat|network|telecomunicaciones|telecomunicacions|internet|hosting|servicios|serveis|gestion|gestio|administracion|administracio)$/;
let index;
let shortNames;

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

function matchLabel(label, ignoreName) {
  const raw = normalized(label);
  if (!raw) return undefined;
  const ignoreInField = ignoreName && (name => ignoreName(name, raw));
  index ??= buildIndex();
  let text = raw;
  // Check each field before stripping another prefix. Some trading names start with "Compra", "Pago" or "TPV".
  for (let attempt = 0; attempt < 3; attempt++) {
    const category = registeredName(text, ignoreInField);
    if (category !== undefined) return category;
    const trimmed = text.replace(bankPrefix, '');
    if (text === trimmed) break;
    text = trimmed;
  }
  return embeddedName(text, ignoreInField);
}

function embeddedName(text, ignoreName) {
  const words = [...text.matchAll(nameWord)].map(match => ({
    word: match[0],
    offset: match.index,
    branch: numberedBranch.exec(match[0])?.[1],
  }));
  let coveredThrough = -1;
  let category;
  for (let start = 0; start < words.length; start++) {
    // The generator caps names at nine words. At each position, prefer the full name over a name contained in it.
    const from = words[start].offset;
    const previous = words[start - 1]?.word ?? '';
    const next = words[start + 1]?.word ?? '';
    for (let end = Math.min(start + 8, words.length - 1); end >= start && end > coveredThrough; end--) {
      const {word, offset, branch} = words[end];
      if (end === start && (locationField.test(previous) || (branchCode.test(word) && countryCode.test(next)) ||
          (word === 'dia' && dateField.test(previous) && /^\d{1,2}$/.test(next)))) continue;
      const candidate = lookupName(text.slice(from, offset + word.length), ignoreName) ??
        (branch ? lookupName(text.slice(from, offset + branch.length), ignoreName) : undefined);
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
  const withoutBranch = tradingName(text.replace(branchSuffix, ''), ignoreName);
  let end = text.lastIndexOf(' ');
  while (end >= 0 && branchCode.test(text.slice(end + 1))) {
    text = text.slice(0, end);
    const candidate = tradingName(text, ignoreName);
    if (candidate) return withoutBranch && withoutBranch !== candidate ? null : candidate;
    end = text.lastIndexOf(' ');
  }
}

function tradingName(text, ignoreName) {
  return lookupName(text, ignoreName) ?? lookupName(text.replace(legalSuffix, ''), ignoreName);
}

function buildShortNameIndex() {
  const namesByAlias = new Map();
  for (const [category, names] of Object.entries(directoryData)) {
    for (const name of names) {
      const words = name.split(' ');
      const [first, second] = words;
      const aliases = [];
      const compact = words.join('');
      if (words.length <= 5 && name.length >= 6) aliases.push(name);
      if (words.length > 1) {
        if (compact.length >= 9) aliases.push(compact);
        if (words.length > 2 && !genericLead.test(first) && !branchCode.test(first)) {
          if (/^\p{L}{6,}$/u.test(first)) aliases.push(first);
          if (first.length + second.length >= 10) {
            for (let length = 2; length < Math.min(words.length, 6); length++) {
              const prefix = words.slice(0, length);
              aliases.push(prefix.join(' '), prefix.join(''));
            }
          }
        }
      }
      for (const alias of aliases) {
        if (!namesByAlias.has(alias)) namesByAlias.set(alias, category);
        else if (namesByAlias.get(alias) !== category) namesByAlias.set(alias, null);
      }
    }
  }
  return namesByAlias;
}

function matchShortName(label) {
  let words = merchantText(label).split(' ');
  while (words.length > 1 && branchCode.test(words.at(-1))) words.pop();
  words = words.join(' ').replace(legalSuffix, '').split(' ');
  const compact = words.join('');
  if (words.length > 5 || compact.length < 6 || branchCode.test(words[0]) || genericLead.test(words[0])) return undefined;
  shortNames ??= buildShortNameIndex();
  const spaced = shortNames.get(words.join(' '));
  const joined = compact.length >= 9 ? shortNames.get(compact) : undefined;
  if (spaced === null || joined === null || (spaced && joined && spaced !== joined)) return undefined;
  return spaced ?? joined;
}

export function findMerchantCategory(party, description, {ignoreName, allowShortNames = true} = {}) {
  const direct = matchLabel(party, ignoreName);
  if (direct !== undefined) return direct ?? undefined;
  const notes = description.split(' | ');
  let category;
  for (const part of notes) {
    const candidate = matchLabel(part, ignoreName);
    if (candidate === null) return undefined;
    if (!candidate) continue;
    if (category && candidate !== category) return undefined;
    category = candidate;
  }
  if (category || !allowShortNames) return category;
  const shortened = new Set([party, ...notes].map(matchShortName).filter(Boolean));
  return shortened.size === 1 ? shortened.values().next().value : undefined;
}
