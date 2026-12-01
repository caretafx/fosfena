/* vfxstudio · Worker principal.
   Serve o site (pasta do repositório, ver .assetsignore) e a API de contas em /api/*.
   Banco: D1 (binding DB). O esquema é criado sozinho no primeiro acesso (ver ESQUEMA).

   Regras de negócio:
   - O aluno cria a conta e aceita os Termos ANTES de poder pagar. O aceite fica registrado
     com data, hora, IP, navegador e versão dos Termos.
   - Depois do primeiro pagamento confirmado, nos 7 primeiros dias só o módulo NK101 fica liberado.
     A partir do 8º dia, tudo. O professor (papel 'admin') vê tudo sempre.
   - Senhas: PBKDF2-SHA256 com sal, 100.000 iterações (máximo do Workers). Nunca guardamos a senha.
   - Sessão: cookie HttpOnly + Secure + SameSite=Lax; no banco fica só o hash do token. Máx. 2 aparelhos. */

const TERMOS_VERSAO = '1';
const PERFIS_LISTA = ['iniciante', 'editor-motion', 'ja-usa-nuke'];
const DIAS_MODULO_INICIAL = 7;
const MODULOS_INICIAIS = ['NK101'];
const SESSAO_DIAS = 30;
const MAX_SESSOES = 2;
const COOKIE = 'vfx_sessao';
const ITER = 100000;

const ESQUEMA = [
  `CREATE TABLE IF NOT EXISTS usuarios (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     nome TEXT NOT NULL, cpf TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE,
     senha_hash TEXT NOT NULL, senha_sal TEXT NOT NULL, senha_iter INTEGER NOT NULL,
     papel TEXT NOT NULL DEFAULT 'aluno', criado_em INTEGER NOT NULL, email_verificado_em INTEGER)`,
  `CREATE TABLE IF NOT EXISTS termos_aceites (
     id INTEGER PRIMARY KEY AUTOINCREMENT, usuario_id INTEGER NOT NULL, versao TEXT NOT NULL,
     aceito_em INTEGER NOT NULL, ip TEXT, navegador TEXT)`,
  `CREATE INDEX IF NOT EXISTS termos_usuario ON termos_aceites(usuario_id)`,
  `CREATE TABLE IF NOT EXISTS sessoes (
     token_hash TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL, criada_em INTEGER NOT NULL,
     expira_em INTEGER NOT NULL, ip TEXT, navegador TEXT, pais TEXT)`,
  `CREATE INDEX IF NOT EXISTS sessoes_usuario ON sessoes(usuario_id)`,
  `CREATE TABLE IF NOT EXISTS assinaturas (
     usuario_id INTEGER PRIMARY KEY, plano TEXT, status TEXT NOT NULL DEFAULT 'nenhuma',
     primeiro_pagamento_em INTEGER, atualizado_em INTEGER NOT NULL,
     asaas_cliente TEXT, asaas_assinatura TEXT)`,
  `CREATE TABLE IF NOT EXISTS tentativas (chave TEXT NOT NULL, em INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS alertas (
     id INTEGER PRIMARY KEY AUTOINCREMENT, usuario_id INTEGER NOT NULL, tipo TEXT NOT NULL, detalhe TEXT,
     ip TEXT, pais TEXT, navegador TEXT, em INTEGER NOT NULL, visto INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS alertas_em ON alertas(em)`,
  `CREATE TABLE IF NOT EXISTS assistindo (
     usuario_id INTEGER NOT NULL, aparelho TEXT NOT NULL, aula TEXT, em INTEGER NOT NULL, PRIMARY KEY (usuario_id, aparelho))`,
  `CREATE INDEX IF NOT EXISTS tentativas_chave ON tentativas(chave, em)`,
  /* Lista de espera das 4 aulas grátis (mini-módulo "Para os ansiosos"). O consentimento fica gravado
     com data, IP e origem, como pede a LGPD. */
  `CREATE TABLE IF NOT EXISTS lista_espera (
     id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE, perfil TEXT,
     aceita_emails INTEGER NOT NULL DEFAULT 0, origem TEXT, ip TEXT, navegador TEXT, criado_em INTEGER NOT NULL)`,
];
let esquemaPronto = false;
async function garantirEsquema(db) {
  if (esquemaPronto) return;
  await db.batch(ESQUEMA.map(s => db.prepare(s)));
  esquemaPronto = true;
}

