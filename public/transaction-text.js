export function normalized(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export const isPaypalBank = name => typeof name === 'string' && /^pay ?pal(?: |$)/.test(normalized(name));
export const isPaypalCharge = (party, description) => /\bpay ?pal\b/.test(normalized(`${party} ${description}`));
export const genericGoogleMerchant = /^google(?: (?:payments?(?: ireland| europe)?|commerce|ireland)(?: (?:ltd|limited|llc))?)?$/;

export function transferLabel(party, description) {
  return [party, ...description.split(' | ')].some(label => {
    const text = normalized(label);
    return /^(?:(?:traspaso|transferencia) (?:intern[oa]|entre (?:mis )?cuentas (?:propias|del mismo titular))\b|traspaso (?:a|desde) (?:mi |tu |la )?cuenta(?:$| (?:naranja|nomina|ahorro|\d+)\b))/.test(text) ||
      /^(?:(?:traspas|transferencia) (?:intern[ao]?|entre comptes (?:propis|del mateix titular))\b|traspas (?:al|del|a|des de) (?:meu |teu |el |un )?compte(?:$| (?:taronja|nomina|d estalvi|\d+)\b))/.test(text);
  });
}

export const transferWords = /(?:^| )(?:traspasos?|traspas|traspassos|transferencia|transfer|bizums?)(?: |$)/;
export const transferCandidate = value => transferWords.test(normalized(value));
export const unconfirmedTraspaso = (party, description) => [party, ...description.split(' | ')].some(label =>
  /^(?:traspaso|traspas)(?:$| (?:emitido|recibido|enviado|emes|rebut|enviat|entre|a|al|desde|des de)\b)/.test(normalized(label)));

export function transferStatus(party, description, evidence) {
  const explicitInternal = transferLabel(party, description);
  const ambiguousTraspaso = !explicitInternal && unconfirmedTraspaso(party, description);
  const internal = evidence?.decision ?? (explicitInternal || Boolean(evidence?.internal && !ambiguousTraspaso));
  return {internal, explicitInternal, ambiguousTraspaso};
}
