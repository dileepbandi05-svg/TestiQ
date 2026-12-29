const xml = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A suite of TestNG. Classes run at the same time, the tests of one class one after the other, because they may build on each other. */
export function suiteXml(name: string, threads: number, what: { group?: string | null; classes?: string[] }): string {
  return `<!DOCTYPE suite SYSTEM "https://testng.org/testng-1.0.dtd">\n<suite name="${xml(name)}" parallel="classes" thread-count="${threads}">\n  <test name="${xml(name)}">\n${what.group ? `    <groups><run><include name="${xml(what.group)}"/></run></groups>\n` : ''}${
    what.classes ? `    <classes>\n${what.classes.map((c) => `      <class name="${xml(c)}"/>\n`).join('')}    </classes>\n` : '    <packages><package name="tests.*"/></packages>\n'}  </test>\n</suite>\n`;
}
