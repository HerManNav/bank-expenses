import { directoryData } from './merchant-directory-data.js';
import { normalized } from './transaction-text.js';

const bankPrefix = /^(?:(?:compra|pagament|pago)(?: (?:amb|con))?(?: (?:targeta|tarjeta))?(?: (?:a|en))?|tpv|pos) /;
const branchCode = /^(?:bcn|barcelona|terrassa|es|\d+)$/;
let index;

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

export function findMerchantCategory(party, description) {
  const direct = matchLabel(party);
  if (direct) return direct;
  let category;
  for (const part of description.split(' | ')) {
    const candidate = matchLabel(part);
    if (!candidate) continue;
    if (category && candidate !== category) return undefined;
    category = candidate;
  }
  return category;
}
