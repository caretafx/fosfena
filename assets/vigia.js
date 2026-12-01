/* vfxstudio · proteção das aulas na área do aluno.
   1) Marca d'água com nome, e-mail e CPF mascarado do aluno, passeando por cima do vídeo.
   2) Sinais para o professor analisar (nunca bloqueiam a conta):
      - a mesma conta tocando aula em outro aparelho ao mesmo tempo (o vídeo deste lado pausa, 1 vídeo por vez);
      - ferramentas de programador abertas por mais de 30 s com a aula tocando.
   De propósito NÃO olhamos teclas de captura, foco da aba nem captura de tela: esses sinais disparariam com a
   repetição instantânea da placa de vídeo (ShadowPlay, ReLive, Game Bar) e com o "compartilhar tela" da Comunidade. */
(function(){
  if(!window.FosfenaSessao) return;
  const ss=FosfenaSessao.get(); if(!ss || ss.papel==='admin') return;

  /* identificador deste aparelho (abas do mesmo navegador contam como um aparelho só) */
  let aparelho; try{ aparelho=localStorage.getItem('vfx-aparelho'); if(!aparelho){ aparelho=crypto.getRandomValues(new Uint32Array(4)).join('-'); localStorage.setItem('vfx-aparelho',aparelho); } }catch(e){ aparelho='sem-id'; }

  /* ---------- marca d'água ---------- */
  const css=document.createElement('style');
  css.textContent='.vfx-marca{position:absolute;z-index:6;pointer-events:none;user-select:none;font:500 12px/1.2 "JetBrains Mono",monospace;color:rgba(236,234,228,.38);text-shadow:0 1px 2px rgba(0,0,0,.6);white-space:nowrap;transition:left 1.2s ease,top 1.2s ease;transform:rotate(-8deg)}';
  document.head.append(css);
  function marcar(){
    document.querySelectorAll('.player.big').forEach(p=>{
      if(p.querySelector('.vfx-marca')) return;
      if(getComputedStyle(p).position==='static') p.style.position='relative';
      const m=document.createElement('div'); m.className='vfx-marca'; m.textContent=(FosfenaSessao.get()||ss).marca||ss.email; p.append(m); mover(m);
    });
  }
  function mover(m){ m.style.left=(5+Math.random()*55)+'%'; m.style.top=(6+Math.random()*78)+'%'; }
  setInterval(()=>document.querySelectorAll('.vfx-marca').forEach(mover), 20000);
  new MutationObserver(marcar).observe(document.documentElement,{childList:true,subtree:true});
  marcar();

  /* ---------- sinais ---------- */
  let tocando=false, aula=null, pausar=null, batida=null, dev=0, devAvisado=false;
  const alerta=(tipo,detalhe)=>FosfenaSessao.chamar('/alerta',{tipo,detalhe}).catch(()=>{});
  function aviso(txt){ const t=document.getElementById('toast'); if(!t) return; t.textContent=txt; t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),6000); }
  async function bater(){
    if(!tocando) return;
    const r=await FosfenaSessao.chamar('/assistindo',{aparelho, aula});
    if(r && r.outroAparelho){ pausar&&pausar(); aviso('Sua conta está tocando uma aula em outro aparelho. Cada conta toca um vídeo por vez.'); }
  }
  window.addEventListener('vfx-video',e=>{
    tocando=!!e.detail.tocando; aula=e.detail.aula; pausar=e.detail.pausar;
    clearInterval(batida); if(tocando){ bater(); batida=setInterval(bater,30000); }
  });
  /* ferramentas de programador encaixadas na janela (só computador; ignora zoom) */
  if(!/Mobi|Android|iPhone|iPad/.test(navigator.userAgent)) setInterval(()=>{
    if(!tocando || devAvisado){ dev=0; return; }
    /* com zoom as duas proporções caem juntas; com o painel de programador encaixado, só uma cai */
    const wr=innerWidth/outerWidth, hr=innerHeight/Math.max(1,outerHeight-140);
    const aberto=(wr<0.8 && hr>0.9) || (hr<0.7 && wr>0.9);
    dev = aberto ? dev+1 : 0;
    if(dev>=15){ devAvisado=true; alerta('devtools','Aula '+aula); }
  },2000);
})();
