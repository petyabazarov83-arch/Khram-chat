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
    `;
    document.head.append(style);
  }

  function boot() {
    addStyles();
    initPersonalRoom();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
