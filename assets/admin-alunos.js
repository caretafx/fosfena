/* vfxstudio · painel do professor, área "Alunos": contas, aceite dos Termos, assinaturas e alertas anti-pirataria.
   Os alertas são só avisos para você analisar e conversar com o aluno. Nada aqui bloqueia ninguém sozinho. */
(function(){
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dt=t=>t?new Date(t).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
  const ST={nenhuma:'Sem assinatura',ativa:'Ativa',suspensa:'Suspensa',cancelada:'Cancelada'};
  const css=document.createElement('style');
  css.textContent=`#aAlu .alu-g{display:grid;gap:22px}#aAlu table{width:100%;border-collapse:collapse;font-size:14px}
#aAlu th,#aAlu td{text-align:left;padding:9px 10px;border-bottom:1px solid rgba(236,234,228,.1);vertical-align:top}
#aAlu th{font-weight:600;color:#aeb0b5;font-size:12.5px;text-transform:uppercase;letter-spacing:.05em}
#aAlu .alu-box{border:1px solid rgba(236,234,228,.12);border-radius:14px;padding:16px;overflow-x:auto}
#aAlu h2{font-size:19px;margin:0 0 10px}#aAlu .q{color:#8B8E96;font-size:13px}
#aAlu .novo td{background:rgba(224,168,78,.08)}#aAlu button.mini{border:1px solid rgba(236,234,228,.2);border-radius:8px;padding:4px 10px;font-size:13px;margin:2px}`;
  document.head.append(css);
  async function render(){
    const el=document.getElementById('aAlu'); if(!el) return;
    el.innerHTML='<p class="q">Carregando…</p>';
    const [a,b,c]=await Promise.all([FosfenaSessao.chamar('/admin/alertas'), FosfenaSessao.chamar('/admin/alunos'), FosfenaSessao.chamar('/admin/lista-espera')]);
    const lista=(c&&c.lista)||[], PERFIL={'iniciante':'Nunca abriu o Nuke','editor-motion':'Edita vídeo ou faz motion','ja-usa-nuke':'Já usa Nuke'};
    if(a.erro||b.erro){ el.innerHTML=`<p class="q">${esc(a.erro||b.erro)}</p>`; return; }
    const novos=a.alertas.filter(x=>!x.visto).length, n=document.getElementById('aluN'); if(n){ n.hidden=!novos; n.textContent=novos; }
    el.innerHTML=`<div class="intro"><div><h1>Alunos</h1><p>Contas criadas, aceite dos Termos e assinaturas. Os alertas são só avisos para você olhar e conversar com o aluno: nada bloqueia a conta sozinho, e ter gravador ligado (repetição instantânea da placa de vídeo) não gera alerta.</p></div></div>
    <div class="alu-g">
      <div class="alu-box"><h2>Alertas ${novos?`(${novos} ${novos>1?"novos":"novo"})`:''}</h2>
        ${a.alertas.length?`<table><tr><th>Quando</th><th>Aluno</th><th>O que aconteceu</th><th>Onde</th><th></th></tr>${a.alertas.map(x=>`<tr class="${x.visto?'':'novo'}"><td>${dt(x.em)}</td><td>${esc(x.nome)}<br><span class="q">${esc(x.email)}</span></td><td>${esc(x.descricao)}<br><span class="q">${esc(x.detalhe)}</span></td><td>${esc(x.pais)} <span class="q">${esc(x.ip)}</span></td><td>${x.visto?'':`<button class="mini" data-visto="${x.id}">Marcar como visto</button>`}</td></tr>`).join('')}</table>`:'<p class="q">Nenhum alerta.</p>'}
      </div>
      <div class="alu-box"><h2>Contas (${b.alunos.length})</h2>
        ${b.alunos.length?`<table><tr><th>Aluno</th><th>Criou a conta</th><th>Termos</th><th>Assinatura</th><th></th></tr>${b.alunos.map(x=>`<tr><td>${esc(x.nome)}${x.papel==='admin'?' · <b>professor</b>':''}<br><span class="q">${esc(x.email)}</span></td><td>${dt(x.criado_em)}</td><td>${x.termos_versao?`v${esc(x.termos_versao)}<br><span class="q">${dt(x.termos_aceito_em)}</span>`:'—'}</td><td>${ST[x.status||'nenhuma']||esc(x.status)}${x.primeiro_pagamento_em?`<br><span class="q">desde ${dt(x.primeiro_pagamento_em)}</span>`:''}</td><td>${x.papel==='admin'?'':(x.status==='ativa'?`<button class="mini" data-st="suspensa" data-em="${esc(x.email)}">Suspender</button>`:`<button class="mini" data-st="ativa" data-em="${esc(x.email)}">Liberar acesso</button>`)}</td></tr>`).join('')}</table>`:'<p class="q">Ninguém criou conta ainda.</p>'}
        <p class="q" style="margin-top:10px">"Liberar acesso" é para cortesia ou bolsa, enquanto o pagamento pelo Asaas não está ligado. A contagem dos 7 dias começa no momento em que você libera.</p>
      </div>
      <div class="alu-box"><h2>Lista de espera das aulas grátis (${lista.length})</h2>
        ${lista.length?`<button class="mini" id="listaCsv">Baixar CSV</button><table><tr><th>Quando</th><th>Nome</th><th>Perfil</th></tr>${lista.map(x=>`<tr><td>${dt(x.criado_em)}</td><td>${esc(x.nome)}<br><span class="q">${esc(x.email)}</span></td><td>${esc(PERFIL[x.perfil]||'—')}</td></tr>`).join('')}</table>`:'<p class="q">Ninguém entrou na lista ainda.</p>'}
        <p class="q" style="margin-top:10px">Quem se inscreveu no site para receber as 4 aulas grátis. Todos marcaram a caixa aceitando receber e-mails. O CSV serve para importar na ferramenta de e-mail.</p>
      </div>
    </div>`;
    const csvBt=document.getElementById('listaCsv'); if(csvBt) csvBt.onclick=()=>{
      const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
      const linhas=[['nome','email','perfil','inscrito_em','origem'].join(',')].concat(lista.map(x=>[x.nome,x.email,x.perfil,new Date(x.criado_em).toISOString(),x.origem].map(q).join(',')));
      const url=URL.createObjectURL(new Blob(['\ufeff'+linhas.join('\n')],{type:'text/csv'})), l=document.createElement('a');
      l.href=url; l.download='lista-espera-vfxstudio.csv'; l.click(); setTimeout(()=>URL.revokeObjectURL(url),2000); };
    el.querySelectorAll('[data-visto]').forEach(bt=>bt.onclick=async()=>{ await FosfenaSessao.chamar('/admin/alertas/visto',{id:Number(bt.dataset.visto)}); render(); });
    el.querySelectorAll('[data-st]').forEach(bt=>bt.onclick=async()=>{
      const st=bt.dataset.st, em=bt.dataset.em;
      if(!confirm(st==='ativa'?`Liberar o acesso de ${em}?`:`Suspender o acesso de ${em}?`)) return;
      const r=await FosfenaSessao.chamar('/admin/assinatura',{email:em,status:st}); if(r.erro) alert(r.erro); render(); });
  }
  window.FosAlunos={render};
  /* número de alertas novos aparece no botão da área */
  FosfenaSessao.chamar('/admin/alertas').then(a=>{ if(a&&a.alertas){ const k=a.alertas.filter(x=>!x.visto).length, n=document.getElementById('aluN'); if(n){ n.hidden=!k; n.textContent=k; } } });
})();
