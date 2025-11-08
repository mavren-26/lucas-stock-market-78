
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fetch = require('node-fetch');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');
const cors = require('cors');

dotenv.config();

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';
const PROVIDER = (process.env.PROVIDER || '').toLowerCase();
const FINNHUB_API_KEY = process.env.FINNHUB_API_KEY;
const ALPHAVANTAGE_API_KEY = process.env.ALPHAVANTAGE_API_KEY;
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 3000);
const MAX_POINTS = Number(process.env.MAX_POINTS || 200);

const app = express();
app.use(express.json());
app.use(cors());

// In-memory stores (demo only)
const priceHistory = {}; // { SYMBOL: [{ts, price}, ...] }
const clients = new Set();

function ensureHistory(sym) {
  if (!priceHistory[sym]) priceHistory[sym] = [];
}

function addPrice(sym, price, ts = Date.now()) {
  ensureHistory(sym);
  const arr = priceHistory[sym];
  arr.push({ ts, price });
  if (arr.length > MAX_POINTS) arr.shift();
}

// Mock user auth (for demo)
const demoUser = { id: 1, username: 'demo' };

app.post('/api/auth/login', (req, res) => {
  // accepts { username } and returns a JWT (no password for demo)
  const { username } = req.body || {};
  if (!username) return res.status(400).json({ error: 'username required' });
  const user = { id: demoUser.id, username };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: '12h' });
  res.json({ token });
});

// Simple JWT middleware
function jwtMiddleware(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = (auth.startsWith('Bearer ') && auth.slice(7)) || req.query.token;
  if (!token) return res.status(401).json({ error: 'missing token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'invalid token' });
  }
}

app.get('/api/config', (req, res) => {
  res.json({ provider: PROVIDER || 'demo', pollIntervalMs: POLL_INTERVAL_MS });
});

// Return recent history for a symbol
app.get('/api/history/:symbol', (req, res) => {
  const symbol = (req.params.symbol || '').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  ensureHistory(symbol);
  res.json(priceHistory[symbol]);
});

// Protected route example
app.get('/api/me', jwtMiddleware, (req, res) => {
  res.json({ user: req.user });
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/realtime' });

// Map of ws -> { symbols: Set }
const subscriptions = new Map();

wss.on('connection', (ws, req) => {
  // Allow token in query or 'Authorization' header
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get('token');
  let user = null;
  if (token) {
    try { user = jwt.verify(token, JWT_SECRET); } catch (e) { /* ignore */ }
  } else if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    try { user = jwt.verify(req.headers.authorization.slice(7), JWT_SECRET); } catch (e) { /* ignore */ }
  }

  // Attach subscription state
  subscriptions.set(ws, { symbols: new Set(), user });
  clients.add(ws);

  ws.send(JSON.stringify({ type: 'connected', ok: true }));

  ws.on('message', message => {
    try {
      const msg = JSON.parse(message.toString());
      if (msg.type === 'subscribe' && Array.isArray(msg.symbols)) {
        const s = subscriptions.get(ws);
        msg.symbols.forEach(sym => s.symbols.add(sym.toUpperCase()));
        // Immediately send last known prices for these symbols
        msg.symbols.map(x => x.toUpperCase()).forEach(sym => {
          const last = (priceHistory[sym] && priceHistory[sym][priceHistory[sym].length - 1]);
          if (last) ws.send(JSON.stringify({ type: 'price', symbol: sym, price: last.price, ts: last.ts }));
        });
      } else if (msg.type === 'unsubscribe' && Array.isArray(msg.symbols)) {
        const s = subscriptions.get(ws);
        msg.symbols.forEach(sym => s.symbols.delete(sym.toUpperCase()));
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch (err) {
      console.error('ws message parse error', err);
    }
  });

  ws.on('close', () => {
    subscriptions.delete(ws);
    clients.delete(ws);
  });
});

// Broadcast helper
function broadcastPrice(symbol, price) {
  const payload = JSON.stringify({ type: 'price', symbol, price, ts: Date.now() });
  for (const ws of clients) {
    try {
      const meta = subscriptions.get(ws);
      if (!meta) continue;
      if (meta.symbols.size === 0) continue; // only send to clients with subscriptions
      if (meta.symbols.has(symbol)) {
        ws.send(payload);
      }
    } catch (e) {
      // ignore send errors
    }
  }
}

// Polling worker: fetch latest prices for tracked symbols
const trackedSymbols = new Set(['AAPL', 'TSLA', 'GOOG', 'MSFT']); // initial set; will expand if clients subscribe

async function fetchPriceFromProvider(symbol) {
  // Try Finnhub first
  try {
    if (PROVIDER === 'finnhub' && FINNHUB_API_KEY) {
      // Finnhub quote endpoint
      const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}&token=${FINNHUB_API_KEY}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('finnhub fetch failed');
      const j = await r.json();
      // j.c = current price
      if (typeof j.c === 'number') return j.c;
    }

    // Alphavantage intraday (compact) - note: rate limits apply
    if (PROVIDER === 'alphavantage' && ALPHAVANTAGE_API_KEY) {
      // We'll fetch the latest point from TIME_SERIES_INTRADAY
      const url = `https://www.alphavantage.co/query?function=TIME_SERIES_INTRADAY&symbol=${encodeURIComponent(symbol)}&interval=1min&outputsize=compact&apikey=${ALPHAVANTAGE_API_KEY}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('alphavantage fetch failed');
      const j = await r.json();
      const key = Object.keys(j).find(k => k.startsWith('Time Series'));
      const series = j[key];
      const latest = series && Object.keys(series)[0];
      if (latest) return Number(series[latest]['4. close']);
    }
  } catch (err) {
    console.error('provider fetch error', err.message || err);
  }
  // Fallback: undefined
  return undefined;
}

// Demo price simulator
const lastDemoPrices = {};
function simulatePrice(symbol) {
  const base = lastDemoPrices[symbol] || (Math.random() * 200 + 20);
  // random walk
  const change = (Math.random() - 0.5) * base * 0.01; // ~1% volatility
  const next = Math.max(0.01, base + change);
  lastDemoPrices[symbol] = next;
  return Number(next.toFixed(2));
}

async function pollLoop() {
  // Build a set of symbols to poll: union of trackedSymbols and all symbols clients subscribed to
  const union = new Set(trackedSymbols);
  for (const meta of subscriptions.values()) {
    for (const s of meta.symbols) union.add(s);
  }
  const symbols = Array.from(union);
  await Promise.all(symbols.map(async sym => {
    let price;
    // try provider
    price = await fetchPriceFromProvider(sym);
    if (typeof price !== 'number') {
      price = simulatePrice(sym);
    }
    addPrice(sym, price);
    broadcastPrice(sym, price);
  }));
}

setInterval(pollLoop, POLL_INTERVAL_MS);

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`WebSocket endpoint ws://localhost:${PORT}/realtime`);
});