/* ---------- utilidades ---------- */
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const aleatorio = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const agora = () => Date.now();
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function pbkdf2(senha, salHex, iter) {
  const chave = await crypto.subtle.importKey('raw', enc.encode(senha), 'PBKDF2', false, ['deriveBits']);
  const sal = new Uint8Array(salHex.match(/../g).map(h => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: iter }, chave, 256));
}
function igual(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
function json(dados, status = 200, extra = {}) {
  return new Response(JSON.stringify(dados), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}
const erro = (msg, status = 400) => json({ erro: msg }, status);
function cpfValido(c) {
  c = String(c || '').replace(/\D/g, '');
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  for (const t of [9, 10]) {
    let s = 0; for (let i = 0; i < t; i++) s += Number(c[i]) * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== Number(c[t])) return false;
  }
  return true;
}
const emailValido = e => /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/.test(e) && e.length <= 200;
const ip = req => req.headers.get('cf-connecting-ip') || '';
const pais = req => (req.cf && req.cf.country) || '';
const navegador = req => (req.headers.get('user-agent') || '').slice(0, 300);
function lerCookie(req, nome) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + nome + '=([^;]+)'));
  return m ? m[1] : null;
}
function cookieSessao(valor, maxAge) {
  return `${COOKIE}=${valor}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/* Senha vazada? Consulta anônima (só os 5 primeiros caracteres do hash SHA-1 saem daqui). Se falhar, não bloqueia. */
async function senhaVazada(senha) {
  try {
    const h = hex(await crypto.subtle.digest('SHA-1', enc.encode(senha))).toUpperCase();
    const r = await fetch('https://api.pwnedpasswords.com/range/' + h.slice(0, 5), { headers: { 'Add-Padding': 'true' } });
    if (!r.ok) return false;
    const resto = h.slice(5);
    return (await r.text()).split('\n').some(l => { const [suf, n] = l.trim().split(':'); return suf === resto && Number(n) > 0; });
  } catch (e) { return false; }
}

/* Limite de tentativas: no máximo `max` em `janelaMs` por chave. */
async function limitar(db, chave, max, janelaMs) {
  const desde = agora() - janelaMs;
  const r = await db.prepare('SELECT COUNT(*) n FROM tentativas WHERE chave=? AND em>?').bind(chave, desde).first();
  return (r?.n || 0) >= max;
}
async function registrarTentativa(db, chave) {
  await db.batch([
    db.prepare('INSERT INTO tentativas (chave, em) VALUES (?, ?)').bind(chave, agora()),
    db.prepare('DELETE FROM tentativas WHERE em<?').bind(agora() - 86400000),
  ]);
}

/* ---------- regras de acesso ---------- */
function acesso(usuario, assinatura) {
  if (usuario.papel === 'admin') return { liberado: true, modulos: 'todos', liberaTudoEm: null };
  const ativa = assinatura && assinatura.status === 'ativa' && assinatura.primeiro_pagamento_em;
  if (!ativa) return { liberado: false, modulos: [], liberaTudoEm: null };
  const liberaTudoEm = assinatura.primeiro_pagamento_em + DIAS_MODULO_INICIAL * 86400000;
  if (agora() < liberaTudoEm) return { liberado: true, modulos: MODULOS_INICIAIS, liberaTudoEm };
  return { liberado: true, modulos: 'todos', liberaTudoEm };
}
async function dadosDaConta(db, u) {
  const ass = await db.prepare('SELECT * FROM assinaturas WHERE usuario_id=?').bind(u.id).first();
  const aceite = await db.prepare('SELECT versao, aceito_em FROM termos_aceites WHERE usuario_id=? ORDER BY aceito_em DESC LIMIT 1').bind(u.id).first();
  return {
    nome: u.nome, email: u.email, papel: u.papel, marca: `${u.nome} · ${u.email} · CPF ${cpfMascarado(u.cpf)}`,
    termos: { atual: TERMOS_VERSAO, aceita: aceite?.versao || null, aceitoEm: aceite?.aceito_em || null, precisaAceitar: (aceite?.versao || null) !== TERMOS_VERSAO },
    assinatura: { status: ass?.status || 'nenhuma', plano: ass?.plano || null, primeiroPagamentoEm: ass?.primeiro_pagamento_em || null },
    acesso: acesso(u, ass),
  };
}
async function usuarioDaSessao(db, req) {
  const tok = lerCookie(req, COOKIE);
  if (!tok || !/^[0-9a-f]{64}$/.test(tok)) return null;
  const h = await sha256(tok);
  return await db.prepare('SELECT u.* FROM sessoes s JOIN usuarios u ON u.id=s.usuario_id WHERE s.token_hash=? AND s.expira_em>?').bind(h, agora()).first();
}
async function criarSessao(db, req, usuarioId) {
  const tok = aleatorio(32), h = await sha256(tok), t = agora();
  await db.prepare('INSERT INTO sessoes (token_hash, usuario_id, criada_em, expira_em, ip, navegador, pais) VALUES (?,?,?,?,?,?,?)')
    .bind(h, usuarioId, t, t + SESSAO_DIAS * 86400000, ip(req), navegador(req), pais(req)).run();
  /* Sinal de conta compartilhada: entradas de países diferentes em 24 horas. */
  const p = await db.prepare("SELECT COUNT(DISTINCT pais) n, GROUP_CONCAT(DISTINCT pais) l FROM sessoes WHERE usuario_id=? AND criada_em>? AND pais<>''").bind(usuarioId, t - 86400000).first();
  if ((p?.n || 0) > 1) await alertar(db, req, usuarioId, 'paises_diferentes', 'Entradas de ' + p.l + ' em 24 horas');
  /* no máximo MAX_SESSOES aparelhos: derruba as mais antigas */
  await db.prepare(`DELETE FROM sessoes WHERE usuario_id=? AND token_hash NOT IN (
      SELECT token_hash FROM sessoes WHERE usuario_id=? ORDER BY criada_em DESC LIMIT ?)`).bind(usuarioId, usuarioId, MAX_SESSOES).run();
  return cookieSessao(tok, SESSAO_DIAS * 86400);
}
/* Alertas anti-pirataria: aparecem no painel do professor. */
const TIPOS_ALERTA = {
  /* Só sinais que NÃO disparam com repetição instantânea (ShadowPlay, ReLive, Game Bar) nem com o compartilhamento
     de tela legítimo das salas da Comunidade. São avisos para uma pessoa analisar: nada aqui bloqueia a conta. */
  devtools: 'Ferramentas de programador abertas durante a aula',
  video_simultaneo: 'Mesma conta tocando aula em dois lugares',
  paises_diferentes: 'Entradas de países diferentes',
};
async function alertar(db, req, usuarioId, tipo, detalhe) {
  /* no máximo 1 alerta igual por aluno a cada 10 minutos */
  const rec = await db.prepare('SELECT 1 FROM alertas WHERE usuario_id=? AND tipo=? AND em>?').bind(usuarioId, tipo, agora() - 600000).first();
  if (rec) return;
  await db.prepare('INSERT INTO alertas (usuario_id, tipo, detalhe, ip, pais, navegador, em) VALUES (?,?,?,?,?,?,?)')
    .bind(usuarioId, tipo, String(detalhe || '').slice(0, 300), ip(req), pais(req), navegador(req), agora()).run();
}
const cpfMascarado = c => `***.${c.slice(3, 6)}.${c.slice(6, 9)}-**`;
function emailsAdmin(env) { return String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean); }

/* ---------- rotas da API ---------- */
async function api(req, env, url) {
  const db = env.DB;
  if (!db) return erro('Banco de dados não configurado.', 500);
  await garantirEsquema(db);
  const rota = url.pathname.replace(/^\/api/, '');
  const metodo = req.method;

  /* Pedidos que mudam algo precisam vir do próprio site (proteção contra CSRF). */
  if (metodo !== 'GET') {
    const origem = req.headers.get('origin');
    if (!origem || new URL(origem).host !== url.host) return erro('Origem não permitida.', 403);
    if (!(req.headers.get('content-type') || '').includes('application/json')) return erro('Formato inválido.', 415);
  }
  const corpo = metodo === 'POST' ? await req.json().catch(() => ({})) : {};

  if (rota === '/termos' && metodo === 'GET') return json({ versao: TERMOS_VERSAO });

  if (rota === '/lista-espera' && metodo === 'POST') {
    const nome = String(corpo.nome || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const email = String(corpo.email || '').trim().toLowerCase();
    const perfil = PERFIS_LISTA.includes(corpo.perfil) ? corpo.perfil : null;
    if (await limitar(db, 'lista:' + ip(req), 10, 3600000)) return erro('Muitas tentativas. Tente de novo em 1 hora.', 429);
    await registrarTentativa(db, 'lista:' + ip(req));
    if (nome.length < 2) return erro('Digite seu nome.');
    if (!emailValido(email)) return erro('E-mail inválido.');
    if (corpo.aceitaEmails !== true) return erro('Marque a caixa para receber as aulas por e-mail.');
    await db.prepare(`INSERT INTO lista_espera (nome, email, perfil, aceita_emails, origem, ip, navegador, criado_em) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(email) DO UPDATE SET nome=excluded.nome, perfil=COALESCE(excluded.perfil, lista_espera.perfil), aceita_emails=1`)
      .bind(nome, email, perfil, 1, String(corpo.origem || 'home').slice(0, 40), ip(req), navegador(req), agora()).run();
    return json({ ok: true }, 201);
  }

  if (rota === '/cadastro' && metodo === 'POST') {
    const nome = String(corpo.nome || '').trim().replace(/\s+/g, ' ');
    const email = String(corpo.email || '').trim().toLowerCase();
    const cpf = String(corpo.cpf || '').replace(/\D/g, '');
    const senha = String(corpo.senha || '');
    if (await limitar(db, 'cad:' + ip(req), 10, 3600000)) return erro('Muitas tentativas. Tente de novo em 1 hora.', 429);
    await registrarTentativa(db, 'cad:' + ip(req));
    if (nome.length < 3 || nome.length > 120 || !nome.includes(' ')) return erro('Digite seu nome completo.');
    if (!cpfValido(cpf)) return erro('CPF inválido.');
    if (!emailValido(email)) return erro('E-mail inválido.');
    if (senha.length < 10 || senha.length > 200) return erro('A senha precisa ter pelo menos 10 caracteres.');
    if (corpo.aceiteTermos !== true || String(corpo.termosVersao) !== TERMOS_VERSAO) return erro('Para criar a conta, leia e aceite os Termos e Condições.');
    if (await senhaVazada(senha)) return erro('Essa senha já apareceu em vazamentos de dados na internet. Escolha outra.');
    const existe = await db.prepare('SELECT email, cpf FROM usuarios WHERE email=? OR cpf=?').bind(email, cpf).first();
    if (existe) return erro(existe.email === email ? 'Já existe uma conta com esse e-mail. Entre ou recupere a senha.' : 'Já existe uma conta com esse CPF.', 409);
    const sal = aleatorio(16), hash = await pbkdf2(senha, sal, ITER), t = agora();
    const papel = emailsAdmin(env).includes(email) ? 'admin' : 'aluno';
    const r = await db.prepare('INSERT INTO usuarios (nome, cpf, email, senha_hash, senha_sal, senha_iter, papel, criado_em) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
      .bind(nome, cpf, email, hash, sal, ITER, papel, t).first();
    await db.batch([
      db.prepare('INSERT INTO termos_aceites (usuario_id, versao, aceito_em, ip, navegador) VALUES (?,?,?,?,?)').bind(r.id, TERMOS_VERSAO, t, ip(req), navegador(req)),
      db.prepare("INSERT INTO assinaturas (usuario_id, status, atualizado_em) VALUES (?, 'nenhuma', ?)").bind(r.id, t),
    ]);
    const cookie = await criarSessao(db, req, r.id);
    const u = await db.prepare('SELECT * FROM usuarios WHERE id=?').bind(r.id).first();
    return json(await dadosDaConta(db, u), 201, { 'set-cookie': cookie });
  }

  if (rota === '/login' && metodo === 'POST') {
    const email = String(corpo.email || '').trim().toLowerCase(), senha = String(corpo.senha || '');
    const chIp = 'login-ip:' + ip(req), chEm = 'login-email:' + email;
    if (await limitar(db, chIp, 20, 900000) || await limitar(db, chEm, 5, 900000)) return erro('Muitas tentativas. Espere 15 minutos e tente de novo.', 429);
    const u = await db.prepare('SELECT * FROM usuarios WHERE email=?').bind(email).first();
    const ok = u ? igual(await pbkdf2(senha, u.senha_sal, u.senha_iter), u.senha_hash) : (await pbkdf2(senha, '00'.repeat(16), ITER), false);
    if (!ok) { await registrarTentativa(db, chIp); await registrarTentativa(db, chEm); return erro('E-mail ou senha incorretos.', 401); }
    if (u.papel !== 'admin' && emailsAdmin(env).includes(u.email)) { await db.prepare("UPDATE usuarios SET papel='admin' WHERE id=?").bind(u.id).run(); u.papel = 'admin'; }
    const cookie = await criarSessao(db, req, u.id);
    return json(await dadosDaConta(db, u), 200, { 'set-cookie': cookie });
  }

  if (rota === '/sair' && metodo === 'POST') {
    const tok = lerCookie(req, COOKIE);
    if (tok && /^[0-9a-f]{64}$/.test(tok)) {
      if (corpo.todos) { const u = await usuarioDaSessao(db, req); if (u) await db.prepare('DELETE FROM sessoes WHERE usuario_id=?').bind(u.id).run(); }
      else await db.prepare('DELETE FROM sessoes WHERE token_hash=?').bind(await sha256(tok)).run();
    }
    return json({ ok: true }, 200, { 'set-cookie': cookieSessao('', 0) });
  }

  /* Daqui para baixo, só com sessão. */
  const u = await usuarioDaSessao(db, req);
  if (!u) return erro('Entre na sua conta.', 401);

  if (rota === '/eu' && metodo === 'GET') return json(await dadosDaConta(db, u));

  /* Batida a cada 30 s enquanto uma aula toca. Outro aparelho tocando ao mesmo tempo = 1 vídeo por vez + aviso ao professor. */
  if (rota === '/assistindo' && metodo === 'POST') {
    const aparelho = String(corpo.aparelho || '').slice(0, 80), t = agora();
    if (!aparelho) return erro('Aparelho inválido.');
    await db.prepare(`INSERT INTO assistindo (usuario_id, aparelho, aula, em) VALUES (?,?,?,?)
        ON CONFLICT(usuario_id, aparelho) DO UPDATE SET aula=excluded.aula, em=excluded.em`).bind(u.id, aparelho, String(corpo.aula || '').slice(0, 40), t).run();
    const outro = await db.prepare('SELECT aula FROM assistindo WHERE usuario_id=? AND aparelho<>? AND em>?').bind(u.id, aparelho, t - 75000).first();
    if (outro && u.papel !== 'admin') await alertar(db, req, u.id, 'video_simultaneo', 'Aulas ' + corpo.aula + ' e ' + outro.aula);
    return json({ outroAparelho: !!outro && u.papel !== 'admin' });
  }

  if (rota === '/alerta' && metodo === 'POST') {
    if (!TIPOS_ALERTA[corpo.tipo]) return erro('Tipo inválido.');
    if (u.papel !== 'admin') await alertar(db, req, u.id, corpo.tipo, corpo.detalhe);
    return json({ ok: true });
  }

  if (rota === '/aceitar-termos' && metodo === 'POST') {
    if (corpo.aceiteTermos !== true || String(corpo.termosVersao) !== TERMOS_VERSAO) return erro('Marque que leu e aceita os Termos.');
    await db.prepare('INSERT INTO termos_aceites (usuario_id, versao, aceito_em, ip, navegador) VALUES (?,?,?,?,?)').bind(u.id, TERMOS_VERSAO, agora(), ip(req), navegador(req)).run();
    return json(await dadosDaConta(db, u));
  }

  if (rota === '/assinar' && metodo === 'POST') {
    const conta = await dadosDaConta(db, u);
    if (conta.termos.precisaAceitar) return erro('Aceite os Termos e Condições antes de assinar.', 403);
    if (!['mensal', 'anual'].includes(corpo.plano)) return erro('Escolha o plano mensal ou anual.');
    /* O pagamento pelo Asaas entra aqui quando a conta da empresa estiver aberta. */
    return erro('As matrículas abrem em breve. Avisaremos pelo seu e-mail.', 503);
  }

  /* ---- professor ---- */
  if (rota.startsWith('/admin/')) {
    if (u.papel !== 'admin') return erro('Só o professor pode fazer isso.', 403);
    if (rota === '/admin/alunos' && metodo === 'GET') {
      const r = await db.prepare(`SELECT u.id, u.nome, u.email, u.papel, u.criado_em, a.status, a.plano, a.primeiro_pagamento_em,
          (SELECT versao FROM termos_aceites t WHERE t.usuario_id=u.id ORDER BY aceito_em DESC LIMIT 1) termos_versao,
          (SELECT aceito_em FROM termos_aceites t WHERE t.usuario_id=u.id ORDER BY aceito_em DESC LIMIT 1) termos_aceito_em
        FROM usuarios u LEFT JOIN assinaturas a ON a.usuario_id=u.id ORDER BY u.criado_em DESC LIMIT 500`).all();
      return json({ alunos: r.results });
    }
    if (rota === '/admin/lista-espera' && metodo === 'GET') {
      const r = await db.prepare('SELECT nome, email, perfil, aceita_emails, origem, criado_em FROM lista_espera ORDER BY criado_em DESC LIMIT 5000').all();
      return json({ lista: r.results });
    }
    if (rota === '/admin/alertas' && metodo === 'GET') {
      const r = await db.prepare(`SELECT a.id, a.tipo, a.detalhe, a.ip, a.pais, a.navegador, a.em, a.visto, u.nome, u.email
        FROM alertas a JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.em DESC LIMIT 300`).all();
      return json({ alertas: r.results.map(x => ({ ...x, descricao: TIPOS_ALERTA[x.tipo] || x.tipo })) });
    }
    if (rota === '/admin/alertas/visto' && metodo === 'POST') {
      await db.prepare('UPDATE alertas SET visto=1 WHERE id=?').bind(Number(corpo.id) || 0).run();
      return json({ ok: true });
    }
    /* Liberar ou suspender uma assinatura à mão (até o Asaas estar ligado; serve também para bolsistas). */
    if (rota === '/admin/assinatura' && metodo === 'POST') {
      const email = String(corpo.email || '').trim().toLowerCase();
      const status = corpo.status;
      if (!['ativa', 'suspensa', 'cancelada', 'nenhuma'].includes(status)) return erro('Status inválido.');
      const alvo = await db.prepare('SELECT id FROM usuarios WHERE email=?').bind(email).first();
      if (!alvo) return erro('Aluno não encontrado.', 404);
      const atual = await db.prepare('SELECT primeiro_pagamento_em FROM assinaturas WHERE usuario_id=?').bind(alvo.id).first();
      const primeiro = corpo.primeiroPagamentoEm ? Date.parse(corpo.primeiroPagamentoEm) : (atual?.primeiro_pagamento_em || (status === 'ativa' ? agora() : null));
      await db.prepare(`INSERT INTO assinaturas (usuario_id, plano, status, primeiro_pagamento_em, atualizado_em) VALUES (?,?,?,?,?)
          ON CONFLICT(usuario_id) DO UPDATE SET plano=excluded.plano, status=excluded.status, primeiro_pagamento_em=excluded.primeiro_pagamento_em, atualizado_em=excluded.atualizado_em`)
        .bind(alvo.id, corpo.plano || 'cortesia', status, primeiro, agora()).run();
      return json({ ok: true });
    }
  }
  return erro('Não encontrado.', 404);
}

/* Cabeçalhos de segurança em todas as respostas. */
function comSeguranca(res) {
  const r = new Response(res.body, res);
  r.headers.set('X-Frame-Options', 'SAMEORIGIN');
  r.headers.set('X-Content-Type-Options', 'nosniff');
  r.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  r.headers.set('Permissions-Policy', 'geolocation=(), payment=()');
  r.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return r;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname === 'www.vfxstudio.com.br') { url.hostname = 'vfxstudio.com.br'; return Response.redirect(url.toString(), 301); }
    try {
      if (url.pathname.startsWith('/api/')) return comSeguranca(await api(req, env, url));
      return comSeguranca(await env.ASSETS.fetch(req));
    } catch (e) {
      console.error(e);
      return comSeguranca(erro('Algo deu errado do nosso lado. Tente de novo.', 500));
    }
  },
};
