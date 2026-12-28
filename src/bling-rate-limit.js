const REQUEST_DELAY_MS = 450;
const FALLBACK_DELAY_MS = 2500;
const MAX_RETRIES = 3;
const MAX_INLINE_WAIT_MS = 30_000;
// O Bling nao informa quando o limite diario zera: pausa e testa de novo com uma chamada so.
const DAILY_LIMIT_PAUSE_MS = 30 * 60_000;
const limiters = new Map();
let tokenLimiter;

// OAuth has a separate limit of 20 requests/minute for the server IP.
export function getBlingTokenRateLimiter() {
  return tokenLimiter ||= new BlingRateLimiter({ requestDelayMs: 3100 });
}

// All clients for an integration share one schedule, including after token refresh.
export function getBlingRateLimiter(integration) {
  const key = integration.userId || integration.accessToken;
  if (!limiters.has(key)) limiters.set(key, new BlingRateLimiter({ account: integration.userId || "sem-usuario" }));
  return limiters.get(key);
}

export class BlingRateLimiter {
  constructor({ now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), requestDelayMs = REQUEST_DELAY_MS, account = null, log = console.log } = {}) {
    this.usage = account ? new BlingUsage({ account, log }) : null;
    this.requestDelayMs = requestDelayMs;
    this.now = now;
    this.sleep = sleep;
    this.nextRequestAt = 0;
    this.cooldownUntil = 0;
    this.tail = Promise.resolve();
  }

  async acquire(label = "outros") {
    const slot = this.tail.then(async () => {
      while (true) {
        const now = this.now();
        if (this.cooldownUntil - now > MAX_INLINE_WAIT_MS) throw rateLimitError();
        const delay = Math.max(this.nextRequestAt, this.cooldownUntil) - now;
        if (delay <= 0) break;
        await this.sleep(delay);
      }
      this.usage?.add(label, this.now());
      this.nextRequestAt = this.now() + this.requestDelayMs;
    });
    this.tail = slot.catch(() => {});
    await slot;
  }

  onRateLimit(response, payload, retries) {
    const header = response.headers?.get?.("retry-after");
    const seconds = header?.trim() ? Number(header) : NaN;
    const retryAt = header ? Date.parse(header) : NaN;
    const headerDelay = Number.isFinite(seconds) ? seconds * 1000
      : Number.isFinite(retryAt) ? retryAt - this.now() : 0;
    const dailyDelay = payload?.error?.period === "day" ? DAILY_LIMIT_PAUSE_MS : 0;
    const delay = Math.max(REQUEST_DELAY_MS, headerDelay, dailyDelay, FALLBACK_DELAY_MS * 2 ** retries);
    this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + delay);
    this.usage?.limited({ period: payload?.error?.period, delay });
    if (retries >= MAX_RETRIES || delay > MAX_INLINE_WAIT_MS) throw rateLimitError(payload);
  }
}

// Conta as chamadas desta conta para separar o consumo do Etiquefacil do de outros sistemas no Bling.
class BlingUsage {
  constructor({ account, log }) {
    this.account = account;
    this.log = log;
    this.hour = null;
    this.day = null;
    this.dayTotal = 0;
    this.byLabel = new Map();
  }

  add(label, now) {
    // Horario de Brasilia, sem horario de verao.
    const local = new Date(now - 3 * 3_600_000).toISOString();
    const hour = local.slice(0, 13);
    if (this.hour && hour !== this.hour) this.flush();
    this.hour = hour;
    if (local.slice(0, 10) !== this.day) {
      this.day = local.slice(0, 10);
      this.dayTotal = 0;
    }
    this.dayTotal++;
    this.byLabel.set(label, (this.byLabel.get(label) || 0) + 1);
  }

  flush() {
    const total = [...this.byLabel.values()].reduce((sum, count) => sum + count, 0);
    const top = [...this.byLabel].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, count]) => `${label}=${count}`).join(", ");
    this.log(`Consumo Bling ${this.hour}h conta ${this.account}: ${total} chamadas na hora, ${this.dayTotal} no dia (${top})`);
    this.byLabel.clear();
  }

  limited({ period, delay }) {
    this.log(`Bling recusou por limite (429) conta ${this.account}: periodo ${period || "nao informado"}, pausa de ${Math.round(delay / 1000)} s, ${this.dayTotal} chamadas do Etiquefacil no dia ${this.day || "atual"}`);
  }
}

export function blingUsageLabel(method, path) {
  return `${method} ${String(path).replace(/\/\d+(?=\/|$)/g, "/:id")}`;
}

// A fila guarda so o texto do erro; reconhece as duas mensagens de limite que o sistema gera.
export function isBlingRateLimitFailure(message = "") {
  return /Limite de requisicoes do Bling atingido|Erro 429 na API do Bling/i.test(String(message));
}

function rateLimitError(payload) {
  const error = new Error("Limite de requisicoes do Bling atingido (429). A sincronizacao sera tentada novamente pela fila.");
  error.name = "BlingApiError";
  error.status = 429;
  error.payload = payload;
  return error;
}
