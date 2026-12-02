import { directoryData } from './merchant-directory-data.js';
import { normalized } from './transaction-text.js';

const bankPrefix = /^(?:(?:compra|pagament|pago)(?: (?:amb|con))?(?: (?:targeta|tarjeta))?(?: (?:a|en))?|tpv|pos) /;
const branchCode = /^(?:bcn|barcelona|terrassa|es|\d+)$/;
const genericLead = /^(?:alimentacio|alimentacion|apartaments?|apartamentos?|barcelona|bocadillos|cafeteria|centre|centro|comercial|distribucio|distribuciones|farmacia|ferreteria|fruteria|gimnasio|hotel|market|mercado|pasteleria|pastisseria|peluqueria|perruqueria|restaurante?|supermercad[oa]s?|supermercats?|tienda)$/;
let index;
let shortNames;

function buildIndex() {
  const root = new Map();
  for (const [category, names] of Object.entries(directoryData)) {
    for (const name of names) {
      let level = root;
      const words = name.split(' ');
      for (const [position, word] of words.entries()) {
        if (!level.has(word)) level.set(word, {});
        const entry = level.get(word);
        if (position === words.length - 1) entry.category = category;
        else level = entry.next ??= new Map();
      }
    }
  }
  return root;
}

function matchLabel(label) {
  const text = normalized(label).replace(bankPrefix, '');
  if (!text) return undefined;
  const words = text.split(' ');
  index ??= buildIndex();
  let bestLength = 0;
  let category;
  for (let start = 0; start < words.length; start++) {
    let node = index.get(words[start]);
    for (let end = start; node; end++, node = node.next?.get(words[end])) {
      if (!node.category) continue;
      // Single-word names match a merchant label with optional branch metadata.
      if (end === start && (start > 0 || !words.slice(1).every(word => branchCode.test(word)))) continue;
      const length = end - start + 1;
      if (length < bestLength) continue;
      if (length === bestLength && node.category !== category) category = undefined;
      else category = node.category;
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
      const aliases = new Set([name]);
      if (words.length > 1) {
        const joined = words.join('');
        if (joined.length >= 9) aliases.add(joined);
        if (words.length > 2 && /^\p{L}{6,}$/u.test(first) && !genericLead.test(first)) aliases.add(first);
        if (words.length > 2 && first.length + second.length >= 10 && !genericLead.test(first))
          aliases.add(`${first} ${second}`);
      }
      for (const alias of aliases) namesByAlias.set(alias, namesByAlias.has(alias) ? null : category);
    }
  }
  return namesByAlias;
}

function matchShortName(label) {
  const words = normalized(label).replace(bankPrefix, '').split(' ');
  while (words.length > 1 && branchCode.test(words.at(-1))) words.pop();
  if (words.length > 2 || words.join('').length < 6 || (words.length === 1 && (branchCode.test(words[0]) ||
      genericLead.test(words[0])))) return undefined;
  shortNames ??= buildShortNameIndex();
  return shortNames.get(words.join(' ')) ?? undefined;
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
