const fs = require('fs');
const s = fs.readFileSync('wash/order.html', 'utf8');
const stripped = s.replace(/^\uFEFF/, '');
const html = stripped;
const issues = [];
if (/\r\n/.test(html)) issues.push('CRLF line endings present');
if (html.includes('\uFEFF')) issues.push('BOM remains after strip');
if (html.includes('<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>\r')) issues.push('bundle script has CRLF before close tag');
console.log('issues:', issues.length ? issues.join(' | ') : 'none');