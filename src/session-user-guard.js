// O navegador guarda um so login (cookie) para todas as abas. Se alguem entra com outro usuario
// em outra aba, as abas antigas continuam mostrando o usuario anterior, mas tudo o que fazem
// (bipar, criar agrupamento...) sai com o login novo, no agrupamento errado e no nome errado.
// A tela manda em cada chamada o usuario que ela esta mostrando (cabecalho X-Expected-User);
// se o login da sessao for outro, a chamada e recusada antes de gravar qualquer coisa.

export const EXPECTED_USER_HEADER = "x-expected-user";
export const SESSION_USER_CHANGED = "SESSION_USER_CHANGED";

export function sessionUserMismatch(req) {
  const expected = String(req.get?.(EXPECTED_USER_HEADER) || req.headers?.[EXPECTED_USER_HEADER] || "").trim();
  const current = req.session?.user?.id;
  // Sem cabecalho (telas antigas, etiquetas, TV) ou sem login (o requireAuth responde 401): segue.
  if (!expected || !current) return false;
  return String(current) !== expected;
}

export function sessionUserGuard() {
  return (req, res, next) => {
    if (!sessionUserMismatch(req)) return next();
    res.status(409).json({
      code: SESSION_USER_CHANGED,
      error: `Esta tela estava aberta com outro usuario. O login atual e de ${req.session.user.name || "outro usuario"}. A pagina vai recarregar.`
    });
  };
}
