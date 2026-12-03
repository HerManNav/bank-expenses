import { DEFAULT_RULES } from './categories.js';

const colors = [
  '#087f5b', '#2563b6', '#b3520b', '#a92c77', '#687516',
  '#6c46b8', '#007a8b', '#596477', '#b22c38', '#8e5c28',
  '#106fc8', '#a13db2', '#4b691e', '#325361',
];

const groups = new Map([
  ['Food & drink', colors[0]], ['Transport', colors[1]], ['Housing & bills', colors[2]],
  ['Shopping', colors[3]], ['Health', colors[4]], ['Entertainment', colors[5]], ['Travel', colors[6]],
  ['Payment services', colors[7]], ['Taxes', colors[8]], ['Technology', colors[9]], ['Education', colors[12]], ['Services', colors[13]],
]);

const categories = new Map();
for (const rules of Map.groupBy(DEFAULT_RULES, rule => rule.group).values()) {
  for (const [index, {category}] of rules.entries()) categories.set(category, colors[index % colors.length]);
}

export const chartColor = (name, subgroup = false) => (subgroup ? categories : groups).get(name) ?? colors[7];
