import ts from 'typescript';

/** Syntax errors of a TypeScript file, for a script nobody has run yet. */
export function syntaxErrors(code: string): string[] {
  const { diagnostics = [] } = ts.transpileModule(code, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } });
  return diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error).slice(0, 5).map((d) => {
    const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    return `Line ${line}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
  });
}
