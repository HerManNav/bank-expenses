import { DEFAULT_RULES } from './categories.js';

const colors = [
  '#176a54', '#ca7940', '#536ca4', '#956186', '#438488',
  '#9b6b46', '#7d8146', '#7b8dae', '#a76461', '#708175',
];

const groups = new Map([
  ['Food & drink', colors[0]], ['Transport', colors[2]], ['Housing & bills', colors[1]],
  ['Shopping', colors[3]], ['Health', colors[4]], ['Entertainment', colors[5]], ['Travel', colors[6]],
  ['Payment services', colors[7]], ['Taxes', colors[8]],
  ['Technology', '#6740a2'],
]);

const categories = new Map();
for (const rules of Map.groupBy(DEFAULT_RULES, rule => rule.group).values()) {
  for (const [index, {category}] of rules.entries()) categories.set(category, colors[index % colors.length]);
}

export const chartColor = (name, subgroup = false) => (subgroup ? categories : groups).get(name) ?? colors[7];
