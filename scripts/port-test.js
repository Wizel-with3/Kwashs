const http = require('http');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('alive');
});
server.on('error', (e) => console.log('listen error:', e.code));
server.listen(3000, '127.0.0.1', () => console.log('listening on 3000'));