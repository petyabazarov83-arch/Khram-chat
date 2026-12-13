(function(){
  const modal=document.getElementById('music-modal');
  if(!modal)return;
  const openBtn=document.getElementById('open-music-btn');
  const closeBtn=document.getElementById('music-close-btn');
  const form=document.getElementById('music-search-form');
  const input=document.getElementById('music-search-input');
  const status=document.getElementById('music-status');
  const results=document.getElementById('music-results');
  const audio=document.getElementById('music-audio');
  const nowTitle=document.getElementById('music-now-title');
  const nowArtist=document.getElementById('music-now-artist');
  let activeRequest=0;
  function open(){modal.classList.add('active');modal.setAttribute('aria-hidden','false');input.focus();}
  function close(){modal.classList.remove('active');modal.setAttribute('aria-hidden','true');}
  openBtn?.addEventListener('click',open);
  closeBtn?.addEventListener('click',close);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&modal.classList.contains('active'))close();});
  function duration(seconds){if(!seconds)return '';const m=Math.floor(seconds/60),s=seconds%60;return m+':'+String(s).padStart(2,'0');}
  function showMessage(message){status.textContent=message;}
  function play(track){
    audio.pause();audio.src=track.audio;audio.load();
    nowTitle.textContent=track.title;nowArtist.textContent=track.artist;
    audio.play().catch(()=>showMessage('Нажми ▶ в плеере, чтобы начать воспроизведение.'));
  }
  function render(tracks){
    results.replaceChildren();
    if(!tracks.length){showMessage('Ничего не найдено. Попробуй другое название.');return;}
    showMessage('Найдено треков: '+tracks.length);
    tracks.forEach(track=>{
      const card=document.createElement('article');card.className='music-track';
      if(track.image){const img=document.createElement('img');img.src=track.image;img.alt='Обложка';img.loading='lazy';card.append(img);}
      else{const art=document.createElement('div');art.className='music-art-placeholder';art.textContent='🎵';card.append(art);}
      const info=document.createElement('div');info.className='music-track-info';
      const title=document.createElement('strong');title.textContent=track.title;
      const artist=document.createElement('span');artist.textContent=track.artist+(track.duration?' · '+duration(track.duration):'');
      info.append(title,artist);
      if(track.licenseUrl){const link=document.createElement('a');link.href=track.licenseUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent=track.licenseName||'Условия лицензии';info.append(link);}
      const button=document.createElement('button');button.type='button';button.className='music-play';button.textContent='▶';button.setAttribute('aria-label','Слушать '+track.title);button.addEventListener('click',()=>play(track));
      card.append(info,button);results.append(card);
    });
  }
  form.addEventListener('submit',async e=>{
    e.preventDefault();const q=input.value.trim();
    if(q.length<2){showMessage('Введи минимум 2 символа.');return;}
    const request=++activeRequest;showMessage('Ищем музыку…');results.replaceChildren();
    const button=document.getElementById('music-search-btn');button.disabled=true;
    try{
      const response=await fetch('/api/music/search?q='+encodeURIComponent(q),{headers:{Accept:'application/json'},credentials:'same-origin'});
      const data=await response.json().catch(()=>({}));
      if(request!==activeRequest)return;
      if(!response.ok)throw new Error(data.error||'Поиск временно недоступен.');
      render(Array.isArray(data.tracks)?data.tracks:[]);
    }catch(error){if(request===activeRequest)showMessage(error.message||'Ошибка поиска.');}
    finally{button.disabled=false;}
  });
})();