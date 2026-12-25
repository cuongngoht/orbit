// ONE READING of a source tree (0.7.0): the port of src/frontend/index.mjs, for a command that goes on for longer than a
// look. What an import was decided on -- the listing, the commit, what each scope hashes to -- is what every record of it
// is then dated by, whatever is edited while it writes, and git is asked once instead of once a batch.
//
//   asRead(source) -> the same port, whose answers stand for as long as somebody holds it
//
// Nothing else is remembered: a file's text, a search and a difference are asked as they were.
export function asRead(source) {
  const [files, commit, asked] = [once(source.files), once(source.commit), new Map()];
  return { ...source, files, commit, fingerprints: (scopes) => fingerprinted(source, asked, scopes) };
}

function once(ask) {
  let said;
  return () => (said === undefined ? (said = ask()) : said);
}

// A scope its repository could not answer for is left out, as the port leaves it out: unanswered is not gone.
function fingerprinted(source, asked, scopes) {
  const now = measured(source, scopes.filter((s) => !asked.has(s)));
  if (now === null) return null;
  for (const [scope, answer] of now) asked.set(scope, answer);
  return Object.fromEntries(scopes.filter((s) => asked.get(s) !== undefined).map((s) => [s, asked.get(s)]));
}

function measured(source, scopes) {
  const now = scopes.length ? source.fingerprints(scopes) : {};
  return now && scopes.map((s) => [s, now[s]]);
}
