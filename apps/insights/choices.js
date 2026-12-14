// Shared vocabulary for the public form, event validator and private report.
export const choices = Object.freeze({
  source: ['direct','github','npm','search','mcp','openly-useful','other'],
  action: ['copy','guide','npm'],
  provider: ['europepmc','dblp'],
  role: ['developer','analyst','researcher','student','other'],
  industry: ['technology','education','media','finance','health','other'],
  workflow: ['research','monitoring','briefings','integration','exploring','other'],
  gap: ['coverage','setup','reliability','workflows','none','other']
});
for (const values of Object.values(choices)) Object.freeze(values);
