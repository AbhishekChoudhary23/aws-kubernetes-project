const express = require('express');
const client = require('prom-client');

const PORT = Number(process.env.PORT) || 5000;
// Must stay below the pod's terminationGracePeriodSeconds minus the preStop sleep.
const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 20000;
const ALLOWED_STATUS_CODES = new Set([200, 201, 204, 400, 401, 403, 404, 429, 500, 502, 503, 504]);
// Probe and scrape traffic is excluded from request metrics so it does not dilute the SLIs.
const UNTRACKED_PATHS = new Set(['/healthz', '/readyz', '/metrics']);

let shuttingDown = false;

// One JSON object per line so log pipelines (Loki, CloudWatch, Fluent Bit) can parse fields.
function log(level, message, fields = {}) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), message, ...fields });
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

client.collectDefaultMetrics({ register: client.register });

// RED metrics: Rate and Errors come from the counter, Duration from the histogram.
const httpRequestCounter = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests handled',
  labelNames: ['method', 'route', 'status']
});

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]
});

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  next();
});

app.use((req, res, next) => {
  if (UNTRACKED_PATHS.has(req.path)) return next();

  const stopTimer = httpRequestDuration.startTimer();
  res.on('finish', () => {
    // Use the matched route pattern, never the raw URL, to keep label cardinality bounded.
    const labels = {
      method: req.method,
      route: req.route ? req.route.path : 'unmatched',
      status: String(res.statusCode)
    };
    httpRequestCounter.inc(labels);
    const durationSeconds = stopTimer(labels);

    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    log(level, 'request completed', { ...labels, path: req.path, duration_ms: Math.round(durationSeconds * 1000) });
  });
  next();
});

// Liveness: the process is up. Never depends on downstream systems.
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Readiness: fails during shutdown so the pod is removed from Service endpoints
// before the server stops accepting connections.
app.get('/readyz', (req, res) => {
  if (shuttingDown) {
    return res.status(503).json({ status: 'shutting_down', timestamp: new Date().toISOString() });
  }
  return res.status(200).json({ status: 'ready', timestamp: new Date().toISOString() });
});

// Dynamic status code engine driven by UI input
app.get('/api/status/:code', (req, res) => {
  const statusCode = parseInt(req.params.code, 10);

  if (Number.isNaN(statusCode) || !ALLOWED_STATUS_CODES.has(statusCode)) {
    return res.status(400).json({
      error: 'Bad Request',
      message: 'Unsupported or invalid HTTP status code requested.'
    });
  }

  if (statusCode === 204) {
    return res.status(204).end();
  }

  if (statusCode >= 500) {
    return res.status(statusCode).json({
      error: 'Internal Server Error',
      message: `Simulated backend breakdown (${statusCode})`
    });
  }

  if (statusCode >= 400) {
    return res.status(statusCode).json({
      error: 'Client Error',
      message: `Simulated client side violation (${statusCode})`
    });
  }

  return res.status(statusCode).json({
    status: 'success',
    message: `Execution completed with status ${statusCode}.`
  });
});

// Prometheus Metrics Scraping Endpoint
app.get('/metrics', async (req, res) => {
  try {
    res.setHeader('Content-Type', client.register.contentType);
    res.send(await client.register.metrics());
  } catch (err) {
    log('error', 'failed to collect metrics', { error: err.message });
    res.status(500).json({ error: 'Failed to collect metrics' });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not Found' });
});

function start() {
  const server = app.listen(PORT, () => {
    log('info', 'backend listening', { port: PORT });
  });

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('info', 'shutdown signal received, draining connections', { signal });

    // Bound the drain so a stuck connection cannot hold the pod until SIGKILL.
    setTimeout(() => {
      log('error', 'drain timed out, forcing exit', { timeout_ms: SHUTDOWN_TIMEOUT_MS });
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    server.close(() => {
      log('info', 'HTTP server closed');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) {
  start();
}

module.exports = { app, start };
