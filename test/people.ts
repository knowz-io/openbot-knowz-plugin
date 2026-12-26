/** Made-up people with the same kinds of facts, so a question about one of them has eleven near misses. For scripts/compare-graph.ts. */
const ROWS: [name: string, food: string, day: string, company: string, gift: string, project: string, contact: string, town: string][] = [
  ["Tamsin Oakley", "shellfish", "the fourteenth of March", "Oakley Sails", "a brass compass", "Lantern", "by letter", "Falmouth"],
  ["Radek Novotny", "peanuts", "the second of April", "Novotny Glass", "a book about clocks", "Juniper", "by phone before nine", "Olomouc"],
  ["Ines Carvalho", "gluten", "the twentieth of April", "Carvalho Ceramics", "tickets for the opera", "Meridian", "by text message only", "Coimbra"],
  ["Oskar Lindqvist", "milk", "the fifth of May", "Lindqvist Boats", "a wool blanket", "Falcon", "by email with a clear subject", "Uppsala"],
  ["Yara Haddad", "eggs", "the ninth of May", "Haddad Textiles", "a fountain pen", "Harvest", "through the assistant", "Tripoli"],
  ["Callum Reid", "pork", "the first of June", "Reid Forestry", "a bird guide", "Cobalt", "in person at the workshop", "Inverness"],
  ["Mei Tanaka", "sesame", "the eleventh of June", "Tanaka Lighting", "a set of tea cups", "Sundial", "by video call in the morning", "Nagano"],
  ["Pavel Dragan", "tomatoes", "the third of July", "Dragan Vineyards", "a chess set", "Beacon", "by phone after lunch", "Cluj"],
  ["Amara Okoye", "mushrooms", "the eighteenth of July", "Okoye Solar", "a camera strap", "Driftwood", "in the group chat", "Enugu"],
  ["Lucia Ferrante", "strawberries", "the sixth of August", "Ferrante Coffee", "a cookbook", "Copperfield", "by voice message", "Bologna"],
  ["Henrik Dahl", "soy", "the twelfth of September", "Dahl Bridges", "a rain jacket", "Northstar", "by email on Mondays", "Bergen"],
  ["Noor Rahman", "celery", "the thirtieth of September", "Rahman Optics", "a plant for the desk", "Quartz", "by fax, really", "Sylhet"],
];
export const PEOPLE: string[] = ROWS.flatMap(([name, food, day, company, gift, project, contact, town]) => [
  `${name} cannot eat ${food}.`,
  `${name} comes for dinner on ${day}.`,
  `${name} runs ${company}.`,
  `${name} would like ${gift} as a present.`,
  `${name} leads the ${project} project.`,
  `The best way to reach ${name} is ${contact}.`,
  `${name} lives in ${town}.`,
]);
/** The best match for a question only names a person, and that name leads to the memory with the answer. Every other person has questions. */
export const QUESTIONS: { query: string; answer: string }[] = ROWS.flatMap(([, , day, company, , project], index) => (index % 2 === 0 ? [] : [
  { query: `Which food must I leave out for the dinner guest on ${day}?`, answer: PEOPLE[index * 7]! },
  { query: `What present should I buy for the owner of ${company}?`, answer: PEOPLE[index * 7 + 3]! },
  { query: `How do I contact the lead of the ${project} project?`, answer: PEOPLE[index * 7 + 5]! },
]));
