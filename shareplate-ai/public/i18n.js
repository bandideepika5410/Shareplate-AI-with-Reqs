
(() => {
  const supported = ['en','te','hi'];
  let dictionaries = {};
  const getLang = () => supported.includes(localStorage.getItem('sp_language')) ? localStorage.getItem('sp_language') : 'en';
  const labels = {en:'English',te:'తెలుగు',hi:'हिन्दी'};
  const selectMarkup = () => `<label class="lang-label" for="sp-lang">Language</label><select id="sp-lang" aria-label="Language" class="lang-select">${supported.map(l=>`<option value="${l}" ${l===getLang()?'selected':''}>${labels[l]}</option>`).join('')}</select>`;
  const translateString = value => {
    const dict = dictionaries[getLang()] || {};
    if (!dict || getLang()==='en') return value;
    let out = value;
    for (const key of Object.keys(dict).sort((a,b)=>b.length-a.length)) {
      if (key && dict[key] !== key) out = out.split(key).join(dict[key]);
    }
    return out;
  };
  const translateNode = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      const v = node.nodeValue;
      if (v.trim()) { const next = translateString(v); if (next !== v) node.nodeValue = next; }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('script,style,textarea,[contenteditable="true"]')) return;
    for (const attr of ['placeholder','title','aria-label']) {
      if (node.hasAttribute(attr)) {
        const v=node.getAttribute(attr), n=translateString(v);
        if(n!==v) node.setAttribute(attr,n);
      }
    }
    for (const child of node.childNodes) translateNode(child);
  };
  const apply = () => {
    document.documentElement.lang = getLang();
    translateNode(document.getElementById('app'));
    translateNode(document.getElementById('toast'));
    document.querySelectorAll('.lang-label').forEach(n=>{ n.textContent = getLang()==='te'?'భాష':getLang()==='hi'?'भाषा':'Language'; });
  };
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type==='childList') r.addedNodes.forEach(translateNode);
      else if (r.type==='characterData') translateNode(r.target);
    }
  });
  document.addEventListener('change', e => {
    if(e.target && e.target.id==='sp-lang') {
      localStorage.setItem('sp_language',e.target.value);
      if (window.setSpLanguage) window.setSpLanguage(e.target.value);
    }
  });
  window.spLanguageSelect = selectMarkup;
  window.spTranslate = translateString;
  window.spApplyTranslations = apply;
  window.I18NReady = Promise.all(supported.map(async l => {
    const r=await fetch('/i18n/'+l+'.json');
    if(!r.ok) throw new Error('Could not load '+l+' language file');
    dictionaries[l]=await r.json();
  })).then(() => {
    observer.observe(document.getElementById('app'),{subtree:true,childList:true,characterData:true});
    observer.observe(document.getElementById('toast'),{subtree:true,childList:true,characterData:true});
    apply();
  });
})();
