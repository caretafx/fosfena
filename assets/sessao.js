/* vfxstudio · sessão do aluno (login de verdade, conferido pelo servidor em /api).
   A senha nunca fica no navegador: o servidor guarda a sessão num cookie protegido.
   Aqui guardamos só uma cópia dos dados da conta (nome, papel, acesso) para a página abrir rápido;
   o servidor confere tudo de novo a cada pedido.
   API: FosfenaSessao.get() / .isAdmin() / .exigir(papel) / .entrar(email, senha) / .cadastrar(dados)
        / .sair(todos) / .moduloLiberado(id) / .atualizar() / .pronto (Promise com os dados atuais) */
(function(){
  const KEY='vfx-sessao';
  const ler=()=>{ try{ return JSON.parse(localStorage.getItem(KEY)||'null'); }catch(e){ return null; } };
  const gravar=d=>{ try{ d?localStorage.setItem(KEY,JSON.stringify(d)):localStorage.removeItem(KEY); }catch(e){} return d; };
  try{ localStorage.removeItem('fosfena-sessao'); }catch(e){}   /* sessão falsa da prévia antiga */

  async function chamar(rota, corpo){
    const op = corpo===undefined ? {credentials:'same-origin'} : {method:'POST', credentials:'same-origin', headers:{'content-type':'application/json'}, body:JSON.stringify(corpo)};
    let r; try{ r=await fetch('/api'+rota, op); }catch(e){ return {erro:'Sem conexão. Confira sua internet e tente de novo.'}; }
    const j=await r.json().catch(()=>({erro:'Resposta inválida do servidor.'}));
    if(!r.ok) return {erro:j.erro||'Algo deu errado.', status:r.status};
    return j;
  }
  function get(){ const d=ler(); if(!d) return null; return {...d, nome:d.nome, email:d.email, papel:d.papel}; }
  function isAdmin(){ const d=ler(); return !!d && d.papel==='admin'; }
  async function atualizar(){
    const r=await chamar('/eu');
    if(r.erro){ if(r.status===401) gravar(null); return null; }
    return gravar(r);
  }
  async function entrar(email, senha){ const r=await chamar('/login',{email, senha}); if(!r.erro) gravar(r); return r.erro?r:{sessao:r}; }
  async function cadastrar(dados){ const r=await chamar('/cadastro',dados); if(!r.erro) gravar(r); return r.erro?r:{sessao:r}; }
  async function sair(todos){ await chamar('/sair',{todos:!!todos}); gravar(null); }
  function moduloLiberado(id){ const d=ler(); if(!d||!d.acesso) return false; const m=d.acesso.modulos; return m==='todos' || (Array.isArray(m) && m.includes(id)); }
  /* Leva para a tela certa: sem conta → entrar; sem termos aceitos ou sem assinatura → Minha conta. */
  function destino(d, papel){
    if(!d) return 'login.html';
    if(papel && d.papel!==papel) return 'aluno.html';
    if(d.papel!=='admin' && (d.termos.precisaAceitar || !d.acesso.liberado)) return 'conta.html';
    return null;
  }
  function exigir(papel){
    const d=ler(), ir=destino(d, papel);
    if(ir==='login.html'){ location.replace(ir); return false; }
    if(ir){ /* a cópia local pode estar velha (ex.: o professor acabou de liberar): confere antes de mandar embora */
      document.documentElement.style.visibility='hidden';
      pronto.then(n=>{ const ir2=destino(n, papel); if(ir2) location.replace(ir2); else document.documentElement.style.visibility=''; });
      return false;
    }
    /* confere com o servidor em segundo plano; se algo mudou (saiu, assinatura suspensa), corrige */
    pronto.then(n=>{ const ir2=destino(n, papel); if(ir2) location.replace(ir2); });
    return true;
  }
  const pronto = (ler() ? atualizar() : Promise.resolve(null));
  window.FosfenaSessao={get, isAdmin, exigir, entrar, cadastrar, sair, atualizar, moduloLiberado, chamar, pronto};
})();
