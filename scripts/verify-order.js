const fs = require('fs');
const s = fs.readFileSync('wash/order.html', 'utf8');
const checks = [
  ['order-form id', s.includes('id="order-form"')],
  ['bootstrap css', s.includes('bootstrap.min.css')],
  ['bootstrap js bundle', s.includes('bootstrap.bundle.min.js')],
  ['viewport meta', s.includes('name="viewport"')],
  ['col-lg-7', s.includes('col-lg-7')],
  ['col-lg-5', s.includes('col-lg-5')],
  ['products api', s.includes('/api/products')],
  ['orders api', s.includes('/api/orders')]
];
for (const [name, ok] of checks) console.log(ok ? 'OK  ' : 'FAIL', name);