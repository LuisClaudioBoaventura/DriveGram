import React from 'react';
import { Languages, Check, Sparkles } from 'lucide-react';
import { useTranslation } from '../i18n/index.js';

interface LanguageSectionProps {
  onFeedback: (fb: { type: 'success' | 'error'; message: string }) => void;
}

export const LanguageSection: React.FC<LanguageSectionProps> = ({ onFeedback }) => {
  const { language, setLanguage, t, languagesList, currentLanguageOption } = useTranslation();

  return (
    <div className="p-3.5 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-50/50 via-teal-50/30 to-blue-50/40 dark:from-drive-darkBg dark:to-drive-darkBg border border-emerald-100 dark:border-drive-darkBorder space-y-4 animate-in fade-in duration-150">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-2 font-bold text-xs sm:text-sm text-emerald-800 dark:text-emerald-300">
          <Languages className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{t('syncModal.languageTitle', 'Idioma da Interface (Language)')}</span>
        </div>
        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1.5 shadow-xs">
          <span>{currentLanguageOption.flag}</span>
          <span>{currentLanguageOption.label}</span>
        </span>
      </div>

      <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
        {t('syncModal.languageSubtitle', 'Escolha o idioma de preferência do DriveGram')}
      </p>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {languagesList.map((langOpt) => {
          const isSelected = language === langOpt.id;
          return (
            <button
              key={langOpt.id}
              type="button"
              onClick={async () => {
                if (language === langOpt.id) return;
                await setLanguage(langOpt.id);
                onFeedback({
                  type: 'success',
                  message: t('syncModal.langSwitchSuccess', 'Idioma alterado com sucesso!')
                });
              }}
              className={`p-4 rounded-2xl border text-left transition-all flex flex-col justify-between relative group cursor-pointer ${
                isSelected
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-500/25 ring-2 ring-emerald-400/40'
                  : 'bg-white dark:bg-drive-darkSurface border-gray-200 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300 hover:border-emerald-400 dark:hover:border-emerald-500/60 hover:shadow-xs'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-2xl leading-none select-none">{langOpt.flag}</span>
                    <div className="min-w-0">
                      <span className="font-bold text-xs sm:text-sm block truncate">
                        {langOpt.label}
                      </span>
                      <span className={`text-[10px] block truncate ${isSelected ? 'text-emerald-100' : 'text-gray-400'}`}>
                        {langOpt.nativeName}
                      </span>
                    </div>
                  </div>
                  {isSelected ? (
                    <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">
                      <Check className="w-3.5 h-3.5 text-white" />
                    </div>
                  ) : (
                    <div className="w-4 h-4 rounded-full border border-gray-300 dark:border-gray-600 group-hover:border-emerald-500 shrink-0" />
                  )}
                </div>

                <p className={`text-[11px] leading-relaxed mt-2 ${isSelected ? 'text-emerald-50' : 'text-gray-500 dark:text-gray-400'}`}>
                  {t(`syncModal.${langOpt.id}Desc`, langOpt.description)}
                </p>
              </div>

              <div className={`mt-3 pt-2.5 border-t text-[10px] font-semibold flex items-center justify-between ${
                isSelected ? 'border-white/20 text-emerald-100' : 'border-gray-100 dark:border-drive-darkBorder text-gray-400'
              }`}>
                <span className="flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-amber-400" />
                  {isSelected ? t('syncModal.currentLangBadge', 'Idioma Ativo') : t('common.select', 'Selecionar')}
                </span>
                {isSelected && (
                  <span className="bg-white/20 px-1.5 py-0.5 rounded text-[9px] font-bold">
                    ✓
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-800/50 flex items-start gap-2.5 text-xs text-blue-800 dark:text-blue-300">
        <Sparkles className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
        <span className="leading-relaxed">
          {t('syncModal.langSwitchNote', '✨ A alteração de idioma é instantânea e fica salva nas suas preferências locais e no servidor.')}
        </span>
      </div>
    </div>
  );
};
