// A quoted or dollar-quoted literal; an unterminated one (cut off in a server error) runs to the end
const LITERAL = String.raw`(?:[NEX]?'(?:[^'\\]|\\.|'')*'?|"(?:[^"\\]|\\.|"")*"?|\$(\w*)\$[\s\S]*?\$\2\$|0x[0-9A-Fa-f]+)`;
const SECRET = new RegExp(
  '(' +
    [
      String.raw`\bIDENTIFIED\s+(?:(?:WITH|VIA)\s+\S+\s+)?(?:BY|AS|USING)\s+(?:PASSWORD\s+)?(?:RANDOM\s+)?`,
      // Not the password column of an UPDATE
      String.raw`\bSET\s+PASSWORD\b(?<!\bUPDATE\b[^;]*)[^=;]*=\s*(?:PASSWORD\s*\(\s*)?`,
      String.raw`\bPASSWORD(?:\s+|\s*\(\s*)`,
      String.raw`\bREPLACE\s+(?=['"][^'"]*['"]\s*(?:;|$|RETAIN\b))`,
      String.raw`\b(?:MASTER|SOURCE)_PASSWORD\s*=\s*`,
      // MongoDB createUser / updateUser
      String.raw`\bpwd["']?\s*:\s*`,
    ].join('|') +
    ')' +
    LITERAL,
  'gi'
);

// PostgreSQL connection strings (CREATE / ALTER SUBSCRIPTION): the password is inside the literal
const CONNECTION = /(\bCONNECTION\s+E?')((?:''|\\(?='')|\\.|[^'\\])*)/gi;
// A quoted value hides everything after it: where it ends depends on two layers of escaping
const CONNECTION_PASSWORD = /(\bpassword\s*=\s*)((?:''|\\')[\s\S]*|(?:\\.|''|[^\s'\\])+)/gi;

/** Replaces password literals with '***' */
export function maskPasswords(text: string, secrets?: string[]): string {
  return text
    .replace(SECRET, (match: string, lead: string) => {
      secrets?.push(match.slice(lead.length).replace(/^[NEX]?['"]|['"]$/gi, ''));
      return `${lead}'***'`;
    })
    .replace(CONNECTION, (_match: string, lead: string, body: string) =>
      lead +
      body.replace(CONNECTION_PASSWORD, (_m: string, key: string, value: string) => {
        secrets?.push(value);
        return `${key}***`;
      })
    );
}
