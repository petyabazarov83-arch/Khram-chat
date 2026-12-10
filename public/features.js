(() => {
  'use strict';

  const defaults = {
    emoji: '✨', headline: '', about: '', theme: 'midnight',
    accent: '#f59e0b', pins: [], visibility: 'private'
  };
  const themes = {
    midnight: { label: 'Полночь', background: 'linear-gradient(135deg,#111827,#1f2937)' },
    ocean: { label: 'Океан', background: 'linear-gradient(135deg,#082f49,#164e63)' },
    aurora: { label: 'Северное сияние', background: 'linear-gradient(135deg,#172554,#312e81)' },
    sunset: { label: 'Закат', background: 'linear-gradient(135deg,#431407,#7c2d12)' }
  };
  const token = () => localStorage.getItem('khram_token') || '';
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: 'Bearer ' + token(),
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос.');
    return data;
  };

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function initPersonalRoom() {
    const profileCard = document.querySelector('#profile-page .profile-card');
    if (!profileCard || document.getElementById('khram-room-open')) return;

    const card = make('section', 'khram-room-entry');
    card.append(make('h3', '', '✨ Личная комната'));
    card.append(make('p', 'khram-room-muted', 'Создай своё пространство в ХРАМе и, если захочешь, открой его другим пользователям.'));
    const openButton = make('button', 'call-btn', 'Настроить комнату');
    openButton.type = 'button';
    openButton.id = 'khram-room-open';
    card.append(openButton);
    profileCard.append(card);

    const overlay = make('div', 'khram-room-overlay');
    overlay.id = 'khram-room-overlay';
    const dialog = make('section', 'khram-room-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'khram-room-title');
    const top = make('div', 'khram-room-top');
    top.append(make('h2', '', 'Моя комната'));
    const close = make('button', 'khram-room-close', '✕');
    close.type = 'button'; close.setAttribute('aria-label', 'Закрыть');
    top.append(close);
    dialog.append(top);

    const form = make('form', 'khram-room-form');
    const field = (labelText, control) => {
      const wrap = make('label', 'khram-room-field');
      wrap.append(make('span', '', labelText), control);
      return wrap;
    };
    const emoji = make('input', 'input-field'); emoji.maxLength = 8; emoji.value = defaults.emoji; emoji.id = 'khram-room-emoji';
    const headline = make('input', 'input-field'); headline.maxLength = 48; headline.placeholder = 'Например: Добро пожаловать в мой мир'; headline.id = 'khram-room-headline';
    const about = make('textarea', 'input-field'); about.maxLength = 280; about.rows = 3; about.placeholder = 'Немного о себе — только то, чем хочешь поделиться.'; about.id = 'khram-room-about';
    const theme = make('select', 'input-field'); theme.id = 'khram-room-theme';
    Object.entries(themes).forEach(([value, item]) => { const option = make('option', '', item.label); option.value = value; theme.append(option); });
    const accent = make('input', 'input-field'); accent.type = 'color'; accent.value = defaults.accent; accent.id = 'khram-room-accent';
    const visibility = make('select', 'input-field'); visibility.id = 'khram-room-visibility';
    [['private','Только я'],['public','Публичная — доступна по ссылке']].forEach(([value,label])=>{const option=make('option','',label);option.value=value;visibility.append(option);});
    form.append(field('Символ комнаты', emoji), field('Заголовок', headline), field('Описание', about), field('Оформление', theme), field('Акцентный цвет', accent), field('Видимость', visibility));

    const pinsTitle = make('h3', '', 'Мои карточки');
    form.append(pinsTitle);
    const pinFields = [];
    for (let i = 0; i < 3; i++) {
      const wrap = make('div', 'khram-room-pin-editor');
      const pinEmoji = make('input', 'input-field'); pinEmoji.maxLength = 8; pinEmoji.placeholder = '✦'; pinEmoji.value = '';
      const pinTitle = make('input', 'input-field'); pinTitle.maxLength = 36; pinTitle.placeholder = 'Название карточки';
      const pinDetail = make('input', 'input-field'); pinDetail.maxLength = 90; pinDetail.placeholder = 'Короткое описание';
      wrap.append(pinEmoji, pinTitle, pinDetail);
      form.append(wrap);
      pinFields.push({ emoji: pinEmoji, title: pinTitle, detail: pinDetail });
    }

    const preview = make('div', 'khram-room-preview');
    preview.id = 'khram-room-preview';
    const previewIcon = make('div', 'khram-room-preview-icon', '✨');
    const previewName = make('strong', '', 'Твоя комната');
    const previewHeadline = make('div', '', 'Добро пожаловать');
    const previewAbout = make('p', '', 'Здесь появится твоё описание.');
    preview.append(previewIcon, previewName, previewHeadline, previewAbout);
    form.append(preview);

    const actions = make('div', 'khram-room-actions');
    const save = make('button', 'call-btn', 'Сохранить');
    save.type = 'submit';
    const openPublic = make('button', 'call-btn khram-room-secondary', 'Открыть комнату');
    openPublic.type = 'button'; openPublic.hidden = true;
    actions.append(save, openPublic);
    form.append(actions);
    const status = make('div', 'khram-room-status');
    status.setAttribute('role', 'status');
    form.append(status);
    dialog.append(form);
    overlay.append(dialog);
    document.body.append(overlay);

    const currentUserName = () => localStorage.getItem('khram_username') || 'Твоя комната';
    let room = { ...defaults };

    function readForm() {
      return {
        emoji: emoji.value.trim() || '✨',
        headline: headline.value.trim(),
        about: about.value.trim(),
        theme: theme.value,
        accent: accent.value,
        visibility: visibility.value,
        pins: pinFields.map((pin) => ({
          emoji: pin.emoji.value.trim() || '✦',
          title: pin.title.value.trim(),
          detail: pin.detail.value.trim()
        })).filter((pin) => pin.title || pin.detail)
      };
    }

    function updatePreview() {
      const value = readForm();
      preview.style.background = themes[value.theme].background;
      preview.style.borderColor = value.accent;
      previewIcon.textContent = value.emoji;
      previewName.textContent = currentUserName();
      previewHeadline.textContent = value.headline || 'Добро пожаловать';
      previewAbout.textContent = value.about || 'Здесь появится твоё описание.';
    }

    function fillForm(value) {
      room = { ...defaults, ...(value || {}) };
      emoji.value = room.emoji || '✨';
      headline.value = room.headline || '';
      about.value = room.about || '';
      theme.value = themes[room.theme] ? room.theme : 'midnight';
      accent.value = /^#[0-9a-f]{6}$/i.test(room.accent || '') ? room.accent : '#f59e0b';
      visibility.value = room.visibility === 'public' ? 'public' : 'private';
      pinFields.forEach((pin, index) => {
        const item = room.pins && room.pins[index] || {};
        pin.emoji.value = item.emoji || '';
        pin.title.value = item.title || '';
        pin.detail.value = item.detail || '';
      });
      openPublic.hidden = room.visibility !== 'public';
      updatePreview();
    }

    async function loadRoom() {
      status.textContent = 'Загружаем сохранённую комнату…';
      try {
        const data = await request('/api/room');
        fillForm(data.room || defaults);
        status.textContent = 'Комната загружена.';
      } catch (error) {
        status.textContent = error.message;
      }
    }

    openButton.addEventListener('click', async () => {
      overlay.classList.add('active');
      await loadRoom();
      headline.focus();
    });
    close.addEventListener('click', () => overlay.classList.remove('active'));
    overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.classList.remove('active'); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') overlay.classList.remove('active'); });
    form.addEventListener('input', updatePreview);
    form.addEventListener('change', updatePreview);
    openPublic.addEventListener('click', () => {
      const uid = localStorage.getItem('khram_uid');
      if (!uid) return;
      window.open('/room.html?uid=' + encodeURIComponent(uid), '_blank', 'noopener');
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      status.textContent = 'Сохраняем…';
      try {
        const data = await request('/api/room', { method: 'PUT', body: JSON.stringify(readForm()) });
        fillForm(data.room);
        status.textContent = 'Комната сохранена в аккаунте. ' + (data.room.visibility === 'public' ? 'Её можно открыть по ссылке.' : 'Она видна только тебе.');
      } catch (error) {
        status.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
  }

  function addStyles() {
    if (document.getElementById('khram-room-styles')) return;
    const style = make('style', '');
    style.id = 'khram-room-styles';
    style.textContent = `
      .khram-room-entry{width:100%;max-width:320px;padding:16px;border:1px solid var(--border-color);border-radius:14px;background:var(--bg-panel);display:flex;flex-direction:column;gap:9px}
      .khram-room-entry h3,.khram-room-entry p{margin:0}
      .khram-room-muted{font-size:12px;line-height:1.5;color:var(--text-muted)}
      .khram-room-entry .call-btn{justify-content:center;width:100%}
      .khram-room-overlay{display:none;position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.78);padding:16px;overflow:auto;align-items:flex-start;justify-content:center}
      .khram-room-overlay.active{display:flex}
      .khram-room-dialog{width:min(620px,100%);margin:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main);max-height:calc(100dvh - 32px);overflow:auto}
      .khram-room-top,.khram-room-actions{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .khram-room-top h2{margin:0;color:var(--brand-color)}
      .khram-room-close{border:1px solid var(--border-color);background:transparent;color:var(--text-main);border-radius:10px;width:38px;height:38px}
      .khram-room-form{display:flex;flex-direction:column;gap:12px;margin-top:14px}
      .khram-room-field{display:flex;flex-direction:column;gap:6px;font-size:13px;color:var(--text-muted)}
      .khram-room-field .input-field{max-width:none;width:100%}
      .khram-room-field input[type=color]{height:42px;padding:4px}
      .khram-room-pin-editor{display:grid;grid-template-columns:54px minmax(0,1fr);gap:7px}
      .khram-room-pin-editor input:last-child{grid-column:1/-1}
      .khram-room-preview{border:2px solid #f59e0b;border-radius:14px;padding:18px;text-align:center;background:linear-gradient(135deg,#111827,#1f2937);display:flex;flex-direction:column;align-items:center;gap:7px}
      .khram-room-preview-icon{font-size:30px}.khram-room-preview strong{font-size:19px;color:#fff}.khram-room-preview div:nth-child(3){color:#fff}.khram-room-preview p{margin:0;color:#d1d5db;font-size:13px;white-space:pre-wrap}
      .khram-room-actions{flex-wrap:wrap}.khram-room-actions .call-btn{flex:1;justify-content:center}
      .khram-room-secondary{background:transparent;border:1px solid var(--border-color);color:var(--text-main)}
      .khram-room-status{font-size:12px;line-height:1.5;color:var(--text-muted);min-height:18px}
      @media(max-width:480px){.khram-room-overlay{padding:8px}.khram-room-dialog{max-height:calc(100dvh - 16px);padding:14px}.khram-room-pin-editor{grid-template-columns:46px minmax(0,1fr)}}
      .khram-atmosphere-overlay{display:none;position:fixed;inset:0;z-index:3100;background:rgba(0,0,0,.78);padding:16px;align-items:center;justify-content:center}
      .khram-atmosphere-overlay.active{display:flex}
      .khram-atmosphere-dialog{width:min(460px,100%);background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-atmosphere-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
      .khram-atmosphere-top h2{margin:0;color:var(--brand-color)}
      .khram-atmosphere-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin:16px 0}
      .khram-atmosphere-choice{display:flex;align-items:center;gap:10px;min-height:58px;padding:10px;border:1px solid var(--border-color);border-radius:12px;background:var(--bg-main);color:var(--text-main);text-align:left}
      .khram-atmosphere-choice span{font-size:22px}.khram-atmosphere-choice.active{border-color:var(--brand-color);box-shadow:inset 0 0 0 1px var(--brand-color)}
      .khram-voice-settings{width:100%;max-width:320px;padding:16px;border:1px solid var(--border-color);border-radius:14px;background:var(--bg-panel);display:flex;flex-direction:column;gap:9px}
      .khram-voice-settings h3,.khram-voice-settings p{margin:0}
      .khram-voice-settings .input-field{max-width:none;width:100%}
      .khram-voice-wave{height:24px;display:flex;align-items:center;justify-content:center;gap:3px;padding:2px 6px;min-width:70px}
      .khram-voice-wave i{display:block;width:3px;height:var(--h,10px);border-radius:4px;background:var(--brand-color);opacity:.8}
      .khram-voice-wave i:nth-child(3n){--h:16px}.khram-voice-wave i:nth-child(4n){--h:7px}.khram-voice-wave i:nth-child(5n){--h:20px}
      .khram-voice-bars-style .khram-voice-wave i{width:4px;border-radius:1px}
      .khram-voice-dots-style .khram-voice-wave i{width:5px;height:5px;border-radius:50%;--h:5px}
      .khram-voice-wave-style .khram-voice-wave i{width:3px;border-radius:50%}
      .khram-capsule-overlay{display:none;position:fixed;inset:0;z-index:3200;background:rgba(0,0,0,.8);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-capsule-overlay.active{display:flex}
      .khram-capsule-dialog{width:min(560px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-capsule-dialog h2{margin:0;color:var(--brand-color)}
      .khram-capsule-form{display:flex;flex-direction:column;gap:12px;margin-top:14px}
      .khram-capsule-form .input-field{width:100%;max-width:none}
      .khram-capsule-pending{display:flex;flex-direction:column;gap:8px}
      .khram-capsule-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;border:1px solid var(--border-color);border-radius:12px;padding:10px}
      .khram-capsule-row p{margin:5px 0 0;font-size:13px;color:var(--text-muted);white-space:pre-wrap;overflow-wrap:anywhere}
      .khram-capsule-row .khram-room-close{width:auto;padding:0 10px;flex:0 0 auto}
      .khram-board-overlay{display:none;position:fixed;inset:0;z-index:3300;background:rgba(0,0,0,.8);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-board-overlay.active{display:flex}
      .khram-board-dialog{width:min(560px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-board-dialog h2{margin:0;color:var(--brand-color)}
      .khram-board-form{display:flex;flex-direction:column;gap:9px;margin:14px 0}
      .khram-board-form .input-field{width:100%;max-width:none}
      .khram-board-inputs{display:grid;grid-template-columns:58px minmax(0,1fr);gap:8px}
      .khram-board-list{display:flex;flex-direction:column;gap:8px}
      .khram-board-item{display:flex;align-items:center;gap:10px;border:1px solid var(--border-color);border-radius:12px;padding:10px}
      .khram-board-item.done .khram-board-content strong{text-decoration:line-through;opacity:.65}
      .khram-board-check,.khram-board-delete{border:1px solid var(--border-color);background:transparent;color:var(--text-main);border-radius:9px;min-width:34px;min-height:34px}
      .khram-board-content{flex:1;min-width:0}.khram-board-content p{margin:4px 0;color:var(--text-muted);font-size:13px;overflow-wrap:anywhere}
      .khram-board-content small{font-size:11px;color:var(--text-muted)}
      .khram-board-delete{color:#ef4444}
      .khram-chronicle-overlay{display:none;position:fixed;inset:0;z-index:3400;background:rgba(0,0,0,.8);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-chronicle-overlay.active{display:flex}
      .khram-chronicle-dialog{width:min(600px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-chronicle-dialog h2{margin:0;color:var(--brand-color)}
      .khram-chronicle-form{display:flex;flex-direction:column;gap:9px;margin:14px 0}
      .khram-chronicle-form .input-field{width:100%;max-width:none}
      .khram-chronicle-row{display:grid;grid-template-columns:60px minmax(0,1fr);gap:8px}
      .khram-chronicle-list{display:flex;flex-direction:column;gap:9px}
      .khram-chronicle-entry{display:flex;flex-direction:column;gap:6px;border-left:3px solid var(--brand-color);padding:10px 12px;background:var(--bg-main);border-radius:0 12px 12px 0}
      .khram-chronicle-entry time,.khram-chronicle-entry small{font-size:11px;color:var(--text-muted)}
      .khram-chronicle-entry p{margin:0;color:var(--text-muted);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
      .khram-chronicle-entry .khram-room-close{align-self:flex-end;width:auto;padding:0 10px}
      .khram-chronicle-save{display:inline-flex;align-items:center;margin:5px 0 0;padding:4px 8px;border:1px solid var(--border-color);border-radius:10px;background:transparent;color:var(--text-muted);font-size:11px;cursor:pointer}

      .khram-constellation-overlay{display:none;position:fixed;inset:0;z-index:3500;background:rgba(0,0,0,.82);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-constellation-overlay.active{display:flex}
      .khram-constellation-dialog{width:min(760px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-constellation-dialog h2{margin:0;color:var(--brand-color)}
      .khram-constellation-map{width:100%;min-height:220px;border-radius:14px;background:radial-gradient(ellipse at center,#172033,#0b0e14);overflow:hidden;display:grid;place-items:center}
      .khram-constellation-map svg{display:block;width:100%;height:auto;max-height:420px}
      .khram-constellation-map g[role=button]{cursor:pointer;outline:none}
      .khram-constellation-map g[role=button]:focus circle{stroke:#fff;stroke-width:3}
      .khram-constellation-legend{font-size:12px;color:var(--text-muted);line-height:1.5;margin:10px 0}
      .khram-constellation-refresh{width:100%;justify-content:center}
      .khram-translate-button{display:inline-flex;align-items:center;gap:4px;margin-top:6px;padding:4px 8px;border:1px solid var(--border-color);border-radius:10px;background:transparent;color:var(--text-muted);font-size:11px;cursor:pointer}
      .khram-translate-overlay{display:none;position:fixed;inset:0;z-index:3600;background:rgba(0,0,0,.82);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-translate-overlay.active{display:flex}
      .khram-translate-dialog{width:min(520px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-translate-dialog h2{margin:0;color:var(--brand-color)}
      .khram-translate-selectors{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}
      .khram-translate-selectors .input-field{max-width:none;width:100%}
      .khram-translate-consent{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.45;color:var(--text-muted);margin:12px 0}
      .khram-translate-consent input{margin-top:2px;flex:0 0 auto}
      .khram-translate-output{white-space:pre-wrap;overflow-wrap:anywhere;min-height:64px;padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--bg-main);margin-top:10px;line-height:1.5}
      .khram-game-overlay{display:none;position:fixed;inset:0;z-index:3700;background:rgba(0,0,0,.82);padding:12px;overflow:auto;align-items:center;justify-content:center}
      .khram-game-overlay.active{display:flex}
      .khram-game-dialog{width:min(560px,100%);max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:18px;padding:18px;color:var(--text-main)}
      .khram-game-dialog h2{margin:0;color:var(--brand-color)}
      .khram-game-question{font-size:18px;line-height:1.4;margin:16px 0}
      .khram-game-options{display:grid;grid-template-columns:1fr 1fr;gap:8px}
      .khram-game-option{padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--bg-main);color:var(--text-main);text-align:left;min-height:52px}
      .khram-game-option:disabled{opacity:.8}
      .khram-game-option.selected{border-color:var(--brand-color)}
      .khram-game-option.correct{border-color:#22c55e;background:rgba(34,197,94,.12)}
      .khram-game-scoreboard{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--border-color);margin-top:16px;padding-top:12px;font-size:13px}
      .khram-game-scoreboard p{margin:0}
      .khram-game-result{padding:10px;border-radius:10px;background:rgba(34,197,94,.1);color:var(--text-main)}
      .khram-game-refresh,.khram-game-finish{border:1px solid var(--border-color);background:transparent;color:var(--text-main);padding:10px 14px;border-radius:12px;margin-top:10px}
      .khram-tools-menu{display:none;position:fixed;z-index:5000;width:min(240px,calc(100vw - 20px));padding:8px;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.35)}
      .khram-tools-menu.active{display:flex;flex-direction:column;gap:5px}
      .khram-tool-menu-item{display:flex;align-items:center;width:100%;min-height:42px;padding:9px 11px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--text-main);text-align:left;font-size:13px}
      .khram-tool-menu-item:hover{background:var(--bg-main);border-color:var(--border-color)}

      @media(max-width:480px){.khram-game-options{grid-template-columns:1fr}}







      #messages.khram-atmosphere-ocean{background-color:#082f49;background-image:linear-gradient(145deg,rgba(8,47,73,.94),rgba(22,78,99,.92))}
      #messages.khram-atmosphere-aurora{background-color:#172554;background-image:radial-gradient(ellipse at 20% 0%,rgba(45,212,191,.12),transparent 55%),linear-gradient(145deg,#172554,#312e81)}
      #messages.khram-atmosphere-sunset{background-color:#431407;background-image:linear-gradient(145deg,rgba(67,20,7,.96),rgba(124,45,18,.9))}
      #messages.khram-atmosphere-forest{background-color:#052e16;background-image:linear-gradient(145deg,rgba(5,46,22,.96),rgba(20,83,45,.9))}
      @media(max-width:480px){.khram-atmosphere-overlay{padding:8px}.khram-atmosphere-dialog{padding:14px}.khram-atmosphere-options{gap:7px}}

    `;
    document.head.append(style);
  }


  function initChatAtmosphere() {
    const header = document.getElementById('chat-header');
    const messages = document.getElementById('messages');
    if (!header || !messages || document.getElementById('khram-atmosphere-open')) return;

    const button = make('button', 'btn-icon', '🌌');
    button.type = 'button';
    button.id = 'khram-atmosphere-open';
    button.title = 'Атмосфера чата';
    const bgButton = document.getElementById('bg-settings-btn');
    if (bgButton && bgButton.parentElement) bgButton.insertAdjacentElement('afterend', button);
    else header.append(button);

    const overlay = make('div', 'khram-atmosphere-overlay');
    overlay.id = 'khram-atmosphere-overlay';
    const dialog = make('section', 'khram-atmosphere-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const top = make('div', 'khram-atmosphere-top');
    top.append(make('h2', '', 'Атмосфера чата'));
    const close = make('button', 'khram-room-close', '✕');
    close.type = 'button'; close.setAttribute('aria-label', 'Закрыть');
    top.append(close); dialog.append(top);
    const note = make('p', 'khram-room-muted', 'Общая атмосфера: выбранное оформление увидят все участники этого чата.');
    dialog.append(note);
    const options = make('div', 'khram-atmosphere-options');
    const labels = {
      classic: ['⚫', 'Классика'],
      ocean: ['🌊', 'Океан'],
      aurora: ['🌌', 'Сияние'],
      sunset: ['🌅', 'Закат'],
      forest: ['🌲', 'Лес']
    };
    let activeChatId = null;
    let activeIsGroup = false;
    let selected = 'classic';
    Object.entries(labels).forEach(([value, data]) => {
      const choice = make('button', 'khram-atmosphere-choice');
      choice.type = 'button'; choice.dataset.atmosphere = value;
      choice.append(make('span', '', data[0]), make('strong', '', data[1]));
      choice.addEventListener('click', async () => {
        if (!activeChatId) return;
        selected = value;
        applyAtmosphere(value);
        options.querySelectorAll('button').forEach(item => item.classList.toggle('active', item.dataset.atmosphere === value));
        try {
          await request('/api/chat-preferences/' + encodeURIComponent(activeChatId) + '?isGroup=' + activeIsGroup, {
            method: 'PUT', body: JSON.stringify({ atmosphere: value })
          });
          status.textContent = 'Общая атмосфера сохранена для всех участников.';
        } catch (error) {
          status.textContent = error.message + ' Изменение пока действует только до перезагрузки.';
        }
      });
      options.append(choice);
    });
    dialog.append(options);
    const status = make('div', 'khram-room-status');
    dialog.append(status);
    overlay.append(dialog); document.body.append(overlay);

    function applyAtmosphere(value) {
      messages.classList.remove('khram-atmosphere-ocean','khram-atmosphere-aurora','khram-atmosphere-sunset','khram-atmosphere-forest');
      if (value !== 'classic') messages.classList.add('khram-atmosphere-' + value);
    }
    async function loadForChat(uid, isGroup = false) {
      activeChatId = uid;
      activeIsGroup = Boolean(isGroup);
      status.textContent = 'Загружаем оформление…';
      try {
        const data = await request('/api/chat-preferences/' + encodeURIComponent(uid) + '?isGroup=' + activeIsGroup);
        selected = data.preferences && data.preferences.atmosphere || 'classic';
        applyAtmosphere(selected);
        options.querySelectorAll('button').forEach(item => item.classList.toggle('active', item.dataset.atmosphere === selected));
        status.textContent = 'Оформление загружено.';
      } catch (error) {
        selected = 'classic'; applyAtmosphere(selected);
        status.textContent = error.message;
      }
    }
    button.addEventListener('click', () => {
      if (!activeChatId) return;
      overlay.classList.add('active');
    });
    close.addEventListener('click', () => overlay.classList.remove('active'));
    overlay.addEventListener('click', event => { if (event.target === overlay) overlay.classList.remove('active'); });
    window.addEventListener('khram:chat-open', event => {
      if (event.detail && event.detail.uid) loadForChat(event.detail.uid, event.detail.isGroup);
    });
    window.addEventListener('khram:chat-close', () => { activeChatId = null; overlay.classList.remove('active'); });
    if (window.khramSocket) window.khramSocket.on('chat-atmosphere-updated', (data) => {
      if (!data || !activeChatId) return;
      const expectedId = activeIsGroup ? activeChatId : activeChatId;
      if (String(data.chatId) !== String(expectedId) || Boolean(data.isGroup) !== activeIsGroup) return;
      const value = data.preferences && data.preferences.atmosphere || 'classic';
      selected = value; applyAtmosphere(value);
      options.querySelectorAll('button').forEach(item => item.classList.toggle('active', item.dataset.atmosphere === value));
      status.textContent = 'Собеседник изменил общую атмосферу чата.';
    });
  }


  function initVoicePrints() {
    const settings = document.querySelector('#settings-page .profile-card');
    const messages = document.getElementById('messages');
    if (!settings || !messages || document.getElementById('khram-voice-style')) return;

    const card = make('section', 'khram-voice-settings');
    card.append(make('h3', '', '🎙 Голосовые отпечатки'));
    card.append(make('p', 'khram-room-muted', 'Выбери внешний вид волны у голосовых сообщений. Это только оформление — звук и качество записи не меняются.'));
    const select = make('select', 'input-field');
    select.id = 'khram-voice-style';
    [['wave','Мягкая волна'],['bars','Столбики'],['dots','Точки']].forEach(([value,label])=>{
      const option=make('option','',label);option.value=value;select.append(option);
    });
    const status=make('div','khram-room-status');
    card.append(select,status);
    settings.append(card);

    function decorate(root) {
      root.querySelectorAll('.audio-player-wrapper').forEach(wrapper=>{
        let wave=wrapper.querySelector('.khram-voice-wave');
        if(!wave){
          wave=make('div','khram-voice-wave');
          for(let i=0;i<17;i++) wave.append(make('i',''));
          const audio=wrapper.querySelector('audio');
          if(audio) wrapper.insertBefore(wave,audio);
          else wrapper.append(wave);
        }
        wrapper.classList.remove('khram-voice-wave-style','khram-voice-bars-style','khram-voice-dots-style');
        wrapper.classList.add('khram-voice-'+(localStorage.getItem('khram_voice_style')||'wave')+'-style');
      });
    }
    const observer=new MutationObserver(records=>{
      for(const record of records) record.addedNodes.forEach(node=>{
        if(node.nodeType===1){ if(node.matches('.audio-player-wrapper')) decorate(node.parentElement||node); else decorate(node); }
      });
    });
    observer.observe(messages,{childList:true,subtree:true});
    decorate(document);

    async function saveStyle(value) {
      select.disabled=true;status.textContent='Сохраняем настройку…';
      try{
        const data=await request('/api/preferences',{method:'PUT',body:JSON.stringify({voiceStyle:value})});
        localStorage.setItem('khram_voice_style',data.preferences.voiceStyle);
        decorate(document);
        status.textContent='Стиль голосовых сообщений сохранён в аккаунте.';
      }catch(error){status.textContent=error.message;}
      finally{select.disabled=false;}
    }
    select.addEventListener('change',()=>{localStorage.setItem('khram_voice_style',select.value);decorate(document);saveStyle(select.value);});
    request('/api/preferences').then(data=>{
      const value=['wave','bars','dots'].includes(data.preferences?.voiceStyle)?data.preferences.voiceStyle:'wave';
      select.value=value;localStorage.setItem('khram_voice_style',value);decorate(document);status.textContent='Настройка загружена.';
    }).catch(error=>{
      select.value=localStorage.getItem('khram_voice_style')||'wave';decorate(document);status.textContent=error.message;
    });
  }


  function initTimeCapsules() {
    const header = document.getElementById('chat-header');
    if (!header || document.getElementById('khram-capsule-open')) return;
    const button = make('button', 'btn-icon', '🕰');
    button.type = 'button'; button.id = 'khram-capsule-open';
    button.title = 'Послание во времени'; button.hidden = true;
    const atmosphereButton = document.getElementById('khram-atmosphere-open');
    if (atmosphereButton) atmosphereButton.insertAdjacentElement('afterend', button);
    else header.append(button);

    const overlay = make('div', 'khram-capsule-overlay');
    const dialog = make('section', 'khram-capsule-dialog');
    dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Послание во времени'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Напиши сообщение сейчас — оно появится в выбранном чате в назначенное время.'));
    const form=make('form','khram-capsule-form');
    const text=make('textarea','input-field');text.rows=4;text.maxLength=2000;text.placeholder='Текст послания…';
    const date=make('input','input-field');date.type='datetime-local';
    const dateLabel=make('label','khram-room-field');dateLabel.append(make('span','','Когда открыть'),date);
    const textLabel=make('label','khram-room-field');textLabel.append(make('span','','Текст'),text);
    const submit=make('button','call-btn','Запланировать');submit.type='submit';
    const status=make('div','khram-room-status');status.setAttribute('role','status');
    const pendingTitle=make('h3','','Ожидают открытия');
    const pending=make('div','khram-capsule-pending');
    form.append(textLabel,dateLabel,submit,status,pendingTitle,pending);
    dialog.append(form);overlay.append(dialog);document.body.append(overlay);

    let activeChat=null;
    function setDefaultDate(){
      const d=new Date(Date.now()+60*60*1000);
      const local=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
      date.value=local;
      const min=new Date(Date.now()+2*60*1000);
      date.min=new Date(min.getTime()-min.getTimezoneOffset()*60000).toISOString().slice(0,16);
    }
    function prettyDate(value){return new Date(value).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});}
    async function loadPending(){
      if(!activeChat)return;
      pending.replaceChildren();
      try{
        const data=await request('/api/capsules?targetUid='+encodeURIComponent(activeChat.uid)+'&isGroup='+String(activeChat.isGroup));
        if(!data.capsules.length){pending.append(make('p','khram-room-muted','Пока нет запланированных посланий.'));return;}
        data.capsules.forEach(item=>{
          const row=make('div','khram-capsule-row');
          const info=make('div','');
          info.append(make('strong','',prettyDate(item.open_at)));
          info.append(make('p','',item.content));
          const cancel=make('button','khram-room-close','Отменить');cancel.type='button';
          cancel.addEventListener('click',async()=>{
            cancel.disabled=true;
            try{await request('/api/capsules/'+encodeURIComponent(item.id),{method:'DELETE'});await loadPending();}
            catch(error){status.textContent=error.message;cancel.disabled=false;}
          });
          row.append(info,cancel);pending.append(row);
        });
      }catch(error){pending.append(make('p','khram-room-muted',error.message));}
    }
    button.addEventListener('click',async()=>{
      if(!activeChat)return;
      overlay.classList.add('active');setDefaultDate();status.textContent='';await loadPending();
    });
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!activeChat)return;
      submit.disabled=true;status.textContent='Запланируем послание…';
      try{
        const openAt=new Date(date.value);
        const result=await request('/api/capsules',{method:'POST',body:JSON.stringify({
          targetUid:activeChat.uid,isGroup:activeChat.isGroup,content:text.value,openAt:openAt.toISOString()
        })});
        text.value='';
        status.textContent='Готово! Послание появится в чате '+prettyDate(result.capsule.openAt)+'.';
        await loadPending();
      }catch(error){status.textContent=error.message;}
      finally{submit.disabled=false;}
    });
    window.addEventListener('khram:chat-open',event=>{
      activeChat=event.detail||null;
      button.hidden=!activeChat||activeChat.uid==='bot-assistant';
    });
    window.addEventListener('khram:chat-close',()=>{activeChat=null;button.hidden=true;overlay.classList.remove('active');});
  }


  function initSharedBoard() {
    const header=document.getElementById('chat-header');
    if(!header||document.getElementById('khram-board-open'))return;
    const button=make('button','btn-icon','📌');button.type='button';button.id='khram-board-open';button.title='Общая доска';button.hidden=true;
    const capsuleButton=document.getElementById('khram-capsule-open');
    if(capsuleButton)capsuleButton.insertAdjacentElement('afterend',button);else header.append(button);
    const overlay=make('div','khram-board-overlay');
    const dialog=make('section','khram-board-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Общая доска'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Общий список идей и дел для участников этого чата.'));
    const form=make('form','khram-board-form');
    const emoji=make('input','input-field');emoji.maxLength=8;emoji.value='📌';emoji.placeholder='📌';
    const title=make('input','input-field');title.maxLength=100;title.placeholder='Название задачи или идеи';title.required=true;
    const detail=make('input','input-field');detail.maxLength=240;detail.placeholder='Короткое описание (необязательно)';
    const row=make('div','khram-board-inputs');row.append(emoji,title);
    const submit=make('button','call-btn','Добавить на доску');submit.type='submit';
    const status=make('div','khram-room-status');const list=make('div','khram-board-list');
    form.append(row,detail,submit,status);dialog.append(form,list);overlay.append(dialog);document.body.append(overlay);
    let activeChat=null;
    function apiUrl(itemId){return '/api/boards/'+encodeURIComponent(activeChat.uid)+(itemId?'/'+encodeURIComponent(itemId):'')+'?isGroup='+String(activeChat.isGroup);}
    async function load(){
      if(!activeChat)return;
      list.replaceChildren();status.textContent='Загружаем доску…';
      try{
        const data=await request(apiUrl());
        if(!data.items.length){list.append(make('p','khram-room-muted','Доска пока пустая. Добавьте первую карточку.'));status.textContent='';return;}
        data.items.forEach(item=>{
          const card=make('article','khram-board-item');
          const check=make('button','khram-board-check',item.done?'✓':'○');check.type='button';check.setAttribute('aria-label',item.done?'Отметить как невыполненное':'Отметить как выполненное');
          const content=make('div','khram-board-content');content.append(make('strong','',item.emoji+' '+item.title));
          if(item.detail)content.append(make('p','',item.detail));
          content.append(make('small','',item.creatorName||'Участник'));
          if(item.done)card.classList.add('done');
          check.addEventListener('click',async()=>{try{await request(apiUrl(item.id),{method:'PATCH',body:JSON.stringify({done:!item.done})});await load();}catch(error){status.textContent=error.message;}});
          card.append(check,content);
          if(item.creatorUid===localStorage.getItem('khram_uid')){
            const del=make('button','khram-board-delete','×');del.type='button';del.title='Удалить карточку';
            del.addEventListener('click',async()=>{try{await request(apiUrl(item.id),{method:'DELETE'});await load();}catch(error){status.textContent=error.message;}});
            card.append(del);
          }
          list.append(card);
        });
        status.textContent=data.items.length+'/50 карточек';
      }catch(error){status.textContent=error.message;}
    }
    button.addEventListener('click',async()=>{if(!activeChat)return;overlay.classList.add('active');await load();});
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(!activeChat)return;
      submit.disabled=true;status.textContent='Добавляем…';
      try{
        await request(apiUrl(),{method:'POST',body:JSON.stringify({emoji:emoji.value,title:title.value,detail:detail.value})});
        title.value='';detail.value='';await load();
      }catch(error){status.textContent=error.message;}
      finally{submit.disabled=false;}
    });
    window.addEventListener('khram:chat-open',event=>{activeChat=event.detail||null;button.hidden=!activeChat||activeChat.uid==='bot-assistant';});
    window.addEventListener('khram:chat-close',()=>{activeChat=null;button.hidden=true;overlay.classList.remove('active');});
    if(window.khramSocket)window.khramSocket.on('board-updated',data=>{
      if(activeChat&&overlay.classList.contains('active')&&data&&data.chatId===activeChat.uid)load();
    });
  }


  function initChronicle() {
    const header=document.getElementById('chat-header');
    if(!header||document.getElementById('khram-chronicle-open'))return;
    const button=make('button','btn-icon','📖');button.type='button';button.id='khram-chronicle-open';button.title='Летопись';button.hidden=true;
    const boardButton=document.getElementById('khram-board-open');
    if(boardButton)boardButton.insertAdjacentElement('afterend',button);else header.append(button);
    const overlay=make('div','khram-chronicle-overlay');
    const dialog=make('section','khram-chronicle-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Летопись чата'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Общая история важных событий, памятных дат и моментов.'));
    const form=make('form','khram-chronicle-form');
    const kind=make('select','input-field');
    [['memory','Воспоминание'],['event','Событие'],['milestone','Важная дата']].forEach(([v,l])=>{const o=make('option','',l);o.value=v;kind.append(o);});
    const emoji=make('input','input-field');emoji.maxLength=8;emoji.value='📖';
    const title=make('input','input-field');title.maxLength=100;title.placeholder='Название события';title.required=true;
    const detail=make('textarea','input-field');detail.rows=3;detail.maxLength=400;detail.placeholder='Описание (необязательно)';
    const date=make('input','input-field');date.type='date';date.value=new Date().toISOString().slice(0,10);
    const row=make('div','khram-chronicle-row');row.append(emoji,kind);
    const dateLabel=make('label','khram-room-field');dateLabel.append(make('span','','Дата события'),date);
    const submit=make('button','call-btn','Добавить в летопись');submit.type='submit';
    const status=make('div','khram-room-status');const list=make('div','khram-chronicle-list');
    form.append(row,title,detail,dateLabel,submit,status);dialog.append(form,list);overlay.append(dialog);document.body.append(overlay);
    let activeChat=null;
    function apiUrl(entryId){return '/api/chronicle/'+encodeURIComponent(activeChat.uid)+(entryId?'/'+encodeURIComponent(entryId):'')+'?isGroup='+String(activeChat.isGroup);}
    async function load(){
      if(!activeChat)return;
      list.replaceChildren();status.textContent='Загружаем летопись…';
      try{
        const data=await request(apiUrl());
        if(!data.entries.length){list.append(make('p','khram-room-muted','Здесь пока нет записей. Добавьте первое воспоминание.'));status.textContent='';return;}
        data.entries.forEach(entry=>{
          const card=make('article','khram-chronicle-entry');
          const dateText=new Date(entry.eventDate).toLocaleDateString();
          card.append(make('time','',dateText),make('strong','',entry.emoji+' '+entry.title));
          if(entry.detail)card.append(make('p','',entry.detail));
          card.append(make('small','',entry.creatorName||'Участник'));
          if(entry.creatorUid===localStorage.getItem('khram_uid')){
            const del=make('button','khram-room-close','Удалить');del.type='button';
            del.addEventListener('click',async()=>{try{await request(apiUrl(entry.id),{method:'DELETE'});await load();}catch(error){status.textContent=error.message;}});
            card.append(del);
          }
          list.append(card);
        });
        status.textContent=data.entries.length+'/200 записей';
      }catch(error){status.textContent=error.message;}
    }
    button.addEventListener('click',async()=>{if(!activeChat)return;overlay.classList.add('active');await load();});
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(!activeChat)return;
      submit.disabled=true;status.textContent='Добавляем запись…';
      try{
        await request(apiUrl(),{method:'POST',body:JSON.stringify({kind:kind.value,emoji:emoji.value,title:title.value,detail:detail.value,eventDate:date.value})});
        title.value='';detail.value='';await load();
      }catch(error){status.textContent=error.message;}
      finally{submit.disabled=false;}
    });
    window.addEventListener('khram:chat-open',event=>{activeChat=event.detail||null;button.hidden=!activeChat||activeChat.uid==='bot-assistant';});
    window.addEventListener('khram:chat-close',()=>{activeChat=null;button.hidden=true;overlay.classList.remove('active');});
    if(window.khramSocket)window.khramSocket.on('chronicle-updated',data=>{
      if(activeChat&&overlay.classList.contains('active')&&data&&data.chatId===activeChat.uid)load();
    });
    function decorateMessages(root){
      root.querySelectorAll('.msg-text-content').forEach(content=>{
        if(content.dataset.khramChronicleBound)return;
        content.dataset.khramChronicleBound='1';
        const save=make('button','khram-chronicle-save','📖 В летопись');save.type='button';
        save.addEventListener('click',async()=>{
          const chat=window.khramGetCurrentChat&&window.khramGetCurrentChat();
          if(!chat)return;
          const title=window.prompt('Название воспоминания:');
          if(!title||!title.trim())return;
          save.disabled=true;
          try{
            await request('/api/chronicle/'+encodeURIComponent(chat.uid)+'?isGroup='+String(chat.isGroup),{
              method:'POST',
              body:JSON.stringify({kind:'memory',emoji:'📖',title:title.trim(),detail:content.textContent.slice(0,400),eventDate:new Date().toISOString().slice(0,10)})
            });
            save.textContent='✓ В летописи';save.disabled=true;
          }catch(error){save.textContent='📖 В летопись';save.disabled=false;window.alert(error.message);}
        });
        content.insertAdjacentElement('afterend',save);
      });
    }
    const messageObserver=new MutationObserver(records=>{
      records.forEach(record=>record.addedNodes.forEach(node=>{
        if(node.nodeType===1)decorateMessages(node.matches('.msg-text-content')?node.parentElement||node:node);
      }));
    });
    const messages=document.getElementById('messages');
    if(messages){messageObserver.observe(messages,{childList:true,subtree:true});decorateMessages(messages);}
  }


  function initConstellation() {
    const header=document.getElementById('main-header');
    if(!header||document.getElementById('khram-constellation-open'))return;
    const button=make('button','btn-icon','✦');button.type='button';button.id='khram-constellation-open';button.title='Живая карта общения';
    const sync=document.getElementById('sync-sim-btn');
    if(sync)sync.insertAdjacentElement('afterend',button);else header.append(button);
    const overlay=make('div','khram-constellation-overlay');
    const dialog=make('section','khram-constellation-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Созвездие ХРАМА'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Твоя личная карта контактов и групп. Она строится из списка чатов и не использует геолокацию. Данные видны только на этом устройстве.'));
    const map=make('div','khram-constellation-map');const legend=make('div','khram-constellation-legend','🟢 Онлайн · ✨ Недавняя активность · Нажми на звезду, чтобы открыть чат.');
    const refresh=make('button','call-btn khram-constellation-refresh','Обновить карту');refresh.type='button';
    dialog.append(map,legend,refresh);overlay.append(dialog);document.body.append(overlay);
    let online=new Set();
    function read(key){try{return JSON.parse(localStorage.getItem(key)||'[]');}catch{return[];}}
    function historyCount(uid){const h=read('khram_history_'+uid);return Array.isArray(h)?h.length:0;}
    function svgNode(tag,attrs={}){const node=document.createElementNS('http://www.w3.org/2000/svg',tag);Object.entries(attrs).forEach(([k,v])=>node.setAttribute(k,String(v)));return node;}
    function render(){
      const uid=localStorage.getItem('khram_uid')||'';
      const contacts=read('khram_contacts_'+uid).filter(x=>x&&x.uid);
      const groups=read('khram_groups_'+uid).filter(x=>x&&x.id);
      const nodes=[
        ...contacts.map(x=>({id:x.uid,name:x.name||'Контакт',avatar:x.avatar||'',group:false,count:historyCount(x.uid)})),
        ...groups.map(x=>({id:x.id,name:x.name||'Группа',avatar:'',group:true,count:historyCount(x.id)}))
      ].slice(0,24);
      map.replaceChildren();
      if(!nodes.length){map.append(make('p','khram-room-muted','Пока нет контактов или групп. Добавь собеседников, и созвездие появится здесь.'));return;}
      const svg=svgNode('svg',{viewBox:'0 0 620 360',role:'img','aria-label':'Карта контактов и групп в виде созвездия'});
      const defs=svgNode('defs');
      const grad=svgNode('radialGradient',{id:'khram-star-glow'});
      grad.append(svgNode('stop',{offset:'0%','stop-color':'#fbbf24','stop-opacity':'.28'}),svgNode('stop',{offset:'100%','stop-color':'#fbbf24','stop-opacity':'0'}));
      defs.append(grad);svg.append(defs);
      svg.append(svgNode('circle',{cx:310,cy:180,r:92,fill:'url(#khram-star-glow)'}));
      const center=svgNode('g',{});
      center.append(svgNode('circle',{cx:310,cy:180,r:22,fill:'#f59e0b',stroke:'#fff', 'stroke-width':2}));
      const centerText=svgNode('text',{x:310,y:184,'text-anchor':'middle','font-size':16,fill:'#111827'});centerText.textContent='✦';center.append(centerText);svg.append(center);
      const count=nodes.length;
      nodes.forEach((node,i)=>{
        const angle=(Math.PI*2*i/count)-Math.PI/2;
        const radius=count<=6?112:count<=14?132:145;
        const x=310+Math.cos(angle)*radius;
        const y=180+Math.sin(angle)*radius*.78;
        const isOnline=!node.group&&online.has(node.id);
        const activity=Math.min(7,node.count);
        const color=isOnline?'#22c55e':(activity>0?'#fbbf24':'#94a3b8');
        svg.append(svgNode('line',{x1:310,y1:180,x2:x,y2:y,stroke:color,'stroke-width':Math.min(3,1+activity*.25),'stroke-opacity':isOnline?'.8':'.45'}));
        const g=svgNode('g',{tabindex:0,role:'button','aria-label':'Открыть '+node.name});
        const circle=svgNode('circle',{cx:x,cy:y,r:Math.min(13,7+activity*.8),fill:color,stroke:'#e2e8f0','stroke-width':1.4});
        const halo=svgNode('circle',{cx:x,cy:y,r:Math.min(21,13+activity),fill:'none',stroke:color,'stroke-opacity':'.35','stroke-width':1});
        const label=svgNode('text',{x,y:y+27,'text-anchor':'middle','font-size':11,fill:'#e2e8f0'});
        label.textContent=node.name.length>16?node.name.slice(0,15)+'…':node.name;
        const title=svgNode('title',{});title.textContent=node.name+(node.group?' · группа':isOnline?' · онлайн':' · '+node.count+' сообщений');
        g.append(halo,circle,label,title);
        const open=()=>{if(window.khramOpenChat)window.khramOpenChat(node.id);overlay.classList.remove('active');};
        g.addEventListener('click',open);g.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open();}});
        svg.append(g);
      });
      map.append(svg);
    }
    button.addEventListener('click',()=>{overlay.classList.add('active');render();});
    refresh.addEventListener('click',render);
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    if(window.khramSocket)window.khramSocket.on('online-users-list',list=>{online=new Set(Array.isArray(list)?list:[]);if(overlay.classList.contains('active'))render();});
  }


  function initTranslation() {
    const messages=document.getElementById('messages');
    if(!messages)return;
    const languages=[['ru','Русский'],['en','English'],['nl','Nederlands'],['de','Deutsch'],['fr','Français'],['es','Español'],['uk','Українська'],['tr','Türkçe'],['it','Italiano'],['pl','Polski']];
    const overlay=make('div','khram-translate-overlay');
    const dialog=make('section','khram-translate-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Перевод сообщения'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Перевод выполняется внешним сервисом MyMemory. Выбранный текст будет передан этому сервису. Не отправляй на перевод пароли, личные данные или конфиденциальные сообщения.'));
    const source=make('select','input-field');const target=make('select','input-field');
    const autoSource=make('option','','Автоопределение языка');autoSource.value='autodetect';source.append(autoSource);
    languages.forEach(([value,label])=>{const a=make('option','',label);a.value=value;source.append(a);const b=make('option','',label);b.value=value;target.append(b);});
    source.value='autodetect';target.value=localStorage.getItem('khram_translate_target')||'en';
    const selectors=make('div','khram-translate-selectors');
    const sourceWrap=make('label','','Язык исходного сообщения');sourceWrap.append(source);
    const targetWrap=make('label','','Перевести на');targetWrap.append(target);
    selectors.append(sourceWrap,targetWrap);
    const consentLabel=make('label','khram-translate-consent');
    const consent=make('input','');consent.type='checkbox';
    consentLabel.append(consent,make('span','','Я согласен отправить этот текст внешнему сервису для перевода.'));
    const run=make('button','call-btn','Перевести');run.type='button';run.disabled=true;
    const output=make('div','khram-translate-output','Здесь появится перевод.');
    const status=make('div','khram-room-status');
    dialog.append(selectors,consentLabel,run,status,output);overlay.append(dialog);document.body.append(overlay);
    let selectedText='';
    consent.addEventListener('change',()=>{run.disabled=!consent.checked;});
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    run.addEventListener('click',async()=>{
      if(!consent.checked||!selectedText)return;
      if(selectedText.length>500){status.textContent='Для перевода выдели более короткое сообщение (до 500 символов).';return;}
      if(source.value!=='autodetect'&&source.value===target.value){status.textContent='Выбери другой язык перевода.';return;}
      run.disabled=true;status.textContent='Переводим…';output.textContent='';
      try{
        const params=new URLSearchParams({q:selectedText,langpair:source.value+'|'+target.value});
        const response=await fetch('https://api.mymemory.translated.net/get?'+params.toString(),{headers:{Accept:'application/json'}});
        if(!response.ok)throw new Error('Сервис перевода временно недоступен.');
        const data=await response.json();
        const translated=data&&data.responseData&&data.responseData.translatedText;
        if(!translated||Number(data.responseStatus)!==200)throw new Error(data.responseDetails||'Не удалось перевести это сообщение.');
        output.textContent=translated;
        status.textContent=source.value==='autodetect'?'Язык сообщения определён автоматически. Перевод предоставлен MyMemory.':'Перевод предоставлен MyMemory.';
        localStorage.setItem('khram_translate_target',target.value);
      }catch(error){status.textContent=error.message||'Ошибка перевода.';}
      finally{run.disabled=!consent.checked;}
    });
    function openFor(text){
      selectedText=String(text||'').trim();
      output.textContent='Здесь появится перевод.';status.textContent='';
      consent.checked=false;run.disabled=true;
      overlay.classList.add('active');
    }
    function decorate(root){
      root.querySelectorAll('.msg-text-content').forEach(content=>{
        if(content.dataset.khramTranslateBound)return;
        content.dataset.khramTranslateBound='1';
        const button=make('button','khram-translate-button','🌐 Перевести');
        button.type='button';button.addEventListener('click',()=>openFor(content.textContent));
        content.insertAdjacentElement('afterend',button);
      });
    }
    const observer=new MutationObserver(records=>{
      records.forEach(record=>record.addedNodes.forEach(node=>{
        if(node.nodeType===1)decorate(node.matches('.msg-text-content')?node.parentElement||node:node);
      }));
    });
    observer.observe(messages,{childList:true,subtree:true});
    decorate(messages);
  }


  function initMiniWorlds() {
    const header=document.getElementById('chat-header');
    if(!header||document.getElementById('khram-game-open'))return;
    const button=make('button','btn-icon','🎮');button.type='button';button.id='khram-game-open';button.title='Мини-миры';button.hidden=true;
    const chronicleButton=document.getElementById('khram-chronicle-open');
    if(chronicleButton)chronicleButton.insertAdjacentElement('afterend',button);else header.append(button);
    const overlay=make('div','khram-game-overlay');
    const dialog=make('section','khram-game-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
    const top=make('div','khram-atmosphere-top');top.append(make('h2','','Мини-мир: Викторина'));
    const close=make('button','khram-room-close','✕');close.type='button';close.setAttribute('aria-label','Закрыть');top.append(close);
    dialog.append(top,make('p','khram-room-muted','Короткая викторина прямо в чате. Каждый участник отвечает один раз, очки считаются автоматически.'));
    const status=make('div','khram-room-status');const content=make('div','khram-game-content');
    const start=make('button','call-btn','🚀 Запустить викторину');start.type='button';
    const refresh=make('button','khram-game-refresh','Обновить');refresh.type='button';
    dialog.append(status,content,start,refresh);overlay.append(dialog);document.body.append(overlay);
    let activeChat=null;
    function url(){return '/api/games/'+encodeURIComponent(activeChat.uid)+'?isGroup='+String(activeChat.isGroup);}
    function actionUrl(gameId,action){return '/api/games/'+encodeURIComponent(activeChat.uid)+'/'+encodeURIComponent(gameId)+'/'+action+'?isGroup='+String(activeChat.isGroup);}
    function render(game){
      content.replaceChildren();
      if(!game){
        content.append(make('p','khram-room-muted','Сейчас в этом чате нет активной викторины.'));
        start.hidden=false;start.textContent='🚀 Запустить викторину';return;
      }
      const question=make('h3','khram-game-question',game.question);content.append(question);
      const options=make('div','khram-game-options');
      game.options.forEach((option,index)=>{
        const choice=make('button','khram-game-option',String.fromCharCode(65+index)+'. '+option);
        choice.type='button';
        if(game.status==='finished'&&index===game.correctIndex)choice.classList.add('correct');
        if(game.myAnswer===index)choice.classList.add('selected');
        choice.disabled=game.status!=='active'||game.myAnswer!==null;
        choice.addEventListener('click',async()=>{
          choice.disabled=true;status.textContent='Отправляем ответ…';
          try{
            const result=await request(actionUrl(game.id,'answer'),{method:'POST',body:JSON.stringify({answerIndex:index})});
            status.textContent=result.correct?'Верно! Отличный ответ.':'Не совсем, попробуй в следующей игре.';
            await load();
          }catch(error){status.textContent=error.message;choice.disabled=false;}
        });
        options.append(choice);
      });
      content.append(options);
      const scoreboard=make('div','khram-game-scoreboard');
      scoreboard.append(make('strong','','Результаты'));
      if(game.scores.length){
        game.scores.forEach(item=>scoreboard.append(make('div','',item.name+': '+item.score+' очк.')));
      }else scoreboard.append(make('p','khram-room-muted','Пока никто не набрал очки.'));
      content.append(scoreboard);
      if(game.status==='finished'){
        const answer=game.options[game.correctIndex]||'';
        content.append(make('p','khram-game-result','Правильный ответ: '+answer));
        start.hidden=false;start.textContent='🔄 Следующий вопрос';
      }else{
        content.append(make('p','khram-room-muted','Ответили: '+game.answerCount+'. Ожидаем остальных участников.'));
        start.hidden=true;
        if(game.canFinish){
          const finish=make('button','khram-game-finish','Завершить раунд');finish.type='button';
          finish.addEventListener('click',async()=>{try{await request(actionUrl(game.id,'finish'),{method:'POST',body:'{}'});await load();}catch(error){status.textContent=error.message;}});
          content.append(finish);
        }
      }
    }
    async function load(){
      if(!activeChat)return;
      status.textContent='Загружаем игру…';start.disabled=true;
      try{const data=await request(url());render(data.game);status.textContent='';}
      catch(error){status.textContent=error.message;content.replaceChildren();start.hidden=false;}
      finally{start.disabled=false;}
    }
    button.addEventListener('click',async()=>{if(!activeChat)return;overlay.classList.add('active');await load();});
    start.addEventListener('click',async()=>{
      if(!activeChat)return;start.disabled=true;status.textContent='Запускаем викторину…';
      try{await request(url(),{method:'POST',body:'{}'});await load();}
      catch(error){status.textContent=error.message;start.disabled=false;}
    });
    refresh.addEventListener('click',load);
    close.addEventListener('click',()=>overlay.classList.remove('active'));
    overlay.addEventListener('click',event=>{if(event.target===overlay)overlay.classList.remove('active');});
    window.addEventListener('khram:chat-open',event=>{activeChat=event.detail||null;button.hidden=!activeChat||activeChat.uid==='bot-assistant';});
    window.addEventListener('khram:chat-close',()=>{activeChat=null;button.hidden=true;overlay.classList.remove('active');});
    if(window.khramSocket)window.khramSocket.on('game-updated',data=>{
      if(activeChat&&overlay.classList.contains('active')&&data&&data.chatId===activeChat.uid)load();
    });
  }


  function initFeatureMenu() {
    const header=document.getElementById('chat-header');
    if(!header||document.getElementById('khram-tools-open'))return;
    const trigger=make('button','btn-icon','✦');trigger.type='button';trigger.id='khram-tools-open';trigger.title='Дополнительные функции чата';
    const bg=document.getElementById('bg-settings-btn');
    if(bg)bg.insertAdjacentElement('afterend',trigger);else header.append(trigger);
    const panel=make('div','khram-tools-menu');panel.id='khram-tools-menu';
    const items=[
      ['khram-atmosphere-open','🌌 Атмосфера'],
      ['khram-capsule-open','🕰 Послание во времени'],
      ['khram-board-open','📌 Общая доска'],
      ['khram-chronicle-open','📖 Летопись'],
      ['khram-game-open','🎮 Мини-миры']
    ];
    items.forEach(([id,label])=>{
      const button=document.getElementById(id);
      if(!button)return;
      button.className='khram-tool-menu-item';
      button.textContent=label;
      button.title=label;
      panel.append(button);
      button.addEventListener('click',()=>panel.classList.remove('active'));
    });
    document.body.append(panel);
    trigger.addEventListener('click',()=>{
      const rect=trigger.getBoundingClientRect();
      panel.style.top=Math.min(rect.bottom+8,window.innerHeight-250)+'px';
      panel.style.right=Math.max(8,window.innerWidth-rect.right)+'px';
      panel.classList.toggle('active');
    });
    document.addEventListener('click',event=>{
      if(!panel.contains(event.target)&&event.target!==trigger)panel.classList.remove('active');
    });
    document.addEventListener('keydown',event=>{if(event.key==='Escape')panel.classList.remove('active');});
    window.addEventListener('khram:chat-close',()=>panel.classList.remove('active'));
  }

  function boot() {
    addStyles();
    initPersonalRoom();
    initChatAtmosphere();
    initVoicePrints();
    initTimeCapsules();
    initSharedBoard();
    initChronicle();
    initConstellation();
    initTranslation();
    initMiniWorlds();
    initFeatureMenu();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
