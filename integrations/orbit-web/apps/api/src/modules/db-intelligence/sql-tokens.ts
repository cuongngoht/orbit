// SQL TAKEN APART WORD BY WORD, AS POSTGRESQL ITSELF TAKES IT APART (its scan.l, with standard_conforming_strings on, which
// the brokers set). What is checked has to be what runs. Whoever takes one sign otherwise checks one statement and sends
// another: a comment ends at a carriage return there, an operator ends where a comment begins in it, and a space of another
// alphabet is a letter. (0.8.2 took all three otherwise, and each let a table be read that nobody had approved.)
//
// What is not taken apart here as it is there, or only by some of its versions, is refused and never guessed at.

export interface SqlToken {
  readonly kind: "word" | "quoted_ident" | "string" | "number" | "param" | "punct" | "op";
  // What it says: a string without its quotation marks, a name as it is written.
  readonly value: string;
  // A word as keywords are compared, in capital letters; of anything else, nothing.
  readonly upper: string;
  // Where it stands, in the text it was taken from.
  readonly at: number;
  readonly end: number;
}

export interface SqlRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

const refusal = (code: string, message: string): SqlRefusal => ({ ok: false, code, message });

const BETWEEN = /[ \t\n\r\f\v]+|--[^\n\r]*/y;
const COMMENT_EDGE = /\/\*|\*\//g;
// (Every character beyond ASCII is a letter of a name.)
const NAME = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?/y;
const PARAM = /\$\d+/y;
// What may not follow a number or a parameter without a space: some versions read two words there, and others none.
const JOINED = /[A-Za-z0-9_$.\u0080-\uffff]/;
const STRING = /'(?:[^']|'')*'/y;
const QUOTED = /"(?:[^"]|"")*"/y;
const OPERATOR = /[~!@#^&|`?+\-*/%<>=]+/y;
const COMMENT_IN_OPERATOR = /\/\*|--/;
const NOT_OF_SQL = /[~!@#^&|`?%]/;
const PUNCT = /::|:=|\.\.|[(),.;:[\]]/y;

// Capital and small letters are told apart for the letters of ASCII alone.
export const smallLetters = (s: string): string => s.replace(/[A-Z]+/g, (x) => x.toLowerCase());
const capitals = (s: string): string => s.replace(/[a-z]+/g, (x) => x.toUpperCase());

export function sqlTokens(sql: string): { readonly ok: true; readonly tokens: SqlToken[] } | SqlRefusal {
  if (sql.includes("\0")) return refusal("sql_nul_byte", "SQL must not contain NUL bytes.");
  const tokens: SqlToken[] = [];
  let i = 0;
  // What stands here, if it is one of these.
  const here = (what: RegExp): string | null => {
    what.lastIndex = i;
    return what.exec(sql)?.[0] ?? null;
  };
  const push = (kind: SqlToken["kind"], text: string, value = text): void => {
    tokens.push({ kind, value, upper: kind === "word" ? capitals(value) : "", at: i, end: i + text.length });
    i += text.length;
  };

  while (i < sql.length) {
    const between = here(BETWEEN);
    if (between !== null) {
      i += between.length;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      // (One comment may stand in another.)
      let depth = 0;
      COMMENT_EDGE.lastIndex = i;
      do {
        const edge = COMMENT_EDGE.exec(sql);
        if (edge === null) return refusal("sql_unterminated_comment", "Unterminated SQL block comment.");
        depth += edge[0] === "/*" ? 1 : -1;
      } while (depth > 0);
      i = COMMENT_EDGE.lastIndex;
      continue;
    }

    const counted = here(NUMBER) ?? here(PARAM);
    if (counted !== null) {
      push(counted.startsWith("$") ? "param" : "number", counted);
      if (JOINED.test(sql[i] ?? "")) return refusal("sql_number_joined", `Write a space after ${counted}: what follows it cannot be told from the number.`);
      continue;
    }
    // (Whole strings between $$ or $tag$ marks.)
    if (sql[i] === "$") return refusal("sql_dollar_quote_forbidden", "Dollar-quoted SQL strings are forbidden here: use bound parameters.");

    const string = here(STRING);
    if (string !== null) {
      push("string", string, string.slice(1, -1).replaceAll("''", "'"));
      continue;
    }
    if (sql[i] === "'") return refusal("sql_unterminated_string", "Unterminated SQL string literal.");

    const quoted = here(QUOTED);
    if (quoted !== null && quoted.length > 2) {
      push("quoted_ident", quoted, quoted.slice(1, -1).replaceAll('""', '"'));
      continue;
    }
    if (sql[i] === '"') return refusal("sql_unterminated_ident", "Unterminated or empty quoted SQL identifier.");

    const name = here(NAME);
    if (name !== null) {
      const follows = sql.slice(i + name.length, i + name.length + 2);
      const escaped = /^e$/i.test(name) ? follows.startsWith("'") : /^u$/i.test(name) && /^&['"]/.test(follows);
      if (escaped) return refusal("sql_escape_string_forbidden", "Escape/Unicode SQL literals and names (E'...', U&'...', U&\"...\") are forbidden; use bound parameters and plain names.");
      push("word", name);
      continue;
    }

    const punct = here(PUNCT);
    if (punct !== null) {
      push("punct", punct);
      continue;
    }
    const operator = here(OPERATOR);
    if (operator === null) return refusal("sql_unsupported_char", `Unsupported character "${sql[i]}" in SQL.`);
    const signs = operator.slice(0, COMMENT_IN_OPERATOR.exec(operator)?.index);
    // (`a*-1` is a times minus one: at the end of an operator made of SQL's own signs, a plus or a minus is one of its own.)
    push("op", NOT_OF_SQL.test(signs.slice(0, -1)) ? signs : signs.replace(/(?<=.)[+-]+$/, ""));
  }
  return { ok: true, tokens };
}
