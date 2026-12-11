import { createContext, useContext, useState, useEffect } from 'react';
import { TR } from '../data/translations';
const LangCtx = createContext();
export function LangProvider({ children }) {
  const [lang, setLang] = useState(() => localStorage.getItem('ka_lang') || 'ar');
  const t = (key) => TR[lang][key] || key;
  const isRtl = lang === 'ar';
  const toggleLang = () => setLang(l => l === 'ar' ? 'en' : 'ar');
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    localStorage.setItem('ka_lang', lang);
  }, [lang]);
  return <LangCtx.Provider value={{ lang, setLang, t, isRtl, toggleLang }}>{children}</LangCtx.Provider>;
}
export const useLang = () => useContext(LangCtx);
