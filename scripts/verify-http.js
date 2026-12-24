const checks = [
  ['bootstrap css', (t) => t.includes('bootstrap.min.css')],
  ['bootstrap js bundle', (t) => t.includes('bootstrap.bundle.min.js')],
  ['order form', (t) => t.includes('id="order-form"')],
  ['order page title', (t) => t.includes('Place an Order')],
  ['viewport meta', (t) => t.includes('width=device-width')]
];
(async () => {
  for (const [name, test] of checks) {
    try {
      const res = await fetch('http://127.0.0.1:3000/order');
      const text = await res.text();
      console.log(res.status === 200 ? 'OK  ' : 'HTTP ' + res.status, name, test(text) ? 'present' : 'MISSING');
    } catch (e) {
      console.log('FAIL', name, e.message);
    }
  }
})();