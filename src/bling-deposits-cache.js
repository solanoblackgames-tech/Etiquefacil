const FRESH_MS = 10 * 60_000;

// Lista de depositos por usuario e conta Bling, em memoria: evita consultar o Bling a cada tela e
// segura a ultima lista boa enquanto o Bling limita ou esta fora do ar.
export function createBlingDepositsCache({ now = Date.now } = {}) {
  const entries = new Map();
  const keyOf = (userId, account) => JSON.stringify([userId, account]);

  return {
    async get(userId, account, load, { refresh = false } = {}) {
      const key = keyOf(userId, account);
      if (!entries.has(key)) entries.set(key, { deposits: null, loadedAt: 0, loading: null });
      const entry = entries.get(key);
      if (!refresh && entry.deposits && now() - entry.loadedAt < FRESH_MS) return entry.deposits;

      entry.loading ||= load().finally(() => { entry.loading = null; });
      try {
        entry.deposits = await entry.loading;
        entry.loadedAt = now();
        return entry.deposits;
      } catch (error) {
        const temporary = error.status === 429 || error.status >= 500;
        if (entry.deposits && temporary) return entry.deposits;
        throw error;
      }
    },

    // Outra empresa pode ter sido conectada: a lista antiga nao vale mais.
    forget(userId, account) {
      entries.delete(keyOf(userId, account));
    }
  };
}
