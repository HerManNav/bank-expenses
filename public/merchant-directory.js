import { directoryData } from './merchant-directory-data.js';
import { normalized } from './transaction-text.js';

const bankPrefix = /^(?:(?:compra|pagament|pago)(?: (?:amb|con))?(?: (?:targeta|tarjeta))?(?: (?:a|en))?|tpv|pos|sum ?up|paycomet|stripe) /;
const branchCode = /^(?:bcn|barcelona|terrassa|madrid|espana|es|\d+)$/;
const legalSuffix = / (?:s l u|s l|s a u|s a|sl|slu|sa|sau|scp|sccp)$/;
const genericLead = /^(?:alimentacio|alimentacion|apartaments?|apartamentos?|barcelona|bocadillos|cafeteria|centre|centro|comerc|comercio|comercial|distribucio|distribuciones|farmacia|ferreteria|fruteria|gimnasio|hotel|market|mercado|merchant|pasteleria|pastisseria|peluqueria|perruqueria|restaurante?|supermercad[oa]s?|supermercats?|tienda)$/;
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

function matchLabel(label) {
  const text = merchantText(label);
  if (!text) return undefined;
  const words = text.split(' ');
  index ??= buildIndex();
  let bestLength = 0;
  let category;
  for (let start = 0; start < words.length; start++) {
    // The generator caps names at nine words. Single words need a merchant label or branch metadata.
    for (let length = Math.max(1, bestLength); length <= Math.min(9, words.length - start); length++) {
      if (length === 1 && (start > 0 || !words.slice(1).every(word => branchCode.test(word)))) continue;
      const candidate = index.get(words.slice(start, start + length).join(' '));
      if (!candidate) continue;
      category = length === bestLength && candidate !== category ? undefined : candidate;
      bestLength = length;
    }
  }
  return category;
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
      for (const alias of aliases) namesByAlias.set(alias, namesByAlias.has(alias) ? null : category);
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

export function findMerchantCategory(party, description) {
  const direct = matchLabel(party);
  if (direct) return direct;
  const notes = description.split(' | ');
  let category;
  for (const part of notes) {
    const candidate = matchLabel(part);
    if (!candidate) continue;
    if (category && candidate !== category) return undefined;
    category = candidate;
  }
  if (category) return category;
  const shortened = new Set([party, ...notes].map(matchShortName).filter(Boolean));
  return shortened.size === 1 ? shortened.values().next().value : undefined;
}
