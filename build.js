const fs = require('fs');
const path = require('path');

const dir = __dirname;
const engineFiles = [
  'tablut-engine.js',
  'konane-engine.js',
  'baghchal-engine.js',
  'mu-torere-engine.js',
  'seega-engine.js',
  'puluc-engine.js'
];

const bundled = engineFiles
  .map(f => `// === ${f} ===\n` + fs.readFileSync(path.join(dir, f), 'utf8'))
  .join('\n\n');

const template = fs.readFileSync(path.join(dir, 'ui-template.html'), 'utf8');
const injected = `<script id="__enginesSource">\n${bundled}\n</script>`;
const out = template.replace(/<script>\s*\/\/ __ENGINES_INJECT__\s*<\/script>/, () => injected);

if (!out.includes('id="__enginesSource"')) {
  throw new Error('Failed to inject engine sources into ui-template.html');
}

const outPath = path.join(dir, 'index.html');
fs.writeFileSync(outPath, out, 'utf8');
console.log(`Built unified 6-game ${outPath} (${(Buffer.byteLength(out) / 1024).toFixed(1)} KB)`);
