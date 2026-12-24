import { digest } from './auth.js';
import { AppError } from './vault.js';
import { transferDecisions } from './transfers.js';
import { isPaypalCharge, normalized, transferCandidate } from '../public/transaction-text.js';

const reviewKey = 'bizum-reviews';
const day = 86_400_000;
const amountTolerance = 300;
const matchDays = 7;
const dateTime = date => Date.parse(`${date}T00:00:00Z`);
const bizum = /\bbizums?\b/;

export async function bizumMatches(store, month, entries) {
  const first = dateTime(`${month}-01`);
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const adjacent = [new Date(first - day).toISOString().slice(0, 7), next.toISOString().slice(0, 7)];
  const [reviews, ...months] = await Promise.all([
    store.read(reviewKey, {}),
    ...[month, ...adjacent].map(async slot => {
      const {payload} = slot === month ? {} : await store.snapshot(slot);
      const rows = slot === month ? entries : payload ? await store.decode(slot, payload) : [];
      return {rows, decisions: rows.length ? await transferDecisions(store, slot) : {}};
    }),
  ]);
  const credits = new Map();
  const debits = [];
  for (const {rows, decisions} of months) for (const [id, [date, cents, party, description, flags]] of rows) {
    const text = normalized(`${party} ${description}`);
    const key = JSON.stringify([date, id]);
    if (cents > 0 && (flags?.bizum || bizum.test(text))) {
      const time = dateTime(date);
      const list = credits.get(time) ?? [];
      list.push({date, cents, label: party || description, token: digest(key)});
      credits.set(time, list);
    }
    if (cents < 0 && text && !decisions[id] && !flags?.internal && !flags?.transfer &&
        !transferCandidate(text) && !isPaypalCharge(party, description) &&
        !/\b(?:domiciliacion|adeudo|sepa|recibo|cajero|atm|efectivo|nomina)\b/.test(text)) {
      debits.push({id, key, date, cents});
    }
  }
  if (!credits.size) return {reviews, matches: new Map()};

  const reserved = new Map(Object.entries(reviews).filter(([, review]) => review.accepted)
    .map(([key, review]) => [review.accepted, key]));
  const links = await Promise.all(debits.map(async debit => {
    const date = dateTime(debit.date);
    const options = [];
    for (let offset = -matchDays; offset <= matchDays; offset++) {
      for (const credit of credits.get(date + offset * day) ?? []) {
        if (Math.abs(credit.cents + debit.cents) <= amountTolerance) options.push(credit);
      }
    }
    const available = (await Promise.all(options.map(async credit => ({...credit, token: await credit.token}))))
      .filter(credit => !reserved.has(credit.token) || reserved.get(credit.token) === debit.key);
    const review = reviews[debit.key];
    const confirmed = available.find(credit => credit.token === review?.accepted);
    const exact = confirmed ? [] : available.filter(credit => credit.date === debit.date && credit.cents === -debit.cents);
    return {...debit, available, review, confirmed, exact};
  }));

  // Reserve unique exact pairs before surfacing nearby amounts for review.
  const counts = new Map();
  for (const debit of links) for (const {token} of debit.exact) counts.set(token, (counts.get(token) ?? 0) + 1);
  const automatic = new Map();
  for (const {key, exact, review} of links) {
    if (exact.length === 1 && counts.get(exact[0].token) === 1 && !review?.dismissed?.includes(exact[0].token))
      automatic.set(exact[0].token, key);
  }

  const matches = new Map();
  for (const debit of links) {
    if (!debit.date.startsWith(month)) continue;
    const exact = debit.exact.find(credit => automatic.get(credit.token) === debit.key);
    const matched = debit.confirmed ?? exact;
    const candidates = matched ? [] : debit.available.filter(credit =>
      !automatic.has(credit.token) && !debit.review?.dismissed?.includes(credit.token))
      .sort((a, b) => Math.abs(a.cents + debit.cents) - Math.abs(b.cents + debit.cents) ||
        Math.abs(dateTime(a.date) - dateTime(debit.date)) - Math.abs(dateTime(b.date) - dateTime(debit.date)));
    if (matched || candidates.length) matches.set(debit.id, {key: debit.key, matched, automatic: Boolean(exact), candidates});
  }
  return {reviews, matches};
}

export function reviewBizum(store, {month, revision, index, token, action}) {
  return store.lease(async () => {
    const {last_sync: lastSync, payload} = await store.snapshot(month);
    if (!payload || lastSync !== revision) throw new AppError('The month changed. Reload it before reviewing reimbursements.');
    const entries = await store.decode(month, payload);
    const {reviews, matches} = await bizumMatches(store, month, entries);
    const match = matches.get(entries[index]?.[0]);
    if (!match || (action === 'undo' ? match.matched?.token !== token :
      match.matched || !match.candidates.some(credit => credit.token === token))) {
      throw new AppError('This Bizum match changed. Reload and review it again.');
    }
    const review = reviews[match.key] ??= {};
    if (action === 'confirm') review.accepted = token;
    else {
      if (action === 'undo') delete review.accepted;
      review.dismissed = [...new Set([...(review.dismissed ?? []), token])];
    }
    await store.write(reviewKey, reviews);
    return {message: action === 'confirm' ? 'Bizum reimbursement confirmed.' : 'Bizum match removed.'};
  });
}
