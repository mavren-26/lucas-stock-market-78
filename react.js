import React, { useEffect, useState, useRef } from 'react';
import { Line } from 'react-chartjs-2';
import Chart from 'chart.js/auto';

// StockDashboard - single-file React component (default export)
// Requirements: Tailwind CSS included in the host project
// Dependencies: react, react-dom, react-chartjs-2, chart.js

export default function StockDashboard() {
  // UI state
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('fav_stocks') || '[]');
    } catch (e) {
      return [];
    }
  });
  const [selected, setSelected] = useState(favorites[0] || null);
  const [priceHistory, setPriceHistory] = useState({}); // { SYMBOL: [{ts, price}, ...] }
  const [latestPrices, setLatestPrices] = useState({}); // { SYMBOL: price }
  const [connected, setConnected] = useState(false);
  const [portfolio, setPortfolio] = useState({}); // { SYMBOL: {shares, avgPrice} }
  const wsRef = useRef(null);

  // JWT token placeholder (from localStorage after login)
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;

  // Chart selected symbol data
  const selectedSeries = (selected && priceHistory[selected]) || [];

  // Build chart data for react-chartjs-2
  const chartData = {
    labels: selectedSeries.map(p => new Date(p.ts).toLocaleTimeString()),
    datasets: [
      {
        label: selected || 'Price',
        data: selectedSeries.map(p => p.price),
        tension: 0.25,
        fill: false,
      },
    ],
  };

  // Chart options
  const chartOptions = {
    responsive: true,
    plugins: {
      legend: { display: false },
    },
    scales: {
      x: { display: true },
      y: { display: true },
    },
  };

  // Persist favorites
  useEffect(() => {
    localStorage.setItem('fav_stocks', JSON.stringify(favorites));
    if (favorites.length && !selected) setSelected(favorites[0]);
  }, [favorites]);

  // Connect to WebSocket for real-time updates
  useEffect(() => {
    // Replace with your backend WS URL. Token can be appended as query or used to authorize on open.
    const WS_URL = `ws://localhost:4000/realtime?token=${token || ''}`;
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      console.log('WS connected');
      setConnected(true);
      // subscribe to favorites
      ws.send(JSON.stringify({ type: 'subscribe', symbols: favorites }));
    };

    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        // Expecting format: { type: 'price', symbol: 'AAPL', price: 123.45, ts: 1680000000000 }
        if (msg.type === 'price') {
          setLatestPrices(prev => ({ ...prev, [msg.symbol]: msg.price }));
          setPriceHistory(prev => {
            const arr = prev[msg.symbol] ? [...prev[msg.symbol]] : [];
            arr.push({ ts: msg.ts || Date.now(), price: msg.price });
            // keep recent 200 points
            if (arr.length > 200) arr.shift();
            return { ...prev, [msg.symbol]: arr };
          });
        }

        // server can also send portfolio updates, alerts, etc.
      } catch (err) {
        console.error('WS parse error', err);
      }
    };

    ws.onclose = () => {
      console.log('WS closed');
      setConnected(false);
    };

    ws.onerror = err => {
      console.error('WS error', err);
    };

    return () => {
      try {
        ws.close();
      } catch (e) {}
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Helper: subscribe/unsubscribe when favorites change
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe', symbols: favorites }));
    }
  }, [favorites]);

  // Basic REST fetch for historical / initial data
  const fetchHistorical = async symbol => {
    try {
      // Backend endpoint should return recent history: [{ts, price}, ...]
      const res = await fetch(`/api/history/${symbol}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to fetch history');
      const data = await res.json();
      setPriceHistory(prev => ({ ...prev, [symbol]: data }));
      if (data.length) setLatestPrices(prev => ({ ...prev, [symbol]: data[data.length - 1].price }));
    } catch (err) {
      console.error(err);
    }
  };

  // UI actions
  const addFavorite = async symbol => {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return;
    if (favorites.includes(sym)) return setSelected(sym);
    setFavorites(prev => [sym, ...prev].slice(0, 50));
    setSelected(sym);
    // fetch historical data immediately
    fetchHistorical(sym);
  };

  const removeFavorite = symbol => {
    setFavorites(prev => prev.filter(s => s !== symbol));
    setPriceHistory(prev => {
      const copy = { ...prev };
      delete copy[symbol];
      return copy;
    });
    setLatestPrices(prev => {
      const copy = { ...prev };
      delete copy[symbol];
      return copy;
    });
    if (selected === symbol) setSelected(favorites.find(s => s !== symbol) || null);
  };

  // Simple portfolio analytics derived from portfolio state
  const portfolioValue = Object.entries(portfolio).reduce((acc, [sym, pos]) => {
    const price = latestPrices[sym] || 0;
    return acc + pos.shares * price;
  }, 0);

  // Quick buy/sell simulator (local only)
  const buy = (symbol, shares) => {
    const price = latestPrices[symbol] || 0;
    setPortfolio(prev => {
      const prevPos = prev[symbol] || { shares: 0, avgPrice: 0 };
      const totalShares = prevPos.shares + shares;
      const totalCost = prevPos.avgPrice * prevPos.shares + price * shares;
      return { ...prev, [symbol]: { shares: totalShares, avgPrice: totalShares ? totalCost / totalShares : 0 } };
    });
  };

  const sell = (symbol, shares) => {
    setPortfolio(prev => {
      const prevPos = prev[symbol] || { shares: 0, avgPrice: 0 };
      const newShares = Math.max(0, prevPos.shares - shares);
      if (newShares === 0) {
        const copy = { ...prev };
        delete copy[symbol];
        return copy;
      }
      return { ...prev, [symbol]: { ...prevPos, shares: newShares } };
    });
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto">
        <header className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-semibold">Real-Time Stock Dashboard</h1>
          <div className="flex items-center gap-3">
            <div className={`px-3 py-1 rounded-full text-sm ${connected ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
              {connected ? 'Live' : 'Disconnected'}
            </div>
            <div className="text-sm text-gray-600">{token ? 'Authenticated' : 'Guest'}</div>
          </div>
        </header>

        <main className="grid grid-cols-12 gap-6">
          {/* Left: Controls + Favorites */}
          <section className="col-span-3 bg-white p-4 rounded-2xl shadow-sm">
            <div className="mb-4">
              <label className="block text-sm text-gray-600">Add symbol</label>
              <div className="flex gap-2 mt-2">
                <input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && addFavorite(query)} className="flex-1 px-3 py-2 border rounded-md" placeholder="e.g. AAPL" />
                <button onClick={() => { addFavorite(query); setQuery(''); }} className="px-3 py-2 bg-indigo-600 text-white rounded-md">Add</button>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-gray-700 mb-2">Favorites</h3>
              <ul className="space-y-2">
                {favorites.length === 0 && <li className="text-sm text-gray-400">No favorites yet — add a stock symbol.</li>}
                {favorites.map(sym => (
                  <li key={sym} className="flex items-center justify-between">
                    <button onClick={() => setSelected(sym)} className={`text-left flex-1 ${selected === sym ? 'font-semibold' : 'text-gray-700'}`}>
                      <div className="flex items-baseline gap-3">
                        <span className="text-sm">{sym}</span>
                        <span className="text-xs text-gray-500">{latestPrices[sym] ? `$${latestPrices[sym].toFixed(2)}` : '—'}</span>
                      </div>
                    </button>
                    <div className="flex items-center gap-2">
                      <button onClick={() => fetchHistorical(sym)} className="text-xs px-2 py-1 border rounded text-gray-600">H</button>
                      <button onClick={() => removeFavorite(sym)} className="text-xs px-2 py-1 border rounded text-red-600">Remove</button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-6">
              <h3 className="text-sm font-medium text-gray-700 mb-2">Portfolio</h3>
              <div className="text-sm text-gray-600">Value: <span className="font-semibold">${portfolioValue.toFixed(2)}</span></div>
              <div className="mt-3 space-y-2">
                {Object.entries(portfolio).length === 0 && <div className="text-xs text-gray-400">No positions yet — simulate buys from the chart area.</div>}
                {Object.entries(portfolio).map(([sym, pos]) => (
                  <div key={sym} className="flex items-center justify-between bg-gray-50 p-2 rounded">
                    <div>
                      <div className="text-sm font-medium">{sym}</div>
                      <div className="text-xs text-gray-500">{pos.shares} shares @ ${pos.avgPrice.toFixed(2)}</div>
                    </div>
                    <div className="text-sm">${((latestPrices[sym] || 0) * pos.shares).toFixed(2)}</div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Center: Chart + trade controls */}
          <section className="col-span-6 bg-white p-4 rounded-2xl shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-semibold">{selected || 'Select a symbol'}</h2>
                <div className="text-xs text-gray-500">Latest: {selected ? (latestPrices[selected] ? `$${latestPrices[selected].toFixed(2)}` : '—') : '—'}</div>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => { if (selected) buy(selected, 1); }} className="px-3 py-1 rounded border text-sm">Buy 1</button>
                <button onClick={() => { if (selected) sell(selected, 1); }} className="px-3 py-1 rounded border text-sm">Sell 1</button>
              </div>
            </div>

            <div style={{ height: 320 }} className="mb-4">
              {selected ? (
                <Line data={chartData} options={chartOptions} />
              ) : (
                <div className="h-full flex items-center justify-center text-gray-400">Select a symbol from favorites to view chart</div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 text-sm">
              <div className="bg-gray-50 p-3 rounded">Open: <div className="font-medium">{selected ? (priceHistory[selected]?.[0]?.price ?? '—') : '—'}</div></div>
              <div className="bg-gray-50 p-3 rounded">High: <div className="font-medium">{selected ? Math.max(...(priceHistory[selected] || [{ price: 0 }]).map(p => p.price)) : '—'}</div></div>
              <div className="bg-gray-50 p-3 rounded">Low: <div className="font-medium">{selected ? Math.min(...(priceHistory[selected] || [{ price: 0 }]).map(p => p.price)) : '—'}</div></div>
            </div>
          </section>

          {/* Right: Insights / News / Settings */}
          <section className="col-span-3 bg-white p-4 rounded-2xl shadow-sm">
            <h3 className="text-sm font-medium text-gray-700 mb-3">Insights</h3>
            <div className="text-xs text-gray-600 mb-4">Basic analytics and quick predictions (demo)</div>

            <div className="space-y-3">
              <div className="bg-gray-50 p-3 rounded">
                <div className="text-xs text-gray-500">Tracked count</div>
                <div className="font-semibold">{favorites.length}</div>
              </div>

              <div className="bg-gray-50 p-3 rounded">
                <div className="text-xs text-gray-500">Top mover</div>
                <div className="font-semibold">
                  {Object.keys(latestPrices).length === 0 ? '—' : Object.entries(latestPrices).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0][0]}
                </div>
              </div>

              <div className="bg-gray-50 p-3 rounded">
                <div className="text-xs text-gray-500">Next-day prediction (toy)</div>
                <div className="text-sm">{selected ? (Math.random() > 0.5 ? 'Up' : 'Down') : 'Select symbol'}</div>
                <div className="text-xs text-gray-400 mt-2">Note: replace with real ML endpoint for meaningful predictions.</div>
              </div>
            </div>

            <div className="mt-6">
              <h3 className="text-sm font-medium text-gray-700 mb-2">Settings</h3>
              <div className="text-xs text-gray-500">Backend URL</div>
              <div className="text-xs text-gray-700">ws://localhost:4000</div>
              <div className="text-xs text-gray-500 mt-2">Auth</div>
              <div className="text-xs text-gray-700">Bearer token (localStorage key: <code>token</code>)</div>
            </div>
          </section>
        </main>

        <footer className="mt-6 text-xs text-gray-500">Tip: wire up a backend that proxies a stock API (AlphaVantage / Finnhub) and exposes a WebSocket for streaming.</footer>
      </div>
    </div>
  );
}
