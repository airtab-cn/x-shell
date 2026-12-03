import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import languageNames from '../shared/languages.json';
import type { Language } from '../shared/model';

export { languageNames };
export type Translate = (message: string, ...values: (string | number)[]) => string;
type Dictionary = Record<string, string>;

export const defaultLanguage: Language = 'zh-Hans';

function translate(messages: Dictionary = {}): Translate {
  return (message, ...values) => {
    const translated = Object.hasOwn(messages, message) ? messages[message] : message;
    return values.length ? translated.replace(/\{(\d+)\}/g, (placeholder, index) => String(values[Number(index)] ?? placeholder))
      : translated;
  };
}

export const TranslationContext = createContext<Translate>(translate());
export const useTranslation = () => useContext(TranslationContext);

async function loadDictionary(language: Language): Promise<Dictionary> {
  const response = await fetch(`./locales/${language}.json`);
  if (!response.ok) throw Error(`Could not load language ${language}`);
  return response.json() as Promise<Dictionary>;
}

export function useLocale(language: Language) {
  const [locale, setLocale] = useState<{ language: Language; messages: Dictionary }>({ language: defaultLanguage, messages: {} });
  useEffect(() => {
    let current = true;
    if (language === defaultLanguage || !Object.hasOwn(languageNames, language)) {
      setLocale({ language: defaultLanguage, messages: {} });
      return;
    }
    const messages = language === 'en'
      ? loadDictionary('en')
      : Promise.all([loadDictionary('en'), loadDictionary(language)])
        .then(([english, selected]) => ({ ...english, ...selected }));
    void messages.then(messages => {
      if (current) setLocale({ language, messages });
    }).catch(error => {
      if (current) console.error(error);
    });
    return () => { current = false; };
  }, [language]);

  useEffect(() => {
    document.documentElement.lang = locale.language;
    document.documentElement.dir = ['ar', 'he'].includes(locale.language) ? 'rtl' : 'ltr';
  }, [locale.language]);

  return useMemo(() => translate(locale.messages), [locale.messages]);
}
