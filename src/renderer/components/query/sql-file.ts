/** What a query tab holds for a .sql file just read, and the status message that says so */
export function readSqlFile(file: { content: string; filePath?: string }) {
  // The editor only holds LF; Save puts CRLF back
  const crlf = file.content.includes('\r\n');
  const text = file.content.replace(/\r\n/g, '\n');
  // Not UTF-8: saving over it would destroy what could not be read, so Save has to ask
  const filePath = text.includes('\uFFFD') ? undefined : file.filePath;
  return {
    data: { sql: text, savedSql: text, filePath, crlf },
    statusMessage:
      file.filePath && !filePath
        ? `Opened ${file.filePath}, which is not UTF-8: unreadable characters were replaced, and Save asks for a file`
        : `Opened ${file.filePath || 'SQL file'}`,
  };
}
